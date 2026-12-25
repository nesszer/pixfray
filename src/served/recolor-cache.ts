// The recolored sprite cache: one canvas per recolor filter and sprite frame, dropped when its sprite leaves the stage.
import { frameKey, filtered } from "./pixels.ts";
import type { Frame } from "./pixels.ts";
import { recolorFilter } from "./cosmetics.ts";

// Recolored frames are cached per image and filter (pixels.ts filtered says why). An entry is kept while its sprite is
// drawn and dropped once it has not been drawn for RECOLOR_IDLE_MS, so a long stream holds only the fighters on stage
// (and the rainbow's hue steps they passed through). The sweep is throttled and runs from the draw loop and its idle check.
const RECOLOR_IDLE_MS = 30000,
  RECOLOR_SWEEP_MS = 5000;
type RecoloredFrame = { canvas: HTMLCanvasElement | OffscreenCanvas | null; drawn: number };
const recolored = new Map<CanvasImageSource, Map<string, RecoloredFrame>>();
let recoloredEntries = 0,
  lastRecolorSweep = -Infinity;
export function recoloredFrame(image: CanvasImageSource, frame: Frame, id: string, extra = "", now = Date.now()) {
  const filter = [recolorFilter(id), extra].filter(Boolean).join(" ");
  if (!filter) return null;
  const px = (n: number) => Math.max(1, Math.round(n));
  let byKey = recolored.get(image);
  if (!byKey) recolored.set(image, (byKey = new Map()));
  const key = `${filter}|${frameKey(frame)}`;
  let entry = byKey.get(key);
  if (!entry) {
    entry = { canvas: filtered(image, frame, filter, px(frame.w), px(frame.h)), drawn: now };
    byKey.set(key, entry);
    recoloredEntries++;
  }
  entry.drawn = now;
  return entry.canvas;
}
export function sweepRecolored(now = Date.now()) {
  // The computer's clock can step back: sweep then too, and count idle time from the new clock.
  if (now >= lastRecolorSweep && now - lastRecolorSweep < RECOLOR_SWEEP_MS) return;
  lastRecolorSweep = now;
  for (const [image, byKey] of recolored) {
    for (const [key, entry] of byKey) {
      entry.drawn = Math.min(entry.drawn, now);
      if (now - entry.drawn <= RECOLOR_IDLE_MS) continue;
      byKey.delete(key);
      recoloredEntries--;
    }
    if (!byKey.size) recolored.delete(image);
  }
}
// The number of cached recolored frames (tests).
export const recoloredCount = () => recoloredEntries;
