// Overlay switches (src/served/switches.ts): the one list both mod-page tabs and the overlay read, and how a link
// option and the channel setting combine.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test from "node:test";
import path from "node:path";
import { pathToFileURL } from "node:url";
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
      ["overlayChatText", "chat", "1", false],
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
test("a snapshot takes down only the bubbles whose switch is off", () => {
  const chat = () => ({ text: "hello", bubbleUntil: 9, messageId: "m1" });
  const taunt = () => ({ text: "Too easy.", bubbleUntil: 9, messageId: "" });
  const gone = { text: "", bubbleUntil: 0 };
  const after = (shown: { chat: boolean; taunts: boolean }) => {
    const pair = [chat(), taunt()];
    hideBubbles(shown, pair);
    return pair;
  };
  assert.deepEqual(after({ chat: false, taunts: true }), [{ ...chat(), ...gone }, taunt()], "the message goes now");
  assert.deepEqual(after({ chat: true, taunts: false }), [chat(), { ...taunt(), ...gone }], "the taunt goes now");
  assert.deepEqual(after({ chat: true, taunts: true }), [chat(), taunt()], "on: both stay to their own timers");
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

  // Loot deltas add only their new grabs: an empty one adds to the tally without replaying the earlier grab.
  await Promise.resolve(); // the shown-again snapshot's microtask clears suppressFreshLoot
  const deltaLoot = { openedAt: Date.now(), closesAt: Date.now() + 10_000, grabs: oldLoot.grabs };
  send({ type: "loot", ...deltaLoot });
  send({
    type: "loot",
    ...deltaLoot,
    grabs: [{ userId: "u2", login: "bob", prize: "nothing" }],
    delta: true,
  });
  const deltaChest = loot.lootDebug();
  assert.deepEqual([deltaChest.grabs, deltaChest.empty], [2, 1], "a delta adds its new grab and its empty");
  send({
    type: "loot",
    ...deltaLoot,
    grabs: [{ userId: "u2", login: "bob", prize: "nothing" }],
    delta: true,
  });
  assert.deepEqual([loot.lootDebug().grabs, loot.lootDebug().empty], [2, 1], "a repeated grab is not counted twice");
  send({ type: "loot", ...deltaLoot, grabs: [...deltaLoot.grabs, { userId: "u2", login: "bob", prize: "nothing" }] });
  assert.deepEqual([loot.lootDebug().grabs, loot.lootDebug().empty], [2, 1], "a full frame counts empties as before");

  for (const fn of pagehide) fn();
  duels.clearDuels();
});

