// knownHat (server/upgrades.ts): only a string hat id from the catalog is known; anything else (null, undefined, a number) is not.
import test from "node:test";
import assert from "node:assert/strict";
import { knownHat } from "../server/upgrades.ts";

test("knownHat is false for anything that is not a string hat id", () => {
  assert.equal(knownHat(null), false);
  assert.equal(knownHat(undefined), false);
  assert.equal(knownHat(42), false);
  assert.equal(knownHat({}), false);
});

test("knownHat is true for the empty id of the No hat entry, which is a real hat", () => {
  assert.equal(knownHat(""), true);
});
