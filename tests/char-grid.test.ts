import assert from "node:assert/strict";
import test from "node:test";
import { FIRST, charGroups, firstTiles, groupsOf, matchesChar } from "../src/dashboard/char-grid.ts";
import type { CharEntry } from "../src/dashboard/char-grid.ts";

const entry = (id: string, extra: Partial<CharEntry> = {}): CharEntry => ({ id, ...extra });
const many = Array.from({ length: 800 }, (_, i) =>
  entry("c" + i, { label: "Fighter " + i, custom: i >= 300, ...(i >= 300 ? { owner: "u1" } : {}) }),
);

test("a collapsed grid builds only the first 12 tiles plus the picked one, in catalog order", () => {
  assert.equal(FIRST, 12);
  assert.deepEqual(
    firstTiles(many, "c500").map((e) => e.id),
    [...many.slice(0, 12).map((e) => e.id), "c500"],
    "800 entries build 13 tiles, not all 800",
  );
  assert.equal(firstTiles(many, "c3").length, 12, "a picked tile already in the first 12 adds no tile");
  assert.deepEqual(
    firstTiles(many.slice(0, 5), "c2").map((e) => e.id),
    many.slice(0, 5).map((e) => e.id),
    "a short list keeps every tile",
  );
});

test("search and group filters read every entry, including names past the first 12", () => {
  const late = many[799];
  assert.ok(late);
  assert.equal(matchesChar(late, "  fighter 799 ", "all"), true, "search finds a late name by label");
  assert.equal(matchesChar(late, "c799", "all"), true, "search finds a late name by id");
  assert.equal(matchesChar(late, "fighter 12", "all"), false, "no partial false positive");
  assert.equal(matchesChar(late, "", "custom"), true, "group filter reads late custom entries");
  assert.equal(matchesChar(late, "", "all"), true);
  const builtin = entry("toon-robot", { label: "Robot" });
  assert.equal(matchesChar(builtin, "", "robots"), true);
  assert.equal(matchesChar(builtin, "robot", "robots"), true);
  assert.equal(matchesChar(builtin, "robot", "people"), false);
  assert.equal(matchesChar(builtin, "robot", "custom"), false);
});

test("the group row lists groups present in the list plus Channel originals when custom entries exist", () => {
  const builtin = entry("toon-robot", { label: "Robot" });
  assert.deepEqual(groupsOf(builtin), ["robots"]);
  assert.deepEqual(groupsOf(entry("c300", { custom: true })), ["custom"]);
  const groups = charGroups([builtin, entry("c300", { custom: true })]);
  assert.deepEqual(
    groups.map((g) => g.id),
    ["all", "robots", "custom"],
  );
  assert.deepEqual(
    charGroups([builtin]).map((g) => g.id),
    ["all", "robots"],
    "no Channel originals group without custom entries",
  );
});
