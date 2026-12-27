// Minimal PNG decoder/encoder and image helpers on top of node:zlib, so the character build adds no dependency.
// Decodes what the pinned source archives hold: non-interlaced 8-bit RGB and RGBA, 8-bit gray and gray+alpha (the
// cutout score set's Commons thumbnails), and 1-8-bit palette images.
import zlib from "node:zlib";

// An RGBA8 image: 4 bytes per pixel, rows top to bottom.
export type Image = { width: number; height: number; data: Buffer };
// A pixel rectangle inside an image.
export type Rect = { x: number; y: number; w: number; h: number };

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

// Undoes the row filters in place, for the first `rows` rows and the first `bytes` bytes of each: a filter only looks
// left and up, so what lies right of or below that never matters. One loop per filter, since this runs for every byte
// of every picture. raw holds one filter byte and `stride` bytes per row.
function unfilter(raw: Buffer, stride: number, bpp: number, rows: number, bytes: number): void {
  for (let y = 0; y < rows; y++) {
    const row = y * (stride + 1) + 1,
      up = row - stride - 1,
      end = row + bytes,
      start = Math.min(end, row + bpp), // the first pixel has no left neighbour
      filter = raw[row - 1] ?? 0;
    if (filter === 0) continue;
    if (filter === 1) for (let i = start; i < end; i++) raw[i] = (raw[i] ?? 0) + (raw[i - bpp] ?? 0);
    else if (filter === 2) {
      if (y) for (let i = row, u = up; i < end; i++, u++) raw[i] = (raw[i] ?? 0) + (raw[u] ?? 0);
    } else if (filter === 3) {
      for (let i = row, u = up; i < start; i++, u++) raw[i] = (raw[i] ?? 0) + ((y ? (raw[u] ?? 0) : 0) >> 1);
      for (let i = start, u = up + bpp; i < end; i++, u++)
        raw[i] = (raw[i] ?? 0) + (((raw[i - bpp] ?? 0) + (y ? (raw[u] ?? 0) : 0)) >> 1);
    } else if (y === 0) {
      // Paeth without a row above picks the left byte
      for (let i = start; i < end; i++) raw[i] = (raw[i] ?? 0) + (raw[i - bpp] ?? 0);
    } else {
      for (let i = row, u = up; i < start; i++, u++) raw[i] = (raw[i] ?? 0) + (raw[u] ?? 0);
      for (let i = start, u = up + bpp; i < end; i++, u++)
        raw[i] = (raw[i] ?? 0) + paeth(raw[i - bpp] ?? 0, raw[u] ?? 0, raw[u - bpp] ?? 0);
    }
  }
}

