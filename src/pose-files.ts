// The pose model (src/pose-worker.ts, scripts/rig-score.ts): MediaPipe's Pose Landmarker lite, fetched from Google's
// model bucket at the viewer's first use of "Add walk and strike moves" (storage.googleapis.com sends CORS headers).
// The runtime's wasm is the same pinned tasks-vision copy tap-to-select uses (src/tap-files.ts).
export const POSE_MODEL_URL =
    "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
  POSE_MODEL_BYTES = 5777746,
  POSE_MODEL_SHA256 = "59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a";
