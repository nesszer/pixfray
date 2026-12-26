// Scores a cutout function on the picture set in tests/fixtures/cutout/ (built by scripts/cutout-set.ts): the
// intersection over union of its mask with each picture's truth mask, and whether it kept the whole picture when it
// should. Shared by scripts/sprite-score.ts and tests/cutout-score.test.ts so both count the same way.
import { readFileSync } from "node:fs";
import path from "node:path";
import { blank, decodePng, type Image } from "./png-io.ts";
import type { Img } from "../../src/spritify.ts";

export const CUTOUT_DIR = path.join(import.meta.dirname, "..", "..", "tests", "fixtures", "cutout");
export const BASELINE_FILE = path.join(CUTOUT_DIR, "baseline.json");

export type CutoutGroup = "bust" | "full-body" | "pet" | "drawing" | "landscape" | "flat";
export const GROUPS: CutoutGroup[] = ["bust", "full-body", "pet", "drawing", "landscape", "flat"];
export type Credit = { source_url: string; author: string; license: string; fetched: string };
// One picture of the set, as manifest.json lists it. The input is <name>.png, the truth <name>.mask.png.
export type CutoutEntry = Credit & {
  name: string;
  group: CutoutGroup;
  expected_whole: boolean;
  mask_method: "alpha" | "flat-threshold" | "whole" | "model";
  background: Credit | { flat: [number, number, number] } | null;
  notes: string;
};
export type CutoutPicture = { entry: CutoutEntry; img: Img; truth: Uint8Array };
export type CutoutFn = (img: Img) => { mask: Uint8Array; whole: boolean };
export type PictureScore = {
  name: string;
  group: CutoutGroup;
  iou: number;
  whole: boolean;
  expected_whole: boolean;
  ms: number;
};
export type Summary = {
  mean_iou: number;
  subject_mean_iou: number;
  group_mean_iou: Partial<Record<CutoutGroup, number>>;
  whole_right: number;
  total: number;
};
export type Baseline = {
  mean_iou: number;
  subject_mean_iou: number;
  whole_right: number;
  total: number;
  per_picture: Record<string, number>;
};

// keep picks pictures by their place in the manifest, so a thread decodes only the ones it scores.
export function loadSet(dir = CUTOUT_DIR, keep: (index: number) => boolean = () => true): CutoutPicture[] {
  // our own file, written by scripts/cutout-set.ts
  const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")) as CutoutEntry[];
  return manifest
    .filter((_, i) => keep(i))
    .map((entry) => {
      const input = decodePng(readFileSync(path.join(dir, entry.name + ".png")));
      const mask = decodePng(readFileSync(path.join(dir, entry.name + ".mask.png")));
      if (mask.width !== input.width || mask.height !== input.height) throw new Error(`${entry.name}: mask size`);
      const truth = new Uint8Array(input.width * input.height);
      for (let p = 0; p < truth.length; p++) truth[p] = (mask.data[p * 4] ?? 0) >= 128 ? 1 : 0;
      const img: Img = { width: input.width, height: input.height, data: new Uint8ClampedArray(input.data) };
      return { entry, img, truth };
    });
}

// Intersection over union of the pixels set in both masks; two empty masks agree completely.
export function iou(ours: Uint8Array, truth: Uint8Array): number {
  let both = 0,
    either = 0;
  for (let p = 0; p < truth.length; p++) {
    const a = ours[p] === 1,
      b = truth[p] === 1;
    if (a && b) both++;
    if (a || b) either++;
  }
  return either ? both / either : 1;
}

export function scoreSet(cut: CutoutFn, set = loadSet()): PictureScore[] {
  return set.map(({ entry, img, truth }) => {
    const t0 = performance.now();
    const { mask, whole } = cut(img);
    const ms = performance.now() - t0;
    return {
      name: entry.name,
      group: entry.group,
      iou: iou(mask, truth),
      whole,
      expected_whole: entry.expected_whole,
      ms,
    };
  });
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
export const round3 = (x: number) => Math.round(x * 1000) / 1000;

export function summarize(scores: PictureScore[]): Summary {
  const group_mean_iou: Partial<Record<CutoutGroup, number>> = {};
  for (const g of GROUPS) {
    const inGroup = scores.filter((s) => s.group === g);
    if (inGroup.length) group_mean_iou[g] = mean(inGroup.map((s) => s.iou));
  }
  return {
    mean_iou: mean(scores.map((s) => s.iou)),
    subject_mean_iou: mean(scores.filter((s) => !s.expected_whole).map((s) => s.iou)),
    group_mean_iou,
    whole_right: scores.filter((s) => s.whole === s.expected_whole).length,
    total: scores.length,
  };
}

export function toBaseline(scores: PictureScore[]): Baseline {
  const sum = summarize(scores);
  return {
    mean_iou: round3(sum.mean_iou),
    subject_mean_iou: round3(sum.subject_mean_iou),
    whole_right: sum.whole_right,
    total: sum.total,
    per_picture: Object.fromEntries(scores.map((s) => [s.name, round3(s.iou)])),
  };
}

export function readBaseline(): Baseline {
  // our own file, written by `node scripts/sprite-score.ts --write-baseline`
  return JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Baseline;
}

// The pictures whose IoU fell by more than drop below the baseline, worst first, as "name 0.912 -> 0.700".
export function regressions(scores: PictureScore[], base: Baseline, drop = 0.05): string[] {
  return scores
    .map((s) => ({ s, was: base.per_picture[s.name] }))
    .filter((r): r is { s: PictureScore; was: number } => r.was !== undefined && r.was - r.s.iou > drop)
    .sort((a, b) => b.was - b.s.iou - (a.was - a.s.iou))
    .map(({ s, was }) => `${s.name} ${was.toFixed(3)} -> ${s.iou.toFixed(3)}`);
}

// ---------- contact sheets (scripts/sprite-score.ts, scripts/sprite-score-tap.ts) ----------
// how bright the background stays in a shaded cell
const DIM = 0.25;
// 3 x 5 pixel digits for the labels, one string of rows per character
const GLYPHS: Record<string, string> = {
  "0": "111101101101111",
  "1": "010110010010111",
  "2": "111001111100111",
  "3": "111001111001111",
  "4": "101101111001001",
  "5": "111100111001111",
  "6": "111100111101111",
  "7": "111001001001001",
  "8": "111101111101111",
  "9": "111101111001111",
  ".": "000000000000010",
};
// Writes the digits of s in white at x, y, each glyph pixel scale x scale.
export function label(img: Image, s: string, x: number, y: number, scale: number) {
  for (const [i, ch] of s.split("").entries()) {
    const g = GLYPHS[ch] ?? "";
    for (let k = 0; k < g.length; k++)
      if (g[k] === "1")
        for (let dy = 0; dy < scale; dy++)
          for (let dx = 0; dx < scale; dx++) {
            const px = x + i * 4 * scale + (k % 3) * scale + dx,
              py = y + Math.floor(k / 3) * scale + dy;
            img.data.set([255, 255, 255, 255], (py * img.width + px) * 4);
          }
  }
}

// The picture with the pixels outside mask dimmed.
export function shade(img: Img, mask: Uint8Array): Image {
  const { width, height, data } = img,
    out = blank(width, height);
  for (let p = 0; p < width * height; p++) {
    const k = mask[p] === 1 ? 1 : DIM;
    for (let c = 0; c < 3; c++) out.data[p * 4 + c] = Math.round((data[p * 4 + c] ?? 0) * k);
    out.data[p * 4 + 3] = 255;
  }
  return out;
}
