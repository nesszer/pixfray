// Overlay switches (src/served/switches.ts): the one list both mod-page tabs and the overlay read, and how a link
// option and the channel setting combine.
import assert from "node:assert/strict";
import test from "node:test";
import { OVERLAY_SWITCHES, switchMap, switchOn } from "../src/served/switches.ts";
import { DEFAULT_CONFIG } from "../server/model.ts";

const bubbles = OVERLAY_SWITCHES.find((s) => s.key === "overlayBubbles");

test("the chat bubbles switch maps to bubbles=0 and a channel setting that is on by default", () => {
  assert.ok(bubbles, "listed");
  assert.deepEqual([bubbles.param, bubbles.off], ["bubbles", "0"]);
  for (const s of OVERLAY_SWITCHES) assert.equal(DEFAULT_CONFIG[s.key], true, s.key + " defaults to on");
  assert.deepEqual(
    switchMap((s) => s.param),
    { overlayBubbles: "bubbles" },
  );
});

test("switchOn: either the link or the channel setting turning it off wins", () => {
  const off = { off: "0" };
  const cases: [string | null, unknown, boolean, string][] = [
    ["0", true, false, "an old link with bubbles=0 stays off"],
    [null, false, false, "the channel setting off"],
    [null, true, true, "both on"],
    [null, undefined, true, "no snapshot yet: the link decides"],
    ["0", undefined, false, "no snapshot yet, link off"],
    ["1", true, true, "any other link value is on"],
    ["0", false, false, "both off"],
  ];
  for (const [url, setting, want, why] of cases) assert.equal(switchOn(url, setting, off), want, why);
});
