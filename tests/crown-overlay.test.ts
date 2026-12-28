// The weekly crown on the overlay (src/served/crown.ts), its snapshot field, and the Ranks crown race parser.
import test from "node:test";
import assert from "node:assert/strict";
import { CHAMPION_TITLE, clampLabelX, crownPlace, drawCrown, sizeHead } from "../src/served/crown.ts";
import type { Head } from "../src/served/hats.ts";
import { TITLES } from "../src/served/cosmetics.ts";
import { parseArenaSnapshot, parseCrown } from "../src/served/parse.ts";
import { parseCrownBoard } from "../src/parse.ts";

test("the crown sits on the head: centred on it, two cells wider each side, bottom two rows down", () => {
  // a 100 x 200 frame drawn at (-50, -200) with a 44 px wide head whose top is 20 px down
  const { px, x, y } = crownPlace({ top: 0.1, left: 0.28, right: 0.72 }, -50, -200, 100, 200);
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
  near(px, 4);
  near(x + (15 * px) / 2, 0);
  near(y + 8 * px, -180 + 2 * px);

  const rects: { x: number; y: number; w: number; h: number }[] = [];
  const canvas = {
    fillStyle: "",
    fillRect(rx: number, ry: number, rw: number, rh: number) {
      rects.push({ x: rx, y: ry, w: rw, h: rh });
    },
  };
  // as: a stub with only the members drawGrid touches
  const ctx = canvas as unknown as CanvasRenderingContext2D;
  // as: stands in for the sprite sheet; the head hint means its pixels are never read
  const sheet = {} as CanvasImageSource;
  const hint: Head = { top: 0.1, left: 0.28, right: 0.72 };
  const frame = { x: 0, y: 0, w: 100, h: 200 };
  const standing = { image: sheet, frame };
  drawCrown(ctx, "crown", sheet, frame, -50, -200, 100, 200, hint, standing, 0);
  assert.ok(rects.length > 0, "the crown paints pixels");
  const minX = Math.min(...rects.map((r) => r.x));
  const maxX = Math.max(...rects.map((r) => r.x + r.w));
  const minY = Math.min(...rects.map((r) => r.y));
  const maxY = Math.max(...rects.map((r) => r.y + r.h));
  assert.ok(Math.abs(minX - x) < 1e-6, "the crown starts at its left edge");
  assert.ok(maxX >= x + 15 * px - 1e-6, "the crown reaches its right edge");
  assert.ok(maxX <= x + 15 * px + 1, "the crown does not overshoot its right edge");
  assert.ok(Math.abs(minY - y) < 1e-6, "the crown starts at its top edge");
  assert.ok(maxY >= y + 8 * px - 1e-6, "the crown reaches its bottom edge");
  assert.ok(maxY <= y + 8 * px + 1, "the crown does not overshoot its bottom edge");
});

test("the weekly champion's tag reads WEEKLY CHAMPION, apart from the ordinary Champion title", () => {
  assert.equal(CHAMPION_TITLE, "WEEKLY CHAMPION");
  assert.equal(TITLES.champion, "Champion");
  assert.notEqual(CHAMPION_TITLE, TITLES.champion);
});

test("a tag wider than the name stays on screen at both edges and centred in the middle", () => {
  const nameW = 60;
  const tagW = 140;
  const span = Math.max(nameW, tagW);
  const width = 1920;
  for (const x of [0, width]) {
    const cx = clampLabelX(x, span, width);
    assert.ok(Number.isInteger(cx), `${cx} is not a whole pixel`);
    assert.ok(cx - span / 2 >= 0, `left edge of ${cx} is off the screen`);
    assert.ok(cx + span / 2 <= width, `right edge of ${cx} is off the screen`);
  }
  assert.equal(clampLabelX(960, span, width), 960);
  // a stage narrower than the tag: centred, never pushed off
  assert.equal(clampLabelX(10, 140, 120), Math.round(120 / 2));
});

