// The setup step's quick picks (src/admin/picks.ts) and the mod page's load() and connectLive() (src/admin/state.ts), on a page of plain
// EventTargets with a fake server behind fetch. The real page runs in tests/ui.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { defaultConfig } from "../server/game.ts";

class FakeElement extends EventTarget {
  id = "";
  name = "";
  value = "";
  checked = false;
  hidden = false;
  textContent = "";
  querySelector(): FakeElement | null {
    return null;
  }
  querySelectorAll: (selector: string) => FakeElement[] = () => [];
  setAttribute() {}
  replaceChildren() {}
}
const radio = (name: string, value: string) => Object.assign(new FakeElement(), { name, value });
const radios = [
  radio("pick-size", "48"),
  radio("pick-size", "60"),
  radio("pick-size", "96"),
  radio("pick-loot", "chill"),
  radio("pick-loot", "lively"),
  radio("pick-reply", "full"),
  radio("pick-reply", "short"),
];
const picks = new FakeElement();
picks.querySelectorAll = (selector) =>
  radios.filter((r) => r.name !== "pick-size" && selector.includes('"' + r.name + '"'));
const sizePicks = new FakeElement();
sizePicks.querySelectorAll = (selector) =>
  radios.filter((r) => r.name === "pick-size" && selector.includes('"' + r.name + '"'));
const nodes = new Map([
  ["#picks", picks],
  ["#cr-size-picks", sizePicks],
]);
function node(selector: string) {
  const found = nodes.get(selector) ?? new FakeElement();
  nodes.set(selector, found);
  return found;
}
const page = Object.assign(new FakeElement(), { querySelector: node, getElementById: (id: string) => node("#" + id) });
const globals = {
  HTMLElement: FakeElement,
  HTMLInputElement: FakeElement,
  document: page,
  location: new URL("https://pixfray.test/admin/?channel=nesszerra"),
  history: { replaceState() {} },
  addEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
};
for (const [key, value] of Object.entries(globals))
  Object.defineProperty(globalThis, key, {
    value,
    configurable: true,
    writable: true,
  });

// The server: saves apply at once; `held` keeps an answer to a read back until the test lets it go.
let config = defaultConfig(),
  version = 1,
  refuse = false,
  held: Promise<void> | null = null;
const patches: unknown[] = [];
globalThis.fetch = async (_url, init) => {
  if (init?.method === "POST") {
    if (refuse) return Response.json({ ok: false, error: "Try again." }, { status: 503 });
    const { payload } = JSON.parse(String(init.body));
    patches.push(payload.patch);
    config = { ...config, ...payload.patch };
    version += 1;
    return Response.json({ ok: true, configVersion: version });
  }
  const wait = held;
  held = null;
  const answer = Response.json({
    channel: "nesszerra",
    revision: version,
    configVersion: version,
    config,
    paused: false,
    round: 0,
    players: [],
    duels: [],
    events: [],
    history: [],
    chat: { connected: true },
    chatBot: { login: "pixfray" },
    lootOn: true,
  });
  await wait;
  return answer;
};

// Loaded by a computed path: src/ui.ts checks only against the browser's types, never Node's (tsconfig.web.json).
type Config = ReturnType<typeof defaultConfig>;
type State = {
  RENDER: { all: (() => void)[] };
  admin(): { config: Config };
  load(): Promise<unknown>;
  connectLive(): void;
};
const module = (name: string) => import("../src/admin/" + name + ".ts");
const { RENDER, admin, load, connectLive }: State = await module("state");
type Picks = {
  renderPicks(): void;
  setSliderSaving(saving: boolean): void;
  syncSizeControl(next: string): void;
};
const { renderPicks, setSliderSaving, syncSizeControl }: Picks = await module("picks");
RENDER.all = [renderPicks];

