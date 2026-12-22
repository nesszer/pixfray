// Shared by the tap-to-select score script and the rig scorer: the MagicTouch model file (checked by size and
// SHA-256, cached in .asset-src/mediapipe/), the tap point farthest inside the truth mask, and the in-page
// Interactive Segmenter loader and confidence-mask call. Both scripts serve the runtime under /mp/ and the model
// at /model.tflite, and each picture at /pic/<name>.png.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { InteractiveSegmenter } from "@mediapipe/tasks-vision";
import type { Page } from "@playwright/test";
import { MODEL_BYTES, MODEL_SHA256, MODEL_URL } from "../../src/tap-files.ts";

const ROOT = path.join(import.meta.dirname, "..", "..");
// The model is the one the fighter page loads (src/tap-files.ts). tasks-vision 1.x needs the 30.5 MB int8 .task
// bundle instead, which on this set scored about the same but took 9-18 s a tap on the CPU, and its WebGL path fails
// on Chrome's Metal backend, so the package stays on 0.10.35.
const MODEL_FILE = path.join(ROOT, ".asset-src", "mediapipe", "magic_touch.tflite");

// ---------- the model file ----------
export async function modelFile() {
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

// The truth pixel farthest from the background (a 3-4 chamfer distance; outside the picture counts as background),
// so a tap lands inside even a thin subject.
export function tapPoint(truth: Uint8Array, w: number, h: number) {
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

export type TapMask = {
  width: number;
  height: number;
  confidence: Float32Array;
  segmentMs: number;
  readMs: number;
  againMs: number;
};

// Loads MediaPipe's Interactive Segmenter in the page and keeps it on the page's global for segmentMask.
export async function loadSegmenter(page: Page, delegate: "CPU" | "GPU" = "GPU"): Promise<number> {
  return page.evaluate(async (delegate) => {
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
}

// Returns the model's subject confidence for /pic/<name>.png tapped at pixel x, y. The first segment call runs the
// whole model (segmentMs), reading the mask is readMs, and a second tap at the opposite point is againMs.
export async function segmentMask(
  page: Page,
  name: string,
  tap: { x: number; y: number },
  w: number,
  h: number,
): Promise<TapMask> {
  const out = await page.evaluate(
    async ({ name, x, y }) => {
      // set by loadSegmenter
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
      return {
        width: mask.width,
        height: mask.height,
        data,
        segmentMs: t1 - t0,
        readMs: t2 - t1,
        againMs: performance.now() - t2,
      };
    },
    { name, x: (tap.x + 0.5) / w, y: (tap.y + 0.5) / h },
  );
  if (out.width !== w || out.height !== h) throw new Error(`${name}: mask ${out.width}x${out.height}`);
  return {
    width: out.width,
    height: out.height,
    confidence: Float32Array.from(out.data),
    segmentMs: out.segmentMs,
    readMs: out.readMs,
    againMs: out.againMs,
  };
}
