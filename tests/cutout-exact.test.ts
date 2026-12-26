// The picture pipeline's results before the cutout got its faster graph cut, on the real pictures: the fixture set's
// masks and sprites, a tap and a kept background, a picture whose border gives no starting point, and the sprite
// worker's walks. The stored results come from the version before that change, which gave the same ones.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { subjectMask } from "../src/autosprite.ts";
import { spritify, type Img } from "../src/spritify.ts";
import type { RigPose } from "../src/rig.ts";
import type { SpriteDone, SpriteJob, SpriteReply, WalkDone } from "../src/sprite-worker.ts";
import { loadSet } from "../scripts/lib/cutout-score.ts";

const hash = (bytes: Uint8Array | Uint8ClampedArray) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);
// spritify returns null when nothing is left after the background goes
const hashOf = (img: Img | null | undefined) => (img ? hash(img.data) : "none");

type Rgb = [number, number, number];
function picture(width: number, height: number, at: (x: number, y: number) => Rgb): Img {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set([...at(x, y), 255], (y * width + x) * 4);
  return { width, height, data };
}

// The fixture set: [whole, hash of the mask, hash of the sprite] per picture.
const STORED_SET: Record<string, (string | boolean)[]> = {
  "bust-einstein-brick": [false, "50659c2ce8d06144", "1cefb06915296a86"],
  "bust-judge-kitchen": [false, "4e044a684848d003", "e556f6adf83ef51e"],
  "bust-uniform-street": [true, "47eda198d99419c3", "6a7811fc64c2ab4b"],
  "bust-sailor-beeches": [false, "d45e2e415d84bf0f", "423f383870510458"],
  "full-sailor-park": [false, "788b164c81c0737c", "70466901932dca8a"],
  "full-sailor-sand": [false, "f6291015552ec71a", "30aa0007bf1d69ce"],
  "full-sailor-back-beeches": [false, "ba9ef9d204e4b2ce", "f934a8804a2a448a"],
  "full-sailor-side-yellow-brick": [true, "47eda198d99419c3", "23536acacf48ed6b"],
  "pet-terrier-kitchen": [false, "739219c2f809e5a1", "1eb454738e824395"],
  "pet-cat-plaster": [true, "47eda198d99419c3", "5f14b2a971e9bc77"],
  "pet-chameleon-beeches": [true, "47eda198d99419c3", "c83dc724c035c370"],
  "pet-vulture-desert": [false, "c9129de2b667cf50", "d982d217111e965d"],
  "drawing-anime-brick": [true, "47eda198d99419c3", "4ff7a62462e3414b"],
  "drawing-singer-park": [true, "47eda198d99419c3", "bcf08e72317c8c77"],
  "drawing-collie-street": [true, "47eda198d99419c3", "137737709a03ef07"],
  "drawing-pixel-ogre-sand": [false, "858e1d90811d24d8", "ed4c2028e321473b"],
  "drawing-toon-kitchen": [false, "aeb154b8d9e043d6", "b7e790785daf68fd"],
  "scene-wilderness": [false, "55cefca36070b254", "f71b937e2f5cf69d"],
  "scene-waterfall": [false, "8eb6fd8e74c6f9d5", "c9b46048c50c5fba"],
  "scene-forest-trail": [true, "47eda198d99419c3", "8b67c36d249dbd3e"],
  "scene-desert": [false, "b62bc331e269b9f1", "bb20be233f129520"],
  "flat-sailor-white": [false, "c70248cf0b38a931", "3cdf115e34bf4516"],
  "flat-collie-white": [false, "af6dc0ea00740458", "2cee550133145d37"],
  "flat-books-grey": [false, "6902e3bc07d60df4", "7195bbb00fe1a008"],
  "flat-schoolgirl-blue": [false, "8bd3e035470f3fd1", "7953ed83826f5940"],
  "flat-pixel-archer-teal": [false, "2f60e9e45b462602", "7605fd671b5917a4"],
};

test("cutout: masks and sprites of the picture set match the stored results", () => {
  const got = Object.fromEntries(
    loadSet().map(({ entry, img }) => {
      const { mask, whole } = subjectMask(img);
      return [entry.name, [whole, hash(mask), hashOf(spritify(img))]];
    }),
  );
  assert.deepEqual(got, STORED_SET);
});