// The PNG Paeth predictor: whichever of left (a), up (b) and up-left (c) is nearest to a + b - c.
function paeth(a: number, b: number, c: number): number {
  const pa = Math.abs(b - c),
    pb = Math.abs(a - c),
    pc = Math.abs(a + b - c - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export const decodePng = (buf: Buffer): Image => decode(buf);

// crop(decodePng(buf), r) without turning the rest of the picture into pixels.
export const decodeCrop = (buf: Buffer, r: Rect): Image => decode(buf, r);

function decode(buf: Buffer, rect?: Rect): Image {
  if (!buf.subarray(0, 8).equals(SIG)) throw new Error("not a PNG");
  let ihdr: Buffer = Buffer.alloc(13),
    palette: Buffer = Buffer.alloc(0),
    trns: Buffer = Buffer.alloc(0);
  const idat: Buffer[] = [];
  for (let p = 8; p < buf.length;) {
    const len = buf.readUInt32BE(p),
      type = buf.toString("latin1", p + 4, p + 8),
      data = buf.subarray(p + 8, p + 8 + len);
    p += 12 + len;
    if (type === "IHDR") ihdr = data;
    else if (type === "PLTE") palette = data;
    else if (type === "tRNS") trns = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
  }
  const [width, height] = [ihdr.readUInt32BE(0), ihdr.readUInt32BE(4)];
  const [depth, ctype, interlace] = [ihdr[8] ?? 0, ihdr[9] ?? 0, ihdr[12] ?? 0];
  const channels = CHANNELS[ctype];
  if (!channels || interlace || depth > 8 || (ctype !== 3 && depth !== 8))
    throw new Error(`unsupported PNG: colour type ${ctype}, depth ${depth}, interlace ${interlace}`);
  const bpp = Math.max(1, (channels * depth) >> 3); // bytes per pixel for filtering
  const stride = Math.ceil((width * channels * depth) / 8);
  const size = (stride + 1) * height,
    inflated = zlib.inflateSync(idat.length === 1 && idat[0] ? idat[0] : Buffer.concat(idat), {
      chunkSize: Math.max(64, size + 1), // one output buffer of the right size: one spare byte, so zlib asks for no second one
    }),
    // a stream that ends early reads as zeros
    raw = inflated.length < size ? Buffer.concat([inflated], size) : inflated;
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] ?? 0;
    if (filter > 4) throw new Error("bad PNG filter " + filter);
  }
  const inside = rect && rect.x >= 0 && rect.y >= 0 && rect.x + rect.w <= width && rect.y + rect.h <= height;
  if (rect && !inside) return crop(decode(buf), rect);
  const { x: x0, y: y0, w, h } = rect ?? { x: 0, y: 0, w: width, h: height };
  unfilter(raw, stride, bpp, y0 + h, Math.ceil(((x0 + w) * channels * depth) / 8));
  const out = Buffer.alloc(w * h * 4);
  // every palette entry as RGBA; one past tRNS is opaque
  const colors = Buffer.alloc(256 * 4);
  if (ctype === 3)
    for (let i = 0; i < 256; i++) {
      for (let k = 0; k < 3; k++) colors[i * 4 + k] = palette[i * 3 + k] ?? 0;
      colors[i * 4 + 3] = trns[i] ?? 255;
    }
  const per = 8 / depth,
    ones = (1 << depth) - 1;
  for (let y = 0; y < h; y++) {
    const row = (y0 + y) * (stride + 1) + 1;
    let o = y * w * 4,
      s = row + x0 * channels;
    if (ctype === 6) raw.copy(out, o, s, s + w * 4);
    else if (ctype === 2)
      for (let x = 0; x < w; x++, o += 4, s += 3) {
        out[o] = raw[s] ?? 0;
        out[o + 1] = raw[s + 1] ?? 0;
        out[o + 2] = raw[s + 2] ?? 0;
        out[o + 3] = 255;
      }
    else if (ctype === 3)
      for (let x = x0; x < x0 + w; x++, o += 4) {
        const at = depth === 8 ? x : Math.floor(x / per),
          byte = raw[row + at] ?? 0,
          index = depth === 8 ? byte : (byte >> (8 - depth * ((x % per) + 1))) & ones,
          c = index * 4;
        if (index * 3 >= palette.length) throw new Error("bad PNG palette index " + index);
        out[o] = colors[c] ?? 0;
        out[o + 1] = colors[c + 1] ?? 0;
        out[o + 2] = colors[c + 2] ?? 0;
        out[o + 3] = colors[c + 3] ?? 0;
      }
    else
      for (let x = 0; x < w; x++, o += 4, s += channels) {
        out[o] = out[o + 1] = out[o + 2] = raw[s] ?? 0;
        out[o + 3] = ctype === 4 ? (raw[s + 1] ?? 0) : 255;
      }
  }
  return { width: w, height: h, data: out };
}

// Wraps filtered scanlines (raw) into a PNG file of 8-bit colour type ctype.
function pngFile(width: number, height: number, ctype: number, raw: Buffer): Buffer {
  const chunk = (type: string, body: Uint8Array): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, "latin1");
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(zlib.crc32(body, zlib.crc32(head.subarray(4))), 0);
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, ctype, 0, 0, 0]);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  return Buffer.concat([
    SIG,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// An 8-bit RGBA PNG with unfiltered rows.
export function encodePng({ width, height, data }: Image): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) data.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return pngFile(width, height, 6, raw);
}

// An 8-bit RGB PNG (alpha dropped) with each row's filter picked by the smallest sum of absolute bytes, the usual
// heuristic; photos come out about a third smaller than encodePng's.
export function encodePngRgb({ width, height, data }: Image): Buffer {
  const stride = width * 3,
    px = Buffer.alloc(stride * height);
  for (let p = 0, o = 0; p < width * height * 4; p += 4, o += 3) {
    px[o] = data[p] ?? 0;
    px[o + 1] = data[p + 1] ?? 0;
    px[o + 2] = data[p + 2] ?? 0;
  }
  const raw = Buffer.alloc((stride + 1) * height);
  let row = Buffer.alloc(stride),
    kept = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    let best = Infinity;
    for (let f = 0; f < 5; f++) {
      const sum = filterRow(px, y * stride, stride, y > 0, f, row, best);
      if (sum < best) {
        best = sum;
        raw[y * (stride + 1)] = f;
        [row, kept] = [kept, row];
      }
    }
    kept.copy(raw, y * (stride + 1) + 1);
  }
  return pngFile(width, height, 2, raw);
}

