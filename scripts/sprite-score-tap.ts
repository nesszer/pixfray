// Scores tap-to-select on the cutout picture set (`bun run score:cutout:tap`): MediaPipe's Interactive Segmenter runs
// in headed Chrome (tests/chrome.ts) on every picture with a subject, tapped where the truth mask is farthest from the
// background, and its confidence mask is scored two ways against the truth: raw (confidence >= 0.5) and fused (the
// hint of subjectMask in src/autosprite.ts, which feeds it to the graph cut). Landscapes are not tapped (a viewer
// keeps the whole picture) and keep their baseline scores in the all-picture means. The model downloads once to the
// git-ignored .asset-src/mediapipe/ and is checked by size and SHA-256.
// --sheet <path> writes a contact sheet (input with the tap / truth / raw / fused), --json prints the results,
// --write <path> saves them (tests/fixtures/cutout/tap-scores.json is the checked-in run), --tune scores 3 settings
// of the hint's thresholds and weight, --cpu runs the model on the CPU instead of WebGL.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { InteractiveSegmenter } from "@mediapipe/tasks-vision";
import { subjectMask, TAP_HI, TAP_LO, TAP_WEIGHT, type TapHint } from "../src/autosprite.ts";
import { launchChrome } from "../tests/chrome.ts";
import { blank, blit, encodePng, resizeArea } from "./lib/png-io.ts";
import {
  CUTOUT_DIR,
  GROUPS,
  iou,
  label,
  loadSet,
  readBaseline,
  round3,
  shade,
  type CutoutGroup,
  type CutoutPicture,
} from "./lib/cutout-score.ts";

const ROOT = path.join(import.meta.dirname, "..");
const MP_DIR = path.join(ROOT, "node_modules", "@mediapipe", "tasks-vision");
// MagicTouch, the 6.2 MB float32 model from Google's model bucket. tasks-vision 1.x needs the 30.5 MB int8 .task
// bundle instead, which on this set scored about the same but took 9-18 s a tap on the CPU, and its WebGL path fails
// on Chrome's Metal backend, so the package stays on 0.10.35.
const MODEL_URL =
    "https://storage.googleapis.com/mediapipe-models/interactive_segmenter/magic_touch/float32/1/magic_touch.tflite",
  MODEL_BYTES = 6227884,
  MODEL_SHA256 = "e24338a717c1b7ad8d159666677ef400babb7f33b8ad60c4d96db4ecf694cd25",
  MODEL_FILE = path.join(ROOT, ".asset-src", "mediapipe", "magic_touch.tflite");
// the raw model mask's cut, and the hint settings --tune compares (the first is the shipped default)
const RAW_CUT = 0.5;
const SETTINGS: Required<Omit<TapHint, "prob">>[] = [
  { hi: TAP_HI, lo: TAP_LO, weight: TAP_WEIGHT },
  { hi: 0.8, lo: 0.2, weight: 0.7 },
  { hi: 0.95, lo: 0.05, weight: 0.3 },
];
// contact sheet: cell height, gap between cells, width of the label column, the tap dot's radius
const CELL_H = 128,
  GAP = 4,
  LABEL_W = 64,
  DOT = 3;

const args = process.argv.slice(2);
const argAfter = (flag: string) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};
const sheetPath = argAfter("--sheet"),
  writePath = argAfter("--write"),
  delegate: "CPU" | "GPU" = args.includes("--cpu") ? "CPU" : "GPU",
  angle = argAfter("--angle");

// ---------- the model file ----------
async function modelFile() {
  if (!existsSync(MODEL_FILE)) {
    const res = await fetch(MODEL_URL);
    if (!res.ok) throw new Error(`model download: HTTP ${res.status}`);
    mkdirSync(path.dirname(MODEL_FILE), { recursive: true });
    writeFileSync(MODEL_FILE, new Uint8Array(await res.arrayBuffer()));
  }
  const bytes = readFileSync(MODEL_FILE),
    sha = createHash("sha256").update(bytes).digest("hex");
  if (bytes.length !== MODEL_BYTES || sha !== MODEL_SHA256)
    throw new Error(`${MODEL_FILE}: ${bytes.length} bytes, sha256 ${sha}; delete it to download again`);
  return bytes;
}