// Every fifth picture: the sprite cut by a tap (the truth mask as confidence) and the sprite with the background kept.
const STORED_TAP: Record<string, string[]> = {
  "bust-einstein-brick": ["aaa62aa08171cfa8", "c72e80d6ec9773c5"],
  "full-sailor-sand": ["8d215052a0df1045", "baca01dcd17e1d73"],
  "pet-chameleon-beeches": ["e800911b1af3d287", "c83dc724c035c370"],
  "drawing-pixel-ogre-sand": ["b694f248401173b2", "cd016b67b7237404"],
  "scene-desert": ["3d7529bfe0c53402", "3d7529bfe0c53402"],
  "flat-pixel-archer-teal": ["d5ecc4da58ebb662", "f895e19e428b5cc9"],
};

test("cutout: a tap and a kept background match the stored results", () => {
  const got: Record<string, string[]> = {};
  for (const { entry, img, truth } of loadSet(undefined, (i) => i % 5 === 0))
    got[entry.name] = [
      hashOf(spritify(img, { tap: Float32Array.from(truth) })),
      hashOf(spritify(img, { removeBg: false })),
    ];
  assert.deepEqual(got, STORED_TAP);
});

// Parts of two set pictures, [name, x, y, width, height], whose cut depends on the order in which the distance from
// the border visits pixels: [hash of the mask, hash of the sprite].
const PARTS: [string, number, number, number, number][] = [
  ["bust-judge-kitchen", 9, 70, 244, 88],
  ["drawing-toon-kitchen", 83, 51, 74, 175],
];
const STORED_PARTS: Record<string, string[]> = {
  "bust-judge-kitchen": ["daf8068c0a04a020", "0fb95e7636fb1417"],
  "drawing-toon-kitchen": ["2735ed06c2271fb8", "67a0ae83248ad5b2"],
};

test("cutout: parts of pictures that depend on the visiting order match the stored results", () => {
  const set = loadSet(),
    got: Record<string, string[]> = {};
  for (const [name, x0, y0, width, height] of PARTS) {
    const whole = set.find((p) => p.entry.name === name)?.img;
    if (!whole) throw new Error(`no fixture ${name}`);
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      const from = ((y0 + y) * whole.width + x0) * 4;
      data.set(whole.data.subarray(from, from + width * 4), y * width * 4);
    }
    const img = { width, height, data };
    got[name] = [hash(subjectMask(img).mask), hashOf(spritify(img))];
  }
  assert.deepEqual(got, STORED_PARTS);
});

// Top and bottom rows: red, green, blue in thirds. Left and right columns: dark or white above 65% of the height,
// yellow below. Inside: grey 128 with a purple disc of radius 48 in the middle.
const STORED_BORDER: (string | boolean)[] = [true, "d5f33b0bc274c147", "c953ef41f11e3865"];

test("cutout: a picture whose border gives no starting point matches the stored result", () => {
  const img = picture(160, 160, (x, y) => {
    if (y === 0 || y === 159) return x < 160 / 3 ? [255, 0, 0] : x < (2 * 160) / 3 ? [0, 255, 0] : [0, 0, 255];
    const high = y < 160 * 0.65;
    if (x === 0) return high ? [6, 6, 6] : [255, 255, 0];
    if (x === 159) return high ? [255, 255, 255] : [255, 255, 0];
    return (x - 80) ** 2 + (y - 80) ** 2 < 48 * 48 ? [128, 0, 128] : [128, 128, 128];
  });
  const { mask, whole } = subjectMask(img);
  assert.deepEqual([whole, hash(mask), hashOf(spritify(img))], STORED_BORDER);
});

