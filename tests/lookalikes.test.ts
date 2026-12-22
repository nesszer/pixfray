// The random character pick for chatters without a chosen one (src/served/lookalikes.ts): recolour families and
// the fallbacks when the stage is full of them.
// Run with: node --import ./tests/register.ts --test tests/lookalikes.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { LOOKALIKES, familyOf, pickAvatar } from "../src/served/lookalikes.ts";

// Return type: under Workers + Node types, Buffer's toString(encoding) resolves to Uint8Array's toString()
// (the same note as tests/content.test.ts), so the signature names the call made here.
const read = (p: string): { toString(encoding: BufferEncoding): string } =>
  readFileSync(new NodeURL(p, import.meta.url));
// as: the catalog is generated JSON; these tests read only id and custom
const catalog = JSON.parse(read("../public/assets/characters.json").toString("utf8")) as {
  id: string;
  custom?: boolean;
}[];
const builtIn = catalog.filter((c) => !c.custom).map((c) => c.id);

/** rand values spread over [0, 1), so each test tries every slot of a short list. */
const rands = Array.from({ length: 50 }, (_, n) => n / 50);

test("every look-alike id is a built-in character in exactly one family of 2 or more", () => {
  const seen = new Set<string>();
  for (const family of LOOKALIKES) {
    assert.ok(family.length >= 2, `${family.join(",")} has one member`);
    for (const id of family) {
      assert.ok(builtIn.includes(id), `${id} is not a built-in character`);
      assert.ok(!seen.has(id), `${id} is in two families`);
      seen.add(id);
    }
  }
});

test("familyOf groups a family and keeps other ids apart", () => {
  assert.equal(familyOf("red-samurai"), familyOf("blue-samurai"));
  assert.notEqual(familyOf("red-samurai"), familyOf("pixel-blue"));
  assert.notEqual(familyOf("adventurer"), familyOf("female"));
  assert.equal(familyOf("adventurer"), familyOf("adventurer"));
});

test("pickAvatar skips every family with a member on stage while a free one exists", () => {
  const ids = ["pixel-blue", "pixel-green", "npp-gold", "npp-mint", "red-samurai", "blue-samurai", "adventurer"];
  // All families but the samurai one are on stage, each through one member.
  const onStage = ["pixel-green", "npp-mint", "adventurer"];
  for (const r of rands) {
    const id = pickAvatar(ids, onStage, () => r);
    assert.ok(id === "red-samurai" || id === "blue-samurai", `rand ${r} picked ${id}`);
  }
  const picked = new Set(rands.map((r) => pickAvatar(ids, onStage, () => r)));
  assert.deepEqual([...picked].sort(), ["blue-samurai", "red-samurai"]);
});

test("pickAvatar falls back to an unused id, then to any id, and to undefined with no ids", () => {
  const ids = ["pixel-blue", "pixel-green", "adventurer"];
  for (const r of rands)
    assert.equal(
      pickAvatar(ids, ["pixel-blue", "adventurer"], () => r),
      "pixel-green",
    );
  const all = new Set(rands.map((r) => pickAvatar(ids, ids, () => r)));
  assert.deepEqual([...all].sort(), [...ids].sort());
  assert.equal(
    pickAvatar([], ["adventurer"], () => 0.5),
    undefined,
  );
  assert.equal(
    pickAvatar([], [], () => 0.5),
    undefined,
  );
  // rand() may return a value just under 1; the pick stays in the list.
  assert.equal(
    pickAvatar(["adventurer"], [], () => 0.999999999),
    "adventurer",
  );
});

test("with every built-in id and 50 on stage, the pick is still a free family", () => {
  assert.ok(builtIn.length > 100, `catalog has ${builtIn.length} built-in ids`);
  const onStage = builtIn.slice(0, 50);
  const families = new Set(onStage.map(familyOf));
  for (const r of rands) {
    const id = pickAvatar(builtIn, onStage, () => r);
    assert.ok(id !== undefined && !families.has(familyOf(id)), `rand ${r} picked ${id}`);
  }
});
