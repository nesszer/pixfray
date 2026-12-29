// The steady head: one head size per sheet and a head path that ignores raised weapons, so hats, crowns and pets
// stay put while a fighter walks, strikes or cheers. Pure measures are in frame-height units (cx from the frame's
// horizontal centre); the pixel-measuring half turns frames into those measures once per sheet image.
import { blank, frameKey, opaqueBox, perSource } from "./pixels.ts";
import type { Frame } from "./pixels.ts";

/** Where the head is in a frame, as fractions of it. */
export type Head = { top: number; left: number; right: number };
/** One frame's raw head measure, in frame-height units. */
export type RawFrameMeasure = { cx: number; top: number; w: number; bodyH: number };
/** Pixel facts about a lying (knockout) frame, in frame pixels. */
export type RawLyingInfo = {
  figLeft: number;
  figRight: number;
  leftTop: number;
  rightTop: number;
  leftRgb: readonly [number, number, number] | null;
  rightRgb: readonly [number, number, number] | null;
};
/** Everything the pure steady-head computation needs about a sheet. */
export type RawSheetInput = {
  frames: readonly { frame: Frame; raw: RawFrameMeasure | null }[];
  animations?: Readonly<
    Record<string, readonly { frame: Frame; raw: RawFrameMeasure | null; lying?: RawLyingInfo | null }[]>
  >;
  standingRgb?: readonly [number, number, number] | null;
};
export type SteadySheetResult = {
  home: RawFrameMeasure | null;
  frames: Head[];
  animations: Record<string, Head[]>;
};
/** The parts of a sprite steadyHead reads; the overlay's Sprite and the website's entries both fit. */
export type SteadySprite = {
  frames?: readonly Frame[] | undefined;
  animations?: Readonly<Record<string, readonly Frame[] | undefined>> | undefined;
  head?: Head | null | undefined;
  image?: CanvasImageSource | undefined;
  walk?: { image: CanvasImageSource; frames: readonly Frame[]; ready?: boolean | undefined } | undefined;
};

type RawEntry = { frame: Frame; raw: RawFrameMeasure | null; lying?: RawLyingInfo | null };
type Kept = { cx: number; top: number };
const CLAMPED = new Set(["idle", "walk", "attack", "cheer"]);
const FALLBACK_HEAD: Head = { top: 0, left: 0.25, right: 0.75 };

// A catalog entry may say where the head is ({top, left, right} as fractions of the cell) when the top of the figure
// isn't the head, like the turtle's shell.
export const validHead = (h: Head | null): boolean =>
  Boolean(
    h &&
    (["top", "left", "right"] satisfies (keyof Head)[]).every((k) => Number.isFinite(h[k]) && h[k] >= 0 && h[k] <= 1) &&
    h.right > h.left,
  );

// Where the head is in one frame, as fractions of the frame: the top opaque row, and the widest opaque
// row in the top fifth of the figure. Measured once per frame; images the page can't read get a guess.
const heads = perSource<Head>();
const headOf = (image: CanvasImageSource, frame: Frame) =>
  heads(image, frameKey(frame), () => {
    const body = opaqueBox(image, frame);
    const band =
      body &&
      opaqueBox(
        image,
        frame,
        body.top,
        Math.min(frame.h - 1, body.top + Math.max(2, Math.round((body.bottom - body.top) * 0.2))),
      );
    return band
      ? { top: body.top / frame.h, left: band.left / frame.w, right: (band.right + 1) / frame.w }
      : { top: 0, left: 0.25, right: 0.75 };
  });

/** The head of a frame: the catalog hint when it has one, else measured. */
export const headFor = (image: CanvasImageSource, frame: Frame, headHint: Head | null = null): Head => {
  const hint = headHint;
  return hint && validHead(hint) ? hint : headOf(image, frame);
};

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid]!; // mid < sorted.length: callers pass a non-empty list
  return sorted.length % 2 ? hi : (sorted[mid - 1]! + hi) / 2; // mid >= 1 when the length is even and non-empty
};

