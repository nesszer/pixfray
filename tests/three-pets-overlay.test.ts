// Overlay tests for pet spots: the spot layout, hat and crown clearance, and the look queue entry.
// Run with: node --import ./tests/register.ts --test tests/three-pets-overlay.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { PET_SPOT_IDS, DEFAULT_PET_SPOTS, petSpotLayout } from "../src/served/pets.ts";
import { hatTopY } from "../src/served/hats.ts";
import { crownPlace } from "../src/served/crown.ts";
import { lookOf } from "../src/served/look-queue.ts";
import {
  MAX_PET_SLOTS,
  MAX_MORE_PETS,
  PET_ID_MAX,
  PET_SPOT_IDS as SERVER_PET_SPOT_IDS,
  DEFAULT_PET_SPOTS as SERVER_DEFAULT_PET_SPOTS,
} from "../server/pet-ids.ts";
import type { ArenaProfile } from "../src/served/parse.ts";
import { must } from "./fakes.ts";

const SIZE = 64;
const WIDTH = 400;
const HEAD = { cx: 200, w: 40, neckY: 120 };
const TOP_CLEAR = 90;
const FLOOR = ["behind", "front", "far"];
const NEAR = 1e-9;
const near = (a: number, b: number) => Math.abs(a - b) < NEAR;

test("pet spot ids and defaults match the server constants", () => {
  assert.equal(MAX_PET_SLOTS, 3);
  assert.equal(MAX_MORE_PETS, 2);
  assert.equal(PET_ID_MAX, 48);
  assert.deepEqual(PET_SPOT_IDS, SERVER_PET_SPOT_IDS);
  assert.deepEqual(DEFAULT_PET_SPOTS, SERVER_DEFAULT_PET_SPOTS);
  assert.deepEqual([...PET_SPOT_IDS], ["behind", "front", "shoulder", "head", "above", "far"]);
  assert.deepEqual([...DEFAULT_PET_SPOTS], ["behind", "front", "shoulder"]);
});

test("one pet at behind keeps today's offset and mirrors with the fighter", () => {
  const lead = must(petSpotLayout(1, { x: 200, y: 500, direction: 1, size: SIZE, width: WIDTH }).pets[0]);
  assert.equal(lead.spot, "behind");
  assert.ok(near(lead.x, 200 - 0.55 * SIZE));
  assert.equal(lead.baseY, 500);
  assert.equal(lead.height, 0.42 * SIZE);
  assert.equal(lead.layer, "back");
  assert.equal(lead.clock, 0);
  assert.equal(lead.moving, true);
  const out = must(petSpotLayout(1, { x: 200, y: 500, direction: 1, size: SIZE, width: WIDTH }));
  assert.equal(out.overheadLift, 0);
  const mirror = must(petSpotLayout(1, { x: 200, y: 500, direction: -1, size: SIZE, width: WIDTH }).pets[0]);
  assert.ok(near(mirror.x, 200 + 0.55 * SIZE));
  // at the edges too: one pet walking behind is drawn exactly where it was before packs
  const edge = must(petSpotLayout(1, { x: 20, y: 500, direction: 1, size: SIZE, width: WIDTH }).pets[0]);
  assert.ok(near(edge.x, 20 - 0.55 * SIZE));
  const rightEdge = must(petSpotLayout(1, { x: WIDTH - 20, y: 500, direction: -1, size: SIZE, width: WIDTH }).pets[0]);
  assert.ok(near(rightEdge.x, WIDTH - 20 + 0.55 * SIZE));
  // a chosen spot with no room moves inside
  const chosen = must(
    petSpotLayout(1, { x: 20, y: 500, direction: -1, size: SIZE, width: WIDTH, spots: ["front"] }).pets[0],
  );
  assert.ok(chosen.x >= 0.25 * SIZE - NEAR);
});

test("a floor pet at an edge moves to shoulder past a close floor pet, and a duel pack never crosses to the front", () => {
  // Tight stage: the front pet is out of bounds and mirroring would land within 0.36 * size of the behind pet,
  // but shoulder is not a floor spot, so sharing that horizontal space does not block it.
  const tight = must(
    petSpotLayout(3, { x: 50, y: 300, direction: 1, size: 40, width: 80, spots: ["behind", "front", "far"] }),
  );
  assert.ok(tight.pets.some((p) => p.spot === "shoulder"));
  // In a duel at the edge the behind pet must not mirror onto the front side toward the opponent.
  const duel = must(
    petSpotLayout(2, { x: 20, y: 500, direction: 1, size: SIZE, width: WIDTH, spots: ["behind", "far"], inDuel: true }),
  );
  for (const p of duel.pets) {
    assert.ok(p.x >= 0.25 * SIZE - NEAR && p.x <= WIDTH - 0.25 * SIZE + NEAR, p.spot);
    assert.ok(p.x <= 20, p.spot);
  }
});

