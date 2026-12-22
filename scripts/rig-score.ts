// Scores the pose+rig pilot on the rig set (`bun run score:rig`): the 26 pictures in tests/fixtures/cutout/ plus the 6
// new full-body pictures in tests/fixtures/rig/. The truth mask is the cut, so only pose + rig is measured; the pose
// model runs on the raw picture and on the subject over mid grey. Chrome comes from tests/chrome.ts (HEADLESS=1), the
// model is checked by size and SHA-256 and cached in .asset-src/mediapipe/. Writes tests/fixtures/rig/scores.json,
// screenshots/rig-sheet.png (still + 7 frames at 4x) and screenshots/rig-preview.html (looping preview of the 15 rig
// pictures).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { POSE_MODEL_BYTES, POSE_MODEL_SHA256, POSE_MODEL_URL } from "../src/pose-files.ts";
import { FRAMES, rig, type RigJoint, type RigPose } from "../src/rig.ts";
import { spritifyArt, type Img } from "../src/spritify.ts";
import { MEDIAPIPE_VERSION } from "../src/tap-files.ts";
import { launchChrome } from "../tests/chrome.ts";
import { CUTOUT_DIR, label } from "./lib/cutout-score.ts";
import { blank, blit, decodePng, encodePng, resizeNearest, type Image } from "./lib/png-io.ts";

const ROOT = path.join(import.meta.dirname, "..");
const RIG_DIR = path.join(ROOT, "tests", "fixtures", "rig");
const EXPECT_FILE = path.join(RIG_DIR, "expect.json");
const SCORES_FILE = path.join(RIG_DIR, "scores.json");
const MP_DIR = path.join(ROOT, "node_modules", "@mediapipe", "tasks-vision");
const MODEL_FILE = path.join(ROOT, ".asset-src", "mediapipe", "pose_landmarker_lite.task");
const SHEET_FILE = path.join(ROOT, "screenshots", "rig-sheet.png");
const PREVIEW_FILE = path.join(ROOT, "screenshots", "rig-preview.html");
const HAND_JOINTS_FILE = path.join(RIG_DIR, "hand-joints.json");
const HAND_SCORES_FILE = path.join(RIG_DIR, "hand-scores.json");
const HAND_SHEET_FILE = path.join(ROOT, "screenshots", "rig-hand-sheet.png");
const HAND_PREVIEW_FILE = path.join(ROOT, "screenshots", "rig-hand-preview.html");
const args = process.argv.slice(2);
const argAfter = (flag: string) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};
const handMode = args.includes("--hand");
const writePath = argAfter("--write") ?? (handMode ? HAND_SCORES_FILE : SCORES_FILE);
const sheetPath = argAfter("--sheet") ?? (handMode ? HAND_SHEET_FILE : SHEET_FILE);
const previewPath = handMode ? HAND_PREVIEW_FILE : PREVIEW_FILE;
const wantJson = args.includes("--json");
const wantCpu = args.includes("--cpu");