// ---------- a local page for the model: the bundle, its wasm, the model and the pictures ----------
const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".mjs": "text/javascript",
  ".js": "text/javascript",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".tflite": "application/octet-stream",
};
const PAGE = "<!doctype html><title>tap score</title><body></body>";
function serve(model: Buffer) {
  // only these names, so no request reaches outside the three folders
  const routes: [RegExp, (m: RegExpMatchArray) => string | Buffer][] = [
    [/^\/$/, () => PAGE],
    [/^\/mp\/vision_bundle\.mjs$/, () => readFileSync(path.join(MP_DIR, "vision_bundle.mjs"))],
    [/^\/mp\/wasm\/(vision_wasm_internal\.(?:js|wasm))$/, (m) => readFileSync(path.join(MP_DIR, "wasm", m[1] ?? ""))],
    [/^\/model\.tflite$/, () => model],
    [/^\/pic\/([a-z0-9-]+)\.png$/, (m) => readFileSync(path.join(CUTOUT_DIR, (m[1] ?? "") + ".png"))],
  ];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x").pathname;
    for (const [re, body] of routes) {
      const m = url.match(re);
      if (!m) continue;
      try {
        res.writeHead(200, { "content-type": TYPES[path.extname(url)] ?? "text/html" });
        res.end(body(m));
      } catch {
        res.writeHead(404).end();
      }
      return;
    }
    res.writeHead(404).end();
  });
  return new Promise<{ server: http.Server; origin: string }>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      // listen on a TCP port gives an AddressInfo, never a pipe name
      const { port } = server.address() as AddressInfo;
      resolve({ server, origin: `http://127.0.0.1:${port}` });
    }),
  );
}

// The truth pixel farthest from the background (a 3-4 chamfer distance; outside the picture counts as background),
// so a tap lands inside even a thin subject.
function tapPoint(truth: Uint8Array, w: number, h: number) {
  const d = Float32Array.from(truth, (v) => (v ? 1e9 : 0)),
    at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : (d[y * w + x] ?? 0));
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (d[y * w + x])
        d[y * w + x] = Math.min(
          d[y * w + x] ?? 0,
          at(x - 1, y) + 3,
          at(x, y - 1) + 3,
          at(x - 1, y - 1) + 4,
          at(x + 1, y - 1) + 4,
        );
  let best = 0,
    bx = 0,
    by = 0;
  for (let y = h - 1; y >= 0; y--)
    for (let x = w - 1; x >= 0; x--) {
      const p = y * w + x;
      if (!d[p]) continue;
      d[p] = Math.min(d[p] ?? 0, at(x + 1, y) + 3, at(x, y + 1) + 3, at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4);
      if ((d[p] ?? 0) >= best) {
        best = d[p] ?? 0;
        bx = x;
        by = y;
      }
    }
  return { x: bx, y: by };
}

// What the page keeps between calls.
type PageState = { seg: InteractiveSegmenter };
type ModelMask = {
  width: number;
  height: number;
  data: number[];
  segmentMs: number;
  readMs: number;
  againMs: number;
};

type TapScore = {
  name: string;
  group: CutoutGroup;
  tap: [number, number];
  baseline: number;
  raw: number;
  fused: number;
  segment_ms: number;
  read_ms: number;
  again_ms: number;
  fused_ms: number;
  tune?: number[];
};

const set = loadSet(),
  base = readBaseline(),
  tapped = set.filter((p) => !p.entry.expected_whole);
const model = await modelFile();
const { server, origin } = await serve(model);
// a later --use-angle wins over the Metal / Direct3D default of tests/chrome.ts
const browser = await launchChrome(angle ? ["--use-angle=" + angle] : []);
const results: TapScore[] = [],
  probs = new Map<string, Float32Array>();