// The exact place of each spot, for the fighter at x 200 with the head and clearance used below.
const EXPECT: Record<
  string,
  (d: 1 | -1) => { x: number; baseY: number; height: number; layer: string; clock: number; moving?: boolean }
> = {
  behind: (d) => ({ x: 200 - d * 0.55 * SIZE, baseY: 300, height: 0.42 * SIZE, layer: "back", clock: 0, moving: true }),
  far: (d) => ({ x: 200 - d * 1.12 * SIZE, baseY: 300, height: 0.38 * SIZE, layer: "back", clock: 220, moving: true }),
  front: (d) => ({
    x: 200 + d * 0.58 * SIZE,
    baseY: 300,
    height: 0.38 * SIZE,
    layer: "front",
    clock: 140,
    moving: true,
  }),
  shoulder: (d) => ({
    x: HEAD.cx - d * Math.max(0.28 * SIZE, 0.52 * HEAD.w),
    baseY: HEAD.neckY + 0.04 * SIZE,
    height: 0.3 * SIZE,
    layer: "front",
    clock: 90,
    moving: false,
  }),
  head: () => ({ x: HEAD.cx, baseY: TOP_CLEAR, height: 0.3 * SIZE, layer: "front", clock: 170, moving: false }),
  above: () => ({ x: HEAD.cx, baseY: TOP_CLEAR - 0.22 * SIZE, height: 0.34 * SIZE, layer: "front", clock: 260 }),
};

test("every spot places its pet at the documented place in both directions", () => {
  for (const d of [1, -1] as const) {
    for (const spot of PET_SPOT_IDS) {
      const out = petSpotLayout(1, {
        x: 200,
        y: 300,
        direction: d,
        size: SIZE,
        width: WIDTH,
        spots: [spot],
        head: HEAD,
        topClearY: TOP_CLEAR,
      });
      const p = must(out.pets[0]);
      const want = must(EXPECT[spot])(d);
      assert.equal(p.spot, spot);
      assert.ok(near(p.x, want.x), spot + " x " + d);
      assert.ok(near(p.baseY, want.baseY), spot + " baseY " + d);
      assert.ok(near(p.height, want.height), spot + " height " + d);
      assert.equal(p.layer, want.layer, spot);
      assert.equal(p.clock, want.clock, spot);
      if (want.moving !== undefined) assert.equal(p.moving, want.moving, spot);
    }
  }
});

test("two and three pets default to behind-front and behind-front-shoulder", () => {
  const two = must(
    petSpotLayout(2, { x: 200, y: 300, direction: 1, size: SIZE, width: WIDTH, head: HEAD, topClearY: TOP_CLEAR }),
  );
  assert.deepEqual(
    two.pets.map((p) => p.spot),
    ["behind", "front"],
  );
  const three = must(
    petSpotLayout(3, { x: 200, y: 300, direction: 1, size: SIZE, width: WIDTH, head: HEAD, topClearY: TOP_CLEAR }),
  );
  assert.deepEqual(
    three.pets.map((p) => p.spot),
    ["behind", "shoulder", "front"], // the order they are drawn in
  );
  assert.equal(three.overheadLift, 0);
});

test("back pets draw far before behind and front pets draw shoulder, head, above, front", () => {
  const back = must(
    petSpotLayout(2, {
      x: 200,
      y: 300,
      direction: 1,
      size: SIZE,
      width: WIDTH,
      spots: ["behind", "far"],
      head: HEAD,
      topClearY: TOP_CLEAR,
    }),
  );
  assert.deepEqual(
    back.pets.filter((p) => p.layer === "back").map((p) => p.spot),
    ["far", "behind"],
  );
  const front = must(
    petSpotLayout(3, {
      x: 200,
      y: 300,
      direction: 1,
      size: SIZE,
      width: WIDTH,
      spots: ["front", "above", "head"],
      head: HEAD,
      topClearY: TOP_CLEAR,
    }),
  );
  assert.deepEqual(
    front.pets.filter((p) => p.layer === "front").map((p) => p.spot),
    ["head", "above", "front"],
  );
  assert.equal(front.overheadLift > 0, true);
});

test("a pet on the head or above lifts the overhead UI clear of the pets", () => {
  const out = must(
    petSpotLayout(2, {
      x: 200,
      y: 300,
      direction: 1,
      size: SIZE,
      width: WIDTH,
      spots: ["head", "above"],
      head: HEAD,
      topClearY: TOP_CLEAR,
    }),
  );
  const highest = Math.min(...out.pets.map((p) => p.baseY - p.height));
  assert.ok(out.overheadLift > 0);
  assert.ok(300 - SIZE - out.overheadLift <= highest - 6 + NEAR);
});