// Writes the RGB row at `at` through filter f into row and returns its sum of absolute bytes. It stops as soon as the
// sum reaches best, since the row is not used then.
function filterRow(px: Buffer, at: number, stride: number, hasUp: boolean, f: number, row: Buffer, best: number) {
  let sum = 0;
  for (let i = 0; i < stride && sum < best; i++) {
    const o = at + i,
      a = i >= 3 ? (px[o - 3] ?? 0) : 0,
      b = hasUp ? (px[o - stride] ?? 0) : 0;
    let guess = 0;
    if (f === 1) guess = a;
    else if (f === 2) guess = b;
    else if (f === 3) guess = (a + b) >> 1;
    else if (f === 4) guess = paeth(a, b, i >= 3 && hasUp ? (px[o - stride - 3] ?? 0) : 0);
    const v = ((px[o] ?? 0) - guess) & 255;
    row[i] = v;
    sum += v < 128 ? v : 256 - v;
  }
  return sum;
}

export const blank = (width: number, height: number): Image => ({
  width,
  height,
  data: Buffer.alloc(width * height * 4),
});

// Bounding box of the pixels that aren't fully transparent, or null when the image is empty.
export function alphaBounds({ width, height, data }: Image): Rect | null {
  let x0 = width,
    x1 = -1,
    y0 = -1,
    y1 = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4 + 3;
    let left = 0;
    while (left < width && !data[row + left * 4]) left++;
    if (left === width) continue;
    let right = width - 1;
    while (!data[row + right * 4]) right--;
    if (y0 < 0) y0 = y;
    y1 = y;
    if (left < x0) x0 = left;
    if (right > x1) x1 = right;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

// A copy of img mirrored left to right (a figure drawn facing left, turned to face right).
export function flipX({ width, height, data }: Image): Image {
  const out = blank(width, height);
  for (let y = 0; y < height; y++)
    for (let x = 0, s = y * width * 4, o = s + (width - 1) * 4; x < width; x++, s += 4, o -= 4) {
      out.data[o] = data[s] ?? 0;
      out.data[o + 1] = data[s + 1] ?? 0;
      out.data[o + 2] = data[s + 2] ?? 0;
      out.data[o + 3] = data[s + 3] ?? 0;
    }
  return out;
}
export function crop(img: Image, r: Rect): Image {
  const out = blank(r.w, r.h);
  for (let y = 0; y < r.h; y++)
    img.data.copy(out.data, y * r.w * 4, ((r.y + y) * img.width + r.x) * 4, ((r.y + y) * img.width + r.x + r.w) * 4);
  return out;
}

// Which source pixels output pixel v of an axis reads: count of them from first on, their weights in weight[v * width...].
type Taps = { first: Int32Array; count: Int32Array; weight: Float64Array; width: number };

// Writes out as the premultiplied-alpha average of each pixel's taps, xs across and ys down. The sums run row by row
// from the top left; another order rounds differently and changes the built sheets.
function mix(img: Image, out: Image, xs: Taps, ys: Taps): void {
  const { data, width } = img;
  for (let y = 0, o = 0; y < out.height; y++)
    for (let x = 0; x < out.width; x++, o += 4) {
      const x0 = xs.first[x] ?? 0,
        xn = xs.count[x] ?? 0,
        yn = ys.count[y] ?? 0;
      let r = 0,
        g = 0,
        b = 0,
        a = 0,
        wsum = 0;
      for (let j = 0; j < yn; j++) {
        const wy = ys.weight[y * ys.width + j] ?? 0;
        let i = (((ys.first[y] ?? 0) + j) * width + x0) * 4;
        for (let k = 0; k < xn; k++, i += 4) {
          const wt = wy * (xs.weight[x * xs.width + k] ?? 0),
            al = (data[i + 3] ?? 0) / 255;
          wsum += wt;
          r += (data[i] ?? 0) * al * wt;
          g += (data[i + 1] ?? 0) * al * wt;
          b += (data[i + 2] ?? 0) * al * wt;
          a += al * wt;
        }
      }
      if (a > 0) {
        out.data[o] = Math.round(r / a);
        out.data[o + 1] = Math.round(g / a);
        out.data[o + 2] = Math.round(b / a);
        out.data[o + 3] = Math.round((a / wsum) * 255);
      }
    }
}

// Area-average resample, used for downscaling; exact box filter, so no ringing and no halos.
export function resizeArea(img: Image, w: number, h: number): Image {
  // The source pixels under each output pixel along one axis, weighted by how much of each it covers.
  const axis = (size: number, n: number): Taps => {
    const step = size / n,
      width = Math.ceil(step) + 2;
    const taps = { first: new Int32Array(n), count: new Int32Array(n), weight: new Float64Array(n * width), width };
    for (let v = 0; v < n; v++) {
      const from = v * step,
        to = (v + 1) * step,
        first = Math.floor(from),
        last = Math.min(size, Math.ceil(to));
      taps.first[v] = first;
      taps.count[v] = last - first;
      for (let s = first; s < last; s++) taps.weight[v * width + s - first] = Math.min(s + 1, to) - Math.max(s, from);
    }
    return taps;
  };
  const out = blank(w, h);
  mix(img, out, axis(img.width, w), axis(img.height, h));
  return out;
}

// Integer bilinear upscale for smooth vector-style art; edges stay soft instead of blocky.
export function resizeBilinear(img: Image, factor: number): Image {
  const out = blank(img.width * factor, img.height * factor);
  const { data, width } = img;
  // The two source pixels around output pixel v along one axis, and how far v sits towards the second.
  const axis = (v: number, size: number): [number, number, number] => {
    const f = Math.max(0, Math.min(size - 1, (v + 0.5) / factor - 0.5));
    return [Math.floor(f), Math.min(size - 1, Math.floor(f) + 1), f - Math.floor(f)];
  };
  const across = Array.from({ length: out.width }, (_, x) => axis(x, img.width));
  for (let y = 0, o = 0; y < out.height; y++) {
    const [y0, y1, ty] = axis(y, img.height);
    for (const [x0, x1, tx] of across) {
      const p = (y0 * width + x0) * 4,
        q = (y0 * width + x1) * 4,
        s = (y1 * width + x0) * 4,
        t = (y1 * width + x1) * 4,
        ap = (data[p + 3] ?? 0) / 255,
        aq = (data[q + 3] ?? 0) / 255,
        ac = (data[s + 3] ?? 0) / 255,
        ad = (data[t + 3] ?? 0) / 255,
        wp = (1 - tx) * (1 - ty),
        wq = tx * (1 - ty),
        ws = (1 - tx) * ty,
        wt = tx * ty,
        a = ap * wp + aq * wq + ac * ws + ad * wt;
      if (a > 0) {
        for (let k = 0; k < 3; k++)
          out.data[o + k] = Math.round(
            ((data[p + k] ?? 0) * ap * wp +
              (data[q + k] ?? 0) * aq * wq +
              (data[s + k] ?? 0) * ac * ws +
              (data[t + k] ?? 0) * ad * wt) /
              a,
          );
        out.data[o + 3] = Math.round(a * 255);
      }
      o += 4;
    }
  }
  return out;
}

// Integer nearest-neighbour upscale for pixel art.
export function resizeNearest(img: Image, factor: number): Image {
  const out = blank(img.width * factor, img.height * factor),
    line = out.width * 4;
  for (let y = 0; y < out.height; y++) {
    const at = y * line;
    // rows of the same source row are the same bytes
    if (y > 0 && Math.floor(y / factor) === Math.floor((y - 1) / factor)) {
      out.data.copyWithin(at, at - line, at);
      continue;
    }
    const row = Math.floor(y / factor) * img.width;
    for (let x = 0, o = at; x < out.width; x++, o += 4) {
      const s = (row + Math.floor(x / factor)) * 4;
      out.data[o] = img.data[s] ?? 0;
      out.data[o + 1] = img.data[s + 1] ?? 0;
      out.data[o + 2] = img.data[s + 2] ?? 0;
      out.data[o + 3] = img.data[s + 3] ?? 0;
    }
  }
  return out;
}

// Copies src into dst at (dx, dy), clipped. Cells start transparent and never overlap, so a plain copy is enough.
export function blit(dst: Image, src: Image, dx: number, dy: number): void {
  for (let y = Math.max(0, -dy); y < Math.min(src.height, dst.height - dy); y++) {
    const x0 = Math.max(0, -dx),
      x1 = Math.min(src.width, dst.width - dx);
    if (x1 > x0)
      src.data.copy(dst.data, ((dy + y) * dst.width + dx + x0) * 4, (y * src.width + x0) * 4, (y * src.width + x1) * 4);
  }
}
