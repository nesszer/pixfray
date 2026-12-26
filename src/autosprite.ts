// Finds the subject of a picture with no AI and no input from the viewer, for src/spritify.ts. On a copy at most
// SEG_MAX a side: the border's colors that sit on the top or both sides are the background, a geodesic distance
// through color change plus the color distance to that background gives a first guess, a bust's body is widened
// below the head, and a graph cut with color models (GrabCut style) refines it. A scene with no clear subject keeps
// the whole picture. Every `!` in this file reads a typed array or list at an index its loop or bounds check keeps
// in range.
import type { Img } from "./spritify.ts";
import { GridCut } from "./gridcut.ts";

const SEG_MAX = 160;
// dropEdgeLeak: Lab distance to the edge colors, the share of max(w, h) that counts, the shortest edge run, the most
// of the subject it may take, the share of a split-off patch that must border the background
const LEAK_TAU = 0.06,
  LEAK_MIN = 0.05,
  LEAK_RUN = 3,
  LEAK_MAX = 0.35,
  LEAK_RIM = 0.3;

// ---------- color: Oklab, so distances match what the eye sees ----------
const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const LIN = Float64Array.from({ length: 256 }, (_, c) => lin(c)); // every value a color byte can have
export function toRgb(L: number, a: number, b: number): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3,
    m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3,
    s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const c = (v: number) => Math.round(Math.min(255, Math.max(0, gam(v))));
  return [
    c(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    c(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    c(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}
// Each pixel's Oklab color, 3 floats a pixel; pixels with less alpha than alphaMin are left at 0.
export function labOf(img: Img, alphaMin = 0) {
  const n = img.width * img.height,
    out = new Float32Array(n * 3),
    d = img.data;
  for (let p = 0; p < n; p++) {
    if (d[p * 4 + 3]! < alphaMin) continue;
    // !: a byte is an index LIN has
    const R = LIN[d[p * 4]!]!,
      G = LIN[d[p * 4 + 1]!]!, // !: as above
      B = LIN[d[p * 4 + 2]!]!;
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B),
      m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B),
      s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    out[p * 3] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    out[p * 3 + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    out[p * 3 + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  }
  return out;
}
// Squared distance between the color at pts[i..i+2] and the center at centers[c..c+2]. One kind of array each and no
// root, because this runs millions of times a picture.
const toCenter = (pts: Float32Array, i: number, centers: Float64Array, c: number) => {
  // !: callers pass the start of a whole color in both arrays
  const x = pts[i]! - centers[c]!, // first channel
    y = pts[i + 1]! - centers[c + 1]!, // second channel
    z = pts[i + 2]! - centers[c + 2]!;
  return x * x + y * y + z * z;
};
// Squared distance between the colors of pixels p and q.
const change = (lab: Float32Array, p: number, q: number) => {
  // !: callers pass pixels of the picture
  const x = lab[p * 3]! - lab[q * 3]!, // first channel
    y = lab[p * 3 + 1]! - lab[q * 3 + 1]!, // second channel
    z = lab[p * 3 + 2]! - lab[q * 3 + 2]!;
  return x * x + y * y + z * z;
};
// Which of the centers (3 numbers each) is nearest the color at pts[i * 3..].
export function nearest(pts: Float32Array, i: number, centers: Float64Array) {
  let bk = 0,
    bd = Infinity;
  for (let c = 0; c < centers.length / 3; c++) {
    const v = toCenter(pts, i * 3, centers, c * 3);
    if (v < bd) {
      bd = v;
      bk = c;
    }
  }
  return bk;
}
// Pixel p's neighbor to the left (d = 0), right, above or below (3) in a w-wide picture of n pixels, or -1.
const beside = (p: number, d: number, w: number, n: number) => {
  if (d === 0) return p % w ? p - 1 : -1;
  if (d === 1) return p % w < w - 1 ? p + 1 : -1;
  const r = d === 2 ? p - w : p + w;
  return r >= 0 && r < n ? r : -1;
};

// k-means on weighted Lab points with deterministic k-means++ seeding (the same picture always gives the same result).
export function kmeans(pts: Float32Array, wts: Float32Array, k: number, iters = 12) {
  const n = wts.length,
    label = new Int32Array(n).fill(-1);
  if (!n) return { centers: new Float64Array(0), label };
  let first = 0;
  for (let i = 1; i < n; i++) if (wts[i]! > wts[first]!) first = i;
  let centers = Float64Array.from(pts.subarray(first * 3, first * 3 + 3));
  const near = new Float32Array(n).fill(Infinity);
  while (centers.length < k * 3) {
    const best = farthest(pts, wts, centers, near);
    if (best < 0) break;
    centers = Float64Array.of(...centers, ...pts.subarray(best * 3, best * 3 + 3));
  }
  const K = centers.length / 3,
    half = new Float64Array(K);
  for (let it = 0; it < iters; it++) {
    const sum = new Float64Array(K * 4);
    let moved = false;
    // a point nearer its center than half the way to any other center (0.249: a bit under a quarter, squared) stays
    for (let c = 0; c < K; c++) {
      const own = Float32Array.from(centers.subarray(c * 3, c * 3 + 3));
      half[c] = Infinity;
      for (let o = 0; o < K; o++) if (o !== c) half[c] = Math.min(half[c]!, 0.249 * toCenter(own, 0, centers, o * 3));
    }
    for (let i = 0; i < n; i++) {
      const was = label[i]!,
        bk = was >= 0 && toCenter(pts, i * 3, centers, was * 3) < half[was]! ? was : nearest(pts, i, centers),
        w = wts[i]!;
      if (bk !== was) moved = true;
      label[i] = bk;
      sum[bk * 4]! += pts[i * 3]! * w; // !: bk < K
      sum[bk * 4 + 1]! += pts[i * 3 + 1]! * w;
      sum[bk * 4 + 2]! += pts[i * 3 + 2]! * w; // !: as above
      sum[bk * 4 + 3]! += w;
    }
    if (!moved) break; // the same groups have the same centers, so every later pass would change nothing
    for (let c = 0; c < K; c++)
      if (sum[c * 4 + 3]! > 0) for (let j = 0; j < 3; j++) centers[c * 3 + j] = sum[c * 4 + j]! / sum[c * 4 + 3]!;
  }
  return { centers, label };
}
// kmeans: takes the newest center into each point's squared distance to its nearest one, and gives the point that is
// farthest by distance times weight, or -1 when every point sits on a center.
function farthest(pts: Float32Array, wts: Float32Array, centers: Float64Array, near: Float32Array) {
  let best = -1,
    bv = 0;
  for (let i = 0; i < wts.length; i++) {
    const d = toCenter(pts, i * 3, centers, centers.length - 3);
    if (d < near[i]!) near[i] = d; // !: near and wts have a value a point
    const v = near[i]! * wts[i]!;
    if (v > bv) {
      bv = v;
      best = i;
    }
  }
  return bv < 1e-7 ? -1 : best;
}

// Area-average resize (used to shrink only).
function resize(img: Img, width: number, height: number): Img {
  const out = new Uint8ClampedArray(width * height * 4),
    sx = img.width / width,
    sy = img.height / height,
    d = img.data;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let r = 0,
        g = 0,
        b = 0,
        a = 0,
        n = 0;
      const ya = Math.floor(y * sy),
        yb = Math.max(ya + 1, Math.floor((y + 1) * sy)),
        xa = Math.floor(x * sx),
        xb = Math.max(xa + 1, Math.floor((x + 1) * sx));
      for (let yy = ya; yy < yb && yy < img.height; yy++)
        for (let xx = xa; xx < xb && xx < img.width; xx++) {
          const i = (yy * img.width + xx) * 4;
          r += d[i]!;
          g += d[i + 1]!; // !: i is a pixel of img
          b += d[i + 2]!;
          a += d[i + 3]!; // !: as above
          n++;
        }
      out.set([r / n, g / n, b / n, a / n], (y * width + x) * 4);
    }
  return { width, height, data: out };
}

// The value sorting v would put at index k (quickselect; reorders v).
function kth(v: Float32Array, k: number) {
  for (let lo = 0, hi = v.length - 1; lo < hi;) {
    const mid = v[(lo + hi) >> 1]!;
    let i = lo,
      j = hi;
    while (i <= j) {
      while (v[i]! < mid) i++;
      while (v[j]! > mid) j--; // !: mid is in v, so both stop inside it
      if (i > j) break;
      const x = v[i]!;
      v[i++] = v[j]!; // !: lo <= i <= j <= hi
      v[j--] = x;
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else break;
  }
  return v[k]!;
}

// Otsu's threshold for values in 0-1.
function otsu(v: Float32Array) {
  const bins = 64,
    hist = new Float64Array(bins);
  for (const x of v) hist[Math.min(bins - 1, Math.floor(x * bins))]!++;
  const total = v.length;
  let sum = 0;
  for (let i = 0; i < bins; i++) sum += i * hist[i]!;
  let wb = 0,
    sb = 0,
    best = 0,
    bt = 0.5;
  for (let i = 0; i < bins; i++) {
    wb += hist[i]!;
    if (!wb || wb === total) continue;
    sb += i * hist[i]!;
    const between = wb * (total - wb) * (sb / wb - (sum - sb) / (total - wb)) ** 2;
    if (between > best) {
      best = between;
      bt = (i + 1) / bins;
    }
  }
  return bt;
}

// A mixture of round Gaussians in Lab fitted to the pixels whose fg is value: 5 numbers each, the center, 1 / (2 *
// variance) and the peak.
function colorModel(lab: Float32Array, fg: Uint8Array, value: number, k = 5) {
  const all = new Float32Array(lab.length);
  let n = 0;
  for (let p = 0; p < fg.length; p++)
    if (fg[p] === value) {
      all[n * 3] = lab[p * 3]!; // !: lab has 3 floats a pixel
      all[n * 3 + 1] = lab[p * 3 + 1]!;
      all[n++ * 3 + 2] = lab[p * 3 + 2]!; // !: as above
    }
  const pts = all.subarray(0, n * 3),
    { centers, label } = kmeans(pts, new Float32Array(n).fill(1), k, 6),
    K = centers.length / 3,
    cnt = new Float64Array(K),
    v = new Float64Array(K);
  label.forEach((c, i) => {
    cnt[c]!++;
    v[c]! += toCenter(pts, i * 3, centers, c * 3);
  });
  return Float64Array.from(
    [...cnt].flatMap((m, c) => {
      const s2 = Math.max(4e-4, v[c]! / m / 3); // !: c < K, the length of both
      return m ? [...centers.subarray(c * 3, c * 3 + 3), 1 / (2 * s2), m / n / (2 * Math.PI * s2) ** 1.5] : [];
    }),
  );
}
// e ** -x for x from 0 to 75, right to about 13 digits: a table in steps of 1/32 and a short series between them.
const EXP = Float64Array.from({ length: 75 * 32 + 1 }, (_, i) => Math.exp(-i / 32));
const expNeg = (x: number) => {
  const i = Math.floor(x * 32 + 0.5),
    r = i / 32 - x;
  return EXP[i]! * (1 + r * (1 + r * (1 / 2 + r * (1 / 6 + r * (1 / 24 + r / 120))))); // !: x <= 75
};
// How likely a colorModel makes the color at lab[p * 3..].
function likelihood(model: Float64Array, lab: Float32Array, p: number) {
  let like = 1e-12;
  for (let c = 0; c < model.length; c += 5) {
    const x = toCenter(lab, p * 3, model, c) * model[c + 3]!; // !: 5 numbers each
    if (x < 75) like += model[c + 4]! * expNeg(x); // past that it is too little to change like
  }
  return like;
}

// The 4-connected pieces of mask === value: an id per pixel (-1 elsewhere), and each piece's size, box and whether it
// touches the image's edge.
function components(mask: Uint8Array, w: number, h: number, value: number) {
  const id = new Int32Array(w * h).fill(-1),
    sizes: number[] = [],
    boxes: [number, number, number, number][] = [],
    edge: boolean[] = [],
    q = new Int32Array(w * h);
  for (let p0 = 0; p0 < w * h; p0++) {
    if (mask[p0] !== value || id[p0]! >= 0) continue;
    const c = sizes.length;
    let hd = 0,
      tl = 0,
      x0 = w,
      y0 = h,
      x1 = 0,
      y1 = 0,
      touches = false;
    q[tl++] = p0;
    id[p0] = c;
    while (hd < tl) {
      const p = q[hd++]!,
        x = p % w,
        y = (p / w) | 0;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
      if (!x || !y || x === w - 1 || y === h - 1) touches = true;
      for (let d = 0; d < 4; d++) {
        const r = beside(p, d, w, w * h);
        if (r < 0 || mask[r] !== value || id[r]! >= 0) continue;
        id[r] = c;
        q[tl++] = r;
      }
    }
    sizes.push(tl);
    boxes.push([x0, y0, x1, y1]);
    edge.push(touches);
  }
  return { id, sizes, boxes, edge };
}

// Keeps the biggest piece and the pieces inside its box (an emote sheet gives one emote, not four).
function keepMain(fg: Uint8Array, w: number, h: number) {
  const fc = components(fg, w, h, 1);
  if (!fc.sizes.length) return;
  const big = fc.sizes.indexOf(Math.max(...fc.sizes)),
    [bx0, by0, bx1, by1] = fc.boxes[big]!;
  const keep = fc.sizes.map((s, c) => {
    const [x0, y0, x1, y1] = fc.boxes[c]!;
    return c === big || (s >= 0.02 * fc.sizes[big]! && x1 > bx0 && x0 < bx1 && y1 > by0 && y0 < by1);
  });
  for (let p = 0; p < w * h; p++) fg[p] = fc.id[p]! >= 0 && keep[fc.id[p]!] ? 1 : 0;
}

// Morphological opening (erode, then dilate) with a square of radius r: cuts thin streaks off the subject.
function open(m: Uint8Array, w: number, h: number, r: number) {
  const pass = (src: Uint8Array, keep: 0 | 1) => {
    const out = new Uint8Array(src.length);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let v = keep;
        for (let dy = -r; dy <= r && v === keep; dy++)
          for (let dx = -r; dx <= r; dx++) {
            const xx = x + dx,
              yy = y + dy;
            if (xx >= 0 && yy >= 0 && xx < w && yy < h && src[yy * w + xx] !== keep) {
              v = keep ? 0 : 1;
              break;
            }
          }
        out[y * w + x] = v;
      }
    return out;
  };
  return pass(pass(m, 1), 0);
}

// A w x h 0/1 mask scaled bilinearly to W x H, then cut at one half.
function upsample(m: Uint8Array, w: number, h: number, W: number, H: number) {
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const fy = Math.min(h - 1, Math.max(0, ((y + 0.5) * h) / H - 0.5)),
      y0 = Math.floor(fy),
      y1 = Math.min(h - 1, y0 + 1),
      ty = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = Math.min(w - 1, Math.max(0, ((x + 0.5) * w) / W - 0.5)),
        x0 = Math.floor(fx),
        x1 = Math.min(w - 1, x0 + 1),
        tx = fx - x0;
      const v =
        (m[y0 * w + x0]! * (1 - tx) + m[y0 * w + x1]! * tx) * (1 - ty) +
        (m[y1 * w + x0]! * (1 - tx) + m[y1 * w + x1]! * tx) * ty;
      out[y * W + x] = v >= 0.5 ? 1 : 0;
    }
  }
  return out;
}