const homeOf = (input: RawSheetInput): RawFrameMeasure | null => {
  const from = (list: readonly RawEntry[] | undefined) => (list || []).flatMap((e) => (e.raw ? [e.raw] : []));
  let measures = [...from(input.animations?.idle), ...from(input.animations?.walk)];
  if (!measures.length) measures = from(input.frames);
  if (!measures.length) return null;
  const pick = (k: keyof RawFrameMeasure) => median(measures.map((m) => m[k]));
  return { cx: pick("cx"), top: pick("top"), w: pick("w"), bodyH: pick("bodyH") };
};

const believable = (raw: RawFrameMeasure | null, home: RawFrameMeasure): boolean =>
  raw !== null &&
  raw.w >= 0.7 * home.w &&
  raw.w <= 1.4 * home.w &&
  Math.abs(raw.cx - home.cx) <= 0.14 &&
  raw.top - home.top >= -0.06 &&
  raw.top - home.top <= 0.18;

// A lying (knockout) frame: clearly shorter than standing, or wider than it is tall and shorter than the standing
// figure (a lying toon body, like the ranger's second knockout frame). Needs the lying pixel facts.
const isLyingFrame = (e: RawEntry, home: RawFrameMeasure): boolean => {
  if (!e.raw || !e.lying) return false;
  if (e.raw.bodyH < 0.65 * home.bodyH) return true;
  return e.raw.bodyH < 0.85 * home.bodyH && (e.lying.figRight - e.lying.figLeft + 1) / e.frame.h > e.raw.bodyH;
};

const toHead = (kept: Kept, home: RawFrameMeasure, frame: Frame): Head => {
  const wFrac = Math.min(1, Math.max(1e-4, (home.w * frame.h) / frame.w));
  const cxFrac = 0.5 + (kept.cx * frame.h) / frame.w;
  const left = Math.max(0, Math.min(1 - wFrac, cxFrac - wFrac / 2));
  return { top: Math.max(0, Math.min(1, kept.top)), left, right: Math.min(1, left + wFrac) };
};

const koEndOf = (
  list: readonly RawEntry[],
  home: RawFrameMeasure,
  standingRgb: RawSheetInput["standingRgb"],
): "left" | "right" => {
  let info: RawLyingInfo | null = null;
  for (const e of list) if (isLyingFrame(e, home)) info = e.lying ?? null;
  if (!info) for (const e of list) if (e.lying) info = e.lying;
  if (!info || !standingRgb || !info.leftRgb || !info.rightRgb) return "left";
  const dist = (rgb: readonly [number, number, number]) =>
    (rgb[0] - standingRgb[0]) ** 2 + (rgb[1] - standingRgb[1]) ** 2 + (rgb[2] - standingRgb[2]) ** 2;
  return dist(info.leftRgb) <= dist(info.rightRgb) ? "left" : "right";
};