async function modelFile() {
  if (!existsSync(MODEL_FILE)) {
    const res = await fetch(POSE_MODEL_URL);
    if (!res.ok) throw new Error(`model download: HTTP ${res.status}`);
    mkdirSync(path.dirname(MODEL_FILE), { recursive: true });
    writeFileSync(MODEL_FILE, new Uint8Array(await res.arrayBuffer()));
  }
  const bytes = readFileSync(MODEL_FILE);
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (bytes.length !== POSE_MODEL_BYTES || sha !== POSE_MODEL_SHA256)
    throw new Error(`${MODEL_FILE}: ${bytes.length} bytes, sha256 ${sha}; delete it to download again`);
  return bytes;
}

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".mjs": "text/javascript",
  ".js": "text/javascript",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".task": "application/octet-stream",
};
const PAGE = "<!doctype html><title>rig score</title><body></body>";
function fixtureFile(name: string, ext: string) {
  const inRig = path.join(RIG_DIR, name + ext);
  return existsSync(inRig) ? inRig : path.join(CUTOUT_DIR, name + ext);
}
function serve(model: Buffer) {
  const routes: [RegExp, (m: RegExpMatchArray) => string | Buffer][] = [
    [/^\/$/, () => PAGE],
    [/^\/mp\/vision_bundle\.mjs$/, () => readFileSync(path.join(MP_DIR, "vision_bundle.mjs"))],
    [/^\/mp\/wasm\/(vision_wasm_internal\.(?:js|wasm))$/, (m) => readFileSync(path.join(MP_DIR, "wasm", m[1] ?? ""))],
    [/^\/model\.task$/, () => model],
    [/^\/pic\/([a-z0-9-]+)\.png$/, (m) => readFileSync(fixtureFile(m[1] ?? "", ".png"))],
    [/^\/mask\/([a-z0-9-]+)\.mask\.png$/, (m) => readFileSync(fixtureFile(m[1] ?? "", ".mask.png"))],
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
      // as: a TCP port gives an AddressInfo, never a pipe name
      const { port } = server.address() as AddressInfo;
      resolve({ server, origin: `http://127.0.0.1:${port}` });
    }),
  );
}

type MpModule = typeof import("@mediapipe/tasks-vision");
type Files = Awaited<ReturnType<MpModule["FilesetResolver"]["forVisionTasks"]>>;
type PageState = {
  mp: MpModule;
  files: Files;
  pose: import("@mediapipe/tasks-vision").PoseLandmarker;
  delegate: "GPU" | "CPU";
};
type InputOut = { poses: RigPose[]; poseMs: number; delegate: "GPU" | "CPU" };
type PictureOut = { raw: InputOut; cut: InputOut };
type InputScore = {
  sheet: boolean;
  reason: string | null;
  pose_ms: number;
  rig_ms: number;
  ms: number;
  delegate: "GPU" | "CPU";
};
type PictureScore = {
  name: string;
  expect: "rig" | "single";
  decision: "sheet" | "single";
  input: "raw" | "cut" | null;
  reason: string | null;
  ms: number;
  raw: InputScore;
  cut: InputScore;
};
type Kept = { still: Img; frames: Img[]; input: "raw" | "cut" };
const toImage = (img: Img): Image => ({ width: img.width, height: img.height, data: Buffer.from(img.data) });

// as: our own files written by the fixture builders
const expect = JSON.parse(readFileSync(EXPECT_FILE, "utf8")) as Record<string, "rig" | "single">;
const cutoutManifest = JSON.parse(readFileSync(path.join(CUTOUT_DIR, "manifest.json"), "utf8")) as { name: string }[];
const cutoutNames = cutoutManifest.map((e) => e.name);
const names = [
  ...cutoutNames,
  ...Object.keys(expect)
    .filter((n) => !cutoutNames.includes(n))
    .sort(),
];
for (const name of names) if (!(name in expect)) throw new Error(`${name} is missing from expect.json`);

function loadPicture(name: string): { img: Img; truth: Uint8Array } {
  const pic = decodePng(readFileSync(fixtureFile(name, ".png")));
  const mask = decodePng(readFileSync(fixtureFile(name, ".mask.png")));
  if (mask.width !== pic.width || mask.height !== pic.height) throw new Error(`${name}: mask size`);
  const truth = new Uint8Array(pic.width * pic.height);
  for (let p = 0; p < truth.length; p++) truth[p] = (mask.data[p * 4] ?? 0) >= 128 ? 1 : 0;
  return { img: { width: pic.width, height: pic.height, data: new Uint8ClampedArray(pic.data) }, truth };
}
function cutArt(img: Img, truth: Uint8Array) {
  const data = new Uint8ClampedArray(img.data);
  for (let p = 0; p < truth.length; p++) data[p * 4 + 3] = truth[p] ? 255 : 0;
  return spritifyArt({ width: img.width, height: img.height, data }, { removeBg: false });
}