// A binary heap of pixel ids ordered by key[p]. A key may go down while its pixel waits here: that entry stays where
// it is and the pixel is pushed again, so pixels can come out slightly out of order, and the stored results depend on
// that order.
function heapOf(key: Float32Array) {
  const heap: number[] = [];
  return {
    get size() {
      return heap.length;
    },
    push(p: number) {
      let i = heap.length;
      heap.push(p);
      while (i > 0) {
        const j = (i - 1) >> 1,
          up = heap[j]!; // !: j < i, inside the heap
        if (key[up]! <= key[p]!) break;
        heap[i] = up;
        i = j;
      }
      heap[i] = p;
    },
    pop() {
      const top = heap[0]!, // !: the caller checks size first
        last = heap.pop()!, // !: as above
        size = heap.length;
      if (!size) return top;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1,
          r = l + 1;
        let m = i,
          least = key[last]!; // !: last is a pixel
        // !: l, r and m are inside the heap, and it holds pixels
        if (l < size && key[heap[l]!]! < least) least = key[heap[(m = l)]!]!;
        if (r < size && key[heap[r]!]! < least) m = r;
        if (m === i) break;
        heap[i] = heap[m]!; // !: as above
        i = m;
      }
      heap[i] = last;
      return top;
    },
  };
}

