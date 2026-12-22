// Overlay switches (src/served/switches.ts): the one list both mod-page tabs and the overlay read, and how a link
// option and the channel setting combine.
import assert from "node:assert/strict";
import test from "node:test";
import { OVERLAY_SWITCHES, settingOn, switchMap, switchOn } from "../src/served/switches.ts";
import type { SwitchKey } from "../src/served/switches.ts";
import { hideBubbles } from "../src/served/overlay-bubbles.ts";
import { DEFAULT_CONFIG } from "../server/model.ts";

/** One listed switch by its config key; a test that asks for a key the list doesn't have fails here, not silently. */
function entry(key: SwitchKey) {
  const found = OVERLAY_SWITCHES.find((s) => s.key === key);
  assert.ok(found, key + " is in the list"); // narrows the find result
  return found;
}

test("every overlay switch names one link option and defaults its channel setting the way the list says", () => {
  assert.deepEqual(
    Object.keys(switchMap((s) => s.param)),
    OVERLAY_SWITCHES.map((s) => s.key),
    "one value per switch, keyed by its config key",
  );
  for (const s of OVERLAY_SWITCHES) {
    // Indexing DEFAULT_CONFIG by a list key is the type guard for a missing DEFAULT_CONFIG line (server/model.ts):
    // a key the config doesn't carry fails typecheck on this line, so a switch can never ship without its default.
    assert.equal(DEFAULT_CONFIG[s.key], s.defaultOn, s.key + " defaults the way the list says");
    for (const field of ["param", "force", "label", "hint", "note"] as const) {
      assert.ok(s[field].length > 0, `${s.key}.${field} is filled in`);
    }
  }
  assert.deepEqual(
    OVERLAY_SWITCHES.map((s) => [s.key, s.param, s.force, s.defaultOn]),
    [
      ["overlayBubbles", "bubbles", "0", true],
      ["overlayFx", "fx", "off", true],
      ["overlaySound", "sound", "1", false],
    ],
    "the link option each switch shares with the overlay URL (docs/PAGES.md)",
  );
});

type Row = [string | null, unknown, boolean, string];

test("switchOn: a default-on switch turns off from the link or from the channel setting, either one winning", () => {
  for (const s of [entry("overlayBubbles"), entry("overlayFx")]) {
    const off = s.force; // bubbles=0, fx=off
    const other = off === "0" ? "1" : "top"; // a link value that says nothing about this switch
    const cases: Row[] = [
      [off, true, false, `an old link with ${s.param}=${off} stays off`],
      [null, false, false, "the channel setting off"],
      [null, true, true, "both on"],
      [null, undefined, true, "no snapshot yet: the link decides"],
      [off, undefined, false, "no snapshot yet, link off"],
      [other, true, true, "any other link value is on"],
      [off, false, false, "both off"],
    ];
    for (const [url, setting, want, why] of cases) assert.equal(switchOn(url, setting, s), want, `${s.key}: ${why}`);
  }
});

test("switchOn: duel sounds are opt-in, and a link with sound=1 plays them whatever the switch says", () => {
  const sound = entry("overlaySound");
  const cases: Row[] = [
    ["1", false, true, "an old link with sound=1 outranks the switch being off"],
    ["1", undefined, true, "no snapshot yet, link on"],
    ["1", true, true, "both on"],
    [null, true, true, "the channel setting on"],
    [null, false, false, "the switch off"],
    [null, undefined, false, "no snapshot yet: sound stays off unless asked for"],
    ["0", true, true, "a link that doesn't say sound=1 can't silence the channel setting"],
    ["0", undefined, false, "no snapshot yet, link not on"],
  ];
  for (const [url, setting, want, why] of cases) assert.equal(switchOn(url, setting, sound), want, why);
});

test("settingOn: a mod page with no link reads an unset switch as its own default", () => {
  for (const s of OVERLAY_SWITCHES) {
    assert.equal(settingOn(undefined, s), s.defaultOn, `${s.key}: a channel that never saved it`);
    assert.equal(settingOn(true, s), true, s.key + " saved on");
    assert.equal(settingOn(false, s), false, s.key + " saved off");
  }
});

// What acceptArenaSnapshot (src/served/overlay-sync.ts) does with the two above, on the pure helper it calls.
test("a snapshot that turns bubbles off takes down a bubble already showing", () => {
  const bubbles = entry("overlayBubbles");
  const bubble = { text: "hello", bubbleUntil: 9 };
  hideBubbles(switchOn(null, false, bubbles), [bubble]);
  assert.deepEqual(bubble, { text: "", bubbleUntil: 0 }, "cleared on this snapshot, not after its few seconds");
  const kept = { text: "hello", bubbleUntil: 9 };
  hideBubbles(switchOn(null, true, bubbles), [kept]);
  assert.deepEqual(kept, { text: "hello", bubbleUntil: 9 }, "on: the bubble stays to its own timer");
});