async function runModel() {
  const model = await modelFile();
  const { server, origin } = await serve(model);
  const browser = await launchChrome();
  const scores: PictureScore[] = [];
  const kept = new Map<string, Kept>();
  let loadMs = 0,
    initDelegate: "GPU" | "CPU" = "GPU",
    renderer = "";
  try {
    const page = await browser.newPage();
    if (args.includes("--verbose")) page.on("console", (m) => console.error("[page]", m.text()));
    await page.goto(origin + "/");
    const init = await page.evaluate(async (wantCpu) => {
      const t0 = performance.now();
      const bundle = "/mp/vision_bundle.mjs";
      const mp: typeof import("@mediapipe/tasks-vision") = await import(bundle);
      const files = await mp.FilesetResolver.forVisionTasks("/mp/wasm");
      const open = (delegate: "GPU" | "CPU") =>
        mp.PoseLandmarker.createFromOptions(files, {
          baseOptions: { modelAssetPath: "/model.task", delegate },
          runningMode: "IMAGE",
          numPoses: 2,
        });
      let delegate: "GPU" | "CPU" = wantCpu ? "CPU" : "GPU";
      let pose: import("@mediapipe/tasks-vision").PoseLandmarker;
      try {
        pose = await open(delegate);
      } catch (error) {
        if (delegate === "CPU") throw error;
        delegate = "CPU";
        pose = await open(delegate);
      }
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl2");
      let renderer = "";
      if (gl) {
        // as: the renderer extension is present in Chrome
        const ext = gl.getExtension("WEBGL_debug_renderer_info") as { UNMASKED_RENDERER_WEBGL: number } | null;
        renderer = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
      }
      // as: the page's own global, read by the picture evaluate calls
      (globalThis as unknown as { poseScore: PageState }).poseScore = { mp, files, pose, delegate };
      return { loadMs: performance.now() - t0, delegate, renderer };
    }, wantCpu);
    loadMs = init.loadMs;
    initDelegate = init.delegate;
    renderer = init.renderer;

    for (const name of names) {
      const { img, truth } = loadPicture(name);
      const art = cutArt(img, truth);
      let out: PictureOut;
      try {
        out = await page.evaluate(async (name): Promise<PictureOut> => {
          type St = PageState;
          const img = new Image();
          img.src = `/pic/${name}.png`;
          await img.decode();
          const w = img.naturalWidth,
            h = img.naturalHeight;
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          // as: a canvas always has a 2d context
          const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
          ctx.drawImage(img, 0, 0);
          const rawData = ctx.getImageData(0, 0, w, h);
          const maskImg = new Image();
          maskImg.src = `/mask/${name}.mask.png`;
          await maskImg.decode();
          // as: the same canvas always has the same 2d context
          const mctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
          mctx.drawImage(maskImg, 0, 0);
          const maskData = mctx.getImageData(0, 0, w, h);
          const rawImage = new ImageData(new Uint8ClampedArray(rawData.data), w, h);
          const cutImage = new ImageData(new Uint8ClampedArray(rawData.data), w, h);
          for (let p = 0; p < w * h; p++) {
            if ((maskData.data[p * 4] ?? 0) >= 128) continue;
            cutImage.data[p * 4] = 128;
            cutImage.data[p * 4 + 1] = 128;
            cutImage.data[p * 4 + 2] = 128;
            cutImage.data[p * 4 + 3] = 255;
          }
          const run = async (input: ImageData) => {
            const t0 = performance.now();
            let state: St = (globalThis as unknown as { poseScore: St }).poseScore;
            let result: ReturnType<St["pose"]["detect"]>;
            try {
              result = state.pose.detect(input);
            } catch (error) {
              if (state.delegate === "CPU") throw error;
              state.pose.close();
              const pose = await state.mp.PoseLandmarker.createFromOptions(state.files, {
                baseOptions: { modelAssetPath: "/model.task", delegate: "CPU" },
                runningMode: "IMAGE",
                numPoses: 2,
              });
              state = { ...state, pose, delegate: "CPU" };
              // as: the page's own global set by the init evaluate
              (globalThis as unknown as { poseScore: St }).poseScore = state;
              result = state.pose.detect(input);
            }
            const poseMs = performance.now() - t0;
            try {
              const poses = result.landmarks.map((person) =>
                person.map((p) => ({ x: p.x * w, y: p.y * h, z: p.z * w, visibility: p.visibility ?? 0 })),
              );
              return { poses, poseMs, delegate: state.delegate };
            } finally {
              result.close();
            }
          };
          return { raw: await run(rawImage), cut: await run(cutImage) };
        }, name);
      } catch (error) {
        const reason = `pose_error: ${String(error)}`;
        const fail: InputScore = { sheet: false, reason, pose_ms: 0, rig_ms: 0, ms: 0, delegate: initDelegate };
        scores.push({
          name,
          expect: expect[name] ?? "single",
          decision: "single",
          input: null,
          reason,
          ms: 0,
          raw: fail,
          cut: fail,
        });
        continue;
      }
      const runInput = (poses: RigPose[], poseMs: number, delegate: "GPU" | "CPU") => {
        if (!art) {
          return {
            score: {
              sheet: false,
              reason: "no_art",
              pose_ms: Math.round(poseMs),
              rig_ms: 0,
              ms: Math.round(poseMs),
              delegate,
            } satisfies InputScore,
            result: null,
          };
        }
        const t0 = performance.now();
        const result = rig(art, poses);
        const rigMs = performance.now() - t0;
        const sheet = "frames" in result;
        const score: InputScore = {
          sheet,
          reason: "frames" in result ? null : result.reason,
          pose_ms: Math.round(poseMs),
          rig_ms: Math.round(rigMs),
          ms: Math.round(poseMs + rigMs),
          delegate,
        };
        return { score, result };
      };
      const rawRun = runInput(out.raw.poses, out.raw.poseMs, out.raw.delegate);
      const cutRun = runInput(out.cut.poses, out.cut.poseMs, out.cut.delegate);
      const sheet = rawRun.score.sheet || cutRun.score.sheet;
      const chosen = cutRun.score.sheet ? cutRun : rawRun.score.sheet ? rawRun : null;
      const input: "raw" | "cut" | null = chosen === cutRun ? "cut" : chosen === rawRun ? "raw" : null;
      const reason = sheet
        ? null
        : rawRun.score.reason === cutRun.score.reason
          ? rawRun.score.reason
          : `raw=${rawRun.score.reason}; cut=${cutRun.score.reason}`;
      scores.push({
        name,
        expect: expect[name] ?? "single",
        decision: sheet ? "sheet" : "single",
        input,
        reason,
        ms: Math.round((rawRun.score.ms + cutRun.score.ms) / 2),
        raw: rawRun.score,
        cut: cutRun.score,
      });
      if (chosen && chosen.result && "frames" in chosen.result)
        kept.set(name, { still: chosen.result.still, frames: chosen.result.frames, input: input ?? "raw" });
    }
  } finally {
    await browser.close();
    server.close();
  }

  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const rigRows = scores.filter((r) => r.expect === "rig");
  const singleRows = scores.filter((r) => r.expect === "single");
  const summary = {
    rig_total: rigRows.length,
    rig_sheet: rigRows.filter((r) => r.decision === "sheet").length,
    rig_sheet_raw: rigRows.filter((r) => r.raw.sheet).length,
    rig_sheet_cut: rigRows.filter((r) => r.cut.sheet).length,
    single_total: singleRows.length,
    single_sheet: singleRows.filter((r) => r.decision === "sheet").length,
    mean_ms: Math.round(mean(scores.map((r) => r.ms))),
    mean_ms_rig: Math.round(mean(rigRows.map((r) => r.ms))),
    max_ms: Math.round(Math.max(0, ...scores.map((r) => r.ms))),
  };
  const delegates = [...new Set(scores.flatMap((r) => [r.raw.delegate, r.cut.delegate]))];
  const report = {
    model: { url: POSE_MODEL_URL, bytes: POSE_MODEL_BYTES, sha256: POSE_MODEL_SHA256 },
    runtime: "@mediapipe/tasks-vision " + MEDIAPIPE_VERSION,
    delegate: initDelegate,
    delegates,
    renderer,
    load_ms: Math.round(loadMs),
    summary,
    per_picture: scores,
  };
  if (wantJson) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`model ${initDelegate}, loaded in ${Math.round(loadMs)} ms, renderer: ${renderer}`);
    console.log(
      "#  name                           expect  decision input reason                          ms   raw    cut",
    );
    scores.forEach((r, i) =>
      console.log(
        `${String(i + 1).padEnd(3)}${r.name.padEnd(31)}${r.expect.padEnd(8)}${r.decision.padEnd(9)}` +
          `${(r.input ?? "-").padEnd(6)}${(r.reason ?? "-").padEnd(31)}${String(r.ms).padEnd(5)}` +
          `${r.raw.sheet ? "sheet" : "single"} ${r.cut.sheet ? "sheet" : "single"}`,
      ),
    );
    console.log("");
    console.log(
      `rig pictures: ${summary.rig_sheet}/${summary.rig_total} got a sheet (raw ${summary.rig_sheet_raw}, cut ${summary.rig_sheet_cut})`,
    );
    console.log(`single pictures: ${summary.single_sheet}/${summary.single_total} got a sheet`);
    console.log(`mean ms per picture: ${summary.mean_ms} (rig pictures ${summary.mean_ms_rig}, max ${summary.max_ms})`);
    console.log(`delegates: ${delegates.join(", ")}`);
  }
  mkdirSync(path.dirname(path.resolve(writePath)), { recursive: true });
  writeFileSync(path.resolve(writePath), JSON.stringify(report, null, 2) + "\n");
  if (!wantJson) console.log("wrote", writePath);

  writeSheet(
    scores.flatMap((r) => {
      const k = kept.get(r.name);
      return k ? [k] : [];
    }),
    sheetPath,
  );
  const blocks: string[] = [];
  for (const r of rigRows) {
    const meta =
      `<b>${esc(r.name)}</b><br>${r.decision}${r.input ? " (" + r.input + ")" : ""} · ${r.ms} ms<br>` +
      `raw: ${r.raw.sheet ? "sheet" : esc(r.raw.reason ?? "-")} (${r.raw.pose_ms}+${r.raw.rig_ms} ms)<br>` +
      `cut: ${r.cut.sheet ? "sheet" : esc(r.cut.reason ?? "-")} (${r.cut.pose_ms}+${r.cut.rig_ms} ms)`;
    blocks.push(previewBlock(r.name, meta, kept.get(r.name)));
  }
  writePreview("Pose rig pilot — the 15 rig pictures (still, then walk + strike loop)", blocks, previewPath);
}

