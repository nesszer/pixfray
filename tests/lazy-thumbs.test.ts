import test from "node:test";
import assert from "node:assert/strict";

// Built-in tile pictures in dashboard/thumb.ts wait for one shared IntersectionObserver (100px margin) before src is set.
type Seen = { target: Element; isIntersecting: boolean };
const requests: string[] = [];
const observers: FakeObserver[] = [];
const globals: Record<string, unknown> = {};

class FakeObserver {
  observed = new Set<Element>();
  options: IntersectionObserverInit | undefined;
  callback: (entries: Seen[]) => void;
  constructor(callback: (entries: Seen[]) => void, options?: IntersectionObserverInit) {
    this.callback = callback;
    this.options = options;
    observers.push(this);
  }
  observe(target: Element) {
    this.observed.add(target);
  }
  unobserve(target: Element) {
    this.observed.delete(target);
  }
}

class FakeNode {
  children: unknown[] = [];
  listeners = new Map<string, (() => void)[]>();
  attrs = new Map<string, string>();
  className = "";
  classList = {
    remove: (...names: string[]) => {
      for (const n of names)
        this.className = this.className
          .split(" ")
          .filter((c) => c !== n)
          .join(" ");
    },
    add: (...names: string[]) => {
      this.className = [this.className, ...names].filter(Boolean).join(" ");
    },
  };
  isConnected = false;
  width = 0;
  height = 0;
  getContext() {
    return null;
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
  }
  addEventListener(type: string, fn: () => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  dispatch(type: string) {
    for (const fn of this.listeners.get(type)?.splice(0) ?? []) fn();
  }
  append(...nodes: unknown[]) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: unknown[]) {
    this.children = [...nodes];
  }
}
class FakeElement extends FakeNode {
  tag: string;
  private srcValue = "";
  constructor(tag: string) {
    super();
    this.tag = tag;
  }
  get src() {
    return this.srcValue;
  }
  set src(url: string) {
    this.srcValue = url;
    requests.push(url);
  }
}
class FakeImage {
  decoding = "";
  complete = false;
  naturalWidth = 0;
  addEventListener() {}
}

Object.assign(globals, {
  Node: FakeNode,
  Image: FakeImage,
  IntersectionObserver: FakeObserver,
  requestAnimationFrame: () => 0,
  setTimeout: () => 0,
  addEventListener: () => {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  performance: { now: () => 0 },
  location: { search: "", href: "http://127.0.0.1/", origin: "http://127.0.0.1" },
  history: { state: null, replaceState() {} },
  document: {
    hidden: false,
    title: "",
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag: string) => new FakeElement(tag),
  },
  navigator: {},
});
for (const [name, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, name, { value, configurable: true });
}

const { thumb } = await import("../src/dashboard/thumb.ts");
const builtIn = (id: string) => ({ id, url: "/assets/" + id + ".png", frames: [] });
const imgOf = (span: unknown) =>
  // test DOM is all FakeElement, so narrowing span/children to FakeElement is safe
  (span as FakeElement).children.find((c) => (c as FakeElement).tag === "img") as FakeElement;

test("a lazy built-in tile sets src only when its picture nears the screen", () => {
  requests.length = 0;
  observers.length = 0;
  const span = thumb(builtIn("toon-a"), 64);
  const img = imgOf(span);
  assert.deepEqual(requests, [], "no picture before the tile is seen");
  assert.equal(observers.length, 1, "one shared observer");
  assert.deepEqual(observers[0]?.options, { rootMargin: "100px 0px" });
  // img is a FakeElement standing in for an Element in the fake observer
  assert.ok(observers[0]?.observed.has(img as unknown as Element));
  // fake observer target accepts our FakeElement cast to Element
  observers[0]?.callback([{ target: img as unknown as Element, isIntersecting: false }]);
  assert.deepEqual(requests, [], "still off screen");
  // fake observer target accepts our FakeElement cast to Element
  observers[0]?.callback([{ target: img as unknown as Element, isIntersecting: true }]);
  assert.deepEqual(requests, ["/assets/thumb/toon-a.webp"]);
  // same fake Element stand-in as the observed-set check above
  assert.equal(observers[0]?.observed.has(img as unknown as Element), false, "a seen tile is no longer observed");
  // a second lazy tile reuses the same observer
  thumb(builtIn("toon-b"), 64);
  assert.equal(observers.length, 1);
});

test("an eager built-in tile loads at once and is not observed", () => {
  requests.length = 0;
  const before = observers.length;
  const span = thumb(builtIn("toon-eager"), 64, { active: () => false, lazy: false });
  assert.deepEqual(requests, ["/assets/thumb/toon-eager.webp"]);
  assert.equal(observers.length, before, "no new observer for an eager tile");
  assert.equal(imgOf(span).attrs.get("loading"), "eager");
});

test("a blocked picture still falls back to the live canvases", async () => {
  requests.length = 0;
  // thumb returns a FakeElement in this fake DOM, narrowed for test assertions
  const span = thumb(builtIn("toon-broken"), 64) as unknown as FakeElement;
  const img = imgOf(span);
  // fake observer target accepts our FakeElement cast to Element
  // fake observer target accepts our FakeElement cast to Element
  observers[0]?.callback([{ target: img as unknown as Element, isIntersecting: true }]);
  assert.deepEqual(requests, ["/assets/thumb/toon-broken.webp"]);
  img.dispatch("error");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(span.className.includes("has-vox"), false, "fallback removes has-vox");
  assert.ok(
    // children are FakeElement instances in the fake DOM
    span.children.some((c) => (c as FakeElement).tag === "canvas"),
    "fallback draws live canvases",
  );
});

test("without IntersectionObserver a lazy tile loads its picture at once", () => {
  requests.length = 0;
  delete globals["IntersectionObserver"];
  Object.defineProperty(globalThis, "IntersectionObserver", { value: undefined, configurable: true });
  try {
    thumb(builtIn("toon-old"), 64);
    assert.deepEqual(requests, ["/assets/thumb/toon-old.webp"]);
  } finally {
    Object.defineProperty(globalThis, "IntersectionObserver", { value: FakeObserver, configurable: true });
  }
});
