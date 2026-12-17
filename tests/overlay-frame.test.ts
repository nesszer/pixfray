// The overlay draw loop's savings (src/served/overlay-frame.ts): the text width cache, font changes and idle detection.
import test from "node:test";
import assert from "node:assert/strict";
import { createTextWidths, sceneIdle, setFont } from "../src/served/overlay-frame.ts";
import type { Scene } from "../src/served/overlay-frame.ts";

/** A canvas that counts font assignments and measureText calls; each character is 10 px wide at any font. */
function fakeCanvas() {
  let font = "10px sans-serif";
  const canvas = {
    fontSets: 0,
    measured: [] as string[], // as: an empty list typed for the pushes below
    get font() {
      return font;
    },
    set font(value: string) {
      canvas.fontSets++;
      font = value;
    },
    measureText(text: string) {
      canvas.measured.push(font + "|" + text);
      return { width: text.length * 10 };
    },
  };
  return canvas;
}

test("overlay frame: a width is measured once per font and text, with that font set", () => {
  const ctx = fakeCanvas(),
    width = createTextWidths();
  assert.equal(width(ctx, "bold 20px a", "alice · 1000"), 120);
  assert.equal(width(ctx, "bold 20px a", "alice · 1000"), 120);
  assert.deepEqual(ctx.measured, ["bold 20px a|alice · 1000"], "the second ask is a cache hit");
  width(ctx, "bold 14px a", "alice · 1000");
  assert.equal(ctx.measured.length, 2, "another font is its own entry");
  assert.equal(ctx.measured[1], "bold 14px a|alice · 1000", "measured with its font");
  const small = createTextWidths(2);
  small(ctx, "f", "a");
  small(ctx, "f", "b");
  small(ctx, "f", "c"); // full: starts over
  small(ctx, "f", "a");
  assert.equal(ctx.measured.length, 6, "a full cache is emptied, so it stays bounded");
});

test("overlay frame: setFont assigns only a different font", () => {
  const ctx = fakeCanvas();
  setFont(ctx, "bold 20px a");
  setFont(ctx, "bold 20px a");
  assert.equal(ctx.fontSets, 1);
  setFont(ctx, "bold 14px a");
  assert.equal(ctx.fontSets, 2);
});

test("overlay frame: an empty, still stage is idle; a fighter or anything still fading keeps the loop running", () => {
  const still: Scene = {
    demo: false,
    fighters: 0,
    trail: 0,
    effects: 0,
    announcements: 0,
    queued: 0,
    loot: false,
    push: false,
  };
  assert.equal(sceneIdle(still), true);
  const busy: Partial<Scene>[] = [
    { fighters: 1 },
    { trail: 3 },
    { effects: 2 },
    { announcements: 1 },
    { queued: 1 },
    { loot: true },
    { push: true },
    { demo: true },
  ];
  for (const change of busy) assert.equal(sceneIdle({ ...still, ...change }), false, JSON.stringify(change));
});
