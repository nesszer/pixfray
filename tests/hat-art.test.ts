// The hat list (server/upgrades.ts) and the hat drawings (src/served/hats.ts) must stay in step.
import assert from "node:assert/strict";
import { test } from "node:test";
import { HATS as LIST } from "../server/upgrades.ts";
import { HATS as ART } from "../src/served/hats.ts";

test("every listed hat has a drawing and every drawing is listed, with unique ids and labels", () => {
  const ids = LIST.map((h) => h.id).filter(Boolean);
  assert.deepEqual(Object.keys(ART).sort(), [...ids].sort());
  assert.equal(new Set(ids).size, 41);
  assert.equal(new Set(LIST.map((h) => h.label.toLowerCase())).size, LIST.length);
});

test("the list runs from the easiest hat to the crown", () => {
  const wins = LIST.map((h) => h.wins);
  assert.deepEqual(
    wins,
    [...wins].sort((a, b) => a - b),
  );
  assert.equal(LIST.at(-1)?.id, "crown");
});

test("hat grids are rectangles, every letter has a color, and no two hats share a shape", () => {
  const shapes = new Set<string>();
  for (const [id, hat] of Object.entries(ART)) {
    const width = hat.rows[0]?.length ?? 0;
    for (const row of hat.rows) {
      assert.equal(row.length, width, id + " row width");
      for (const letter of row) assert.ok(letter === "." || hat.colors[letter], id + " color " + letter);
    }
    assert.ok(hat.span[0] >= 0 && hat.span[0] < hat.span[1] && hat.span[1] <= width, id + " span");
    shapes.add(hat.rows.map((row) => row.replace(/[^.]/g, "x")).join("/"));
  }
  assert.equal(shapes.size, Object.keys(ART).length);
});
