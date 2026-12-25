import test from "node:test";
import assert from "node:assert/strict";

// ui.ts keeps one shared observer and one sweep timer for the whole module, so the browser fakes are installed once
// and every test works on its own canvases.
type Seen = { target: Element; isIntersecting: boolean };
type Timer = () => void;

const requests: string[] = [];
const observers: FakeObserver[] = [];
const timers: Timer[] = [];

class FakeObserver {
  observed = new Set<Element>();
  callback: (entries: Seen[]) => void;
  constructor(callback: (entries: Seen[]) => void) {
    this.callback = callback;
    observers.push(this);
  }
  observe(target: Element) {
    this.observed.add(target);
  }
  unobserve(target: Element) {
    this.observed.delete(target);
  }
}

class FakeImage {
  decoding = "";
  complete = false;
  naturalWidth = 0;
  addEventListener() {}
  set src(url: string) {
    requests.push(url);
  }
}

const globals: Record<string, unknown> = {
  Image: FakeImage,
  IntersectionObserver: FakeObserver,
  requestAnimationFrame: () => 0,
  setTimeout: (fn: Timer) => {
    timers.push(fn);
    return timers.length;
  },
  addEventListener: () => {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  location: { search: "", href: "http://127.0.0.1/" },
  history: { state: null, replaceState() {} },
  document: {
    hidden: false,
    title: "",
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  },
  navigator: {},
};
for (const [name, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, name, { value, configurable: true });
}

const ui = await import("../src/ui.ts");

const near = (): FakeObserver => {
  const observer = observers[0];
  if (!observer) throw new Error("ui.ts did not create its observer");
  return observer;
};
// A stand-in canvas: addSprite only reads isConnected until a sprite draws.
type Tagged = HTMLCanvasElement & { tag: string };
const canvas = (tag: string, connected = true): Tagged =>
  // the fake has no DOM methods; addSprite only reads isConnected and passes the element to the observer
  ({ tag, isConnected: connected }) as unknown as Tagged;
const entry = (id: string) => ({ id, url: "/characters/" + id + ".png" });
const flushTimers = () => {
  for (const fn of timers.splice(0)) fn();
};

test("lazy sprites request no picture until their canvas nears the screen", () => {
  requests.length = 0;
  const canvases = Array.from({ length: 194 }, (_, i) => canvas("first" + i));
  canvases.forEach((c, i) => ui.addSprite(c, entry("c" + i), { lazy: true }));
  assert.equal(requests.length, 0, "no picture before any canvas is seen");
  for (const c of canvases) assert.ok(near().observed.has(c));
  const first = canvases[0];
  assert.ok(first);
  near().callback([{ target: first, isIntersecting: true }]);
  assert.deepEqual(requests, ["/characters/c0.png"], "one intersecting canvas requests exactly one picture");
  assert.equal(near().observed.has(first), false, "a seen canvas is no longer observed");
});

test("an eager sprite requests its picture at once", () => {
  requests.length = 0;
  ui.addSprite(canvas("eager"), entry("eager"));
  assert.deepEqual(requests, ["/characters/eager.png"]);
});

test("a lazy sprite stores a pet change before it is seen and requests nothing for it", () => {
  requests.length = 0;
  const c = canvas("late");
  const handle = ui.addSprite(c, entry("late"), { lazy: true });
  // a pet stub: only its id and url matter to the handle before admission
  handle.pet({ id: "bat", url: "/pets/bat.png" } as never);
  assert.equal(requests.length, 0);
  near().callback([{ target: c, isIntersecting: true }]);
  assert.deepEqual(requests, ["/characters/late.png"]);
});

test("destroying a lazy sprite before it is seen stops its request", () => {
  requests.length = 0;
  const c = canvas("gone");
  ui.addSprite(c, entry("gone"), { lazy: true }).destroy();
  assert.equal(near().observed.has(c), false);
  near().callback([{ target: c, isIntersecting: true }]);
  assert.equal(requests.length, 0);
});

test("fifty grid rebuilds leave the observer holding only the current grid", () => {
  let previous: Tagged[] = [];
  for (let round = 0; round < 50; round++) {
    // the fake canvases are plain objects, so isConnected (readonly in the DOM type) is set directly to mark them removed
    for (const c of previous) (c as unknown as { isConnected: boolean }).isConnected = false;
    previous = Array.from({ length: 194 }, (_, i) => canvas("round" + round + "-" + i));
    previous.forEach((c, i) => ui.addSprite(c, entry("r" + round + "-" + i), { lazy: true }));
    flushTimers();
  }
  // observed holds Elements; every canvas in this test is a Tagged fake, so the tag is there to read
  const held = [...near().observed].filter((c) => (c as Tagged).tag.startsWith("round"));
  assert.equal(held.length, 194, "only the last grid is still observed");
  // same reason as above: each observed element is a Tagged fake
  assert.ok(held.every((c) => (c as Tagged).tag.startsWith("round49-")));
});