// A 33-point pose: every joint starts at (0.5, 0.15) of the picture, then these joints move to their shares.
const JOINTS: [number, number, number][] = [
  [11, 0.6, 0.28],
  [12, 0.4, 0.28],
  [13, 0.68, 0.4],
  [14, 0.32, 0.4],
  [15, 0.7, 0.5],
  [16, 0.3, 0.5],
  [23, 0.57, 0.5],
  [24, 0.43, 0.5],
  [25, 0.58, 0.68],
  [26, 0.42, 0.68],
  [27, 0.58, 0.86],
  [28, 0.42, 0.86],
];
function pose(width: number, height: number): RigPose {
  const joints: RigPose = Array.from({ length: 33 }, () => ({ x: 0.5 * width, y: 0.15 * height, z: 0, visibility: 1 }));
  for (const [index, sx, sy] of JOINTS) joints[index] = { x: sx * width, y: sy * height, z: 0, visibility: 1 };
  return joints;
}
// the viewer's tap: a centre band from 10% to 90% of the height
function tapFor(width: number, height: number): Float32Array {
  const tap = new Float32Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      tap[y * width + x] = Math.abs(x - width / 2) < width / 4 && height * 0.1 < y && y < height * 0.9 ? 1 : 0;
  return tap;
}

// The sprite worker's stored results: per picture, [sprite, cut, walk still, walk sheet, second sprite] hashes.
const STORED_WORKER: Record<string, string[]> = {
  "bust-einstein-brick": [
    "0d863564373eb449",
    "44407167961d35ed",
    "0d863564373eb449",
    "bdf646cb13d91aa5",
    "1cefb06915296a86",
  ],
  "full-sailor-park": [
    "f0f1907ba6e8fd1d",
    "a30c72431681ee76",
    "f0f1907ba6e8fd1d",
    "5c0b3563806c144c",
    "70466901932dca8a",
  ],
};

type Scope = {
  postMessage: (reply: SpriteReply) => void;
  onmessage?: (event: { data: SpriteJob }) => void;
};

test("sprite worker: a walk is made from its own picture and tap", async () => {
  const replies: SpriteReply[] = [];
  const scope: Scope = { postMessage: (reply) => void replies.push(reply) };
  // as: the worker's global self, which Node does not define and the DOM types call a Window; put back after the test
  const host = globalThis as unknown as { self?: Scope | undefined };
  const had = "self" in globalThis,
    was = host.self;
  host.self = scope;
  try {
    await import("../src/sprite-worker.ts");
    const onmessage = scope.onmessage;
    if (!onmessage) throw new Error("the sprite worker did not set onmessage");
    const send = (job: SpriteJob) => onmessage({ data: job });
    const set = loadSet();
    const got: Record<string, string[]> = {};
    for (const name of ["bust-einstein-brick", "full-sailor-park"]) {
      const picture = set.find((p) => p.entry.name === name);
      if (!picture) throw new Error(`no fixture ${name}`);
      const { img } = picture,
        tap = tapFor(img.width, img.height),
        raw = [pose(img.width, img.height)],
        cut = [pose(img.width, img.height)];
      replies.length = 0;
      send({ kind: "sprite", id: 1, img, removeBg: true, tap, wantCut: true });
      send({ kind: "walk", id: 1, img, tap, raw, cut });
      send({ kind: "sprite", id: 2, img, removeBg: true });
      send({ kind: "walk", id: 1, img, tap, raw, cut });
      assert.equal(replies.length, 4, name);
      // replies come back in the order the jobs were sent, so each is the kind of job it answers
      const sprite1 = replies[0] as SpriteDone, // the first job is a sprite
        walk1 = replies[1] as WalkDone, // the second is a walk
        sprite2 = replies[2] as SpriteDone, // the third is a sprite
        walk2 = replies[3] as WalkDone; // the fourth is a walk
      assert.ok(walk1.walk, `${name}: the first walk gives a sheet`);
      assert.ok(walk2.walk, `${name}: the second walk gives a sheet`);
      assert.equal(hashOf(walk2.walk.still), hashOf(walk1.walk.still), `${name}: the still`);
      assert.equal(hashOf(walk2.walk.sheet), hashOf(walk1.walk.sheet), `${name}: the sheet`);
      got[name] = [
        hashOf(sprite1.sprite),
        hashOf(sprite1.cut),
        hashOf(walk1.walk.still),
        hashOf(walk1.walk.sheet),
        hashOf(sprite2.sprite),
      ];
    }
    assert.deepEqual(got, STORED_WORKER);
  } finally {
    if (had) host.self = was;
    else delete host.self;
  }
});
