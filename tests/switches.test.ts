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
      ["overlayShown", "show", "0", true],
      ["overlayBubbles", "bubbles", "0", true],
      ["overlayFx", "fx", "off", true],
      ["overlaySound", "sound", "1", false],
    ],
    "the link option each switch shares with the overlay URL (docs/PAGES.md)",
  );
});

type Row = [string | null, unknown, boolean, string];

test("switchOn: a default-on switch turns off from the link or from the channel setting, either one winning", () => {
  for (const s of [entry("overlayBubbles"), entry("overlayFx"), entry("overlayShown")]) {
    const off = s.force; // bubbles=0, fx=off, show=0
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

test("overlayShown: a snapshot without the key (an older server) keeps the overlay shown", () => {
  const shown = entry("overlayShown");
  assert.equal(switchOn(null, undefined, shown), true, "no key: shown");
  assert.equal(switchOn("1", undefined, shown), true, "no key, link not off: shown");
  assert.equal(switchOn("0", undefined, shown), false, "show=0 keeps it hidden whatever the channel says");
  assert.equal(switchOn(null, false, shown), false, "the channel setting off hides it");
  assert.equal(switchOn("1", true, shown), true, "a link that says show=1 can't hide or force it past the setting");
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

// The overlay runtime behind the switch: a hidden overlay clears the stage, makes no sound and stops drawing; showing
// it again resets poses and skips the hidden window's events and loot backlog.
test("overlay hidden and shown: no drawing or sound while hidden, no backlog when it comes back", async () => {
  // as: browser globals read when the overlay modules load in Node, and spies for what they draw and play
  const g = globalThis as Record<string, unknown>;
  let cleared = 0;
  let rafCalls = 0;
  let audioCreated = 0;
  const canvas = { width: 640, height: 360, getContext: () => ctx2d };
  const ctx2d = {
    canvas,
    save() {},
    restore() {},
    setTransform() {},
    clearRect() {
      cleared++;
    },
  };
  g.location = {
    search: "?arena=1&channel=nesszerra",
    href: "http://localhost/overlay?arena=1&channel=nesszerra",
    origin: "http://localhost",
    host: "localhost",
  };
  g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  g.document = {
    querySelector: (selector: string) => (selector === "#stage" ? canvas : null),
    createElement: () => ({ getContext: () => null }),
  };
  g.window = g;
  const rafQueue: ((now: number) => void)[] = [];
  g.requestAnimationFrame = (fn: (now: number) => void) => {
    rafQueue.push(fn);
    return ++rafCalls;
  };
  g.setInterval = () => 0; // keep timers (looks refresh, ping) from holding the test process open
  g.clearInterval = () => {};
  g.fetch = async () => ({ ok: false, status: 503 });
  class FakeAudio {
    currentTime = 0;
    destination = {};
    createGain() {
      return {
        connect() {},
        gain: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
      };
    }
    createOscillator() {
      return {
        type: "",
        frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
        start() {},
        stop() {},
      };
    }
  }
  g.AudioContext = class extends FakeAudio {
    constructor() {
      super();
      audioCreated++;
    }
  };
  type FakeSocket = {
    url: string;
    onmessage: ((event: { data: string }) => void) | null;
    onclose: ((event: { code: number }) => void) | null;
    close(): void;
  };
  const sockets: FakeSocket[] = [];
  g.WebSocket = class {
    url: string;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: ((event: { code: number }) => void) | null = null;
    constructor(url: string) {
      this.url = url;
      sockets.push(this);
    }
    send() {}
    close() {}
  };
  const pagehide: (() => void)[] = [];
  g.addEventListener = (type: string, fn: () => void) => {
    if (type === "pagehide") pagehide.push(fn);
  };

  // computed imports: this file is type-checked without DOM types, and the stubs above must be set first
  const load = (m: string) => import("../src/served/" + m + ".ts");
  const sync = await load("overlay-sync");
  const stage = await load("overlay-stage");
  const fx = await load("overlay-fx");
  const loot = await load("overlay-loot");
  const duels = await load("overlay-duels");
  const draw = await load("overlay-draw");

  await stage.configure();
  sync.connect();
  const arena = sockets.find((s) => s.url.includes("/api/live/"));
  assert.ok(arena, "the arena socket was opened");
  const send = (payload: unknown) => arena.onmessage?.({ data: JSON.stringify(payload) });
  const now = Date.now();
  const players = [
    { userId: "u1", username: "alice", displayName: "alice", registered: true, lastSeen: now, avatar: "player" },
    { userId: "u2", username: "bob", displayName: "bob", registered: true, lastSeen: now, avatar: "player" },
  ];
  const base = { revision: 1, serverNow: now, paused: false, build: "x", players, duels: [], events: [] };

  // Hidden: the stage is cleared and the draw loop stopped; sound, loot and duel events do nothing.
  send({ ...base, config: { maxHp: 100, overlayShown: false, overlaySound: true } });
  assert.equal(stage.overlayHidden(), true, "the switch hides the overlay");
  assert.ok(cleared > 0, "the stage canvas was cleared");
  draw.startDrawing();
  const rafBefore = rafCalls;
  assert.equal(rafCalls, rafBefore, "hidden: no frame was requested");
  fx.playSound("hit");
  loot.acceptLoot({ openedAt: now - 1000, closesAt: now + 10_000, grabs: [] }, now);
  duels.queueArenaEvent({ type: "challenge_created", id: "e-hidden", a: "u1", b: "u2" });
  assert.deepEqual(
    [audioCreated, loot.lootShowing(), duels.liveAnnouncements().length],
    [0, false, 0],
    "hidden: no sound, no loot, no announcement",
  );

  // Shown again: the present fighters are there with clean poses; old events and a fresh-looking loot drop are not
  // replayed, but a live event after the snapshot still plays.
  const alice = stage.players.get("alice");
  assert.ok(alice, "alice is on stage");
  alice.anim = { kind: "slash", start: 1, until: 2 };
  alice.text = "old";
  alice.bubbleUntil = now + 4000;
  const oldLoot = {
    openedAt: now - 1000,
    closesAt: now + 10_000,
    grabs: [{ userId: "u1", login: "alice", prize: "$5" }],
  };
  send({
    ...base,
    revision: 2,
    config: { maxHp: 100, overlayShown: true, overlaySound: true },
    events: [{ type: "challenge_created", id: "e-old", a: "u1", b: "u2" }],
    loot: oldLoot,
  });
  assert.equal(stage.overlayHidden(), false, "the overlay is shown again");
  assert.deepEqual([alice.anim, alice.text], [null, ""], "no stale pose or bubble");
  assert.equal(duels.liveAnnouncements().length, 0, "events from the hidden window are skipped");
  const chest = loot.lootDebug();
  assert.deepEqual(
    [chest.shown, chest.open, chest.grabs, chest.flying],
    [true, true, 1, 0],
    "loot at its present state",
  );
  assert.equal(audioCreated, 0, "no backlog chime or coin sound");
  assert.equal(rafCalls, rafBefore + 1, "shown: the draw loop starts with one frame");
  await Promise.resolve();
  send({
    type: "event",
    event: { type: "challenge_created", id: "e-new", a: "u1", b: "u2" },
    chat: { connected: true, lastSeen: now },
  });
  assert.equal(duels.liveAnnouncements().length, 1, "a live event after the snapshot still plays");
  fx.playSound("hit");
  assert.equal(audioCreated, 1, "shown: sound plays again");

  // A frame queued before the hide must not run after the overlay comes back, or it starts a second loop.
  const stale = rafQueue.shift();
  assert.ok(stale, "the shown state queued a frame");
  send({ ...base, revision: 3, config: { maxHp: 100, overlayShown: false, overlaySound: true } });
  send({ ...base, revision: 4, config: { maxHp: 100, overlayShown: true, overlaySound: true } });
  const rafAfterReopen = rafCalls;
  stale(0);
  assert.equal(rafCalls, rafAfterReopen, "a stale pre-hide frame does not run or start a second loop");
  assert.equal(rafQueue.length, 1, "only the new shown frame is queued");

  for (const fn of pagehide) fn();
  duels.clearDuels();
});
