// subjectMask and the sprite art cut with it, on fixed synthetic pictures at the edges of its input: nothing to see,
// one colour, a side of one pixel, very wide and large pictures, and mirrored shapes that tie in the graph cut. The
// stored results come from the version before the cutout was made faster, which gave the same ones.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { subjectMask } from "../src/autosprite.ts";
import { spritifyArt, type Img } from "../src/spritify.ts";

type Rgba = [number, number, number, number?];
function picture(width: number, height: number, at: (x: number, y: number) => Rgba): Img {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = at(x, y);
      data.set([r, g, b, a], (y * width + x) * 4);
    }
  return { width, height, data };
}
const SKY: Rgba = [90, 140, 220],
  RED: Rgba = [200, 40, 40],
  GREEN: Rgba = [40, 120, 60];
const disc = (x: number, y: number, cx: number, cy: number, r: number) => (x - cx) ** 2 + (y - cy) ** 2 < r * r;
// a fixed speckle of -8 to 7 a channel, so colors vary inside a shape
const speckle = (x: number, y: number, c: Rgba): Rgba => {
  const d = ((x * 7 + y * 13 + x * y) % 16) - 8;
  return [c[0] + d, c[1] - d, c[2] + d];
};
const bust = (w: number, h: number) =>
  picture(w, h, (x, y) =>
    speckle(
      x,
      y,
      disc(x, y, w / 2, h * 0.35, w * 0.2) ? RED : Math.abs(x - w / 2) < w * 0.25 && y > h * 0.55 ? GREEN : SKY,
    ),
  );

const PICTURES: Record<string, Img> = {
  "0x0": picture(0, 0, () => [0, 0, 0]),
  "see-through": picture(64, 64, () => [0, 0, 0, 0]),
  "one colour": picture(64, 64, () => [255, 255, 255]),
  "1x1": picture(1, 1, () => [10, 20, 30]),
  "1x300": picture(1, 300, (_, y) => (y < 150 ? [0, 0, 0] : [255, 255, 255])),
  "300x1": picture(300, 1, (x) => (x < 100 ? [0, 0, 0] : RED)),
  "10000x2": picture(10000, 2, (x) => (x < 5000 ? SKY : RED)),
  "large disc": picture(2000, 1500, (x, y) => (disc(x, y, 1000, 750, 420) ? RED : SKY)),
  disc: picture(160, 160, (x, y) => (disc(x, y, 80, 80, 45) ? RED : SKY)),
  "gray disc": picture(120, 120, (x, y) => (disc(x, y, 60, 60, 35) ? [200, 200, 200] : [60, 60, 60])),
  "mirrored discs": picture(161, 121, (x, y) => (disc(x, y, 50, 60, 25) || disc(x, y, 110, 60, 25) ? RED : SKY)),
  checks: picture(96, 96, (x, y) => (((x >> 3) + (y >> 3)) % 2 ? RED : SKY)),
  bust: bust(150, 200),
  "small bust": bust(24, 32),
};

const hash = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);
function result(img: Img) {
  const { mask, whole } = subjectMask(img),
    art = spritifyArt(img);
  return [
    whole,
    hash(mask),
    art ? hash(JSON.stringify([art.w, art.h, [...art.cells], art.rgb.map((c) => c.map(Math.round))])) : "none",
  ];
}

const STORED: Record<string, (string | boolean)[]> = {
  "0x0": [false, "e3b0c44298fc1c14", "none"],
  "see-through": [false, "ad7facb2586fc6e9", "none"],
  "one colour": [false, "ad7facb2586fc6e9", "none"],
  "1x1": [false, "6e340b9cffb37a98", "none"],
  "1x300": [true, "893c172baa019a7b", "a7439de837e6af16"],
  "300x1": [true, "893c172baa019a7b", "869a6a80b40828e1"],
  "10000x2": [true, "b473271113c7461a", "d7f8584821d8cae4"],
  "large disc": [false, "c75327171b23dd1e", "48359ecce5e4647a"],
  disc: [false, "d15c76eb57fd652d", "840d4447977926f1"],
  "gray disc": [false, "26cb77cd9a9630a5", "c8ee651b01291b11"],
  "mirrored discs": [false, "ae1f2851f26aa349", "e2cd7a6562dd7642"],
  checks: [true, "f9de1ef79c9d385c", "6bc5b96cade7d312"],
  bust: [false, "04852a27a439ce0e", "19516cc554fa10e2"],
  "small bust": [false, "b2c6356a5769da1b", "0ebae246a628e08e"],
};

test("autosprite: masks and sprite art of fixed synthetic pictures match the stored results", () => {
  const got = Object.fromEntries(Object.entries(PICTURES).map(([name, img]) => [name, result(img)]));
  assert.deepEqual(got, STORED);
});
