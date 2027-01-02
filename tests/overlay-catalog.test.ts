// The overlay's arena catalog read: success is true only when entries arrived, so an empty or failed answer falls back
// to the bundled characters.json; custom entries stay out of the built-in ids list.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// browser globals read when overlay modules load in Node
const g = globalThis as Record<string, unknown>;
const search = "?channel=bench&arena=1";
Object.assign(g, {
  location: {
    search,
    href: "https://pixfray.example/overlay.html" + search,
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
  Image: class {
    src = "";
    naturalWidth = 0;
    naturalHeight = 0;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    removeAttribute() {}
  },
});
const stage = await import("../src/served/overlay-stage.ts");
const { addCatalog, fighterIds, ids, loadArenaCatalog, sprites } = await import("../src/served/overlay-sprites.ts");
await stage.configure();

const answer =
  (body: unknown, ok = true) =>
  async () => ({ ok, status: ok ? 200 : 503, json: async () => body });
const builtIn = (id: string) => ({ id, url: `/assets/${id}.webp`, frames: [{ x: 0, y: 0, w: 1, h: 1 }] });
const reset = () => {
  sprites.clear();
  ids.length = 0;
};

test("overlay catalog: the arena catalog counts as loaded only with entries, and keeps built-in ids in order", async () => {
  reset();
  g.fetch = answer([builtIn("alpha"), builtIn("beta"), { ...builtIn("mine"), custom: true }]);
  assert.equal(await loadArenaCatalog(), true, "entries arrived");
  assert.deepEqual(fighterIds(), ["alpha", "beta"], "built-ins only, in catalog order");
});

test("overlay catalog: an answer with only the channel's own characters leaves no built-ins, so start() loads the bundled list", async () => {
  reset();
  g.fetch = answer([{ ...builtIn("mine"), custom: true }]);
  await loadArenaCatalog();
  assert.deepEqual(fighterIds(), []);
  const src = await readFile(new URL("../src/served/overlay.ts", import.meta.url), "utf8");
  assert.match(src, /if \(!fighterIds\(\)\.length && !\(await addCatalog\("\.\/assets\/characters\.json"\)\)\)/);
});

test("overlay catalog: an empty or failed arena catalog is not a success, so the bundled fallback loads", async () => {
  reset();
  g.fetch = answer([]);
  assert.equal(await loadArenaCatalog(), false, "empty array");
  g.fetch = answer([], false);
  assert.equal(await loadArenaCatalog(), false, "HTTP failure");
  g.fetch = answer([builtIn("alpha")]);
  assert.equal(await addCatalog("./assets/characters.json"), true, "bundled catalog loads");
  g.fetch = answer([]);
  assert.equal(await addCatalog("./assets/characters.json"), false, "empty bundled catalog");
});

test("overlay start: the arena catalog read starts beside the channel read and is the only catalog used", async () => {
  const src = await readFile(new URL("../src/served/overlay.ts", import.meta.url), "utf8");
  const start = src.slice(src.indexOf("async function start()"), src.indexOf("start().catch"));
  assert.ok(
    start.indexOf("loadArenaCatalog()") < start.indexOf("await readChannel()"),
    "the arena catalog read starts before awaiting the channel",
  );
  assert.ok(
    start.indexOf("showOff(off)") < start.indexOf('addCatalog("./assets/characters.json")'),
    "an off channel shows its off screen before any bundled catalog fallback",
  );
  assert.equal(
    start.match(/addCatalog\("\.\/assets\/characters\.json"\)/g)?.length,
    1,
    "the bundled catalog is fetched only as the one fallback",
  );
});