const settleList = (
  list: readonly RawEntry[],
  home: RawFrameMeasure,
  clamp: boolean,
  isKo: boolean,
  standingRgb: RawSheetInput["standingRgb"],
): Head[] => {
  const ok = list.map((e) => believable(e.raw, home));
  const end = isKo ? koEndOf(list, home, standingRgb) : "left";
  const nearest = (i: number): Kept => {
    let best = -1;
    for (let j = 0; j < list.length; j++) {
      if (!ok[j]) continue;
      if (best < 0 || Math.abs(j - i) < Math.abs(best - i)) best = j;
    }
    if (best < 0) return { cx: home.cx, top: home.top };
    const raw = list[best]!.raw!; // !: ok[best] means its raw is a believable measure
    return { cx: raw.cx, top: raw.top };
  };
  const kept: Kept[] = [];
  list.forEach((e, i) => {
    if (isKo && e.raw === null) {
      kept.push(i > 0 ? kept[i - 1]! : { cx: home.cx, top: home.top }); // !: i > 0 means a previous kept head exists
      return;
    }
    if (isKo && e.raw && isLyingFrame(e, home) && e.lying) {
      const info = e.lying;
      const headWpx = Math.max(1, Math.round(home.w * e.frame.h));
      const usedW = Math.min(info.figRight - info.figLeft + 1, headWpx);
      const cxPx = end === "left" ? info.figLeft + usedW / 2 : info.figRight + 1 - usedW / 2;
      kept.push({
        cx: (cxPx - e.frame.w / 2) / e.frame.h,
        top: (end === "left" ? info.leftTop : info.rightTop) / e.frame.h,
      });
      return;
    }
    if (ok[i] && e.raw) kept.push({ cx: e.raw.cx, top: e.raw.top });
    // A KO frame that slumped or knelt keeps its own head: snapping it back to a standing neighbour would lift the hat.
    else if (
      isKo &&
      e.raw &&
      e.raw.w >= 0.7 * home.w &&
      e.raw.w <= 1.4 * home.w &&
      e.raw.top >= home.top - 0.06 &&
      Math.abs(e.raw.cx - home.cx) <= 0.25
    )
      kept.push({ cx: e.raw.cx, top: e.raw.top });
    else kept.push(nearest(i));
  });
  if (clamp)
    for (let i = 1; i < kept.length; i++) {
      const prev = kept[i - 1];
      const cur = kept[i];
      if (!prev || !cur) continue;
      cur.cx = Math.max(prev.cx - 0.08, Math.min(prev.cx + 0.08, cur.cx));
      cur.top = Math.max(prev.top - 0.08, Math.min(prev.top + 0.08, cur.top));
    }
  // kept has one entry per list entry, so the fallback only guards the type checker
  return list.map((e, i) => toHead(kept[i] ?? { cx: 0, top: 0 }, home, e.frame));
};

/** The steady heads of a whole sheet from raw per-frame measures. A valid hint is used unchanged for every frame. */
export function computeSteadySheet(input: RawSheetInput, headHint?: Head | null): SteadySheetResult {
  const home = homeOf(input);
  const animationsIn = input.animations || {};
  if (headHint && validHead(headHint)) {
    const animations: Record<string, Head[]> = {};
    for (const [name, list] of Object.entries(animationsIn)) animations[name] = list.map(() => headHint);
    return { home, frames: input.frames.map(() => headHint), animations };
  }
  if (!home) {
    const animations: Record<string, Head[]> = {};
    for (const [name, list] of Object.entries(animationsIn)) animations[name] = list.map(() => FALLBACK_HEAD);
    return { home: null, frames: input.frames.map(() => FALLBACK_HEAD), animations };
  }
  const animations: Record<string, Head[]> = {};
  for (const [name, list] of Object.entries(animationsIn))
    animations[name] = settleList(list, home, CLAMPED.has(name), name === "ko", input.standingRgb || null);
  return {
    home,
    frames: settleList(input.frames, home, false, false, null),
    animations,
  };
}

/** The steady heads of a walk sheet, in the main sheet's home measure. */
export function computeSteadyWalk(
  walkFrames: readonly { frame: Frame; raw: RawFrameMeasure | null }[],
  home: RawFrameMeasure,
  headHint?: Head | null,
): Head[] {
  if (headHint && validHead(headHint)) return walkFrames.map(() => headHint);
  return settleList(walkFrames, home, true, false, null);
}

// ----- measuring a sheet's pixels, once per sheet image -----

type SheetHeads = { byFrame: Map<string, Head>; home: RawFrameMeasure | null };
const sheetCache = new WeakMap<object, SheetHeads>();
const walkCache = new WeakMap<object, SheetHeads>();
let scratch: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;

