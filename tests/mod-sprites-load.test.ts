// The Characters tab loads only the pending count on page load, fetches the approved list when opened, and shows it
// 50 rows at a time with a Show more button that reaches the older sprites.
import test from "node:test";
import assert from "node:assert/strict";

const nodes = new Map<string, FakeElement>();
class FakeElement extends EventTarget {
  tag: string;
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
  constructor(tag = "div") {
    super();
    this.tag = tag;
  }
  querySelector(): FakeElement | null {
    return null;
  }
  querySelectorAll: (selector: string) => FakeElement[] = () => [];
  setAttribute(key: string, value: string) {
    this.attrs.set(key, value);
  }
  getAttribute(key: string) {
    return this.attrs.get(key) ?? null;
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
const all = (el: FakeElement, tag: string): FakeElement[] => [
  ...(el.tag === tag ? [el] : []),
  ...el.children.flatMap((c) => (typeof c === "string" ? [] : all(c, tag))),
];
function node(selector: string) {
  let found = nodes.get(selector);
  if (!found) {
    found = new FakeElement(selector.startsWith("#") ? "div" : "div");
    found.id = selector.replace(/^#/, "");
    nodes.set(selector, found);
  }
  return found;
}
const tabs = ["live", "players", "rules", "characters", "chat"].map((name) =>
  Object.assign(node("#tab-" + name), { id: "tab-" + name }),
);
for (const name of ["live", "players", "rules", "characters", "chat"]) node("#panel-" + name).hidden = name !== "live";
const page = Object.assign(new FakeElement("body"), {
  querySelector: node,
  getElementById: (id: string) => node("#" + id),
  createElement: (tag: string) => new FakeElement(tag),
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

const sprite = (i: number) => ({
  id: "v-" + i,
  userId: "u" + i,
  username: "viewer" + i,
  displayName: "Viewer" + i,
  label: "Sprite " + i,
  width: 48,
  height: 64,
  hasWalk: false,
  walkOk: false,
  ai: false,
  createdAt: 1000 + i,
  reviewedBy: "Mod",
  reviewedAt: 2000 + i,
});
let live = Array.from({ length: 120 }, (_, i) => sprite(i));
let requests = 0,
  down = false,
  pending: ReturnType<typeof sprite>[] = [];
globalThis.fetch = async () => {
  requests++;
  return down ? Response.json({ error: "down" }, { status: 503 }) : Response.json({ pending, live });
};

type Characters = {
  loadSprites(pendingOnly?: boolean): Promise<void>;
  showSprites(): void;
};
const module = (name: string) => import("../src/admin/" + name + ".ts");
const { loadSprites, showSprites }: Characters = await module("characters");
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a channel with nothing waiting says so on the first load", async () => {
  await loadSprites(true);
  assert.match(textOf(node("#sprite-pending")), /Nothing waiting/);
});

test("the approved list failing to load on the first open leaves the waiting list on the page", async () => {
  pending = [{ ...sprite(999), label: "Waiting" }];
  await loadSprites(true);
  down = true;
  await loadSprites();
  down = false;
  requests = 0;
  assert.match(textOf(node("#sprite-pending")), /Waiting/);
  assert.match(textOf(node("#sprite-live")), /Couldn't list viewer sprites/);
  node("#sprite-live").replaceChildren();
});

test("page load keeps the pending badge and builds no approved rows; opening Characters loads them in chunks", async () => {
  await loadSprites(true);
  assert.equal(node("#tab-characters").textContent, "Characters (1)", "the pending badge still works");
  assert.equal(node("#sprite-count").textContent, "(1)");
  assert.match(textOf(node("#sprite-pending")), /Waiting/, "the pending row is ready");
  assert.equal(node("#sprite-live").children.length, 0, "no approved rows before Characters opens");

  node("#panel-characters").hidden = false;
  showSprites();
  await tick();
  await tick();
  assert.equal(requests, 2, "opening Characters fetches the approved list");
  const liveBox = node("#sprite-live");
  const rows = () => all(liveBox, "tr").length - 1; // minus the header row
  assert.equal(rows(), 50, "only the first 50 approved sprites are built");
  assert.match(textOf(liveBox), /Show 50 more/);
  assert.match(textOf(liveBox), /Sprite 0/);
  assert.doesNotMatch(textOf(liveBox), /Sprite 50/, "older rows wait behind Show more");

  const more = all(liveBox, "button").find((b) => /Show 50 more/.test(textOf(b)));
  assert.ok(more);
  more.dispatchEvent(new Event("click"));
  assert.equal(rows(), 100);
  const more2 = all(liveBox, "button").find((b) => /Show 20 more/.test(textOf(b)));
  assert.ok(more2);
  more2.dispatchEvent(new Event("click"));
  assert.equal(rows(), 120);
  assert.doesNotMatch(textOf(liveBox), /Show \d+ more/, "all sprites shown, no button left");

  live = live.filter((x) => x.id !== "v-70");
  await loadSprites();
  assert.equal(rows(), 119, "a refresh drops an older removed sprite");
  assert.doesNotMatch(textOf(liveBox), /Sprite 70\b/);
});
