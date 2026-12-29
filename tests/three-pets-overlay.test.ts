// Overlay tests for three pets: the pack layout and the look queue entry.
// Run with: node --import ./tests/register.ts --test tests/three-pets-overlay.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { petPackLayout } from "../src/served/pets.ts";
import { lookOf } from "../src/served/look-queue.ts";
import type { ArenaProfile } from "../src/served/parse.ts";
import { must } from "./fakes.ts";

const SIZE = 64;
const WIDTH = 400;

test("pack layout: one pet sits at offset 0.55 and its x is set by the direction", () => {
  const lead = must(petPackLayout(1, { x: 200, direction: 1, size: SIZE, width: WIDTH })[0]);
  assert.equal(lead.offset, 0.55);
  assert.equal(lead.height, 0.42);
  assert.equal(lead.clock, 0);
  assert.equal(lead.x, 200 - 0.55 * SIZE);
  const mirror = must(petPackLayout(1, { x: 200, direction: -1, size: SIZE, width: WIDTH })[0]);
  assert.equal(mirror.x, 200 + 0.55 * SIZE);
});

test("pack layout: two pets stack at offsets 0.55 and 1.07 with heights 0.42 and 0.39", () => {
  const pets = petPackLayout(2, { x: 200, direction: 1, size: SIZE, width: WIDTH });
  assert.deepEqual(
    pets.map((p) => p.offset),
    [0.55, 1.07],
  );
  assert.deepEqual(
    pets.map((p) => p.height),
    [0.42, 0.39],
  );
});

test("pack layout: three pets stack with clocks 0, 190 and 380 ms", () => {
  const pets = petPackLayout(3, { x: 200, direction: 1, size: SIZE, width: WIDTH });
  assert.deepEqual(
    pets.map((p) => p.offset),
    [0.55, 1.07, 1.55],
  );
  assert.deepEqual(
    pets.map((p) => p.height),
    [0.42, 0.39, 0.36],
  );
  assert.deepEqual(
    pets.map((p) => p.clock),
    [0, 190, 380],
  );
});

test("pack layout: in a crowd the lead keeps its offset and each follower steps at least 0.36 up", () => {
  const pets = petPackLayout(3, { x: 200, direction: 1, size: SIZE, width: WIDTH, avail: SIZE });
  assert.equal(must(pets[0]).offset, 0.55);
  for (let i = 1; i < pets.length; i++) {
    assert.ok(must(pets[i]).offset - must(pets[i - 1]).offset > 0.359, "step " + i);
  }
});

test("pack layout: a lead near the left edge is clamped inside the frame", () => {
  const pets = petPackLayout(3, { x: 30, direction: 1, size: SIZE, width: WIDTH });
  assert.equal(must(pets[0]).x, 16);
  for (const p of pets) {
    assert.ok(p.x >= 16 && p.x <= 384, "x " + p.x + " outside [16,384]");
  }
});

test("pack layout: a pack near the right edge is clamped to 384; a single pet stays where it always was", () => {
  const pack = petPackLayout(3, { x: 370, direction: -1, size: SIZE, width: WIDTH });
  assert.equal(must(pack[0]).x, 384);
  const single = petPackLayout(1, { x: 370, direction: -1, size: SIZE, width: WIDTH });
  assert.equal(must(single[0]).x, 370 + 0.55 * SIZE, "one pet draws exactly as before");
});

test("look queue: lookOf carries the lead and follower pets with their tiers", () => {
  const profile: ArenaProfile = {
    username: "alice",
    registered: true,
    pet: "fox",
    petTier: "rare",
    morePets: ["owl", "dragon"],
    morePetTiers: ["epic", "legendary"],
  };
  const look = lookOf(profile);
  assert.deepEqual(look.morePets, ["owl", "dragon"]);
  assert.deepEqual(look.morePetTiers, ["epic", "legendary"]);
});
