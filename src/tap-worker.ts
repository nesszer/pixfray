// Tap-to-select for src/sprite-maker.ts: MediaPipe's Interactive Segmenter (MagicTouch) finds the object under the
// viewer's tap and answers with its subject confidence per pixel. It runs in this worker so the model's first run
// (over a second while WebGL compiles its shaders) never blocks the fighter page. The page creates the worker only
// at the first tap, so a viewer who never taps downloads none of it.
import { InteractiveSegmenter } from "@mediapipe/tasks-vision";
import type { Img } from "./spritify.ts";
import { MEDIAPIPE_DIR, MEDIAPIPE_FILES, MODEL_BYTES, MODEL_SHA256, MODEL_URL } from "./tap-files.ts";
import { sharedLoader } from "./shared-load.ts";
import { checkedModel, openTask, type Delegate } from "./worker-model.ts";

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

const modelBytes = checkedModel(MODEL_URL, MODEL_BYTES, MODEL_SHA256);
let segmenter: { task: InteractiveSegmenter; delegate: Delegate } | null = null;
// WebGL first; the CPU when the worker has no WebGL2 or the GPU graph fails.
async function openSegmenter(cpu: boolean) {
  const b = await modelBytes();
  segmenter?.task.close();
  segmenter = null;
  segmenter = await openTask(fileset, b, cpu, (fs, baseOptions) =>
    InteractiveSegmenter.createFromOptions(fs, {
      baseOptions,
      outputCategoryMask: false,
      outputConfidenceMasks: true,
    }),
  );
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
      prob = run(s.task, data);
    } catch (error) {
      if (s.delegate === "CPU") throw error;
      s = await load(true); // the GPU graph failed on this machine: the same tap on the CPU
      prob = run(s.task, data);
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
