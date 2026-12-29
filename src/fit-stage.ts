// Scales an overlay iframe to fill its stage. The overlay lays fighters out in the pixels it gets, so narrow stages render
// it at least 640px wide and scale it down, which keeps the nameplates readable. How many fighters fit follows that width
// (stageFit in src/served/crowd.ts), so a picture that must match OBS passes the width OBS uses.
export function fitStage(stage: HTMLElement, frame: HTMLIFrameElement, minWidth = 640) {
  const w = stage.clientWidth,
    hgt = stage.clientHeight,
    v = Math.max(w, minWidth);
  Object.assign(frame.style, {
    width: v + "px",
    height: Math.round((v * hgt) / w) + "px",
    transform: "scale(" + w / v + ")",
    transformOrigin: "0 0",
  });
}
