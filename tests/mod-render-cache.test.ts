// The mod page's live snapshots skip hidden or unchanged sections: History, the Rules form, Ranks and Crown race.
import test from "node:test";
import assert from "node:assert/strict";
import { defaultConfig } from "../server/game.ts";

const nodes = new Map<string, FakeElement>();
class FakeElement extends EventTarget {
  id = "";
  value = "";
  checked = false;
  disabled = false;
  hidden = false;
  textContent = "";
  tabIndex = 0;
  className = "";
  style = { setProperty() {} };
  dataset: Record<string, string> = {};
  children: (FakeElement | string)[] = [];
  attrs = new Map<string, string>();
  classList = { add() {}, remove() {}, toggle() {} };
  querySelector(): FakeElement | null {
    return null;
  }
  querySelectorAll: (selector: string) => FakeElement[] = () => [];
  setAttribute(key: string, value: string) {
    this.attrs.set(key, value);
  }
  focus() {}
  contains() {
    return false;
  }
  append(...kids: (FakeElement | string)[]) {
    this.children.push(...kids);
  }
  replaceChildren(...kids: (FakeElement | string)[]) {
    this.children = [...kids];
  }
}
const textOf = (el: FakeElement | string): string =>
  typeof el === "string" ? el : el.textContent + el.children.map(textOf).join("");
function node(selector: string) {
  let found = nodes.get(selector);
  if (!found) {
    found = new FakeElement();
    nodes.set(selector, found);
  }
  return found;
}
const tabs = ["live", "players", "rules", "characters"].map((name) =>
  Object.assign(node("#tab-" + name), { id: "tab-" + name }),
);
node("#panel-live");
node("#panel-players").hidden = true;
node("#panel-rules").hidden = true;
node("#panel-characters").hidden = true;
const page = Object.assign(new FakeElement(), {
  querySelector: node,
  getElementById: (id: string) => node("#" + id),
  createElement: () => new FakeElement(),
  querySelectorAll: (selector: string) => (selector === '[role="tab"]' ? tabs : []),
});
const globals: Record<string, unknown> = {
  window: new EventTarget(),
  document: page,
  Node: FakeElement,
  HTMLElement: FakeElement,
  HTMLInputElement: FakeElement,
  HTMLSelectElement: FakeElement,
  location: new URL("https://pixfray.test/admin/?channel=nesszerra"),
  history: { replaceState() {} },
  addEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  setInterval: () => 0,
};
for (const [key, value] of Object.entries(globals))
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });

const config = defaultConfig();
const player = {
  userId: "u1",
  username: "alice",
  displayName: "Alice",
  color: "#ffffff",
  registered: true,
  respawnAt: 0,
  hp: 100,
  elo: 1000,
  wins: 1,
  losses: 0,
  lastSeen: 1000,
};
globalThis.fetch = async (url) => {
  if (String(url).includes("/api/leaderboard/")) return Response.json([{ ...player, avatar: "", dollars: 4 }]);
  return Response.json({
    channel: "nesszerra",
    revision: 1,
    configVersion: 1,
    config,
    paused: false,
    round: 0,
    players: [player],
    duels: [],
    events: [],
    history: [{ version: 1, config, actorId: "system", actorName: "System", at: 1000, note: "" }],
    crownOut: [],
    chat: { connected: true },
    chatBot: { login: "pixfray" },
    overlays: 1,
  });
};

type State = {
  S: {
    admin: {
      configVersion: number;
      history: { version: number; config: unknown; actorId: string; at: number; note: string }[];
      crownOut: { userId: string; username: string; displayName: string }[];
    } | null;
    leaderboard: unknown[];
    names: Map<string, string>;
  };
  load(): Promise<boolean>;
  loadLeaderboard(): Promise<void>;
};
type Arena = { renderRanks(): void; renderCrownOut(): void };
type Rules = { renderHistory(): void };
const module = (name: string) => import("../src/admin/" + name + ".ts");
const { S, load, loadLeaderboard }: State = await module("state");
const { renderRanks, renderCrownOut }: Arena = await module("arena");
const { renderHistory }: Rules = await module("rules");
const tbody = (id: string) => node("#" + id + " tbody");

test("History redraws only when the history or config version changes", async () => {
  assert.equal(await load(), true);
  node("#panel-rules").hidden = false;
  renderHistory();
  const rows = textOf(tbody("history"));
  assert.match(rows, /v1/, "first draw fills the history");
  tbody("history").replaceChildren("sentinel");
  renderHistory();
  assert.equal(textOf(tbody("history")), "sentinel", "an unchanged history is left alone");
  assert.ok(S.admin);
  S.admin.configVersion = 2;
  S.admin.history = [{ version: 2, config, actorId: "system", at: 2000, note: "" }, ...S.admin.history];
  renderHistory();
  assert.match(textOf(tbody("history")), /v2/, "a new version redraws the history");
});

test("History redraws when the leaderboard brings a name for an actor it showed by id", () => {
  assert.ok(S.admin);
  S.admin.history = [{ version: 3, config, actorId: "u9", at: 3000, note: "" }];
  renderHistory();
  S.names.set("u9", "Nina");
  renderHistory();
  assert.match(textOf(tbody("history")), /Nina/);
});

test("Ranks and Crown race skip the same array and redraw a new one", async () => {
  node("#panel-players").hidden = false;
  await loadLeaderboard();
  renderRanks();
  assert.match(textOf(tbody("ranks")), /Alice/);
  tbody("ranks").replaceChildren("sentinel");
  renderRanks();
  assert.equal(textOf(tbody("ranks")), "sentinel", "same leaderboard array is not rebuilt");
  await loadLeaderboard();
  renderRanks();
  assert.match(textOf(tbody("ranks")), /Alice/, "a new leaderboard array redraws Ranks");

  renderCrownOut();
  assert.match(textOf(tbody("crown-out")), /every fighter/);
  tbody("crown-out").replaceChildren("sentinel");
  renderCrownOut();
  assert.equal(textOf(tbody("crown-out")), "sentinel", "same crownOut array is not rebuilt");
  assert.ok(S.admin);
  S.admin.crownOut = [{ userId: "u2", username: "bob", displayName: "Bob" }];
  renderCrownOut();
  assert.match(textOf(tbody("crown-out")), /Bob/, "a new crownOut array redraws the table");
});