function paste(dst: Image, src: Image, dx: number, dy: number) {
  for (let y = 0; y < src.height; y++)
    for (let x = 0; x < src.width; x++) {
      const ox = dx + x,
        oy = dy + y;
      if (ox < 0 || oy < 0 || ox >= dst.width || oy >= dst.height) continue;
      const si = (y * src.width + x) * 4,
        di = (oy * dst.width + ox) * 4,
        a = (src.data[si + 3] ?? 0) / 255;
      for (let c = 0; c < 3; c++)
        dst.data[di + c] = Math.round((src.data[si + c] ?? 0) * a + (dst.data[di + c] ?? 0) * (1 - a));
      dst.data[di + 3] = 255;
    }
}
function writeSheet(rows: { still: Img; frames: Img[] }[], out: string) {
  if (!rows.length) return;
  const sizes = rows.map((k) => ({ cw: k.frames[0]?.width ?? 0, ch: k.frames[0]?.height ?? 0 }));
  const maxCw = Math.max(...sizes.map((x) => x.cw)),
    maxCh = Math.max(...sizes.map((x) => x.ch)),
    SCALE = 4,
    GAP = 4,
    LABEL_W = 64,
    CELL_W = maxCw * SCALE,
    ROW_H = maxCh * SCALE,
    sheet = blank(LABEL_W + 8 * (CELL_W + GAP), rows.length * (ROW_H + GAP));
  sheet.data.fill(24);
  for (let p = 3; p < sheet.data.length; p += 4) sheet.data[p] = 255;
  rows.forEach((k, i) => {
    const { cw } = sizes[i] ?? { cw: 0 };
    const y = i * (ROW_H + GAP);
    label(sheet, String(i + 1), 4, y + 8, 3);
    paste(sheet, resizeNearest(toImage(k.still), SCALE), LABEL_W + ((cw - k.still.width) / 2) * SCALE, y);
    k.frames.forEach((frame, j) => {
      paste(sheet, resizeNearest(toImage(frame), SCALE), LABEL_W + (j + 1) * (CELL_W + GAP), y);
    });
  });
  mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  writeFileSync(path.resolve(out), encodePng(sheet));
  console.log("sheet", out);
}
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const dataUrl = (img: Image) => "data:image/png;base64," + encodePng(img).toString("base64");
function previewBlock(name: string, meta: string, k?: { still: Img; frames: Img[] }) {
  if (k) {
    const cw = k.frames[0]?.width ?? 0,
      ch = k.frames[0]?.height ?? 0,
      sheet = blank(cw * FRAMES, ch);
    k.frames.forEach((frame, j) => blit(sheet, toImage(frame), j * cw, 0));
    return (
      `<div class="row"><div class="meta">${meta}</div>` +
      `<img class="still" src="${dataUrl(toImage(k.still))}" width="${k.still.width * 4}" height="${k.still.height * 4}">` +
      `<div class="anim" data-cw="${cw * 4}" style="width:${cw * 4}px;height:${ch * 4}px;background-image:url(${dataUrl(sheet)});background-size:${cw * FRAMES * 4}px ${ch * 4}px"></div></div>`
    );
  }
  const raw = readFileSync(fixtureFile(name, ".png")).toString("base64");
  return (
    `<div class="row"><div class="meta">${meta}</div>` +
    `<img src="data:image/png;base64,${raw}" width="192" height="256"></div>`
  );
}
function writePreview(title: string, blocks: string[], out: string) {
  const html = `<!doctype html>
<meta charset="utf-8">
<title>Pose rig preview</title>
<style>
  body { background:#111; color:#eee; font:13px/1.45 system-ui,sans-serif; margin:16px; }
  h1 { font-size:18px; }
  .row { display:flex; gap:18px; align-items:center; padding:12px 0; border-bottom:1px solid #333; }
  .meta { width:340px; }
  img, .anim { image-rendering:pixelated; }
  .still { background:#222; }
  .anim { background-repeat:no-repeat; background-color:#222; }
</style>
<h1>${esc(title)}</h1>
${blocks.join("\n")}
<script>
  const els = [...document.querySelectorAll('.anim')];
  const seq = [0,1,2,3,0,1,2,3,4,5,6,5,4];
  let i = 0;
  setInterval(() => {
    i = (i + 1) % seq.length;
    for (const el of els) {
      const cw = Number(el.dataset.cw);
      el.style.backgroundPosition = (-seq[i] * cw) + 'px 0';
    }
  }, 120);
</script>
`;
  mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  writeFileSync(path.resolve(out), html);
  console.log("preview", out);
}

