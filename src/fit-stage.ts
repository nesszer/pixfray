// Scales an overlay iframe to fill its stage. The overlay lays fighters out in the pixels it gets, so narrow stages render
// it at least 640px wide and scale it down, which keeps the nameplates readable.
export function fitStage(stage: HTMLElement, frame: HTMLIFrameElement) {
  const w = stage.clientWidth,
    hgt = stage.clientHeight,
    v = Math.max(w, 640);
  Object.assign(frame.style, {
    width: v + "px",
    height: Math.round((v * hgt) / w) + "px",
    transform: "scale(" + w / v + ")",
    transformOrigin: "0 0",
  });
}