let loadMs = 0;
try {
  const page = await browser.newPage();
  if (args.includes("--verbose")) page.on("console", (m) => console.error("[page]", m.text()));
  await page.goto(origin + "/");
  loadMs = await page.evaluate(async (delegate) => {
    const t0 = performance.now();
    const bundle = "/mp/vision_bundle.mjs";
    const mp: typeof import("@mediapipe/tasks-vision") = await import(bundle);
    const files = await mp.FilesetResolver.forVisionTasks("/mp/wasm");
    const seg = await mp.InteractiveSegmenter.createFromOptions(files, {
      baseOptions: { modelAssetPath: "/model.tflite", delegate },
      outputCategoryMask: false,
      outputConfidenceMasks: true,
    });
    // the page's own global, read back by the next evaluate calls
    (globalThis as unknown as { tap: PageState }).tap = { seg };
    return performance.now() - t0;
  }, delegate);
  for (const pic of tapped) {
    const { width: w, height: h } = pic.img,
      tap = tapPoint(pic.truth, w, h);
    const out: ModelMask = await page.evaluate(
      async ({ name, x, y }) => {
        // set by the first evaluate call above
        const { seg } = (globalThis as unknown as { tap: PageState }).tap;
        const img = new Image();
        img.src = `/pic/${name}.png`;
        await img.decode();
        // the first segment call on a picture runs the whole model; segmentMs is that call, againMs a second tap
        const roi = { keypoint: { x, y } };
        const t0 = performance.now();
        const result = seg.segment(img, roi);
        const t1 = performance.now();
        const mask = result.confidenceMasks?.[0];
        if (!mask) throw new Error("no confidence mask");
        const data = Array.from(mask.getAsFloat32Array());
        const t2 = performance.now();
        result.close();
        seg.segment(img, { keypoint: { x: 1 - x, y: 1 - y } }).close();
        const res = {
          width: mask.width,
          height: mask.height,
          data,
          segmentMs: t1 - t0,
          readMs: t2 - t1,
          againMs: performance.now() - t2,
        };
        return res;
      },
      { name: pic.entry.name, x: (tap.x + 0.5) / w, y: (tap.y + 0.5) / h },
    );
    if (out.width !== w || out.height !== h) throw new Error(`${pic.entry.name}: mask ${out.width}x${out.height}`);
    const prob = Float32Array.from(out.data);
    probs.set(pic.entry.name, prob);
    const raw = Uint8Array.from(prob, (v) => (v >= RAW_CUT ? 1 : 0));
    const t0 = performance.now(),
      fused = subjectMask(pic.img, { prob }).mask,
      fusedMs = performance.now() - t0;
    const score: TapScore = {
      name: pic.entry.name,
      group: pic.entry.group,
      tap: [tap.x, tap.y],
      baseline: base.per_picture[pic.entry.name] ?? 0,
      raw: iou(raw, pic.truth),
      fused: iou(fused, pic.truth),
      segment_ms: out.segmentMs,
      read_ms: out.readMs,
      again_ms: out.againMs,
      fused_ms: fusedMs,
    };
    if (args.includes("--tune"))
      score.tune = SETTINGS.map((s) => iou(subjectMask(pic.img, { prob, ...s }).mask, pic.truth));
    results.push(score);
  }
} finally {
  await browser.close();
  server.close();
}

// ---------- means ----------
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const kinds = ["baseline", "raw", "fused"] as const;
type Means = Record<(typeof kinds)[number], number>;
const meansOf = (rows: { baseline: number; raw: number; fused: number }[]): Means => ({
  baseline: round3(mean(rows.map((r) => r.baseline))),
  raw: round3(mean(rows.map((r) => r.raw))),
  fused: round3(mean(rows.map((r) => r.fused))),
});
// landscapes are not tapped: their raw and fused scores are the baseline's
const untapped = set
  .filter((p) => p.entry.expected_whole)
  .map((p) => {
    const b = base.per_picture[p.entry.name] ?? 0;
    return { group: p.entry.group, baseline: b, raw: b, fused: b };
  });
const all = [...results, ...untapped];
const groups: Partial<Record<CutoutGroup, Means>> = {};
for (const g of GROUPS) {
  const rows = all.filter((r) => r.group === g);
  if (rows.length) groups[g] = meansOf(rows);
}
const summary = {
  subject: meansOf(results),
  all: meansOf(all),
  groups,
  tune: args.includes("--tune")
    ? SETTINGS.map((s, i) => ({ ...s, subject_mean: round3(mean(results.map((r) => r.tune?.[i] ?? 0))) }))
    : undefined,
};
const report = {
  model: { url: MODEL_URL, bytes: MODEL_BYTES, sha256: MODEL_SHA256 },
  delegate,
  hint: SETTINGS[0],
  load_ms: Math.round(loadMs),
  summary,
  per_picture: results.map((r) => ({
    ...r,
    baseline: round3(r.baseline),
    raw: round3(r.raw),
    fused: round3(r.fused),
    segment_ms: Math.round(r.segment_ms),
    read_ms: Math.round(r.read_ms),
    again_ms: Math.round(r.again_ms),
    fused_ms: Math.round(r.fused_ms),
    tune: r.tune?.map(round3),
  })),
};

