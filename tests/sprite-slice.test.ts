// The sprite-sheet slicer the character build uses for sheets without a uniform grid (scripts/lib/sprite-slice.ts),
// on small synthetic PNGs built here. Its own file because png-io needs Node's Buffer types (tsconfig.node-dom.json).
import test from "node:test";
import assert from "node:assert/strict";
import { blank, decodePng, encodePng, type Image } from "../scripts/lib/png-io.ts";
import { keyTopLeft, sliceSheet, unityRects } from "../scripts/lib/sprite-slice.ts";

type Box = [x: number, y: number, w: number, h: number];
// A w x h PNG, transparent except the given boxes, which are filled with colour (RGBA); decoded back from its bytes.
function sheet(w: number, h: number, boxes: Box[], colour = 0xff0000ff, background = 0): Image {
  const img = blank(w, h);
  for (let i = 0; i < w * h; i++) img.data.writeUInt32BE(background, i * 4);
  for (const [bx, by, bw, bh] of boxes)
    for (let y = by; y < by + bh; y++)
      for (let x = bx; x < bx + bw; x++) img.data.writeUInt32BE(colour, (y * w + x) * 4);
  return decodePng(encodePng(img));
}

test("two frames split by a transparent gap", () => {
  const img = sheet(20, 10, [
    [2, 1, 4, 8],
    [10, 3, 6, 6],
  ]);
  assert.deepEqual(sliceSheet(img), [
    [
      { x: 2, y: 1, w: 4, h: 8 },
      { x: 10, y: 3, w: 6, h: 6 },
    ],
  ]);
});

test("a gap narrower than minGap does not split a frame", () => {
  const img = sheet(20, 10, [
    [2, 0, 4, 10],
    [7, 0, 4, 10],
  ]);
  assert.equal(sliceSheet(img)[0]?.length, 2);
  assert.deepEqual(sliceSheet(img, { minGap: 2 }), [[{ x: 2, y: 0, w: 9, h: 10 }]]);
});

test("a detached fragment joins the nearest frame", () => {
  // A body, a 2 px wide sword 3 px to its right, and a second body further on.
  const img = sheet(40, 12, [
    [2, 0, 8, 12],
    [13, 4, 2, 2],
    [24, 0, 8, 12],
  ]);
  assert.deepEqual(sliceSheet(img), [
    [
      { x: 2, y: 0, w: 13, h: 12 },
      { x: 24, y: 0, w: 8, h: 12 },
    ],
  ]);
  // Farther than maxMerge from every frame, the fragment stays on its own.
  assert.equal(sliceSheet(img, { maxMerge: 2 })[0]?.length, 3);
});

test("two row bands, each split into its frames; a detached speck joins the nearest band", () => {
  const img = sheet(30, 30, [
    [1, 1, 6, 8],
    [10, 1, 6, 8],
    [20, 1, 6, 8],
    [12, 11, 2, 1], // a speck two rows below the first band
    [1, 18, 6, 10],
    [12, 18, 6, 10],
  ]);
  const bands = sliceSheet(img);
  assert.deepEqual(
    bands.map((b) => b.length),
    [3, 2],
  );
  assert.deepEqual(bands[0]?.[1], { x: 10, y: 1, w: 6, h: 11 });
  assert.deepEqual(bands[1]?.[1], { x: 12, y: 18, w: 6, h: 10 });
});

test("keyTopLeft clears a flat background so the frames can be found", () => {
  const img = sheet(
    16,
    8,
    [
      [1, 1, 5, 6],
      [9, 1, 5, 6],
    ],
    0x00ff00ff,
    0x336699ff,
  );
  assert.deepEqual(sliceSheet(img), [[{ x: 0, y: 0, w: 16, h: 8 }]]);
  const keyed = keyTopLeft(img);
  assert.equal(keyed.data.readUInt32BE(0), 0);
  assert.equal(keyed.data.readUInt32BE((1 * 16 + 1) * 4), 0x00ff00ff);
  assert.equal(sliceSheet(keyed)[0]?.length, 2);
});

test("unityRects reads a .meta file's sprite rects, measured from the bottom", () => {
  const meta = [
    "  spriteSheet:",
    "    sprites:",
    "    - name: Walk0000",
    "      rect:",
    "        serializedVersion: 2",
    "        x: 1",
    "        y: 824",
    "        width: 103",
    "        height: 199",
    "      outline:",
    "      - - {x: -22, y: 65}",
    "    - name: Walk0001",
    "      rect:",
    "        serializedVersion: 2",
    "        x: 106",
    "        y: 0",
    "        width: 100",
    "        height: 202",
  ].join("\n");
  const rects = unityRects(meta, 1024);
  assert.deepEqual([...rects.keys()], ["Walk0000", "Walk0001"]);
  assert.deepEqual(rects.get("Walk0000"), { x: 1, y: 1, w: 103, h: 199 });
  assert.deepEqual(rects.get("Walk0001"), { x: 106, y: 822, w: 100, h: 202 });
});