const imageSize = (image: CanvasImageSource): { w: number; h: number } => {
  const sized = image as { naturalWidth?: unknown; naturalHeight?: unknown; width?: unknown; height?: unknown }; // as: CanvasImageSource has no one size shape; HTMLImageElement and friends vary
  const w = Number(sized.naturalWidth ?? sized.width ?? 0);
  const h = Number(sized.naturalHeight ?? sized.height ?? 0);
  return { w: Number.isFinite(w) ? w : 0, h: Number.isFinite(h) ? h : 0 };
};

const pixelsOf = (image: CanvasImageSource, frame: Frame): Uint8ClampedArray | null => {
  try {
    if (!scratch || scratch.canvas.width < frame.w || scratch.canvas.height < frame.h)
      scratch = blank(
        Math.max(frame.w, scratch?.canvas.width || 0),
        Math.max(frame.h, scratch?.canvas.height || 0),
        true,
      );
    const g = scratch;
    if (!g) return null;
    g.clearRect(0, 0, frame.w, frame.h);
    g.drawImage(image, frame.x, frame.y, frame.w, frame.h, 0, 0, frame.w, frame.h);
    return g.getImageData(0, 0, frame.w, frame.h).data;
  } catch {
    return null;
  }
};

type FramePixels = {
  frame: Frame;
  data: Uint8ClampedArray | null;
  body: { left: number; right: number; top: number; bottom: number } | null;
  bandBottom: number;
};

const scanFrame = (image: CanvasImageSource, frame: Frame, memo: Map<string, FramePixels>): FramePixels => {
  const key = frameKey(frame);
  const hit = memo.get(key);
  if (hit) return hit;
  const data = pixelsOf(image, frame);
  let scanned: FramePixels = { frame, data, body: null, bandBottom: -1 };
  if (data) {
    let body: FramePixels["body"] = null;
    for (let y = 0; y < frame.h; y++) {
      let left = -1;
      let right = -1;
      for (let x = 0; x < frame.w; x++) {
        if ((data[(y * frame.w + x) * 4 + 3] ?? 0) > 40) {
          if (left < 0) left = x;
          right = x;
        }
      }
      if (left >= 0)
        body = body
          ? { left: Math.min(body.left, left), right: Math.max(body.right, right), top: body.top, bottom: y }
          : { left, right, top: y, bottom: y };
    }
    if (body) {
      const bandBottom = Math.min(frame.h - 1, body.top + Math.max(2, Math.round((body.bottom - body.top) * 0.2)));
      scanned = { frame, data, body, bandBottom };
    }
  }
  memo.set(key, scanned);
  return scanned;
};

const rawOf = (s: FramePixels): RawFrameMeasure | null => {
  if (!s.data || !s.body) return null;
  const { frame, data, body, bandBottom } = s;
  let bandLeft = frame.w;
  let bandRight = -1;
  for (let y = body.top; y <= bandBottom; y++)
    for (let x = 0; x < frame.w; x++)
      if ((data[(y * frame.w + x) * 4 + 3] ?? 0) > 40) {
        if (x < bandLeft) bandLeft = x;
        if (x > bandRight) bandRight = x;
      }
  if (bandRight < 0) return null;
  return {
    cx: ((bandLeft + bandRight + 1) / 2 - frame.w / 2) / frame.h,
    top: body.top / frame.h,
    w: (bandRight - bandLeft + 1) / frame.h,
    bodyH: (body.bottom - body.top + 1) / frame.h,
  };
};

const meanRgb = (
  s: FramePixels,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): readonly [number, number, number] | null => {
  if (!s.data) return null;
  let r = 0,
    g = 0,
    b = 0,
    n = 0;
  for (let y = Math.max(0, y0); y <= Math.min(s.frame.h - 1, y1); y++)
    for (let x = Math.max(0, x0); x <= Math.min(s.frame.w - 1, x1); x++) {
      const i = (y * s.frame.w + x) * 4;
      if ((s.data[i + 3] ?? 0) > 40) {
        r += s.data[i] ?? 0;
        g += s.data[i + 1] ?? 0;
        b += s.data[i + 2] ?? 0;
        n++;
      }
    }
  return n ? [r / n, g / n, b / n] : null;
};