/** The border pixels of a w x h image, top and bottom row then the side columns, and the side of each. */
export function rim(w: number, h: number) {
  const border: number[] = [],
    side: number[] = []; // 0 top, 1 bottom, 2 left, 3 right
  for (let x = 0; x < w; x++) {
    border.push(x, (h - 1) * w + x);
    side.push(0, 1);
  }
  for (let y = 1; y < h - 1; y++) {
    border.push(y * w, y * w + w - 1);
    side.push(2, 3);
  }
  return { border, side };
}

/** The subject at the image's own size (1 = subject, 0 = background). whole: no clear subject, so all of it. */
export function subjectMask(img: Img): { mask: Uint8Array; whole: boolean } {
  const k0 = Math.min(1, SEG_MAX / Math.max(img.width, img.height)),
    w = Math.max(8, Math.round(img.width * k0)),
    h = Math.max(8, Math.round(img.height * k0)),
    small = resize(img, w, h),
    n = w * h,
    lab = labOf(small);
  const { border, side } = rim(w, h);
  const filled = (v: 0 | 1) => ({ mask: new Uint8Array(img.width * img.height).fill(v), whole: v === 1 });

  // background colors: border clusters on the top edge that also reach a side, fill half the top or stay off the
  // bottom edge, or on both side edges without filling the bottom edge (a bust's body fills the bottom and its
  // corners, the sky or wall behind it fills the top)
  const bpts = new Float32Array(border.length * 3);
  border.forEach((p, i) => bpts.set(lab.subarray(p * 3, p * 3 + 3), i * 3));
  const { centers: bc, label: bl } = kmeans(bpts, new Float32Array(border.length).fill(1), 8);
  const K = bc.length / 3,
    share = new Float64Array(K),
    sideHits = [...Array(K)].map(() => new Float64Array(4)),
    sideLen = [w, w, h - 2, h - 2];
  bl.forEach((c, i) => {
    share[c]!++;
    sideHits[c]![side[i]!]!++;
  });
  const hits = (c: number, s: number) => sideHits[c]![s]! / sideLen[s]!;
  const bg = [...Array(K).keys()].filter(
    (c) =>
      (hits(c, 0) >= 0.05 && (hits(c, 2) >= 0.08 || hits(c, 3) >= 0.08 || hits(c, 0) >= 0.5 || hits(c, 1) < 0.05)) ||
      (hits(c, 2) >= 0.08 && hits(c, 3) >= 0.08 && hits(c, 1) < 0.5),
  );
  if (!bg.length) bg.push([...Array(K).keys()].sort((a, b) => share[b]! - share[a]!)[0]!);
  const bgSet = new Set(bg);

  // geodesic distance from the background's part of the border, through color change. The bottom edge and the low
  // sides are where a bust is cut off, so they seed only in a color that also fills the top edge (sky over water).
  const geo = new Float32Array(n).fill(Infinity),
    heap = heapOf(geo),
    seed = new Uint8Array(n);
  border.forEach((p, i) => {
    const c = bl[i]!,
      low = side[i] === 1 || p >= 0.6 * h * w;
    if (bgSet.has(c) && (!low || hits(c, 0) >= 0.2)) {
      seed[p] = 1;
      geo[p] = 0;
      heap.push(p);
    }
  });
  const done = new Uint8Array(n);
  while (heap.size) {
    const p = heap.pop();
    if (done[p]) continue;
    done[p] = 1;
    for (let d = 0; d < 4; d++) {
      const r = beside(p, d, w, n);
      if (r < 0 || done[r]) continue;
      const g = geo[p]! + Math.sqrt(change(lab, p, r)) + 0.002; // !: p and r are pixels
      if (g < geo[r]!) {
        geo[r] = g;
        heap.push(r);
      }
    }
  }
  // the color distance to the nearest background color
  const con = new Float32Array(n);
  const nearBg = (p: number) => {
    let v = Infinity;
    for (const c of bg) v = Math.min(v, toCenter(lab, p * 3, bc, c * 3));
    return Math.sqrt(v);
  };
  for (let p = 0; p < n; p++) con[p] = nearBg(p);
  const norm = (v: Float32Array) => {
    const hi = kth(v.slice(), Math.floor(v.length * 0.98)) || 1;
    return v.map((x) => Math.min(1, x / hi));
  };
  const gN = norm(geo),
    cN = norm(con),
    sal = new Float32Array(n);
  for (let p = 0; p < n; p++) sal[p] = 0.55 * gN[p]! + 0.45 * cN[p]!;
  const t = otsu(sal),
    sal0 = sal.slice();

  // nothing differs from the background in color: a blank picture has no subject at all, and a scene whose every
  // color is background (sky over a field) keeps the whole picture
  if (Math.max(...con) < 0.03) {
    const spread = Math.max(...Array.from({ length: n }, (_, p) => Math.sqrt(toCenter(lab, p * 3, bc, bg[0]! * 3))));
    return filled(spread < 0.03 ? 0 : 1);
  }
  const mean = sal0.reduce((s, v) => s + v / n, 0),
    tv = sal0.reduce((s, v) => s + (v - mean) ** 2, 0);
  if (tv < 1e-9) return filled(1);
  // a weak split of the saliency (Otsu's between-class share of its variance) means a scene with no subject, which
  // keeps the whole picture; known here, before the slow part
  let m1 = 0,
    c1 = 0;
  for (const v of sal0)
    if (v > t) {
      m1 += v;
      c1++;
    }
  const m0 = (mean * n - m1) / Math.max(1, n - c1);
  m1 /= Math.max(1, c1);
  if ((c1 * (n - c1) * (m1 - m0) ** 2) / n / tv < 0.68) return filled(1);

  // body prior: when the first guess reaches the bottom edge near its middle (a bust), the body widens below the
  // head and runs to the bottom even where it matches the background's color
  {
    const g0 = Uint8Array.from(sal, (v) => (v > t ? 1 : 0)),
      rowW = new Float32Array(h);
    keepMain(g0, w, h);
    let x0 = w,
      x1 = -1,
      y0 = h,
      bottom = 0,
      bx = 0;
    for (let p = 0; p < n; p++)
      if (g0[p]) {
        const x = p % w,
          y = (p / w) | 0;
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        rowW[y]!++;
        if (y === h - 1) {
          bottom++;
          bx += x;
        }
      }
    bx /= Math.max(1, bottom);
    const span = x1 - x0;
    if (bottom >= 0.04 * w && span > 0 && bx > x0 + 0.25 * span && bx < x1 - 0.25 * span) {
      // the head row: where the first guess is widest
      let headY = y0,
        best = 0;
      for (let y = y0; y < h * 0.85; y++)
        if (rowW[y]! > best) {
          best = rowW[y]!;
          headY = y;
        }
      const cx = (x0 + x1) / 2,
        half = span / 2;
      if (headY < 0.6 * h)
        for (let p = (headY + 1) * w; p < n; p++) {
          const x = p % w,
            y = (p / w) | 0,
            reach = half * (0.7 + (0.6 * (y - headY)) / Math.max(1, h - 1 - headY));
          if (Math.abs(x - cx) < reach) sal[p] = Math.max(sal[p]!, t + 0.25 * (1 - Math.abs(x - cx) / reach));
        }
    }
  }

  // graph cut, refitting the color models a few times
  let fg = Uint8Array.from(sal, (v) => (v > t ? 1 : 0));
  // the squared color change to the right and the lower neighbor, so each pair counts once; -1 past the edge
  const diff = new Float64Array(n * 2);
  let beta = 0,
    pairs = 0;
  const measure = (p: number) => {
    const right = p % w < w - 1 ? change(lab, p, p + 1) : -1,
      down = p + w < n ? change(lab, p, p + w) : -1;
    diff[p * 2] = right;
    diff[p * 2 + 1] = down;
    if (right >= 0) beta += right;
    if (down >= 0) beta += down;
    pairs += +(right >= 0) + +(down >= 0);
  };
  for (let p = 0; p < n; p++) measure(p);
  beta = 1 / (2 * Math.max(1e-6, beta / pairs));
  const gamma = 6,
    grid = new GridCut(w, h),
    pulls = new Float64Array(n);
  for (let i = 0; i < n * 2; i++)
    if (diff[i]! >= 0) grid.link(i >> 1, i & 1 ? 2 : 0, gamma * Math.exp(-beta * diff[i]!));
  for (let round = 0; round < 3; round++) {
    if (fg.every((v) => v) || !fg.some((v) => v)) break;
    const Ufg = colorModel(lab, fg, 1),
      Ubg = colorModel(lab, fg, 0);
    // toward the subject by how much likelier its colors are; saliency keeps the cut from flipping whole regions the
    // colors alone can't tell apart
    const pull = (p: number) => Math.log(likelihood(Ufg, lab, p) / likelihood(Ubg, lab, p)) + 5 * (sal[p]! - t); // !: p is a pixel
    for (let p = 0; p < n; p++) pulls[p] = seed[p] ? -1e9 : pull(p);
    if (!grid.solve(pulls, fg)) break; // the same subject again, so another round would change nothing
  }

  // cut thin streaks (cloud wisps, light rays) loose so keepMain drops them, then fill small holes
  fg = open(fg, w, h, Math.max(1, Math.round(Math.min(w, h) / 80)));
  keepMain(fg, w, h);

  const area = fg.reduce((s, v) => s + v, 0),
    holes = components(fg, w, h, 0);
  for (let p = 0; p < n; p++) {
    const c = holes.id[p]!;
    if (c >= 0 && !holes.edge[c] && holes.sizes[c]! < 0.06 * area) fg[p] = 1;
  }

  // nothing sensible found (a scene with no subject): keep the whole picture. Signs: tiny or near-total cover, a cut
  // running along the top edge, rows in the upper 60% cut edge to edge (a horizon)
  let cover = 0,
    top = 0,
    wide = 0;
  for (let p = 0; p < n; p++) {
    cover += fg[p]!;
    if (p < w) top += fg[p]!;
  }
  for (let y = 0; y < 0.6 * h; y++) if (fg[y * w] && fg[y * w + w - 1]) wide++;
  cover /= n;
  if (cover < 0.04 || cover > 0.65 || top > 0.25 * w || wide > 0.09 * h) return filled(1);
  dropEdgeLeak(fg, lab, w, h);
  return { mask: upsample(fg, w, h, img.width, img.height), whole: false };
}

