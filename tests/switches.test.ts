// Overlay switches (src/served/switches.ts): the one list both mod-page tabs and the overlay read, and how a link
// option and the channel setting combine.
import assert from "node:assert/strict";
import test from "node:test";
import { OVERLAY_SWITCHES, switchMap, switchOn } from "../src/served/switches.ts";
import { hideBubbles } from "../src/served/overlay-bubbles.ts";
import { DEFAULT_CONFIG } from "../server/model.ts";

const bubbles = OVERLAY_SWITCHES.find((s) => s.key === "overlayBubbles");

test("the chat bubbles switch maps to bubbles=0 and a channel setting that is on by default", () => {
  assert.ok(bubbles, "listed");
  assert.deepEqual([bubbles.param, bubbles.off], ["bubbles", "0"]);
  for (const s of OVERLAY_SWITCHES) assert.equal(DEFAULT_CONFIG[s.key], true, s.key + " defaults to on");
  assert.deepEqual(
    Object.keys(switchMap((s) => s.param)),
    OVERLAY_SWITCHES.map((s) => s.key),
    "one value per switch, keyed by its config key",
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

// What acceptArenaSnapshot (src/served/overlay-sync.ts) does with the two above, on the pure helper it calls.
test("a snapshot that turns bubbles off takes down a bubble already showing", () => {
  const off = { off: "0" };
  const bubble = { text: "hello", bubbleUntil: 9 };
  hideBubbles(switchOn(null, false, off), [bubble]);
  assert.deepEqual(bubble, { text: "", bubbleUntil: 0 }, "cleared on this snapshot, not after its few seconds");
  const kept = { text: "hello", bubbleUntil: 9 };
  hideBubbles(switchOn(null, true, off), [kept]);
  assert.deepEqual(kept, { text: "hello", bubbleUntil: 9 }, "on: the bubble stays to its own timer");
});
