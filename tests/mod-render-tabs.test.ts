// The mod page's live-update tables: Players and Rules rows wait until their tab is on screen, then draw when it
// opens, including the leaderboard's own draw path (RENDER.ranks).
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
const tabs = ["live", "players", "rules"].map((name) => Object.assign(node("#tab-" + name), { id: "tab-" + name }));
// The panel state selectTab toggles: only Players and Rules are ever shown by this test.
node("#panel-live");
node("#panel-players").hidden = true;
node("#panel-rules").hidden = true;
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
let adminReads = 0;
let leaderName = "Alice";
globalThis.fetch = async (url) => {
  if (String(url).includes("/api/leaderboard/"))
    return Response.json([{ ...player, avatar: "", displayName: leaderName, dollars: 4 }]);
  adminReads++;
  return Response.json({
    channel: "nesszerra",
    revision: adminReads,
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
  S: { admin: unknown };
  RENDER: Record<"all" | "ranks" | "tables", (() => void)[]>;
  load(): Promise<boolean>;
  loadLeaderboard(): Promise<void>;
  selectTab(tab: FakeElement, focus?: boolean, section?: string): void;
};
type Arena = { renderPlayers(): void; renderRanks(): void; renderCrownOut(): void };
type Rules = { renderHistory(): void };
const module = (name: string) => import("../src/admin/" + name + ".ts");
const { S, RENDER, load, loadLeaderboard, selectTab }: State = await module("state");
const { renderPlayers, renderRanks, renderCrownOut }: Arena = await module("arena");
const { renderHistory }: Rules = await module("rules");
RENDER.all = [renderPlayers, renderRanks, renderCrownOut, renderHistory];
RENDER.ranks = [renderRanks, renderHistory];
RENDER.tables = [renderPlayers, renderRanks, renderCrownOut, renderHistory];
const tbody = (id: string) => node("#" + id + " tbody");

test("hidden Players and Rules tables stay untouched on load and redraw when their tab opens", async () => {
  assert.equal(await load(), true, "the page loaded");
  for (const id of ["players", "ranks", "crown-out", "history"])
    assert.equal(textOf(tbody(id)), "", id + " was not drawn while its tab was hidden");
  assert.equal(node("#history-title").textContent, "", "the hidden history heading was not rewritten");

  // A live snapshot while another tab is open leaves the hidden tables alone too.
  await load();
  assert.equal(textOf(tbody("players")), "", "a reload while Players is hidden draws no rows");

  selectTab(node("#tab-players"));
  assert.match(textOf(tbody("players")), /Alice/, "Players drew when its tab opened");
  assert.match(textOf(tbody("ranks")), /No saved profiles yet/, "Ranks drew its empty state when Players opened");
  assert.match(textOf(tbody("crown-out")), /every fighter is in the race/, "Crown race drew when Players opened");
  assert.equal(textOf(tbody("history")), "", "Rules is still hidden");

  selectTab(node("#tab-rules"));
  assert.match(textOf(tbody("history")), /v1/, "history drew when Rules opened");
  assert.match(node("#history-title").textContent, /1 version/, "the history heading is filled in on open");
});

test("the leaderboard load path draws Ranks only while Players is shown", async () => {
  selectTab(node("#tab-live"));
  const stale = textOf(tbody("ranks"));
  await loadLeaderboard();
  assert.equal(textOf(tbody("ranks")), stale, "a leaderboard answer left hidden Ranks alone");
  selectTab(node("#tab-players"));
  assert.match(textOf(tbody("ranks")), /Alice/, "Ranks drew from the stored leaderboard on open");
  leaderName = "Alicia";
  await loadLeaderboard();
  assert.match(textOf(tbody("ranks")), /Alicia/, "a leaderboard answer redraws Ranks while Players is open");
  assert.match(textOf(tbody("history")), /v1/, "Rules kept its rows from before");
  assert.ok(S.admin, "the admin state is loaded");
});

test("opening a tab draws the waiting tables only, so a save or error line stays", () => {
  let full = 0;
  RENDER.all.push(() => void full++);
  selectTab(node("#tab-rules"));
  selectTab(node("#tab-players"));
  RENDER.all.pop();
  assert.equal(full, 0, "no full render, which would clear the Rules save line");
});
