// Pose for src/sprite-maker.ts's "Add walk and strike moves": MediaPipe's Pose Landmarker finds one or two people's
// joints in the viewer's picture. It runs in this worker so the model's first run never blocks the fighter page, and
// the page creates the worker only when the viewer ticks the box, so a viewer who never ticks downloads none of it.
import { PoseLandmarker } from "@mediapipe/tasks-vision";
import type { Img } from "./spritify.ts";
import { MEDIAPIPE_DIR, MEDIAPIPE_FILES } from "./tap-files.ts";
import { POSE_MODEL_BYTES, POSE_MODEL_SHA256, POSE_MODEL_URL } from "./pose-files.ts";
import { sharedLoader } from "./shared-load.ts";

/** One pose landmark in the picture's pixels (x, y), with depth z and visibility from the model. */
export type PoseJoint = { x: number; y: number; z: number; visibility: number };
/** One detected person's landmarks, in MediaPipe's 33-point order (nose 0, shoulders 11/12, ... ankles 27/28). */
export type Pose = PoseJoint[];
export type PoseJob = { id: number; img: Img };
/** poses: one list of joints per person found (at most 2); null with error when the tool failed.
 * loadMs: the download and setup on this call (0 once loaded), poseMs: the model run. */
export type PoseDone = {
  id: number;
  poses: Pose[] | null;
  error?: string;
  delegate?: "GPU" | "CPU";
  loadMs: number;
  poseMs: number;
};

// as: this file runs as a dedicated worker, whose postMessage takes no target origin (tsconfig.web.json has DOM types)
const scope = self as unknown as Worker;
const at = (name: string) => new URL(MEDIAPIPE_DIR + "/" + name, self.location.href).href;
const fileset = { wasmLoaderPath: at(MEDIAPIPE_FILES[0]), wasmBinaryPath: at(MEDIAPIPE_FILES[1]) };

// The model, checked by size and SHA-256 so a changed file at Google's URL is refused.
async function model() {
  const res = await fetch(POSE_MODEL_URL);
  if (!res.ok) throw new Error("model download: HTTP " + res.status);
  const bytes = new Uint8Array(await res.arrayBuffer()),
    hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  if (bytes.length !== POSE_MODEL_BYTES || hex !== POSE_MODEL_SHA256) throw new Error("model file changed");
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
    return await PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: url, delegate },
      runningMode: "IMAGE",
      numPoses: 2,
    });
  } finally {
    URL.revokeObjectURL(url);
  }
};

let bytes: Promise<Uint8Array<ArrayBuffer>> | null = null,
  landmarker: { pose: PoseLandmarker; delegate: "GPU" | "CPU" } | null = null;
// WebGL first; the CPU when the worker has no WebGL2 or the GPU graph fails.
async function openLandmarker(cpu: boolean) {
  bytes ??= model();
  const b = await bytes.catch((error: unknown) => {
    bytes = null; // a later use tries the download again
    throw error;
  });
  landmarker?.pose.close();
  landmarker = null;
  if (!cpu)
    try {
      landmarker = { pose: await open(b, "GPU"), delegate: "GPU" };
      return landmarker;
    } catch {
      // falls through to the CPU
    }
  landmarker = { pose: await open(b, "CPU"), delegate: "CPU" };
  return landmarker;
}
// Calls that arrive while the first load is still running wait on the same promise instead of starting the runtime
// again; a failed load clears it so a later call can retry.
const load = sharedLoader(openLandmarker, (s) => s.delegate);
function run(pose: PoseLandmarker, { img }: PoseJob): Pose[] {
  const result = pose.detect(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height));
  try {
    return result.landmarks.map((person) =>
      person.map((p) => ({
        x: p.x * img.width,
        y: p.y * img.height,
        z: p.z * img.width,
        visibility: p.visibility,
      })),
    );
  } finally {
    result.close();
  }
}

scope.onmessage = async ({ data }: MessageEvent<PoseJob>) => {
  const t0 = performance.now();
  let loadMs = 0;
  try {
    let s = landmarker ?? (await load());
    loadMs = performance.now() - t0;
    const t1 = performance.now();
    let poses: Pose[];
    try {
      poses = run(s.pose, data);
    } catch (error) {
      if (s.delegate === "CPU") throw error;
      s = await load(true); // the GPU graph failed on this machine: the same picture on the CPU
      poses = run(s.pose, data);
    }
    const done: PoseDone = {
      id: data.id,
      poses,
      delegate: s.delegate,
      loadMs,
      poseMs: performance.now() - t1,
    };
    scope.postMessage(done);
  } catch (error) {
    scope.postMessage({
      id: data.id,
      poses: null,
      error: String(error),
      loadMs: performance.now() - t0,
      poseMs: 0,
    } satisfies PoseDone);
  }
};
