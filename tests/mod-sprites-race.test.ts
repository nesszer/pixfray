// A slow sprite list request that answers after a newer one (e.g. the refresh after an approve) must not
// overwrite the newer pending/live state or put the stale waiting row and badge back.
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
    found = new FakeElement("div");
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
const waiting = { ...sprite(1), label: "Waiting" };
const approved = { ...sprite(2), label: "Approved" };
let pending: ReturnType<typeof sprite>[] = [waiting];
let live: ReturnType<typeof sprite>[] = [];
let holdNextGet = false;
let releaseHeld: ((r: Response) => void) | null = null;
globalThis.fetch = async (_input, init) => {
  if ((init?.method ?? "GET") !== "GET") return Response.json({ ok: true });
  if (holdNextGet) {
    holdNextGet = false;
    return new Promise<Response>((resolve) => {
      releaseHeld = resolve;
    });
  }
  return Response.json({ pending, live });
};

type Characters = {
  loadSprites(pendingOnly?: boolean): Promise<void>;
  showSprites(): void;
};
const module = (name: string) => import("../src/admin/" + name + ".ts");
const { loadSprites, showSprites }: Characters = await module("characters");
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const until = async (cond: () => boolean) => {
  for (let i = 0; i < 50 && !cond(); i++) await tick();
};

test("a late first Characters fetch does not undo an approve and its refresh", async () => {
  await loadSprites(true);
  assert.match(textOf(node("#sprite-pending")), /Waiting/);

  node("#panel-characters").hidden = false;
  holdNextGet = true;
  showSprites(); // GET #1, held
  await until(() => releaseHeld !== null);
  assert.ok(releaseHeld, "the first Characters GET is in flight");

  pending = [];
  live = [approved];
  const approve = all(node("#sprite-pending"), "button").find((b) => /^Approve$/.test(textOf(b)));
  assert.ok(approve, "the pending row has an Approve button");
  approve.dispatchEvent(new Event("click"));
  await until(() => /Approved/.test(textOf(node("#sprite-live"))));
  assert.match(textOf(node("#sprite-pending")), /Nothing waiting/);
  assert.match(textOf(node("#sprite-live")), /Approved/);
  assert.equal(node("#tab-characters").textContent, "Characters");

  // GET #1 answers last with the old pre-review body.
  releaseHeld(Response.json({ pending: [waiting], live: [] }));
  await tick();
  await tick();
  assert.match(textOf(node("#sprite-pending")), /Nothing waiting/, "stale pending row must not come back");
  assert.doesNotMatch(textOf(node("#sprite-pending")), /Waiting/);
  assert.match(textOf(node("#sprite-live")), /Approved/, "approved sprite must stay");
  assert.equal(node("#tab-characters").textContent, "Characters", "badge has no waiting count");
});
