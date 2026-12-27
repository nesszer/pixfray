// The weekly crown on the overlay (src/served/crown.ts), its snapshot field, and the Ranks crown race parser.
import test from "node:test";
import assert from "node:assert/strict";
import { crownLift, crownPixel } from "../src/served/crown.ts";
import { parseArenaSnapshot, parseCrown } from "../src/served/parse.ts";
import { parseCrownBoard } from "../src/parse.ts";

test("the crown sprite scales with the stage and never drops below 2 px a cell", () => {
  assert.equal(crownPixel(60), 3.2);
  assert.equal(crownPixel(120), 6.4);
  assert.equal(crownPixel(1), 2);
});

test("the die and floating text move up by the crown's height and a gap", () => {
  assert.equal(crownLift(60), 28); // six cells of 3.2 px, rounded up, and 8 px
  assert.equal(crownLift(1), 20);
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