type HandJoints = Record<string, Record<string, [number, number, number]>>;
const HAND_JOINT: Record<string, number> = {
  nose: 0,
  l_shoulder: 11,
  r_shoulder: 12,
  l_elbow: 13,
  r_elbow: 14,
  l_wrist: 15,
  r_wrist: 16,
  l_hip: 23,
  r_hip: 24,
  l_knee: 25,
  r_knee: 26,
  l_ankle: 27,
  r_ankle: 28,
};
type HandRow = {
  name: string;
  decision: "sheet" | "single";
  reason: string | null;
  relaxed: boolean;
  default_reason: string | null;
  rig_ms: number;
};
async function runHand() {
  // as: our own fixture file written by the lead
  const all = JSON.parse(readFileSync(HAND_JOINTS_FILE, "utf8")) as HandJoints;
  const rows: HandRow[] = [];
  const kept = new Map<string, { still: Img; frames: Img[] }>();
  for (const [name, joints] of Object.entries(all)) {
    const { img, truth } = loadPicture(name);
    const art = cutArt(img, truth);
    if (!art) throw new Error(`${name}: no art`);
    const pose: RigJoint[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }));
    for (const [joint, xyz] of Object.entries(joints)) {
      const idx = HAND_JOINT[joint];
      if (idx === undefined) throw new Error(`${name}: unknown joint ${joint}`);
      pose[idx] = { x: xyz[0], y: xyz[1], z: xyz[2], visibility: 1 };
    }
    const t0 = performance.now();
    let result = rig(art, [pose]);
    const defaultReason = "frames" in result ? null : result.reason;
    let relaxed = false;
    if (!("frames" in result) && result.reason === "short_legs") {
      relaxed = true;
      result = rig(art, [pose], { minLegs: 0.1 });
    }
    const rigMs = Math.round(performance.now() - t0);
    if ("frames" in result) {
      rows.push({ name, decision: "sheet", reason: null, relaxed, default_reason: defaultReason, rig_ms: rigMs });
      kept.set(name, { still: result.still, frames: result.frames });
    } else {
      rows.push({
        name,
        decision: "single",
        reason: result.reason,
        relaxed,
        default_reason: defaultReason,
        rig_ms: rigMs,
      });
    }
  }
  const summary = {
    total: rows.length,
    sheet: rows.filter((r) => r.decision === "sheet").length,
    relaxed: rows.filter((r) => r.relaxed).length,
  };
  const report = { source: "hand-joints.json", summary, per_picture: rows };
  if (wantJson) console.log(JSON.stringify(report, null, 2));
  else {
    console.log("#  name                           decision reason                          relaxed ms");
    rows.forEach((r, i) =>
      console.log(
        `${String(i + 1).padEnd(3)}${r.name.padEnd(31)}${r.decision.padEnd(9)}` +
          `${(r.reason ?? "-").padEnd(31)}${r.relaxed ? "relaxed" : "default"} ${r.rig_ms}`,
      ),
    );
    console.log("");
    console.log(`hand pictures: ${summary.sheet}/${summary.total} got a sheet (${summary.relaxed} relaxed)`);
  }
  mkdirSync(path.dirname(path.resolve(writePath)), { recursive: true });
  writeFileSync(path.resolve(writePath), JSON.stringify(report, null, 2) + "\n");
  if (!wantJson) console.log("wrote", writePath);
  writeSheet(
    rows.flatMap((r) => {
      const k = kept.get(r.name);
      return k ? [k] : [];
    }),
    sheetPath,
  );
  const blocks: string[] = [];
  for (const r of rows) {
    const meta =
      `<b>${esc(r.name)}</b><br>${r.decision} · ${r.rig_ms} ms · ${r.relaxed ? "relaxed (minLegs 0.1)" : "default"}<br>` +
      `reason: ${esc(r.reason ?? "-")}`;
    blocks.push(previewBlock(r.name, meta, kept.get(r.name)));
  }
  writePreview("Pose rig hand joints — 6 hand-jointed pictures (still, then walk + strike loop)", blocks, previewPath);
}

if (handMode) await runHand();
else await runModel();
