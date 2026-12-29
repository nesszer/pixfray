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

test("pack layout: a lead near the left edge flips the pack to the open side and keeps the pets apart", () => {
  const pets = petPackLayout(3, { x: 30, direction: 1, size: SIZE, width: WIDTH });
  assert.equal(must(pets[0]).x, 65.2);
  assert.deepEqual(
    pets.map((p) => p.x),
    [65.2, 98.48, 129.2],
  );
  for (const p of pets) {
    assert.ok(p.x >= 16 && p.x <= 384, "x " + p.x + " outside [16,384]");
  }
  for (let i = 1; i < pets.length; i++) {
    assert.ok(Math.abs(must(pets[i]).x - must(pets[i - 1]).x) >= 0.36 * SIZE - 1e-9, "gap " + i);
  }
});

test("pack layout: a pack near the right edge flips to the open side; a single pet stays where it always was", () => {
  const pack = petPackLayout(3, { x: 370, direction: -1, size: SIZE, width: WIDTH });
  assert.equal(must(pack[0]).x, 334.8);
  assert.deepEqual(
    pack.map((p) => p.x),
    [334.8, 301.52, 270.8],
  );
  for (const p of pack) {
    assert.ok(p.x >= 16 && p.x <= 384, "x " + p.x + " outside [16,384]");
  }
  for (let i = 1; i < pack.length; i++) {
    assert.ok(Math.abs(must(pack[i]).x - must(pack[i - 1]).x) >= 0.36 * SIZE - 1e-9, "gap " + i);
  }
  const single = petPackLayout(1, { x: 370, direction: -1, size: SIZE, width: WIDTH });
  assert.equal(must(single[0]).x, 370 + 0.55 * SIZE, "one pet draws exactly as before");
});

test("pack layout: a centred pack on an ultra-narrow stage anchors inside the frame, evenly spaced, lead on the fighter's side", () => {
  const pack = petPackLayout(3, { x: 50, direction: 1, size: SIZE, width: 100 });
  const gap = Math.min(0.36 * SIZE, (84 - 16) / 2);
  for (const p of pack) {
    assert.ok(p.x >= 16 && p.x <= 84, "x " + p.x + " outside [16,84]");
  }
  for (let i = 1; i < pack.length; i++) {
    assert.ok(Math.abs(must(pack[i]).x - must(pack[i - 1]).x) >= gap - 1e-9, "gap " + i);
  }
  assert.deepEqual(
    pack.map((p) => p.x),
    [16 + 2 * gap, 16 + gap, 16],
  );
  assert.equal(must(pack[2]).x, 16);
  assert.ok(
    must(pack[0]).x > must(pack[1]).x && must(pack[1]).x > must(pack[2]).x,
    "lead on the fighter's side of the anchor",
  );
});

test("pack layout: a flipped pack on an ultra-narrow stage anchors at the far edge, lead nearest the fighter", () => {
  const pack = petPackLayout(3, { x: 30, direction: 1, size: SIZE, width: 100 });
  const gap = Math.min(0.36 * SIZE, (84 - 16) / 2);
  for (const p of pack) {
    assert.ok(p.x >= 16 && p.x <= 84, "x " + p.x + " outside [16,84]");
  }
  for (let i = 1; i < pack.length; i++) {
    assert.ok(Math.abs(must(pack[i]).x - must(pack[i - 1]).x) >= gap - 1e-9, "gap " + i);
  }
  assert.deepEqual(
    pack.map((p) => p.x),
    [84 - 2 * gap, 84 - gap, 84],
  );
  assert.equal(must(pack[2]).x, 84);
  assert.ok(must(pack[0]).x < must(pack[1]).x && must(pack[1]).x < must(pack[2]).x);
  const nearest = pack.reduce((a, b) => (Math.abs(b.x - 30) < Math.abs(a.x - 30) ? b : a));
  assert.equal(nearest, must(pack[0]), "lead nearest to x = 30");
});

test("pack layout: a gap narrower than PET_MIN_STEP still anchors inside the frame, lead nearest the fighter", () => {
  const tight = petPackLayout(3, { x: 48, direction: 1, size: SIZE, width: 64 });
  const tightGap = (48 - 16) / 2;
  assert.deepEqual(
    tight.map((p) => p.x),
    [48, 32, 16],
  );
  for (const p of tight) {
    assert.ok(p.x >= 16 && p.x <= 48, "x " + p.x + " outside [16,48]");
  }
  for (let i = 1; i < tight.length; i++) {
    assert.ok(Math.abs(must(tight[i]).x - must(tight[i - 1]).x) >= tightGap - 1e-9, "gap " + i);
  }
  const nearest = tight.reduce((a, b) => (Math.abs(b.x - 48) < Math.abs(a.x - 48) ? b : a));
  assert.equal(nearest, must(tight[0]), "lead nearest to x = 48");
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