const lyingOf = (s: FramePixels, home: RawFrameMeasure): RawLyingInfo | null => {
  if (!s.data || !s.body) return null;
  const { frame, data, body } = s;
  const usedW = Math.min(body.right - body.left + 1, Math.max(1, Math.round(home.w * frame.h)));
  const topIn = (x0: number, x1: number): number => {
    for (let y = 0; y < frame.h; y++)
      for (let x = x0; x <= x1; x++) if ((data[(y * frame.w + x) * 4 + 3] ?? 0) > 40) return y;
    return body.top;
  };
  return {
    figLeft: body.left,
    figRight: body.right,
    leftTop: topIn(body.left, body.left + usedW - 1),
    rightTop: topIn(body.right - usedW + 1, body.right),
    leftRgb: meanRgb(s, body.left, body.left + usedW - 1, 0, frame.h - 1),
    rightRgb: meanRgb(s, body.right - usedW + 1, body.right, 0, frame.h - 1),
  };
};

const standingRgbOf = (lists: readonly FramePixels[][]): readonly [number, number, number] | null => {
  for (const list of lists)
    for (const s of list) {
      if (!s.data || !s.body) continue;
      let left = s.frame.w;
      let right = -1;
      for (let y = s.body.top; y <= s.bandBottom; y++)
        for (let x = 0; x < s.frame.w; x++)
          if ((s.data[(y * s.frame.w + x) * 4 + 3] ?? 0) > 40) {
            if (x < left) left = x;
            if (x > right) right = x;
          }
      if (right < 0) continue;
      const rgb = meanRgb(s, left, right, s.body.top, s.bandBottom);
      if (rgb) return rgb;
    }
  return null;
};

const sheetLists = (sprite: SteadySprite) => {
  const animations: Record<string, readonly Frame[]> = {};
  for (const [name, list] of Object.entries(sprite.animations || {})) if (list?.length) animations[name] = list;
  return { frames: sprite.frames || [], animations };
};

const fitsImage = (image: CanvasImageSource, frames: readonly Frame[]): boolean => {
  const { w, h } = imageSize(image);
  if (!w || !h) return false;
  return frames.every((f) => f.x >= 0 && f.y >= 0 && f.x + f.w <= w && f.y + f.h <= h);
};

/** Index a sheet's steady heads by frame key, earlier animations winning for a shared frame. */
export function indexSteadyHeads(
  frames: readonly Frame[],
  animations: Readonly<Record<string, readonly Frame[]>>,
  result: SteadySheetResult,
): Map<string, Head> {
  const byFrame = new Map<string, Head>();
  const offer = (frame: Frame, head: Head) => {
    const key = frameKey(frame);
    if (!byFrame.has(key)) byFrame.set(key, head);
  };
  const priority = ["idle", "walk", "attack", "cheer"] as const;
  const prioritized = new Set<string>(priority);
  for (const name of priority) {
    const list = animations[name];
    if (!list) continue;
    (result.animations[name] || []).forEach((head, i) => offer(list[i]!, head)); // !: result lists mirror the sheet lists
  }
  for (const [name, list] of Object.entries(animations)) {
    if (prioritized.has(name)) continue;
    (result.animations[name] || []).forEach((head, i) => offer(list[i]!, head)); // !: result lists mirror the sheet lists
  }
  result.frames.forEach((head, i) => offer(frames[i]!, head)); // !: result.frames mirrors sprite.frames
  return byFrame;
}