const status = () => node("#picks-status").textContent;
const sizeStatus = () => node("#cr-size-status").textContent;
const chosen = () => radios.filter((r) => r.checked).map((r) => r.value);
function pick(name: string, value: string) {
  for (const r of radios) if (r.name === name) r.checked = r.value === value;
  const event = new Event("change");
  Object.defineProperty(event, "target", {
    value: radios.find((r) => r.name === name && r.value === value),
  });
  (name === "pick-size" ? sizePicks : picks).dispatchEvent(event);
}
// Both boxes share one save queue, so wait for either to finish writing.
async function settled(read: () => string = status) {
  for (let i = 0; i < 200 && (status() === "Saving…" || sizeStatus() === "Saving…"); i++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.notEqual(read(), "Saving…", "the saves finished");
}
async function open() {
  config = defaultConfig();
  version += 1;
  patches.length = 0;
  node("#picks-status").textContent = "";
  node("#cr-size-status").textContent = "";
  node("#size").value = "60";
  assert.equal(await load(), true);
}

test("fast picks save one after another, each with only its own fields, and the last one wins", async () => {
  await open();
  assert.deepEqual(chosen(), ["60", "chill", "full"], "the radios show the saved settings");
  pick("pick-loot", "lively");
  pick("pick-loot", "chill");
  pick("pick-reply", "short");
  assert.equal(status(), "Saving…", "the bucket stays on Saving… while its writes are queued");
  await settled();
  assert.deepEqual(patches, [
    { lootEveryMin: 15, reminderMin: 30 },
    { lootEveryMin: 30, reminderMin: 0 },
    { botCompact: true },
  ]);
  assert.deepEqual([status(), chosen()], ["Saved. Bot replies: compact.", ["60", "chill", "short"]]);
});

test("a refused pick says why and goes back to the saved setting; the next pick still saves", async () => {
  await open();
  refuse = true;
  pick("pick-reply", "short");
  await settled();
  refuse = false;
  assert.match(status(), /^Couldn't save: /);
  assert.deepEqual(chosen(), ["60", "chill", "full"]);
  pick("pick-reply", "short");
  await settled();
  assert.deepEqual([status(), chosen()], ["Saved. Bot replies: compact.", ["60", "chill", "short"]]);
});

test("a read asked before a pick and answered after it doesn't bring the old setting back", async () => {
  await open();
  let release = () => {};
  held = new Promise((resolve) => (release = resolve));
  const stale = load();
  pick("pick-reply", "short");
  await settled();
  release();
  await stale;
  assert.equal(admin().config.botCompact, true);
  assert.deepEqual(chosen(), ["60", "chill", "short"]);
});

test("a saved pick leaves the config object the Rules form was built from as it was", async () => {
  await open();
  const built = admin().config;
  pick("pick-reply", "short");
  await settled();
  assert.deepEqual([built.botCompact, admin().config.botCompact], [false, true]);
});

test("the live connection waits 30 s after a full room (1013), 1 s after a drop, and never opens twice", (t) => {
  type Live = { onopen(): void; onclose(event: { code: number }): void };
  const sockets: Live[] = [];
  Object.defineProperty(globalThis, "WebSocket", {
    value: class {
      onopen() {}
      onclose() {}
      constructor() {
        sockets.push(this);
      }
    },
    configurable: true,
    writable: true,
  });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  t.mock.method(Math, "random", () => 0);
  const close = (code: number) => {
    const live = sockets.at(-1);
    assert.ok(live);
    live.onopen();
    live.onclose({ code });
  };
  connectLive();
  close(1006);
  t.mock.timers.tick(1000);
  assert.equal(sockets.length, 2, "an ordinary drop returns after 1 s");
  close(1013);
  t.mock.timers.tick(29_999);
  assert.equal(sockets.length, 2, "no retry before 30 s");
  t.mock.timers.tick(1);
  assert.equal(sockets.length, 3, "retry at 30 s");
  close(1013);
  // turning PixFray back on connects at once (src/admin/channel.ts)
  connectLive();
  assert.equal(sockets.length, 4);
  t.mock.timers.tick(300_000);
  assert.equal(sockets.length, 4, "the pending retry is dropped");
});

test("a pick-size save posts the size, and a later sync brings the slider back to 60", async () => {
  await open();
  const sizeInput = node("#size");
  let inputs = 0;
  sizeInput.addEventListener("input", () => inputs++);
  pick("pick-size", "96");
  await settled(sizeStatus);
  assert.equal(sizeStatus(), "Saved. Character size: large (96px).");
  assert.equal(status(), "", "the size save does not touch the bot picks box");
  assert.deepEqual(patches, [{ overlaySize: 96 }]);
  assert.equal(admin().config.overlaySize, 96);
  assert.equal(sizeInput.value, "96");
  inputs = 0;
  syncSizeControl("60");
  assert.equal(sizeInput.value, "60");
  assert.equal(inputs, 1, "the slider announces the value it was moved to");
  assert.deepEqual(chosen(), ["60", "chill", "full"]);
});

test("a refused pick-size save puts the slider back to the saved 72 and checks no preset", async () => {
  await open();
  config = { ...config, overlaySize: 72 };
  version += 1;
  assert.equal(await load(), true);
  refuse = true;
  pick("pick-size", "96");
  await settled(sizeStatus);
  refuse = false;
  assert.match(sizeStatus(), /^Couldn't save: /);
  assert.equal(node("#size").value, "72");
  assert.deepEqual(chosen(), ["chill", "full"]);
  assert.equal(status(), "", "the bot picks box stays quiet");
});

test("syncSizeControl leaves the slider alone during a save and resyncs stale values once idle", () => {
  const sizeInput = node("#size");
  let inputs = 0;
  sizeInput.addEventListener("input", () => inputs++);
  sizeInput.value = "60";
  setSliderSaving(true);
  syncSizeControl("48");
  assert.equal(sizeInput.value, "60", "a save in flight keeps the slider");
  assert.equal(inputs, 0, "no input event fires while a save is in flight");
  setSliderSaving(false);
  syncSizeControl("60");
  assert.equal(inputs, 0, "no input event fires when the slider already matches");
  sizeInput.value = "72";
  syncSizeControl("60");
  assert.equal(sizeInput.value, "60", "a stale slider value resyncs even when the saved size did not change");
  assert.equal(inputs, 1, "resyncing dispatches input once");
  syncSizeControl("48");
  assert.equal(sizeInput.value, "48", "a new value reaches the slider once no save runs");
  assert.equal(inputs, 2);
});
