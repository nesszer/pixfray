// Split boss atlases in the overlay: the idle sheet draws first, the rest sheet loads after its onload, and the boss
// falls back to idle frames until it arrives (and if it fails or has bad bounds).
import test from "node:test";
import assert from "node:assert/strict";

const requests: string[] = [];
const images: FakeImage[] = [];
class FakeImage {
  _src = "";
  naturalWidth = 0;
  naturalHeight = 0;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    images.push(this);
  }
  get src() {
    return this._src;
  }
  set src(value: string) {
    this._src = value;
    if (value) requests.push(value);
  }
  removeAttribute() {
    this.src = "";
  }
}
const g = globalThis as Record<string, unknown>; // as: browser globals read when the overlay modules load
Object.assign(g, {
  location: {
    search: "?channel=bench&arena=1",
    href: "https://pixfray.example/overlay.html?channel=bench&arena=1",
    origin: "https://pixfray.example",
    host: "pixfray.example",
    protocol: "https:",
  },
  document: { querySelector: () => null, createElement: () => ({ getContext: () => null }) },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  window: g,
  self: g,
  top: g,
  addEventListener: () => {},
  Image: FakeImage,
});
const stage = await import("../src/served/overlay-stage.ts");
const { addCatalog, sprites } = await import("../src/served/overlay-sprites.ts");
await stage.configure();

const frame = (x = 0) => ({ x, y: 0, w: 10, h: 10 });
const boss = (id: string) => ({
  id,
  url: `/assets/${id}-idle.png`,
  restUrl: `/assets/${id}-rest.png`,
  frames: [frame()],
  animations: { idle: [frame()], walk: [frame(10)], attack: [frame(20)] },
  fps: 8,
});
const add = async (entry: unknown) => {
  g.fetch = async () => ({ ok: true, json: async () => [entry] });
  assert.equal(await addCatalog("/catalog"), true);
};
const img = (i: number) => images[i] as FakeImage; // as: addCatalog creates the images before img() is read

test("split boss: idle loads first, rest prefetches on idle onload, then walk/attack frames use the rest image", async (t) => {
  sprites.clear();
  requests.length = 0;
  images.length = 0;
  const timers: (() => void)[] = [];
  t.mock.method(globalThis, "setTimeout", (fn: () => void) => {
    timers.push(fn);
    return 0;
  });
  await add(boss("split-ok"));
  const sprite = sprites.get("split-ok");
  assert.ok(sprite);
  assert.deepEqual(
    images.map((im) => im.src),
    ["", ""],
    "no image requested before load()",
  );
  sprite.load();
  assert.deepEqual(
    requests,
    ["https://pixfray.example/assets/split-ok-idle.png"],
    "load() requests only the idle sheet",
  );
  assert.equal(img(1).src, "", "rest waits for the idle sheet");
  img(0).naturalWidth = 10;
  img(0).naturalHeight = 10;
  img(0).onload?.();
  assert.equal(sprite.loaded, true);
  assert.deepEqual(requests, [
    "https://pixfray.example/assets/split-ok-idle.png",
    "https://pixfray.example/assets/split-ok-rest.png",
  ]);
  const walkBefore = sprite.animations.walk,
    attackBefore = sprite.animations.attack;
  assert.equal(walkBefore, undefined, "idle frames stand in for walk/attack until rest arrives");
  assert.equal(attackBefore, undefined);
  const idleFrame = sprite.frames[0];
  assert.ok(idleFrame);
  assert.equal(sprite.imageFor?.(idleFrame), img(0), "idle frames draw from the idle sheet");
  img(1).naturalWidth = 30;
  img(1).naturalHeight = 10;
  img(1).onload?.();
  assert.ok(sprite.animations.walk?.length, "walk appears when rest loads");
  assert.ok(sprite.animations.attack?.length, "attack appears when rest loads");
  const walkFrame = sprite.animations.walk?.[0];
  assert.ok(walkFrame);
  assert.equal(sprite.imageFor?.(walkFrame), img(1), "rest frames draw from the rest sheet");
  assert.equal(sprite.imageFor?.(idleFrame), img(0), "idle still draws from the idle sheet");
});

test("split boss: a failed or bad rest sheet leaves the idle frames in place", async (t) => {
  sprites.clear();
  requests.length = 0;
  images.length = 0;
  t.mock.method(globalThis, "setTimeout", () => 0);
  await add(boss("split-fail"));
  const sprite = sprites.get("split-fail");
  assert.ok(sprite);
  sprite.load();
  img(0).naturalWidth = 10;
  img(0).naturalHeight = 10;
  img(0).onload?.();
  img(1).onerror?.();
  assert.equal(sprite.loaded, true);
  assert.equal(sprite.animations.walk, undefined);
  const idleFrame = sprite.frames[0];
  assert.ok(idleFrame);
  assert.equal(sprite.imageFor?.(idleFrame), img(0));
});

test("split boss: a rest image whose frames sit outside it is rejected", async (t) => {
  sprites.clear();
  requests.length = 0;
  images.length = 0;
  t.mock.method(globalThis, "setTimeout", () => 0);
  await add(boss("split-bad-bounds"));
  const sprite = sprites.get("split-bad-bounds");
  assert.ok(sprite);
  sprite.load();
  img(0).naturalWidth = 10;
  img(0).naturalHeight = 10;
  img(0).onload?.();
  img(1).naturalWidth = 5;
  img(1).naturalHeight = 10;
  img(1).onload?.();
  assert.equal(sprite.animations.walk, undefined, "attack frame x=20 does not fit a 5 px sheet");
});
