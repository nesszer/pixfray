// The files tap-to-select loads (src/tap-worker.ts), named once for the worker, the build (vite.config.ts copies the
// runtime's wasm next to the bundles) and the score script (scripts/sprite-score-tap.ts). Nothing here is requested
// until the viewer taps their picture.

// @mediapipe/tasks-vision, pinned exactly in package.json; vite.config.ts fails the build if the installed one differs.
export const MEDIAPIPE_VERSION = "0.10.35";
// Served from this origin under /assets/build/, so public/_headers caches it for a year and gives it the worker
// policy; the version in the folder name makes an upgrade a new URL.
export const MEDIAPIPE_DIR = "/assets/build/mediapipe-" + MEDIAPIPE_VERSION;
// The module-worker build of the runtime: its loader is an ES module, which a module worker can import.
export const MEDIAPIPE_FILES = ["vision_wasm_module_internal.js", "vision_wasm_module_internal.wasm"] as const;
// MagicTouch, the 6.2 MB float32 interactive segmentation model from Google's model bucket (Apache-2.0, see
// docs/ASSET_LICENSES.md), fetched from there at the first tap (storage.googleapis.com sends CORS headers).
export const MODEL_URL =
    "https://storage.googleapis.com/mediapipe-models/interactive_segmenter/magic_touch/float32/1/magic_touch.tflite",
  MODEL_BYTES = 6227884,
  MODEL_SHA256 = "e24338a717c1b7ad8d159666677ef400babb7f33b8ad60c4d96db4ecf694cd25";