// Background the cut kept stuck to the subject (a cloud touching the head). Foreground running along the top edge
// or a side's upper part is background, so grow from those runs through pixels close to their colors; the subject's
// own colors stop the growth. A bust is cut off at the bottom, so that edge never seeds. Patches of the same color
// that the subject splits off (cloud on both sides of a head) go too when they sit no lower and are thin enough that
// much of them borders the background. Skipped when it would take a big share of the subject (the subject itself
// runs off the edge, like ice around a swimming duck).
export function dropEdgeLeak(fg: Uint8Array, lab: Float32Array, w: number, h: number) {
  const n = w * h,
    side = [...Array(Math.ceil(0.6 * h)).keys()].map((y) => y * w),
    edge: number[] = [];
  for (const line of [[...Array(w).keys()], side, side.map((p) => p + w - 1)])
    for (let i = 0; i < line.length;) {
      let j = i;
      while (j < line.length && fg[line[j]!]) j++;
      if (j - i >= LEAK_RUN) edge.push(...line.slice(i, j));
      i = j + 1;
    }
  if (edge.length < LEAK_MIN * Math.max(w, h)) return;
  const near = (p: number) => edge.some((q) => Math.sqrt(change(lab, p, q)) < LEAK_TAU),
    leak = new Uint8Array(n),
    todo = [...edge];
  for (const p of edge) leak[p] = 1;
  let low = 0;
  while (todo.length) {
    const p = todo.pop()!; // the loop runs while todo has items
    low = Math.max(low, Math.floor(p / w));
    for (let d = 0; d < 4; d++) {
      const r = beside(p, d, w, n);
      if (r < 0 || !fg[r] || leak[r] || !near(r)) continue;
      leak[r] = 1;
      todo.push(r);
    }
  }
  const split = fg.map((v, p) => (v && !leak[p] && near(p) ? 1 : 0)),
    { id, sizes, boxes } = components(split, w, h, 1);
  const rim = sizes.map(() => 0);
  for (let p = 0; p < n; p++) if (id[p]! >= 0 && [0, 1, 2, 3].some((d) => fg[beside(p, d, w, n)] === 0)) rim[id[p]!]!++;
  for (let p = 0; p < n; p++) {
    const c = id[p]!;
    if (c >= 0 && sizes[c]! >= LEAK_MIN * Math.max(w, h) && boxes[c]![3] <= low && rim[c]! >= LEAK_RIM * sizes[c]!)
      leak[p] = 1;
  }
  const area = (m: Uint8Array) => m.reduce((s, v) => s + v, 0),
    kept = fg.map((v, p) => (leak[p] ? 0 : v));
  keepMain(kept, w, h);
  if (area(kept) >= (1 - LEAK_MAX) * area(fg)) fg.set(kept);
}
