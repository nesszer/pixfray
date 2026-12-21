// Tap-to-select for src/sprite-maker.ts: MediaPipe's Interactive Segmenter (MagicTouch) finds the object under the
// viewer's tap and answers with its subject confidence per pixel. It runs in this worker so the model's first run
// (over a second while WebGL compiles its shaders) never blocks the fighter page. The page creates the worker only
// at the first tap, so a viewer who never taps downloads none of it.
import { InteractiveSegmenter } from "@mediapipe/tasks-vision";
import type { Img } from "./spritify.ts";
import { MEDIAPIPE_DIR, MEDIAPIPE_FILES, MODEL_BYTES, MODEL_SHA256, MODEL_URL } from "./tap-files.ts";
import { sharedLoader } from "./shared-load.ts";

/** x, y: the tap, 0-1 across the picture. */
export type TapJob = { id: number; img: Img; x: number; y: number };
/** prob: the subject confidence (0-1) per pixel at the picture's size; null with error when the tool failed.
 * loadMs: the download and setup on this call (0 once loaded), segmentMs: the model run. */
export type TapDone = {
  id: number;
  prob: Float32Array | null;
  error?: string;
  delegate?: "GPU" | "CPU";
  loadMs: number;
  segmentMs: number;
};

// as: this file runs as a dedicated worker, whose postMessage takes no target origin (tsconfig.web.json has DOM types)
const scope = self as unknown as Worker;
const at = (name: string) => new URL(MEDIAPIPE_DIR + "/" + name, self.location.href).href;
const fileset = { wasmLoaderPath: at(MEDIAPIPE_FILES[0]), wasmBinaryPath: at(MEDIAPIPE_FILES[1]) };

// The model, checked by size and SHA-256 so a changed file at Google's URL is refused.
async function model() {
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error("model download: HTTP " + res.status);
  const bytes = new Uint8Array(await res.arrayBuffer()),
    hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  if (bytes.length !== MODEL_BYTES || hex !== MODEL_SHA256) throw new Error("model file changed");
  return bytes;
}
const open = async (bytes: Uint8Array<ArrayBuffer>, delegate: "GPU" | "CPU") => {
  // The runtime clears self.ModuleFactory after each start, and a second import of the loader is cached and doesn't
  // set it again, so the CPU retry after a failed GPU start sets it from the loader's default export.
  const scopeFactory = self as unknown as { ModuleFactory?: unknown }; // the loader's global, read by the runtime
  if (!scopeFactory.ModuleFactory) {
    const loader: { default: unknown } = await import(/* @vite-ignore */ fileset.wasmLoaderPath);
    scopeFactory.ModuleFactory = loader.default;
  }
  // The model goes in as a blob: URL of the checked bytes: 0.10.35 reads a URL into its file system, while its
  // modelAssetBuffer path starts a graph with an empty model file.
  const url = URL.createObjectURL(new Blob([bytes]));
  try {
    return await InteractiveSegmenter.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: url, delegate },
      outputCategoryMask: false,
      outputConfidenceMasks: true,
    });
  } finally {
    URL.revokeObjectURL(url);
  }
};

let bytes: Promise<Uint8Array<ArrayBuffer>> | null = null,
  segmenter: { seg: InteractiveSegmenter; delegate: "GPU" | "CPU" } | null = null;
// WebGL first; the CPU when the worker has no WebGL2 or the GPU graph fails.
async function openSegmenter(cpu: boolean) {
  bytes ??= model();
  const b = await bytes.catch((error: unknown) => {
    bytes = null; // a later tap tries the download again
    throw error;
  });
  segmenter?.seg.close();
  segmenter = null;
  if (!cpu)
    try {
      segmenter = { seg: await open(b, "GPU"), delegate: "GPU" };
      return segmenter;
    } catch {
      // falls through to the CPU
    }
  segmenter = { seg: await open(b, "CPU"), delegate: "CPU" };
  return segmenter;
}
// Taps that arrive while the first load is still running wait on the same promise instead of starting the runtime
// again; a failed load clears it so a later tap can retry.
const load = sharedLoader(openSegmenter, (s) => s.delegate);
function run(seg: InteractiveSegmenter, { img, x, y }: TapJob) {
  const result = seg.segment(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), {
    keypoint: { x, y },
  });
  try {
    const mask = result.confidenceMasks?.[0];
    if (!mask || mask.width !== img.width || mask.height !== img.height) throw new Error("no confidence mask");
    return new Float32Array(mask.getAsFloat32Array());
  } finally {
    result.close();
  }
}

scope.onmessage = async ({ data }: MessageEvent<TapJob>) => {
  const t0 = performance.now();
  let loadMs = 0;
  try {
    let s = segmenter ?? (await load());
    loadMs = performance.now() - t0;
    const t1 = performance.now();
    let prob: Float32Array;
    try {
      prob = run(s.seg, data);
    } catch (error) {
      if (s.delegate === "CPU") throw error;
      s = await load(true); // the GPU graph failed on this machine: the same tap on the CPU
      prob = run(s.seg, data);
    }
    const done: TapDone = {
      id: data.id,
      prob,
      delegate: s.delegate,
      loadMs,
      segmentMs: performance.now() - t1,
    };
    scope.postMessage(done, [prob.buffer]);
  } catch (error) {
    scope.postMessage({
      id: data.id,
      prob: null,
      error: String(error),
      loadMs: performance.now() - t0,
      segmentMs: 0,
    } satisfies TapDone);
  }
};
