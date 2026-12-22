// Scores tap-to-select on the cutout picture set (`bun run score:cutout:tap`): MediaPipe's Interactive Segmenter runs
// in headless Chrome (tests/chrome.ts) on every picture with a subject, tapped where the truth mask is farthest from the
// background, and its confidence mask is cut the way the fighter page cuts it (src/spritify.ts TAP_CUT) and scored
// against the truth. Landscapes are not tapped (a viewer keeps the whole picture) and keep their baseline scores in the
// all-picture means. The model downloads once to the git-ignored .asset-src/mediapipe/ and is checked by size and
// SHA-256. An earlier run also scored the model's confidence fed to the graph cut as seeds; it scored lower (subject
// mean 0.922 against 0.934 raw), so that path was removed and only the raw mask ships.
// --sheet <path> writes a contact sheet (input with the tap / truth / raw), --json prints the results, --write <path>
// saves them (tests/fixtures/cutout/tap-scores.json is the checked-in run), --cpu runs the model on the CPU instead of
// WebGL.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { TAP_CUT } from "../src/spritify.ts";
import { MEDIAPIPE_VERSION, MODEL_BYTES, MODEL_SHA256, MODEL_URL } from "../src/tap-files.ts";
import { launchChrome } from "../tests/chrome.ts";
import { blank, blit, encodePng, resizeArea } from "./lib/png-io.ts";
import { loadSegmenter, modelFile, segmentMask, tapPoint } from "./lib/tap-model.ts";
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

type TapScore = {
  name: string;
  group: CutoutGroup;
  tap: [number, number];
  baseline: number;
  raw: number;
  segment_ms: number;
  read_ms: number;
  again_ms: number;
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
  loadMs = await loadSegmenter(page, delegate);
  for (const pic of tapped) {
    const { width: w, height: h } = pic.img,
      tap = tapPoint(pic.truth, w, h);
    const out = await segmentMask(page, pic.entry.name, tap, w, h);
    const prob = out.confidence;
    probs.set(pic.entry.name, prob);
    const raw = Uint8Array.from(prob, (v) => (v >= TAP_CUT ? 1 : 0));
    const score: TapScore = {
      name: pic.entry.name,
      group: pic.entry.group,
      tap: [tap.x, tap.y],
      baseline: base.per_picture[pic.entry.name] ?? 0,
      raw: iou(raw, pic.truth),
      segment_ms: out.segmentMs,
      read_ms: out.readMs,
      again_ms: out.againMs,
    };
    results.push(score);
  }
} finally {
  await browser.close();
  server.close();
}

// ---------- means ----------
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
type Means = { baseline: number; raw: number };
const meansOf = (rows: { baseline: number; raw: number }[]): Means => ({
  baseline: round3(mean(rows.map((r) => r.baseline))),
  raw: round3(mean(rows.map((r) => r.raw))),
});
// landscapes are not tapped: their raw scores are the baseline's
const untapped = set
  .filter((p) => p.entry.expected_whole)
  .map((p) => {
    const b = base.per_picture[p.entry.name] ?? 0;
    return { group: p.entry.group, baseline: b, raw: b };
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
};
const report = {
  model: { url: MODEL_URL, bytes: MODEL_BYTES, sha256: MODEL_SHA256 },
  runtime: "@mediapipe/tasks-vision " + MEDIAPIPE_VERSION,
  delegate,
  // what the fighter page ships: the model's confidence >= TAP_CUT is the subject
  ships: { mask: "raw", cut: TAP_CUT },
  load_ms: Math.round(loadMs),
  summary,
  per_picture: results.map((r) => ({
    ...r,
    baseline: round3(r.baseline),
    raw: round3(r.raw),
    segment_ms: Math.round(r.segment_ms),
    read_ms: Math.round(r.read_ms),
    again_ms: Math.round(r.again_ms),
  })),
};

if (args.includes("--json")) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`model ${delegate}, loaded in ${Math.round(loadMs)} ms`);
  console.log("#  name                           group      base   raw    segment  re-tap");
  results.forEach((r, i) =>
    console.log(
      `${String(i + 1).padEnd(3)}${r.name.padEnd(31)}${r.group.padEnd(11)}${r.baseline.toFixed(3)}  ` +
        `${r.raw.toFixed(3)}  ${String(Math.round(r.segment_ms)).padEnd(9)}${Math.round(r.again_ms)}`,
    ),
  );
  const line = (name: string, m: Means) =>
    console.log(`${name.padEnd(28)}base ${m.baseline.toFixed(3)}  raw ${m.raw.toFixed(3)}`);
  console.log("");
  line("subject pictures (tapped)", summary.subject);
  line("all pictures (+ landscapes)", summary.all);
  for (const g of GROUPS) {
    const m = groups[g];
    if (m) line("  " + g, m);
  }
}
if (writePath) {
  writeFileSync(path.resolve(writePath), JSON.stringify(report, null, 2) + "\n");
  console.log("wrote", writePath);
}

// ---------- contact sheet: input with the tap dot, truth, raw model ----------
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
  const sheet = blank(LABEL_W + 3 * (cellW + GAP), tapped.length * (CELL_H + GAP));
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
        Uint8Array.from(prob, (v) => (v >= TAP_CUT ? 1 : 0)),
      ),
    ];
    cells.forEach((c, k) => blit(sheet, resizeArea(c, w, CELL_H), LABEL_W + k * (cellW + GAP), y));
    label(sheet, String(i + 1), 4, y + 8, 3);
    label(sheet, r.raw.toFixed(2), 4, y + 40, 3);
  });
  mkdirSync(path.dirname(path.resolve(sheetPath)), { recursive: true });
  writeFileSync(path.resolve(sheetPath), encodePng(sheet));
  console.log("sheet", sheetPath);
}