// Runs an overlay scenario in a clean Node process with browser stubs, so module state (size, zoom, draw loop,
// welcome fight, players) starts fresh for each join case between overlayShown and overlaySize. `inFrame` says
// whether the page runs inside an iframe (window.self !== window.top), which is what mutes an embedded preview.
const repoRoot = path.join(import.meta.dirname, "..");
const servedUrl = pathToFileURL(path.join(repoRoot, "src", "served") + "/").href;
function runNode(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, args, { cwd: repoRoot, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}
async function overlayRuntime<T>(query: string, w: number, h: number, body: string, inFrame = false): Promise<T> {
  const script = `
const g = globalThis;
const stats = { cleared: 0, rafCalls: 0, audioCreated: 0, transforms: [] };
const canvas = { width: 0, height: 0, style: { width: "", height: "" }, getContext: () => ctx };
const ctx = {
  canvas,
  save() {},
  restore() {},
  setTransform(a) { stats.transforms.push(a); },
  clearRect() { stats.cleared++; },
  fillRect() {},
  strokeRect() {},
  fillText() {},
  strokeText() {},
  measureText(text) { return { width: String(text).length * 8 }; },
  beginPath() {},
  closePath() {},
  moveTo() {},
  lineTo() {},
  arc() {},
  ellipse() {},
  rect() {},
  fill() {},
  stroke() {},
  translate() {},
  rotate() {},
  scale() {},
  drawImage() {},
  clip() {},
  setLineDash() {},
  quadraticCurveTo() {},
  bezierCurveTo() {},
  createLinearGradient() { return { addColorStop() {} }; },
  createRadialGradient() { return { addColorStop() {} }; },
};
const statusEl = { textContent: "", hidden: false };
g.location = {
  search: ${JSON.stringify(query)},
  href: "http://localhost/overlay" + ${JSON.stringify(query)},
  origin: "http://localhost",
  host: "localhost",
};
g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
g.document = {
  querySelector(selector) {
    if (selector === "#stage") return canvas;
    if (selector === "#status") return statusEl;
    return null;
  },
  createElement() { return { getContext: () => null }; },
};
g.window = g;
g.self = g;
g.top = ${inFrame ? "{}" : "g"};
g.innerWidth = ${w};
g.innerHeight = ${h};
g.devicePixelRatio = 1;
const rafQueue = [];
g.requestAnimationFrame = (fn) => { rafQueue.push(fn); stats.rafCalls++; return stats.rafCalls; };
g.cancelAnimationFrame = () => {};
g.setInterval = () => 0;
g.clearInterval = () => {};
g.setTimeout = () => 0;
g.clearTimeout = () => {};
g.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
class FakeAudio {
  currentTime = 0;
  destination = {};
  createGain() {
    return { connect() {}, gain: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} } };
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
    stats.audioCreated++;
  }
};
const sockets = [];
g.WebSocket = class {
  constructor(url) {
    this.url = url;
    this.onmessage = null;
    this.onclose = null;
    sockets.push(this);
  }
  send() {}
  close() {}
};
g.addEventListener = () => {};
const load = (m) => import(${JSON.stringify(servedUrl)} + m + ".ts");
const sync = await load("overlay-sync");
const stage = await load("overlay-stage");
const welcome = await load("overlay-welcome");
const duels = await load("overlay-duels");
const draw = await load("overlay-draw");
const move = await load("overlay-move");
const fx = await load("overlay-fx");
const now = Date.now();
const makeProfile = (i, lastSeen = now - i * 1000) => ({
  userId: "u" + i,
  username: "p" + i,
  displayName: "p" + i,
  registered: true,
  avatar: "",
  color: "#a78bfa",
  elo: 1000,
  wins: 0,
  losses: 0,
  lastSeen,
  respawnAt: 0,
});
const makeConfig = (over = {}) => ({
  maxHp: 100,
  overlayShown: true,
  overlaySize: 60,
  overlaySound: true,
  ...over,
});
const out = await (async () => { ${body} })();
console.log("__RESULT__" + JSON.stringify(out));
`;
  const stdout = await runNode(["--import", "./tests/register.ts", "--input-type=module", "-e", script]);
  const line = stdout.split("\n").find((l) => l.startsWith("__RESULT__"));
  assert.ok(line, "the overlay runtime printed a result");
  // as: JSON round-trip of the test's own plain result object
  return JSON.parse(line.slice("__RESULT__".length)) as T;
}

type HiddenChange = {
  rafBefore: number;
  rafHidden: number;
  audio: number;
  cleared: number;
  hidden: boolean;
  statusHidden: boolean;
  cap: number;
  shownCap: number;
  shownSize: number;
  duelistsOn: boolean;
  minX: number;
  maxX: number;
  shownMinX: number;
  shownMaxX: number;
  meet: { x: number; gap: number; width: number };
};

test("size changes while hidden: nothing drawn, duelists kept, everyone refits on show", async () => {
  const r = await overlayRuntime<HiddenChange>(
    "?arena=1&channel=nesszerra",
    1920,
    1080,
    `
await stage.configure();
stage.resize();
draw.startDrawing();
const profiles = [];
for (let i = 0; i < 25; i++) profiles.push(makeProfile(i));
const duel = {
  id: "d1", a: "u23", b: "u24", status: "active", hp: { u23: 100, u24: 100 }, rules: { maxHp: 100 },
};
sync.acceptArenaSnapshot({
  revision: 1, paused: false, build: "x",
  config: makeConfig({ overlayShown: false, overlaySize: 48 }),
  players: profiles, duels: [duel], events: [],
});
const list = [...stage.players.values()];
const first = list[0];
const last = list[list.length - 1];
if (!first || !last) throw new Error("players missing");
first.x = 24;
last.x = 1896;
const rafBefore = stats.rafCalls;
sync.acceptArenaSnapshot({
  revision: 2, paused: false, build: "x",
  config: makeConfig({ overlayShown: false, overlaySize: 96 }),
  players: profiles, duels: [duel], events: [],
});
fx.playSound("hit");
const cap = stage.stageCap();
const duelists = [stage.findPlayer("u23"), stage.findPlayer("u24")];
const xs = [...stage.players.values()].map((p) => p.x);
const hidden = stage.overlayHidden();
const statusHidden = stage.status.hidden;
const cleared = stats.cleared;
const rafHidden = stats.rafCalls;
const audio = stats.audioCreated;
sync.acceptArenaSnapshot({
  revision: 3, paused: false, build: "x",
  config: makeConfig({ overlayShown: true, overlaySize: 96 }),
  players: profiles, duels: [duel], events: [],
});
const p0 = stage.findPlayer("u23");
const p1 = stage.findPlayer("u24");
if (!p0 || !p1) throw new Error("duelists missing");
const byId = new Map([["u23", p0], ["u24", p1]]);
const everyone = [...stage.players.values()];
const clock = Date.now();
const duelObj = stage.openDuels()[0];
if (!duelObj) throw new Error("duel missing");
const zones = move.duelZones([duelObj], byId);
const floor = { zones, everyone, byId };
move.moveFighter(p0, duelObj, clock, 0, floor);
move.moveFighter(p1, duelObj, clock, 0, floor);
const meet = stage.meetPoints.get("d1");
if (!meet) throw new Error("meet missing");
const shownXs = [...stage.players.values()].map((p) => p.x);
return {
  rafBefore, rafHidden, audio, cleared, hidden, statusHidden, cap,
  shownCap: stage.stageCap(), shownSize: stage.size,
  duelistsOn: duelists.every(Boolean),
  minX: Math.min(...xs), maxX: Math.max(...xs),
  shownMinX: Math.min(...shownXs), shownMaxX: Math.max(...shownXs),
  meet: { x: meet.x, gap: meet.gap, width: stage.width },
};
`,
  );
  assert.equal(r.rafBefore, 0, "hidden from the start: no frame requested");
  assert.equal(r.rafHidden, r.rafBefore, "a size change while hidden requests no frame");
  assert.equal(r.audio, 0, "hidden: no sound");
  assert.equal(r.hidden, true, "still hidden");
  assert.equal(r.statusHidden, true, "the status line stays hidden");
  assert.ok(r.cleared > 0, "the hidden canvas was cleared");
  assert.equal(r.cap, 18, "stageCap follows the new size: stageFit(1920, 96)");
  assert.equal(r.shownCap, 18, "the cap stays 18 after showing");
  assert.equal(r.duelistsOn, true, "both active duelists are kept through the trim");
  assert.ok(r.minX >= 48 && r.maxX <= 1872, "everyone clamps into [48, 1872] while hidden");
  assert.equal(r.shownSize, 96, "showing uses the new size");
  assert.ok(r.shownMinX >= 48 && r.shownMaxX <= 1872, "nobody stays in an old out-of-bounds spot");
  assert.ok(r.meet.x >= r.meet.gap && r.meet.x <= r.meet.width - r.meet.gap, "the meet point fits the new width");
});

type ShownChange = {
  rafBefore: number;
  rafAfter: number;
  hidden: boolean;
  size: number;
  cap: number;
  count: number;
  u8: boolean;
  u9: boolean;
  minX: number;
  maxX: number;
};

type WelcomeHide = {
  zoomBefore: number;
  zoom: number;
  size: number;
  rafBefore: number;
  rafAfter: number;
  clearedBefore: number;
  cleared: number;
  audio: number;
  hidden: boolean;
  welcomeGone: boolean;
  replays: number;
  transforms: number[];
};

test("a snapshot shows while shrinking and a snapshot hides while growing with welcome active", async () => {
  const shown = await overlayRuntime<ShownChange>(
    "?arena=1&channel=nesszerra",
    600,
    1080,
    `
await stage.configure();
stage.resize();
draw.startDrawing();
const profiles = [];
for (let i = 0; i < 10; i++) profiles.push(makeProfile(i));
const duel = {
  id: "d2", a: "u8", b: "u9", status: "active", hp: { u8: 100, u9: 100 }, rules: { maxHp: 100 },
};
sync.acceptArenaSnapshot({
  revision: 1, paused: false, build: "x",
  config: makeConfig({ overlayShown: false, overlaySize: 48 }),
  players: profiles, duels: [], events: [],
});
const rafBefore = stats.rafCalls;
sync.acceptArenaSnapshot({
  revision: 2, paused: false, build: "x",
  config: makeConfig({ overlayShown: true, overlaySize: 96 }),
  players: profiles, duels: [duel], events: [],
});
const xs = [...stage.players.values()].map((p) => p.x);
return {
  rafBefore, rafAfter: stats.rafCalls,
  hidden: stage.overlayHidden(), size: stage.size, cap: stage.stageCap(),
  count: stage.players.size,
  u8: Boolean(stage.findPlayer("u8")), u9: Boolean(stage.findPlayer("u9")),
  minX: Math.min(...xs), maxX: Math.max(...xs),
};
`,
  );
  assert.equal(shown.rafAfter, shown.rafBefore + 1, "showing wakes the draw loop once");
  assert.equal(shown.hidden, false, "shown after the snapshot");
  assert.equal(shown.size, 96, "the new size applies");
  assert.equal(shown.cap, 5, "stageCap follows stageFit(600, 96)");
  assert.equal(shown.u8, true, "the quietest duelist stays");
  assert.equal(shown.u9, true, "the other quietest duelist stays");
  assert.ok(shown.count <= 5, "the stage trims to the new cap");
  assert.ok(shown.minX >= 48 && shown.maxX <= 552, "everyone clamps into [48, 552]");

  const hidden = await overlayRuntime<WelcomeHide>(
    "?arena=1&channel=nesszerra",
    1920,
    1080,
    `
await stage.configure();
stage.resize();
draw.startDrawing();
sync.acceptArenaSnapshot({
  revision: 1, paused: false, build: "x",
  config: makeConfig({ overlayShown: true, overlaySize: 60 }),
  players: [], duels: [], events: [],
});
welcome.startWelcome(sync.acceptArenaSnapshot);
const zoomBefore = stage.zoom;
const rafBefore = stats.rafCalls;
const clearedBefore = stats.cleared;
sync.acceptArenaSnapshot({
  revision: 2, paused: false, build: "x",
  config: makeConfig({ overlayShown: false, overlaySize: 96 }),
  players: [], duels: [], events: [],
});
fx.playSound("hit");
const welcomeGone = ![...stage.players.values()].some((p) => p.userId.startsWith("welcome-"));
return {
  zoomBefore, zoom: stage.zoom, size: stage.size,
  rafBefore, rafAfter: stats.rafCalls,
  clearedBefore, cleared: stats.cleared,
  audio: stats.audioCreated, hidden: stage.overlayHidden(),
  welcomeGone, replays: stage.replays.size, transforms: stats.transforms,
};
`,
  );
  assert.ok(Math.abs(hidden.zoomBefore - 3.24) < 1e-9, "welcome starts zoomed to 3.24 at size 60");
  assert.equal(hidden.zoom, 1, "hiding restores zoom to 1");
  assert.equal(hidden.size, 96, "the new size still applies while hidden");
  assert.equal(hidden.rafAfter, hidden.rafBefore, "hiding requests no frame");
  assert.ok(hidden.cleared > hidden.clearedBefore, "the hidden canvas is cleared");
  assert.equal(hidden.audio, 0, "hidden: no sound");
  assert.equal(hidden.hidden, true, "hidden after the snapshot");
  assert.equal(hidden.welcomeGone, true, "the welcome fight ends");
  assert.equal(hidden.replays, 0, "the welcome replay is gone");
  assert.ok(
    hidden.transforms.every((t) => Math.abs(t - 2.025) > 0.01),
    "no intermediate zoomed resize at the new size",
  );
  assert.equal(hidden.transforms.at(-1), 1, "the last resize is at zoom 1");
});

type FirstHidden = {
  hidden: boolean;
  size: number;
  rafHidden: number;
  audio: number;
  statusHidden: boolean;
  cleared: number;
  minX: number;
  maxX: number;
  shownHidden: boolean;
  shownSize: number;
  rafShown: number;
};

test("first snapshot hidden with a non-default size stays hidden, then wakes at that size", async () => {
  const r = await overlayRuntime<FirstHidden>(
    "?arena=1&channel=nesszerra",
    800,
    600,
    `
await stage.configure();
stage.resize();
draw.startDrawing();
const profiles = [];
for (let i = 0; i < 4; i++) profiles.push(makeProfile(i));
sync.acceptArenaSnapshot({
  revision: 1, paused: false, build: "x",
  config: makeConfig({ overlayShown: false, overlaySize: 84 }),
  players: profiles, duels: [], events: [],
});
fx.playSound("hit");
const xs = [...stage.players.values()].map((p) => p.x);
const hidden = stage.overlayHidden();
const size = stage.size;
const rafHidden = stats.rafCalls;
const audio = stats.audioCreated;
const statusHidden = stage.status.hidden;
const cleared = stats.cleared;
sync.acceptArenaSnapshot({
  revision: 2, paused: false, build: "x",
  config: makeConfig({ overlayShown: true, overlaySize: 84 }),
  players: profiles, duels: [], events: [],
});
return {
  hidden, size, rafHidden, audio, statusHidden, cleared,
  minX: Math.min(...xs), maxX: Math.max(...xs),
  shownHidden: stage.overlayHidden(), shownSize: stage.size, rafShown: stats.rafCalls,
};
`,
  );
  assert.equal(r.hidden, true, "the first snapshot leaves the overlay hidden");
  assert.equal(r.size, 84, "the non-default size is applied");
  assert.equal(r.rafHidden, 0, "hidden: no frame requested");
  assert.equal(r.audio, 0, "hidden: no sound");
  assert.equal(r.statusHidden, true, "the status line stays hidden");
  assert.ok(r.cleared > 0, "the hidden canvas is cleared");
  assert.ok(r.minX >= 42 && r.maxX <= 758, "players clamp into [42, 758] at size 84");
  assert.equal(r.shownHidden, false, "showing turns the overlay on");
  assert.equal(r.shownSize, 84, "showing keeps size 84");
  assert.equal(r.rafShown, r.rafHidden + 1, "showing wakes the draw loop once");
});

type WelcomeSize = {
  zoom60: number;
  zoom96: number;
  expected96: number;
  width96: number;
  meet60: { x: number; gap: number } | null;
  meet96: { x: number; gap: number } | null;
  zoom: number;
  size: number;
  rafBeforeHide: number;
  rafAfterHide: number;
  clearedBeforeHide: number;
  cleared: number;
  audio: number;
  hidden: boolean;
  welcomeGone: boolean;
  replays: number;
};

test("a shown welcome fight refits zoom and its meet point on a size change, then hides cleanly", async () => {
  const r = await overlayRuntime<WelcomeSize>(
    "?arena=1&channel=nesszerra",
    1920,
    1080,
    `
await stage.configure();
stage.resize();
draw.startDrawing();
sync.acceptArenaSnapshot({
  revision: 1, paused: false, build: "x",
  config: makeConfig({ overlayShown: true, overlaySize: 60 }),
  players: [], duels: [], events: [],
});
welcome.startWelcome(sync.acceptArenaSnapshot);
const zoom60 = stage.zoom;
const at = Date.now();
duels.queueArenaEvent({
  id: "w1", type: "duel_started", duelId: "welcome-duel", a: "welcome-pix", b: "welcome-fray",
  round: 1, hp: { "welcome-pix": 100, "welcome-fray": 100 }, at,
});
const meet60 = stage.meetPoints.get("welcome-duel");
const welcomePlayers = [
  {
    userId: "welcome-pix", username: "welcome-pix", displayName: "Pix", registered: true,
    avatar: "", color: "#60a5fa", lastSeen: at, respawnAt: 0,
  },
  {
    userId: "welcome-fray", username: "welcome-fray", displayName: "Fray", registered: true,
    avatar: "", color: "#c9a45c", lastSeen: at, respawnAt: 0,
  },
];
sync.acceptArenaSnapshot({
  revision: 2, paused: false, build: "x",
  config: makeConfig({ overlayShown: true, overlaySize: 96 }),
  players: welcomePlayers, duels: [], events: [],
});
const zoom96 = stage.zoom;
const meet96 = stage.meetPoints.get("welcome-duel");
const width96 = stage.width;
const rafBeforeHide = stats.rafCalls;
const clearedBeforeHide = stats.cleared;
sync.acceptArenaSnapshot({
  revision: 3, paused: false, build: "x",
  config: makeConfig({ overlayShown: false, overlaySize: 96 }),
  players: [], duels: [], events: [],
});
fx.playSound("hit");
const welcomeGone = ![...stage.players.values()].some((p) => p.userId.startsWith("welcome-"));
return {
  zoom60, zoom96, expected96: (0.18 * 1080) / 96, width96,
  meet60: meet60 ? { x: meet60.x, gap: meet60.gap } : null,
  meet96: meet96 ? { x: meet96.x, gap: meet96.gap } : null,
  zoom: stage.zoom, size: stage.size,
  rafBeforeHide, rafAfterHide: stats.rafCalls,
  clearedBeforeHide, cleared: stats.cleared,
  audio: stats.audioCreated, hidden: stage.overlayHidden(),
  welcomeGone, replays: stage.replays.size,
};
`,
  );
  assert.ok(Math.abs(r.zoom60 - 3.24) < 1e-9, "welcome zoom at size 60 is 3.24");
  assert.ok(Math.abs(r.zoom96 - r.expected96) < 1e-9, "a size change updates welcome zoom at once");
  assert.ok(r.meet60, "the welcome duel has a meet point before the change");
  assert.ok(r.meet96, "the welcome duel keeps its meet point after the change");
  assert.ok(r.meet96.x >= r.meet96.gap, "the refitted meet point keeps its gap from the left wall");
  assert.ok(r.meet96.x <= r.width96 - r.meet96.gap, "the refitted meet point keeps its gap from the right wall");
  assert.equal(r.zoom, 1, "hiding ends the welcome fight and restores zoom 1");
  assert.equal(r.size, 96, "the size stays 96 while hidden");
  assert.equal(r.rafAfterHide, r.rafBeforeHide, "hiding requests no frame");
  assert.ok(r.cleared > r.clearedBeforeHide, "the hidden canvas is cleared");
  assert.equal(r.audio, 0, "hidden: no sound");
  assert.equal(r.hidden, true, "hidden after the snapshot");
  assert.equal(r.welcomeGone, true, "the sample fighters are gone");
  assert.equal(r.replays, 0, "the welcome replay is gone");
});

type UrlSizeKeep = { urlSize: number; sizes: number[]; hidden: boolean[] };

test("a link with size= keeps its size through hide and show", async () => {
  const r = await overlayRuntime<UrlSizeKeep>(
    "?arena=1&channel=nesszerra&size=48",
    1920,
    1080,
    `
await stage.configure();
stage.resize();
draw.startDrawing();
const profiles = [makeProfile(0), makeProfile(1)];
const sizes = [];
const hidden = [];
sync.acceptArenaSnapshot({
  revision: 1, paused: false, build: "x",
  config: makeConfig({ overlayShown: true, overlaySize: 96 }),
  players: profiles, duels: [], events: [],
});
sizes.push(stage.size);
hidden.push(stage.overlayHidden());
sync.acceptArenaSnapshot({
  revision: 2, paused: false, build: "x",
  config: makeConfig({ overlayShown: false, overlaySize: 24 }),
  players: profiles, duels: [], events: [],
});
sizes.push(stage.size);
hidden.push(stage.overlayHidden());
sync.acceptArenaSnapshot({
  revision: 3, paused: false, build: "x",
  config: makeConfig({ overlayShown: true, overlaySize: 96 }),
  players: profiles, duels: [], events: [],
});
sizes.push(stage.size);
hidden.push(stage.overlayHidden());
return { urlSize: stage.urlSize, sizes, hidden };
`,
  );
  assert.equal(r.urlSize, 48, "the link's size= is read");
  assert.deepEqual(r.sizes, [48, 48, 48], "the link's size wins over every channel setting");
  assert.deepEqual(r.hidden, [false, true, false], "the overlay hides and shows normally");
});

type PreviewMute = { muted: boolean; hidden: boolean; audio: number };

// The overlay is silent whenever it is not the OBS scene: the Control room tab embeds ?preview=1 in an iframe
// (overlay-stage.ts mutedPreview), and mute=1 silences any page, while a top-level overlay keeps its duel sound.
const MUTE_PROBE = `
await stage.configure();
sync.acceptArenaSnapshot({
  revision: 1, paused: false, build: "x",
  config: makeConfig({ overlayShown: true, overlaySound: true }),
  players: [makeProfile(1), makeProfile(2)], duels: [], events: [],
});
fx.playSound("hit");
return { muted: stage.mutedPreview, hidden: stage.overlayHidden(), audio: stats.audioCreated };
`;

test("an embedded preview and mute=1 stay silent, and top-level OBS still plays the blip", async () => {
  const framed = await overlayRuntime<PreviewMute>(
    "?arena=1&channel=nesszerra&preview=1",
    1920,
    1080,
    MUTE_PROBE,
    true,
  );
  assert.equal(framed.muted, true, "?preview=1 inside an iframe is muted");
  assert.equal(framed.hidden, false, "the preview still shows the overlay");
  assert.equal(framed.audio, 0, "a muted preview: playSound opens no AudioContext");

  const forced = await overlayRuntime<PreviewMute>("?arena=1&channel=nesszerra&mute=1", 1920, 1080, MUTE_PROBE);
  assert.equal(forced.muted, true, "mute=1 mutes even a top-level page");
  assert.equal(forced.hidden, false, "mute=1 silences only, it never hides the overlay");
  assert.equal(forced.audio, 0, "mute=1: playSound opens no AudioContext");

  const obs = await overlayRuntime<PreviewMute>("?arena=1&channel=nesszerra", 1920, 1080, MUTE_PROBE);
  assert.equal(obs.muted, false, "a top-level OBS page is not muted");
  assert.equal(obs.hidden, false, "OBS shows the overlay");
  assert.equal(obs.audio, 1, "OBS: the blip opens its one AudioContext");
});

// What a chat line does on the overlay for a link and a channel config; config null is a link without arena=1.
const chatLines = (query: string, config: string | null) =>
  overlayRuntime<{ bubble: string; name: string; color: string; jumped: boolean; taunt: string; live: string[] }>(
    query,
    1920,
    1080,
    `
await stage.configure();
stage.resize();
const snap = (revision, over) => sync.acceptArenaSnapshot({
  revision, paused: false, build: "x", config: makeConfig(over), players: [], duels: [], events: [],
});
const say = (text, id) => sync.onMessage({ id, userId: "9", username: "viewer", displayName: "Viewer", text });
const config = ${config};
if (config) snap(1, config);
say("hello stream", "m1");
const p = stage.players.get("viewer");
const bubble = p.text || "";
const live = [];
if (config) {
  for (const on of [true, false]) {
    snap(on ? 2 : 3, { ...config, overlayChatText: on });
    live.push(p.text || "");
    say("again", "m" + on);
    live.push(p.text);
  }
  snap(4, config);
}
p.text = "Too easy."; p.messageId = ""; p.bubbleUntil = Date.now() + 4500;
say("gg", "m3");
if (config) snap(5, config);
const taunt = p.text;
say("!color #ff0000", "m4");
p.vy = 0;
say("!jump", "m5");
return { bubble, name: p.label, color: p.color, jumped: p.vy === -300, taunt, live };
`,
  );

test("chat messages over fighters: off unless the channel or the link turns them on", async () => {
  const link = "?channel=nesszerra";
  const rows: [string, string | null, string, string][] = [
    [link + "&arena=1", "{ overlayBubbles: true }", "", "a channel that never chose: off"],
    [link + "&arena=1", "{ overlayChatText: true }", "hello stream", "the streamer turned it on"],
    [link + "&arena=1&bubbles=0", "{ overlayChatText: true }", "", "an old link with bubbles=0 stays clear"],
    [link + "&arena=1&chat=1", "{}", "hello stream", "a link with chat=1"],
    [link, null, "", "a link without arena=1: off"],
  ];
  for (const [query, config, want, why] of rows) {
    const r = await chatLines(query, config);
    assert.equal(r.bubble, want, why);
    assert.deepEqual([r.name, r.color, r.jumped], ["Viewer", "#ff0000", true], why + ": name and commands still work");
  }
});

test("chat messages over fighters: the switch acts on an open overlay, and off leaves a win taunt alone", async () => {
  const r = await chatLines("?channel=nesszerra&arena=1", "{ overlayBubbles: true }");
  assert.deepEqual(r.live, ["", "again", "", ""], "on: the next line shows; off: it goes at once and no more come");
  assert.equal(r.taunt, "Too easy.", "the winner typing gg and the next snapshot don't take the taunt down");
});
