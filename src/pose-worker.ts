// Pose for src/sprite-maker.ts's "Add a walk": MediaPipe's Pose Landmarker finds one or two people's
// joints in the viewer's picture. It runs in this worker so the model's first run never blocks the fighter page, and
// the page creates the worker only when the viewer ticks the box, so a viewer who never ticks downloads none of it.
import { PoseLandmarker } from "@mediapipe/tasks-vision";
import type { Img } from "./spritify.ts";
import { MEDIAPIPE_DIR, MEDIAPIPE_FILES } from "./tap-files.ts";
import { POSE_MODEL_BYTES, POSE_MODEL_SHA256, POSE_MODEL_URL } from "./pose-files.ts";
import { sharedLoader } from "./shared-load.ts";
import { checkedModel, openTask, type Delegate } from "./worker-model.ts";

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

const modelBytes = checkedModel(POSE_MODEL_URL, POSE_MODEL_BYTES, POSE_MODEL_SHA256);
let landmarker: { task: PoseLandmarker; delegate: Delegate } | null = null;
// WebGL first; the CPU when the worker has no WebGL2 or the GPU graph fails.
async function openLandmarker(cpu: boolean) {
  const b = await modelBytes();
  landmarker?.task.close();
  landmarker = null;
  landmarker = await openTask(fileset, b, cpu, (fs, baseOptions) =>
    PoseLandmarker.createFromOptions(fs, {
      baseOptions,
      runningMode: "IMAGE",
      numPoses: 2,
    }),
  );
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
      poses = run(s.task, data);
    } catch (error) {
      if (s.delegate === "CPU") throw error;
      s = await load(true); // the GPU graph failed on this machine: the same picture on the CPU
      poses = run(s.task, data);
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
