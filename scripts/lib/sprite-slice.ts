// Finds the frames on a sprite sheet that has no uniform grid, so the character build can name them by position.
// A sheet splits into row bands at fully transparent rows, and each band into frames at fully transparent columns.
// Gaps narrower than `minGap` don't split, and pieces thinner than `minSize` (a detached sword, a dust puff) join the
// nearest band or frame when it is at most `maxMerge` pixels away. Unity-packed sheets list their sprites in the
// texture's .meta file instead; `unityRects` reads those. Every function is pure, so the build stays deterministic.
import { blank, type Image, type Rect } from "./png-io.ts";

export type SliceOptions = { minGap?: number; minSize?: number; maxMerge?: number };
type Span = { start: number; end: number }; // [start, end) along one axis

// Runs of true in filled, joined across gaps shorter than minGap.
function spans(filled: boolean[], minGap: number): Span[] {
  const out: Span[] = [];
  filled.forEach((on, i) => {
    if (!on) return;
    const last = out[out.length - 1];
    if (last && i - last.end < minGap) last.end = i + 1;
    else out.push({ start: i, end: i + 1 });
  });
  return out;
}

// Joins each span thinner than minSize to its nearer neighbour (the left one on a tie) when the gap is at most maxMerge.
function mergeSmall(list: Span[], minSize: number, maxMerge: number): Span[] {
  const out = list.map((s) => ({ ...s }));
  for (let i = 0; i < out.length;) {
    const s = out[i]!; // !: i < out.length
    const prev = out[i - 1],
      next = out[i + 1];
    const left = prev ? s.start - prev.end : Infinity,
      right = next ? next.start - s.end : Infinity;
    if (s.end - s.start >= minSize || Math.min(left, right) > maxMerge) {
      i++;
      continue;
    }
    if (left <= right && prev) {
      prev.end = s.end;
      out.splice(i, 1);
      i = Math.max(0, i - 1); // the grown span may now be big enough, or may still need a neighbour
    } else if (next) {
      next.start = s.start;
      out.splice(i, 1);
    }
  }
  return out;
}

const alphaAt = (img: Image, x: number, y: number): number => img.data[(y * img.width + x) * 4 + 3] ?? 0;

// The frames of a sheet, band by band from the top, each band's frames from the left. Each rect is trimmed to its
// opaque pixels. Defaults: minGap 1 (any empty column splits), minSize 4, maxMerge 8.
export function sliceSheet(img: Image, { minGap = 1, minSize = 4, maxMerge = 8 }: SliceOptions = {}): Rect[][] {
  const rowFilled = Array.from({ length: img.height }, (_, y) => {
    for (let x = 0; x < img.width; x++) if (alphaAt(img, x, y)) return true;
    return false;
  });
  const bands = mergeSmall(spans(rowFilled, minGap), minSize, maxMerge);
  return bands.map((band) => {
    const colFilled = Array.from({ length: img.width }, (_, x) => {
      for (let y = band.start; y < band.end; y++) if (alphaAt(img, x, y)) return true;
      return false;
    });
    return mergeSmall(spans(colFilled, minGap), minSize, maxMerge).map((col) => {
      let [y0, y1] = [band.end, band.start];
      for (let y = band.start; y < band.end; y++)
        for (let x = col.start; x < col.end; x++)
          if (alphaAt(img, x, y)) [y0, y1] = [Math.min(y0, y), Math.max(y1, y + 1)];
      return { x: col.start, y: y0, w: col.end - col.start, h: y1 - y0 };
    });
  });
}

// A copy of img with every pixel equal to its top-left pixel made fully transparent (sheets with a flat background).
export function keyTopLeft(img: Image): Image {
  const out = blank(img.width, img.height);
  img.data.copy(out.data);
  const key = img.data.readUInt32BE(0);
  for (let i = 0; i < out.data.length; i += 4) if (out.data.readUInt32BE(i) === key) out.data.writeUInt32BE(0, i);
  return out;
}

// The sprite rects of a Unity texture .meta file (spriteSheet.sprites), by sprite name. Unity measures y from the
// bottom of the texture, so each rect is flipped against the texture height.
export function unityRects(meta: string, textureHeight: number): Map<string, Rect> {
  const rects = new Map<string, Rect>();
  const sprite =
    /- name: (.+)\r?\n\s+rect:\r?\n\s+serializedVersion: \d+\r?\n\s+x: ([\d.]+)\r?\n\s+y: ([\d.]+)\r?\n\s+width: ([\d.]+)\r?\n\s+height: ([\d.]+)/g;
  for (const [, name, x, y, w, h] of meta.matchAll(sprite)) {
    const [rx, ry, rw, rh] = [x, y, w, h].map((v) => Math.round(Number(v)));
    rects.set(name!.trim(), { x: rx!, y: textureHeight - ry! - rh!, w: rw!, h: rh! }); // !: the regex has five groups
  }
  return rects;
}
