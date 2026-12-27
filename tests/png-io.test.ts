// What this proves: scripts/lib/png-io.ts reads and writes the PNG shapes it claims to, and loadSet in
// scripts/lib/cutout-score.ts reads only the pictures it is asked for. The pictures are built here by hand from known
// samples, so the expected pixels never come from the decoder under test. The stored hashes and the alpha box in the
// encoder and resizer test were taken by running scripts/lib/png-io.ts as it stood at 8ee278d, before any change to
// it, on the 37x23 picture that the test builds.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import * as png from "../scripts/lib/png-io.ts";
import { loadSet, type CutoutEntry } from "../scripts/lib/cutout-score.ts";

// A fixed-seed generator (mulberry32), so every run and every machine sees the same numbers.
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const below = (next: () => number, n: number): number => Math.floor(next() * n);
const bytes = (next: () => number, n: number): Buffer => Buffer.from(Array.from({ length: n }, () => below(next, 256)));
const sha = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");
const hex = (img: png.Image) => ({ width: img.width, height: img.height, data: img.data.toString("hex") });

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

// One chunk: length, type, body, then the CRC of type and body.
function chunk(type: string, body: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  const typed = Buffer.concat([Buffer.from(type, "latin1"), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(typed));
  return Buffer.concat([len, typed, crc]);
}

type Spec = {
  width: number;
  height: number;
  depth: number;
  ctype: number;
  raw: Buffer;
  interlace?: number;
  palette?: Buffer | undefined;
  trns?: Buffer | undefined;
  split?: boolean;
};
// A PNG file laid out by hand; the IDAT data is cut in two chunks when split is set.
function file(s: Spec): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(s.width, 0);
  ihdr.writeUInt32BE(s.height, 4);
  ihdr[8] = s.depth;
  ihdr[9] = s.ctype;
  ihdr[12] = s.interlace ?? 0;
  const z = zlib.deflateSync(s.raw);
  const idat = s.split ? [z.subarray(0, z.length >> 1), z.subarray(z.length >> 1)] : [z];
  return Buffer.concat([
    SIG,
    chunk("IHDR", ihdr),
    ...(s.palette ? [chunk("PLTE", s.palette)] : []),
    ...(s.trns ? [chunk("tRNS", s.trns)] : []),
    ...idat.map((d) => chunk("IDAT", d)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// Packs one row of samples: a byte each at 8 bits, otherwise most significant bit first, padded to a whole byte.
function packRow(samples: number[], depth: number): Buffer {
  const out = Buffer.alloc(Math.ceil((samples.length * depth) / 8));
  const per = 8 / depth;
  samples.forEach((v, i) => {
    const at = Math.floor(i / per);
    out[at] = (out[at] ?? 0) | (v << (8 - depth * ((i % per) + 1)));
  });
  return out;
}

// The predictor of PNG filter f, from the left (a), up (b) and up-left (c) bytes, as the PNG specification gives it.
function predict(f: number, a: number, b: number, c: number): number {
  if (f === 1) return a;
  if (f === 2) return b;
  if (f === 3) return Math.floor((a + b) / 2);
  if (f === 4) {
    const p = a + b - c;
    const pa = Math.abs(p - a),
      pb = Math.abs(p - b),
      pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  }
  return 0;
}

// One row filtered with f; prev is the unfiltered row above, or null for the first row.
function filterRow(row: Buffer, prev: Buffer | null, bpp: number, f: number): Buffer {
  const out = Buffer.alloc(row.length);
  for (let i = 0; i < row.length; i++) {
    const a = i >= bpp ? (row[i - bpp] ?? 0) : 0;
    const b = prev ? (prev[i] ?? 0) : 0;
    const c = prev && i >= bpp ? (prev[i - bpp] ?? 0) : 0;
    out[i] = ((row[i] ?? 0) - predict(f, a, b, c)) & 255;
  }
  return out;
}

// The filtered scanlines. Row y uses filter (y + first) % 5, so across the cases every filter lands on row 0.
function scanlines(rows: Buffer[], bpp: number, first: number): Buffer {
  const parts: Buffer[] = [];
  rows.forEach((row, y) => {
    const f = (y + first) % 5;
    parts.push(Buffer.from([f]), filterRow(row, y ? (rows[y - 1] ?? null) : null, bpp, f));
  });
  return Buffer.concat(parts);
}

function sampleRows(next: () => number, w: number, h: number, channels: number, levels: number): number[][] {
  return Array.from({ length: h }, () => Array.from({ length: w * channels }, () => below(next, levels)));
}

type Case = { name: string; file: Buffer; want: png.Image };
const SIZES: [number, number][] = [
  [1, 1],
  [7, 6],
  [33, 11],
];

// One picture with its expected pixels, worked out from the samples alone. A palette index looks up its colour, and
// tRNS covers only the first half of the palette, so the rest of it is opaque.
function caseOf(
  next: () => number,
  n: number,
  ctype: number,
  depth: number,
  w: number,
  h: number,
  split: boolean,
): Case {
  const channels = CHANNELS[ctype] ?? 1;
  const levels = 1 << depth;
  const p = ctype === 3 ? bytes(next, levels * 3) : Buffer.alloc(0);
  const trnsLen = Math.max(1, levels >> 1);
  const t = ctype === 3 ? bytes(next, trnsLen) : Buffer.alloc(0);
  const samples = sampleRows(next, w, h, channels, levels);
  const want = Buffer.alloc(w * h * 4);
  samples.forEach((row, y) => {
    for (let x = 0; x < w; x++) {
      const s = (k: number): number => row[x * channels + k] ?? 0;
      let px: number[];
      if (ctype === 3) {
        const idx = s(0);
        px = [p[idx * 3] ?? 0, p[idx * 3 + 1] ?? 0, p[idx * 3 + 2] ?? 0, idx < trnsLen ? (t[idx] ?? 0) : 255];
      } else if (ctype === 0) px = [s(0), s(0), s(0), 255];
      else if (ctype === 2) px = [s(0), s(1), s(2), 255];
      else if (ctype === 4) px = [s(0), s(0), s(0), s(1)];
      else px = [s(0), s(1), s(2), s(3)];
      want.set(px, (y * w + x) * 4);
    }
  });
  const bpp = Math.max(1, (channels * depth) >> 3);
  const raw = scanlines(
    samples.map((s) => packRow(s, depth)),
    bpp,
    n % 5,
  );
  return {
    name: "colour " + ctype + " depth " + depth + " " + w + "x" + h + (split ? " split" : ""),
    file: file({
      width: w,
      height: h,
      depth,
      ctype,
      raw,
      palette: ctype === 3 ? p : undefined,
      trns: ctype === 3 ? t : undefined,
      split,
    }),
    want: { width: w, height: h, data: want },
  };
}

// Colour types 0, 2, 4 and 6 at 8 bits, and palette images at 1, 2, 4 and 8 bits, each in three sizes, with the IDAT in
// one chunk and in two: 48 pictures.
function cases(): Case[] {
  const next = rng(3);
  const out: Case[] = [];
  const combos: [number, number][] = [
    [0, 8],
    [2, 8],
    [4, 8],
    [6, 8],
    [3, 1],
    [3, 2],
    [3, 4],
    [3, 8],
  ];
  for (const [ctype, depth] of combos)
    for (const [w, h] of SIZES)
      for (const split of [false, true]) out.push(caseOf(next, out.length, ctype, depth, w, h, split));
  return out;
}

test("decodes every supported colour type and filter", () => {
  const all = cases();
  assert.equal(all.length, 48);
  for (const c of all) assert.deepEqual(hex(png.decodePng(c.file)), hex(c.want), c.name);
});

// The crop rectangles: the whole picture, the four corner pixels, a middle block starting at an odd x, and a block that
// reaches past the right and bottom edges.
function rects(w: number, h: number): png.Rect[] {
  const out: png.Rect[] = [
    { x: 0, y: 0, w, h },
    { x: 0, y: 0, w: 1, h: 1 },
    { x: w - 1, y: 0, w: 1, h: 1 },
    { x: 0, y: h - 1, w: 1, h: 1 },
    { x: w - 1, y: h - 1, w: 1, h: 1 },
    { x: Math.max(0, w - 2), y: Math.max(0, h - 2), w: 5, h: 4 },
  ];
  if (w >= 3 && h >= 3) out.push({ x: 1, y: 1, w: w - 2, h: h - 2 });
  return out;
}

// The picture a call gives, or "throws" when the call throws.
function outcome(make: () => png.Image): ReturnType<typeof hex> | "throws" {
  try {
    return hex(make());
  } catch {
    return "throws";
  }
}

test("decodeCrop is crop(decodePng)", () => {
  assert.equal(typeof png.decodeCrop, "function", "scripts/lib/png-io.ts has no decodeCrop yet");
  for (const c of cases()) {
    const full = png.decodePng(c.file);
    for (const r of rects(c.want.width, c.want.height))
      assert.deepEqual(
        outcome(() => png.decodeCrop(c.file, r)),
        outcome(() => png.crop(full, r)),
        c.name + " " + JSON.stringify(r),
      );
  }
});

test("damaged pictures", () => {
  const next = rng(5);
  assert.throws(() => png.decodePng(Buffer.from("this is not a PNG file at all")));
  const rgb = scanlines(
    sampleRows(next, 4, 4, 3, 256).map((s) => packRow(s, 8)),
    3,
    0,
  );
  assert.throws(() => png.decodePng(file({ width: 4, height: 4, depth: 8, ctype: 2, interlace: 1, raw: rgb })));
  assert.throws(() => png.decodePng(file({ width: 4, height: 4, depth: 16, ctype: 2, raw: rgb })));
  const badFilter = Buffer.from(rgb);
  badFilter[0] = 7;
  assert.throws(() => png.decodePng(file({ width: 4, height: 4, depth: 8, ctype: 2, raw: badFilter })));
  // A stream cut in half: only the top three of six RGBA rows are stored, so the rest must read as zero bytes.
  const top = sampleRows(next, 4, 3, 4, 256).map((s) => packRow(s, 8));
  const got = png.decodePng(file({ width: 4, height: 6, depth: 8, ctype: 6, raw: scanlines(top, 4, 2) }));
  const want = Buffer.alloc(4 * 6 * 4);
  Buffer.concat(top).copy(want);
  assert.equal(got.width, 4);
  assert.equal(got.height, 6);
  assert.equal(got.data.toString("hex"), want.toString("hex"));
  // Two palette entries, and index 3 points past them.
  const pal = Buffer.from([10, 20, 30, 40, 50, 60]);
  assert.throws(() =>
    png.decodePng(
      file({ width: 1, height: 1, depth: 2, ctype: 3, palette: pal, raw: scanlines([packRow([3], 2)], 1, 0) }),
    ),
  );
});

// The 37x23 picture of the encoder and resizer test: 4x4 blocks that are see-through, half clear or solid.
function fixture(): png.Image {
  const next = rng(6);
  const width = 37,
    height = 23;
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const alpha = [0, 128, 255][((x >> 2) + (y >> 2)) % 3] ?? 0;
      data.set([below(next, 256), below(next, 256), below(next, 256), alpha], (y * width + x) * 4);
    }
  return { width, height, data };
}

// The chunks of a PNG file, each with its stored CRC.
type Chunk = { type: string; body: Buffer; crc: number };
function chunksOf(bytesIn: Buffer): Chunk[] {
  const out: Chunk[] = [];
  for (let p = 8; p < bytesIn.length;) {
    const len = bytesIn.readUInt32BE(p);
    out.push({
      type: bytesIn.toString("latin1", p + 4, p + 8),
      body: bytesIn.subarray(p + 8, p + 8 + len),
      crc: bytesIn.readUInt32BE(p + 8 + len),
    });
    p += 12 + len;
  }
  return out;
}
// The inflated IDAT data of a PNG file: the scanlines with their filter bytes.
function inflatedIdat(bytesIn: Buffer): Buffer {
  return zlib.inflateSync(
    Buffer.concat(
      chunksOf(bytesIn)
        .filter((c) => c.type === "IDAT")
        .map((c) => c.body),
    ),
  );
}

const STORED = {
  bounds: { x: 0, y: 0, w: 37, h: 23 },
  nearest3: "eb52165b88778ab3e2c6380bdcd6d8fc85e1d6b061cc093b66df318d71fb8fb6",
  bilinear2: "f5e4ddfa14612ecfc5445ef62aab3c61bb1c07964cdf4d9d02e8481f85e2ca2d",
  areaDown: "e6697e502300490088c831fd7238c3f8289a7a49e343c1a94869a80915069dd8",
  areaUp: "7ca238c5fb696fc129a8cead63faa479ffce5c5a3767f3e47bdb4c649d7ef84e",
  flipX: "eadc34e7c115e9485b9e98e4334e88b539705c8f88d1a7cae25771c054567457",
  encodePng: "3ffcba27e161ad042c2c2b2bd615d474902e5a31bb669b5e88843a89716ff5bc",
  encodePngRgb: "3f3abca29492839ec43241b988a5cb3b86e819f28243ca472ccd9c7d3a33bf50",
};

test("encoders and resizers give the stored results", () => {
  const img = fixture();
  assert.deepEqual(png.alphaBounds(img), STORED.bounds);
  assert.equal(sha(png.resizeNearest(img, 3).data), STORED.nearest3);
  assert.equal(sha(png.resizeBilinear(img, 2).data), STORED.bilinear2);
  assert.equal(sha(png.resizeArea(img, 11, 7).data), STORED.areaDown);
  assert.equal(sha(png.resizeArea(img, 50, 31).data), STORED.areaUp);
  assert.equal(sha(png.flipX(img).data), STORED.flipX);
  const rgba = png.encodePng(img);
  const rgb = png.encodePngRgb(img);
  assert.equal(sha(inflatedIdat(rgba)), STORED.encodePng);
  assert.equal(sha(inflatedIdat(rgb)), STORED.encodePngRgb);
  for (const f of [rgba, rgb])
    for (const c of chunksOf(f))
      assert.equal(c.crc, zlib.crc32(Buffer.concat([Buffer.from(c.type, "latin1"), c.body])), c.type + " CRC");
});

test("loadSet decodes only the pictures it is asked for", () => {
  const set = path.join(import.meta.dirname, "fixtures", "cutout");
  // manifest.json is written by scripts/cutout-set.ts as a list of CutoutEntry.
  const manifest = JSON.parse(readFileSync(path.join(set, "manifest.json"), "utf8")) as CutoutEntry[];
  const entry = manifest[2];
  assert.ok(entry, "the fixture set has a third entry");
  const dir = mkdtempSync(path.join(os.tmpdir(), "png-io-"));
  try {
    // Only the third picture's files are copied; the other 25 are missing from the folder.
    copyFileSync(path.join(set, "manifest.json"), path.join(dir, "manifest.json"));
    copyFileSync(path.join(set, entry.name + ".png"), path.join(dir, entry.name + ".png"));
    copyFileSync(path.join(set, entry.name + ".mask.png"), path.join(dir, entry.name + ".mask.png"));
    const input = png.decodePng(readFileSync(path.join(set, entry.name + ".png")));
    const got = loadSet(dir, (i) => i === 2);
    assert.deepEqual(
      got.map((p) => [p.entry.name, p.img.width, p.img.height, p.truth.length]),
      [[entry.name, input.width, input.height, input.width * input.height]],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a palette index equal to the entry count is refused", () => {
  const pal = Buffer.from([255, 0, 0, 0, 255, 0]);
  const picture = (index: number) =>
    file({ width: 1, height: 1, depth: 8, ctype: 3, palette: pal, raw: scanlines([packRow([index], 8)], 1, 0) });
  assert.deepEqual([...png.decodePng(picture(1)).data], [0, 255, 0, 255]);
  assert.throws(() => png.decodePng(picture(2)), /bad PNG palette index 2/);
});
