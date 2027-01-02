// The look's part keys (src/look-key.ts): a changed body or pet picture under the same id, a pet picture still
// loading, and pet colour or module readiness each name a different part, so src/fighter3d.ts rebuilds just that one.
import test from "node:test";
import assert from "node:assert/strict";
import { bodyLookKey, lookKeys, petLookKey } from "../src/look-key.ts";

const body = (over: Partial<Parameters<typeof bodyLookKey>[0]> = {}) =>
  bodyLookKey({
    id: "kai",
    url: "/assets/kai.png",
    hat: "crown",
    recolor: "gold",
    accessory: "wings",
    hats: true,
    cosmetics: true,
    ...over,
  });
const pet = (
  over: Partial<Parameters<typeof petLookKey>[0]> = {},
  opts: Partial<Parameters<typeof petLookKey>[1]> = {},
) =>
  petLookKey(
    { id: "cat", tier: "rare", url: "/api/pets/ch/cat", ...over },
    { petColor: "gold", pets: true, ready: true, ...opts },
  );

test("a changed uploaded sprite under the same id gets a new body key", () => {
  assert.notEqual(body({ url: "/api/assets/ch/p1?v=1" }), body({ url: "/api/assets/ch/p1?v=2" }));
});

test("a changed uploaded pet picture under the same id gets a new pet key", () => {
  assert.notEqual(pet({ url: "/api/pets/ch/p1?v=1" }), pet({ url: "/api/pets/ch/p1?v=2" }));
});

test("a pet picture still loading differs until it is ready", () => {
  assert.notEqual(pet({}, { ready: false }), pet({}, { ready: true }));
});

test("body parts ignore pet colour and pet parts ignore the hat", () => {
  assert.equal(body(), body({ hat: "crown" }));
  assert.notEqual(pet({}, { petColor: "gold" }), pet({}, { petColor: "ice" }));
  assert.equal(pet(), pet());
});

test("lookKeys: a hat changes the body only, an arriving pet picture changes that pet only", () => {
  const entry = { id: "kai", url: "/assets/kai.png" },
    pets = [{ id: "cat" }, { id: "p1", url: "/api/pets/ch/p1" }],
    have = { hats: true, cosmetics: true, pets: true };
  const before = lookKeys(entry, "", {}, pets, have, () => false),
    hat = lookKeys(entry, "crown", {}, pets, have, () => false),
    arrived = lookKeys(entry, "", {}, pets, have, () => true);
  assert.notEqual(hat.bodyKey, before.bodyKey);
  assert.deepEqual(hat.petKeys, before.petKeys);
  assert.equal(arrived.bodyKey, before.bodyKey);
  assert.equal(arrived.petKeys[0], before.petKeys[0]);
  assert.notEqual(arrived.petKeys[1], before.petKeys[1]);
  assert.notEqual(arrived.key, before.key);
});
