// The weekly crown on the overlay (src/served/crown.ts), its snapshot field, and the Ranks crown race parser.
import test from "node:test";
import assert from "node:assert/strict";
import { crownPlace, sizeHead } from "../src/served/crown.ts";
import { parseArenaSnapshot, parseCrown } from "../src/served/parse.ts";
import { parseCrownBoard } from "../src/parse.ts";

test("the crown sits on the head: centred on it, one cell wider each side, two rows down over it", () => {
  // a 100 x 200 frame drawn at (-50, -200) with a 44 px wide head whose top is 20 px down
  const { px, x, y } = crownPlace({ top: 0.1, left: 0.28, right: 0.72 }, -50, -200, 100, 200);
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
  near(px, 4);
  near(x + (13 * px) / 2, 0);
  near(y + 6 * px, -180 + 2 * px);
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