test("the weekly crown glow is one cached sprite, blitted upright at whole pixels, never below the feet", () => {
  const made: { fills: number; canvas: unknown; getContext: () => unknown }[] = [];
  class StubCanvas {
    fills = 0;
    canvas: unknown = this;
    constructor(w: number, h: number) {
      void w;
      void h;
      made.push(this);
    }
    getContext() {
      return this;
    }
    fillRect() {
      this.fills++;
    }
  }
  // the test process has no OffscreenCanvas: install the stub for this test only, and remove it after
  const had = Reflect.get(globalThis, "OffscreenCanvas");
  Reflect.set(globalThis, "OffscreenCanvas", StubCanvas);
  try {
    const stage = { globalAlpha: 0.5, imageSmoothingEnabled: true };
    const blits: { sprite: unknown; x: number; y: number; w: number; h: number; smoothing: boolean }[] = [];
    const ctx = Object.assign(stage, {
      drawImage(sprite: unknown, x: number, y: number, w: number, h: number) {
        blits.push({ sprite, x, y, w, h, smoothing: stage.imageSmoothingEnabled });
      },
    });
    // as: a stub with only the members drawCrown touches
    const canvas = ctx as unknown as CanvasRenderingContext2D;
    // as: stands in for the sprite sheet; the head hint means its pixels are never read
    const sheet = {} as CanvasImageSource;
    const hint: Head = { top: 0.1, left: 0.28, right: 0.72 };
    const frame = { x: 0, y: 0, w: 40, h: 60 };
    const standing = { image: sheet, frame };
    const glow = (dx: number, dy: number, dw: number, dh: number, smoothing: boolean) => {
      stage.imageSmoothingEnabled = smoothing;
      const before = blits.length;
      drawCrown(canvas, "glow", sheet, frame, dx, dy, dw, dh, hint, standing, 0);
      assert.equal(blits.length, before + 1, "one blit per frame");
      assert.equal(stage.imageSmoothingEnabled, smoothing, "smoothing restored afterward");
      assert.equal(stage.globalAlpha, 0.5, "globalAlpha restored afterward");
      const blit = blits[blits.length - 1];
      if (!blit) throw new Error("one blit per frame");
      return blit;
    };
    const small = glow(-30, -60, 60, 60, true);
    const large = glow(-72, -144, 144, 144, true);
    const off = glow(-30, -60, 60, 60, false);

    assert.equal(made.length, 1, "one offscreen sprite for every call");
    const sprite = made[0];
    if (!sprite) throw new Error("one offscreen sprite for every call");
    assert.ok(sprite.fills > 1, "the pixel halo is drawn from multiple pixel cells, not one rect");
    for (const b of [small, large, off]) {
      assert.equal(b.sprite, sprite.canvas, "the same cached sprite each time");
      assert.ok(b.h > b.w, "the glow halo is blitted upright");
      assert.equal(b.smoothing, false, "smoothing is off during the blit");
      for (const v of [b.x, b.y, b.w, b.h]) assert.ok(Number.isInteger(v), `${v} is not a whole pixel`);
      assert.ok(b.w > 0 && b.h > 0, "the blit has a size");
    }
    assert.ok(large.w > small.w, "the glow scales up at duel size");
    assert.ok(small.y + small.h <= -60 + 60, "default glow ends at or above the feet");
    assert.ok(large.y + large.h <= -144 + 144, "duel glow ends at or above the feet");
  } finally {
    if (had === undefined) Reflect.deleteProperty(globalThis, "OffscreenCanvas");
    else Reflect.set(globalThis, "OffscreenCanvas", had);
  }
});

test("the crown keeps one size in every pose: raised arms don't grow it and a fallen head doesn't shrink it", () => {
  assert.deepEqual(sizeHead({ top: 0.1, left: 0, right: 1 }, 0.5), { top: 0.1, left: 0.25, right: 0.75 });
  assert.deepEqual(sizeHead({ top: 0.5, left: 0.5, right: 0.5 }, 0.5), { top: 0.5, left: 0.25, right: 0.75 });
});

test("a snapshot without a crown field has no champion", () => {
  assert.deepEqual(parseCrown(undefined), { championId: "" });
  assert.deepEqual(parseCrown({ championId: "u-knight" }), { championId: "u-knight" });
});

test("a malformed crown field is dropped to no champion and never fails the frame", () => {
  assert.deepEqual(parseCrown({ championId: 5 }), { championId: "" });
  assert.deepEqual(parseCrown("knight"), { championId: "" });
  const frame = parseArenaSnapshot({ crown: { championId: 5 } });
  assert.equal(frame.ok, true);
  assert.equal(frame.ok && frame.value.crown?.championId, "");
});

test("a snapshot's crown field carries the champion id through parseArenaSnapshot", () => {
  const frame = parseArenaSnapshot({ crown: { championId: "u-knight" } });
  assert.equal(frame.ok && frame.value.crown?.championId, "u-knight");
});

test("the crown race answer keeps its champion and drops rows that don't fit", () => {
  const board = parseCrownBoard({
    champion: { userId: "u1", username: "knight", displayName: "Knight", points: 21, wins: 7, losses: 0 },
    rows: [
      { userId: "u1", username: "knight", displayName: "Knight", points: 21, wins: 7, losses: 0 },
      { userId: "u2", username: "pixel" },
    ],
  });
  assert.equal(board.ok, true);
  assert.equal(board.ok && board.value.champion?.points, 21);
  assert.equal(board.ok && board.value.rows.length, 1);
});

test("an empty race has no champion", () => {
  const board = parseCrownBoard({ champion: null, rows: [] });
  assert.equal(board.ok && board.value.champion, null);
});