const measureSheet = (sprite: SteadySprite, image: CanvasImageSource): SheetHeads | null => {
  const cached = sheetCache.get(image);
  if (cached) return cached;
  const { w, h } = imageSize(image);
  if (!w || !h) return null; // zero natural dimensions: skip caching, the caller falls back
  const { frames, animations } = sheetLists(sprite);
  const all = [...frames, ...Object.values(animations).flat()];
  if (!all.length || !fitsImage(image, all)) return null;
  const memo = new Map<string, FramePixels>();
  const scanned = (list: readonly Frame[]) => list.map((f) => scanFrame(image, f, memo));
  const frameScanned = scanned(frames);
  const animScanned: Record<string, FramePixels[]> = {};
  for (const [name, list] of Object.entries(animations)) animScanned[name] = scanned(list);
  const prelim = computeSteadySheet({
    frames: frameScanned.map((s) => ({ frame: s.frame, raw: rawOf(s) })),
    animations: Object.fromEntries(
      Object.entries(animScanned).map(([name, list]) => [name, list.map((s) => ({ frame: s.frame, raw: rawOf(s) }))]),
    ),
  });
  const home = prelim.home;
  let result = prelim;
  if (home && animScanned.ko) {
    const withLying = computeSteadySheet(
      {
        frames: frameScanned.map((s) => ({ frame: s.frame, raw: rawOf(s) })),
        animations: Object.fromEntries(
          Object.entries(animScanned).map(([name, list]) => [
            name,
            list.map((s) => ({ frame: s.frame, raw: rawOf(s), lying: name === "ko" ? lyingOf(s, home) : null })),
          ]),
        ),
        standingRgb: standingRgbOf([animScanned.idle || [], animScanned.walk || [], frameScanned]),
      },
      sprite.head && validHead(sprite.head) ? sprite.head : null,
    );
    result = withLying;
  }
  const byFrame = indexSteadyHeads(frames, animations, result);
  const sheet: SheetHeads = { byFrame, home: result.home };
  sheetCache.set(image, sheet);
  return sheet;
};

const measureWalk = (sprite: SteadySprite): SheetHeads | null => {
  const walk = sprite.walk;
  if (!walk) return null;
  const cached = walkCache.get(walk.image);
  if (cached) return cached;
  const main = sprite.image ? measureSheet(sprite, sprite.image) : null;
  const home = main?.home;
  if (!home || !fitsImage(walk.image, walk.frames)) return null;
  const memo = new Map<string, FramePixels>();
  const entries = walk.frames.map((frame) => ({ frame, raw: rawOf(scanFrame(walk.image, frame, memo)) }));
  const headsWalk = computeSteadyWalk(entries, home, sprite.head && validHead(sprite.head) ? sprite.head : null);
  const byFrame = new Map<string, Head>();
  walk.frames.forEach((frame, i) => byFrame.set(frameKey(frame), headsWalk[i]!)); // !: headsWalk mirrors walk.frames
  const sheet: SheetHeads = { byFrame, home };
  walkCache.set(walk.image, sheet);
  return sheet;
};

// Found heads by the frame object itself: the overlay asks for every dressed fighter on every frame it draws, and a
// string key per question showed in the bench. The image is kept beside it, as the website draws one frame from two.
const foundHeads = new WeakMap<Frame, { image: CanvasImageSource; head: Head }>();

/** The steady head of `frame` in `image` for `sprite`: the catalog hint unchanged, else the sheet's measured heads. */
export function steadyHead(sprite: SteadySprite | null | undefined, image: CanvasImageSource, frame: Frame): Head {
  const hint = sprite?.head;
  if (hint && validHead(hint)) return hint;
  if (!sprite) return headFor(image, frame, null);
  const found = foundHeads.get(frame);
  if (found && found.image === image) return found.head;
  const isWalk = Boolean(
    sprite.walk && sprite.walk.image === image && sprite.walk.frames.some((f) => frameKey(f) === frameKey(frame)),
  );
  const sheet = isWalk ? measureWalk(sprite) : measureSheet(sprite, image);
  const head = sheet?.byFrame.get(frameKey(frame));
  if (head) {
    foundHeads.set(frame, { image, head });
    return head;
  }
  return headFor(image, frame, null);
}
