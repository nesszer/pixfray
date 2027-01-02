// The mod page's Rules > History lazy read: metadata comes with GET /api/admin, configs are fetched once when
// History is shown and fetched again when the version list changes, with loading and error states.
import test from "node:test";
import assert from "node:assert/strict";
import { defaultConfig } from "../server/game.ts";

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
const nodes = new Map<string, FakeElement>();
function node(selector: string) {
  let found = nodes.get(selector);
  if (!found) {
    found = new FakeElement();
    nodes.set(selector, found);
  }
  return found;
}
const tabs = ["live", "players", "rules"].map((name) => Object.assign(node("#tab-" + name), { id: "tab-" + name }));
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
const configs: Record<number, typeof config> = {
  1: config,
  2: { ...config, maxHp: 120 },
  3: { ...config, maxHp: 130 },
  4: { ...config, maxHp: 140 },
};
const meta = (versions: number[]) =>
  versions.map((version) => ({
    version,
    actorId: "mod1",
    actorName: "ModOne",
    at: 1000 * version,
    note: "change " + version,
  }));
let historyReads = 0;
let failHistory = false;
let historyFetches = 0;
globalThis.fetch = async (url) => {
  const path = String(url);
  if (path.includes("?history=1")) {
    historyReads++;
    if (failHistory) return Response.json({ error: "History is unavailable" }, { status: 500 });
    historyFetches++;
    return Response.json({
      history: (S.admin?.history || []).map((v) => ({ ...v, config: configs[v.version] })),
    });
  }
  throw new Error("unexpected fetch " + path);
};

type Admin = { configVersion: number; history: { version: number; config?: typeof config }[] };
type State = { S: { admin: Admin | null; session: null; names: Map<string, string> } };
type Rules = { renderHistory(): void };
const module = (name: string) => import("../src/admin/" + name + ".ts");
const { S }: State = await module("state");
const { renderHistory }: Rules = await module("rules");
S.admin = { configVersion: 2, history: meta([2, 1]) };

test("History fetches configs once when shown, caches them, and refetches on a version change", async () => {
  node("#panel-rules").hidden = false;
  renderHistory();
  assert.match(textOf(node("#history tbody")), /Loading version history/, "a loading row shows while fetching");
  assert.equal(historyReads, 1, "the first render starts one fetch");
  renderHistory();
  assert.equal(historyReads, 1, "a redraw while loading starts no second fetch");
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(historyReads, 1);
  assert.match(textOf(node("#history tbody")), /v2/);
  assert.match(textOf(node("#history tbody")), /v1/);
  assert.match(textOf(node("#history tbody")), /Max health 100 HP → 120 HP/, "the diff uses the fetched configs");
  renderHistory();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(historyReads, 1, "the cached configs serve later redraws");

  S.admin = { configVersion: 3, history: meta([3, 2, 1]) };
  renderHistory();
  assert.equal(historyReads, 2, "a new version invalidates the cache and fetches once");
  await new Promise((r) => setTimeout(r, 0));
  assert.match(textOf(node("#history tbody")), /v3/);
  assert.match(textOf(node("#history tbody")), /Max health 120 HP → 130 HP/);
});

test("a failed history fetch shows an error state instead of an endless loading row", async () => {
  failHistory = true;
  S.admin = { configVersion: 4, history: meta([4, 3, 2, 1]) };
  renderHistory();
  await new Promise((r) => setTimeout(r, 0));
  assert.match(textOf(node("#history tbody")), /Couldn't load version history: History is unavailable/);
  assert.match(textOf(node("#history tbody")), /Try again/);
  failHistory = false;
  const findButton = (el: FakeElement): FakeElement | null => {
    if (el.className.includes("btn-small")) return el;
    for (const child of el.children) {
      if (typeof child === "string") continue;
      const found = findButton(child);
      if (found) return found;
    }
    return null;
  };
  const retry = findButton(node("#history tbody"));
  assert.ok(retry, "the error row has a Try again button");
  const before = historyReads;
  retry.dispatchEvent(new Event("click"));
  assert.equal(historyReads, before + 1, "Try again starts a new fetch");
  await new Promise((r) => setTimeout(r, 0));
  assert.match(textOf(node("#history tbody")), /v4/);
  assert.equal(historyFetches >= 1, true);
});