test("head and above sit on a wizard hat, a halo and the weekly crown with no overlap", () => {
  const head = { top: 0.1, left: 0.3, right: 0.7 };
  const bare = hatTopY("none", head, 0, 0, 64, 64);
  assert.equal(bare, 0.1 * 64);
  assert.ok(hatTopY("wizard", head, 0, 0, 64, 64) < bare);
  assert.ok(hatTopY("halo", head, 0, 0, 64, 64) < bare);
  const crown = crownPlace(head, 0, 0, 64, 64);
  assert.ok(crown.y < bare);
  for (const top of [hatTopY("wizard", head, 0, 0, 64, 64), hatTopY("halo", head, 0, 0, 64, 64), crown.y]) {
    const out = must(
      petSpotLayout(2, {
        x: 200,
        y: 300,
        direction: 1,
        size: SIZE,
        width: WIDTH,
        spots: ["head", "above"],
        head: HEAD,
        topClearY: top,
      }),
    );
    const headPet = must(out.pets[0]);
    const abovePet = must(out.pets[1]);
    assert.ok(near(headPet.baseY, top), "head pet sits on the top " + top);
    assert.ok(near(abovePet.baseY, headPet.baseY - headPet.height - 0.1 * SIZE), "above clears the head pet");
    assert.ok(out.overheadLift > 0);
  }
});

test("pets stay between a quarter size and the width minus a quarter size at both edges", () => {
  const cases: [number, number][] = [
    [WIDTH, 20],
    [WIDTH, WIDTH - 20],
    [100, 20],
    [100, 80],
  ];
  for (const [width, x] of cases) {
    for (const d of [1, -1] as const) {
      const out = must(
        petSpotLayout(3, {
          x,
          y: 300,
          direction: d,
          size: SIZE,
          width,
          spots: ["behind", "front", "far"],
          head: { cx: x, w: 40, neckY: 260 },
          topClearY: TOP_CLEAR,
        }),
      );
      for (const p of out.pets) {
        assert.ok(p.x >= 0.25 * SIZE - NEAR, p.spot + " left " + x + " " + width);
        assert.ok(p.x <= width - 0.25 * SIZE + NEAR, p.spot + " right " + x + " " + width);
      }
      const spots = out.pets.map((p) => p.spot);
      assert.equal(new Set(spots).size, spots.length, "no shared spot");
      const floor = out.pets.filter((p) => FLOOR.includes(p.spot));
      for (let i = 0; i < floor.length; i++) {
        for (let j = i + 1; j < floor.length; j++) {
          assert.ok(Math.abs(must(floor[i]).x - must(floor[j]).x) >= 0.36 * SIZE - NEAR, "floor pets apart");
        }
      }
    }
  }
});

test("a close neighbour behind pulls far inward or moves it to a free spot", () => {
  const open = must(
    petSpotLayout(3, {
      x: 200,
      y: 300,
      direction: 1,
      size: SIZE,
      width: WIDTH,
      spots: ["behind", "front", "far"],
      head: HEAD,
      topClearY: TOP_CLEAR,
      behindGap: 1.5 * SIZE,
    }),
  );
  const far = must(open.pets.find((p) => p.spot === "far"));
  assert.ok(near(200 - far.x, SIZE), "half a body short of the neighbour");
  const crowd = must(
    petSpotLayout(3, {
      x: 200,
      y: 300,
      direction: 1,
      size: SIZE,
      width: WIDTH,
      spots: ["behind", "front", "far"],
      head: HEAD,
      topClearY: TOP_CLEAR,
      behindGap: 0.7 * SIZE,
    }),
  );
  assert.ok(crowd.pets.every((p) => p.spot !== "far"));
  const moved = must(crowd.pets.find((p) => p.spot !== "behind" && p.spot !== "front"));
  assert.ok(["shoulder", "above", "head"].includes(moved.spot));
});

test("in a duel the front pet moves off the front", () => {
  const calm = petSpotLayout(2, {
    x: 200,
    y: 300,
    direction: 1,
    size: SIZE,
    width: WIDTH,
    head: HEAD,
    topClearY: TOP_CLEAR,
  });
  const duel = must(
    petSpotLayout(2, {
      x: 200,
      y: 300,
      direction: 1,
      size: SIZE,
      width: WIDTH,
      head: HEAD,
      topClearY: TOP_CLEAR,
      inDuel: true,
    }),
  );
  assert.ok(calm.pets.some((p) => p.spot === "front"));
  assert.equal(duel.pets.length, 2);
  assert.ok(duel.pets.every((p) => p.spot !== "front"));
});

test("lookOf copies pet spots and defaults to an empty list", () => {
  const profile: ArenaProfile = {
    avatar: "player",
    color: "#aabbcc",
    defaultAbility: "heal",
    pet: "fox",
    morePets: ["owl"],
    morePetTiers: ["epic"],
    petSpots: ["front", "head"],
  };
  const look = lookOf(profile, "alice");
  assert.deepEqual(look.petSpots, ["front", "head"]);
  assert.notEqual(look.petSpots, profile.petSpots);
  const bare: ArenaProfile = {
    avatar: "player",
    color: "#aabbcc",
    defaultAbility: "heal",
    pet: "fox",
    morePets: [],
    morePetTiers: [],
  };
  assert.deepEqual(lookOf(bare, "alice").petSpots, []);
});