if (args.includes("--json")) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`model ${delegate}, loaded in ${Math.round(loadMs)} ms`);
  console.log("#  name                           group      base   raw    fused  segment  re-tap  fused-ms");
  results.forEach((r, i) =>
    console.log(
      `${String(i + 1).padEnd(3)}${r.name.padEnd(31)}${r.group.padEnd(11)}${r.baseline.toFixed(3)}  ` +
        `${r.raw.toFixed(3)}  ${r.fused.toFixed(3)}  ${String(Math.round(r.segment_ms)).padEnd(9)}` +
        `${String(Math.round(r.again_ms)).padEnd(8)}${Math.round(r.fused_ms)}`,
    ),
  );
  const line = (name: string, m: Means) =>
    console.log(
      `${name.padEnd(28)}base ${m.baseline.toFixed(3)}  raw ${m.raw.toFixed(3)}  fused ${m.fused.toFixed(3)}`,
    );
  console.log("");
  line("subject pictures (tapped)", summary.subject);
  line("all pictures (+ landscapes)", summary.all);
  for (const g of GROUPS) {
    const m = groups[g];
    if (m) line("  " + g, m);
  }
  for (const t of summary.tune ?? [])
    console.log(`tune hi ${t.hi} lo ${t.lo} weight ${t.weight}: fused subject mean ${t.subject_mean.toFixed(3)}`);
}
if (writePath) {
  writeFileSync(path.resolve(writePath), JSON.stringify(report, null, 2) + "\n");
  console.log("wrote", writePath);
}

// ---------- contact sheet: input with the tap dot, truth, raw model, fused ----------
function withDot(pic: CutoutPicture, x: number, y: number) {
  const out = shade(pic.img, new Uint8Array(pic.truth.length).fill(1));
  for (let dy = -DOT; dy <= DOT; dy++)
    for (let dx = -DOT; dx <= DOT; dx++) {
      const xx = x + dx,
        yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < out.width && yy < out.height && dx * dx + dy * dy <= DOT * DOT)
        out.data.set([255, 40, 200, 255], (yy * out.width + xx) * 4);
    }
  return out;
}
if (sheetPath) {
  const cellW = Math.max(...tapped.map((p) => Math.round((CELL_H * p.img.width) / p.img.height)));
  const sheet = blank(LABEL_W + 4 * (cellW + GAP), tapped.length * (CELL_H + GAP));
  sheet.data.fill(24);
  for (let p = 3; p < sheet.data.length; p += 4) sheet.data[p] = 255;
  tapped.forEach((pic, i) => {
    const r = results[i],
      prob = probs.get(pic.entry.name);
    if (!r || !prob) return;
    const y = i * (CELL_H + GAP),
      w = Math.round((CELL_H * pic.img.width) / pic.img.height);
    const cells = [
      withDot(pic, r.tap[0], r.tap[1]),
      shade(pic.img, pic.truth),
      shade(
        pic.img,
        Uint8Array.from(prob, (v) => (v >= RAW_CUT ? 1 : 0)),
      ),
      shade(pic.img, subjectMask(pic.img, { prob }).mask),
    ];
    cells.forEach((c, k) => blit(sheet, resizeArea(c, w, CELL_H), LABEL_W + k * (cellW + GAP), y));
    label(sheet, String(i + 1), 4, y + 8, 3);
    label(sheet, r.raw.toFixed(2), 4, y + 40, 3);
    label(sheet, r.fused.toFixed(2), 4, y + 72, 3);
  });
  mkdirSync(path.dirname(path.resolve(sheetPath)), { recursive: true });
  writeFileSync(path.resolve(sheetPath), encodePng(sheet));
  console.log("sheet", sheetPath);
}
