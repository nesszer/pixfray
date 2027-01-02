import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { castUnits, missingCast, nextCastUnit } from "../src/start-cast.ts";
import { createCastLoader } from "../src/start-cast-loader.ts";

const read = (file: string) => fs.readFileSync(file, "utf8");
const picture = {} as HTMLImageElement; // the loader stores the picture and never reads it
const hosts = ["crimson-warlord", "shuten-oni"];
const guests = ["twin-blade", "red-swordswoman"];
const crowd = ["goblin-knight", "red-samurai", "goblin-mage", "twin-blade", "blue-samurai", "red-swordswoman"];
const raids = ["knight", "pumpkin", "robot"];

test("the first scene needs no background units; later scenes list their guests, crowd and raiders", () => {
  const units = castUnits(hosts, guests, crowd, raids);
  assert.deepEqual(missingCast(units, new Set(), 0), [], "scene 0 only draws the two hosts");
  assert.ok(missingCast(units, new Set(), 1).includes("guest:twin-blade"));
  assert.ok(missingCast(units, new Set(), 1).includes("crowd:goblin-knight"));
  assert.equal(
    missingCast(units, new Set(), 1).some((k) => k.startsWith("raid:")),
    false,
  );
  assert.ok(missingCast(units, new Set(), 3).includes("raid:pumpkin"));
  assert.ok(missingCast(units, new Set(), 4).includes("crowd:goblin-knight"), "the crowd stands in scene 4 too");
  assert.equal(
    missingCast(units, new Set(), 0).some((k) => k.startsWith("crowd:")),
    false,
    "scene 0 draws without the crowd first",
  );
  const done = new Set(units.map((u) => u.key));
  assert.deepEqual(missingCast(units, done, 1), []);
});

test("onboarding passes no guests or raiders, so their pictures are never asked for", () => {
  const units = castUnits(hosts, [], crowd, []);
  assert.equal(
    units.some((u) => u.key.startsWith("guest:") || u.key.startsWith("raid:")),
    false,
  );
  assert.ok(units.some((u) => u.key.startsWith("crowd:")));
});

test("the background build finishes the scene near the scroll first and only picks ready pictures", () => {
  const units = castUnits(hosts, guests, crowd, raids);
  const done = new Set<string>();
  const ready = new Set(["guest:red-swordswoman", "crowd:goblin-knight", "raid:knight"]);
  const next = nextCastUnit(units, done, 1, (u) => ready.has(u.key));
  assert.equal(next?.key, "guest:red-swordswoman", "a ready unit the nearby scene needs wins over a later one");
  done.add("guest:red-swordswoman");
  const late = nextCastUnit(units, done, 3, (u) => ready.has(u.key));
  assert.equal(late?.key, "crowd:goblin-knight", "the first unit still needed by scene 3");
  done.add("crowd:goblin-knight");
  assert.equal(nextCastUnit(units, done, 3, (u) => ready.has(u.key))?.key, "raid:knight");
  assert.equal(
    nextCastUnit(units, done, 0, () => false),
    undefined,
    "nothing is built before its picture is ready",
  );
});

test("a guest's attack waits until the guest itself is built", () => {
  const units = castUnits(hosts, guests, crowd, raids);
  const done = new Set<string>();
  const ready = new Set(["attack:twin-blade"]);
  assert.equal(
    nextCastUnit(units, done, 1, (u) => ready.has(u.key)),
    undefined,
    "the attack is not picked while the guest is still missing",
  );
  done.add("guest:twin-blade");
  assert.equal(nextCastUnit(units, done, 1, (u) => ready.has(u.key))?.key, "attack:twin-blade");
});

test("the loader builds a guest before its attack when the idle picture loads last", async () => {
  const units = castUnits(hosts, guests, crowd, raids);
  const built: string[] = [];
  const builders = new Map(units.map((u) => [u.key, () => void built.push(u.key)]));
  let releaseIdle!: () => void;
  const idleGate = new Promise<void>((resolve) => (releaseIdle = resolve));
  const loader = createCastLoader({
    units,
    builders,
    idle: new Map(),
    sheets: new Map(),
    progress: () => 1,
    onError: () => assert.fail("no picture should fail"),
    load: async (url) => {
      if (url === "/assets/idle/twin-blade.png") await idleGate;
      return picture;
    },
  });
  loader.startRest();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(built.includes("attack:twin-blade"), false, "attack waits for the guest's idle picture");
  releaseIdle();
  for (let i = 0; i < 100 && !loader.done.has("attack:twin-blade"); i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  loader.stop();
  assert.ok(built.includes("guest:twin-blade"), "the guest is built");
  assert.ok(
    built.indexOf("guest:twin-blade") < built.indexOf("attack:twin-blade"),
    "the attack is built after the guest",
  );
  assert.ok(loader.done.has("attack:twin-blade"), "the attack finishes once its guest exists");
});

test("the start page uses the small dom module and defers the rest of the cast", () => {
  for (const file of ["src/start.ts", "src/start-tags.ts", "src/start-turnstile.ts"])
    assert.ok(read(file).includes('from "./dom.ts"'), file + " imports dom.ts");
  assert.ok(read("src/ui.ts").includes('from "./dom.ts"'), "ui.ts re-exports dom.ts");
  const scene = read("src/start-scene.ts"),
    build = read("src/start-cast-build.ts"),
    loader = read("src/start-cast-loader.ts");
  assert.ok(build.includes("castUnits("), "the cast module plans the background cast");
  assert.ok(scene.includes("startRest()"), "the rest starts after the first drawing");
  assert.ok(scene.includes("loader.prefetch()"), "the rest of the pictures are requested during the world build");
  assert.ok(
    scene.includes("if (loader.ready(targetScene())) step(0.001);"),
    "a restored later scene waits for its cast before its first drawing",
  );
  assert.ok(loader.includes("startRest"), "the loader builds the rest");
  assert.ok(loader.includes("prefetch"), "the loader can request pictures before the first drawing");
  assert.equal(scene.includes("const ids = new Set("), false, "all 27 fighters are not loaded before the first frame");
});

test("prefetch asks for the rest of the cast's pictures without building until startRest", async () => {
  const units = castUnits(hosts, guests, crowd, raids);
  const asked: string[] = [];
  const built: string[] = [];
  const builders = new Map(units.map((u) => [u.key, () => void built.push(u.key)]));
  const loader = createCastLoader({
    units,
    builders,
    idle: new Map(),
    sheets: new Map(),
    progress: () => 0,
    onError: () => assert.fail("no picture should fail"),
    load: async (url) => {
      asked.push(url);
      return picture;
    },
  });
  loader.prefetch();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(asked.includes("/assets/idle/twin-blade.png"), "the remaining pictures are requested early");
  assert.ok(asked.includes("/assets/twin-blade.png"), "attack sheets are requested early too");
  assert.deepEqual(built, [], "nothing is built before startRest");
  loader.startRest();
  for (let i = 0; i < 100 && loader.done.size < units.length; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  loader.stop();
  assert.equal(loader.done.size, units.length, "startRest builds every prefetched unit");
});

test("the pump builds ready units in one short slice instead of one per 50 ms timer", async () => {
  const units = castUnits(hosts, guests, crowd, raids);
  const built: string[] = [];
  const loader = createCastLoader({
    units,
    builders: new Map(units.map((u) => [u.key, () => void built.push(u.key)])),
    idle: new Map(),
    sheets: new Map(),
    progress: () => 0,
    onError: () => assert.fail("no picture should fail"),
    load: async () => picture,
  });
  loader.prefetch();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const at = performance.now();
  loader.startRest();
  for (let i = 0; i < 200 && loader.done.size < units.length; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  const took = performance.now() - at;
  loader.stop();
  assert.equal(built.length, units.length);
  assert.ok(took < 400, "all ready units build within the budget, not one per 50 ms slice: " + took.toFixed(0) + " ms");
});

test("the cast loader finishes every unit in order before resolving in all-now mode", async () => {
  const units = castUnits(hosts, guests, crowd, raids);
  const built: string[] = [];
  const builders = new Map(units.map((u) => [u.key, () => void built.push(u.key)]));
  const errors: unknown[] = [];
  const loader = createCastLoader({
    units,
    builders,
    idle: new Map(),
    sheets: new Map(),
    progress: () => 0,
    onError: (error) => errors.push(error),
    load: async () => picture,
  });
  await loader.loadAll();
  assert.deepEqual(
    built,
    units.map((u) => u.key),
    "every builder runs in units order before loadAll resolves",
  );
  assert.equal(loader.done.size, units.length);
  assert.deepEqual(errors, []);
});

test("reduced motion waits for prefetched pictures still in flight before building", async () => {
  const units = castUnits(hosts, guests, crowd, raids);
  const built: string[] = [];
  const errors: unknown[] = [];
  const gates: (() => void)[] = [];
  const loader = createCastLoader({
    units,
    builders: new Map(units.map((u) => [u.key, () => void built.push(u.key)])),
    idle: new Map(),
    sheets: new Map(),
    progress: () => 0,
    onError: (error) => errors.push(error),
    load: () =>
      new Promise<HTMLImageElement>((resolve) => {
        gates.push(() => resolve(picture));
      }),
  });
  loader.prefetch();
  assert.ok(gates.length > 0, "prefetch starts the loads");
  const all = loader.loadAll();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(built, [], "no builder runs while prefetched pictures are still loading");
  assert.deepEqual(errors, []);
  for (const go of gates) go();
  await all;
  assert.deepEqual(
    built,
    units.map((u) => u.key),
    "every unit is built in order once the pictures resolve",
  );
  assert.deepEqual(errors, []);
  assert.equal(loader.done.size, units.length);
});

test("each cast picture url is requested once, even when units share an idle picture", async () => {
  const units = castUnits(hosts, guests, crowd, raids);
  const asked: string[] = [];
  const builders = new Map(units.map((u) => [u.key, () => {}]));
  const loader = createCastLoader({
    units,
    builders,
    idle: new Map(),
    sheets: new Map(),
    progress: () => 0,
    onError: () => assert.fail("no picture should fail"),
    load: async (url) => {
      asked.push(url);
      return picture;
    },
  });
  loader.startRest();
  loader.stop();
  assert.equal(new Set(asked).size, asked.length, "no url is asked for twice");
  assert.equal(asked.filter((url) => url === "/assets/idle/twin-blade.png").length, 1);
  assert.ok(asked.includes("/assets/idle/red-swordswoman.png"));
  assert.ok(asked.includes("/assets/twin-blade.png"), "attack sheets still load");
});

test("a failed picture calls onError once and builds nothing", async () => {
  const units = castUnits([], [], ["goblin-knight", "red-samurai"], []);
  const built: string[] = [];
  const builders = new Map(units.map((u) => [u.key, () => void built.push(u.key)]));
  let errors = 0;
  const loader = createCastLoader({
    units,
    builders,
    idle: new Map(),
    sheets: new Map(),
    progress: () => 0,
    onError: () => void errors++,
    load: async () => {
      throw new Error("no picture");
    },
  });
  await loader.loadAll();
  assert.equal(errors, 1);
  assert.deepEqual(built, []);
});

test("stop ends the background build and the all-now build", async () => {
  const units = castUnits([], [], ["goblin-knight", "red-samurai", "goblin-mage"], []);
  const backgroundBuilt: string[] = [];
  const background = createCastLoader({
    units,
    builders: new Map(units.map((u) => [u.key, () => void backgroundBuilt.push(u.key)])),
    idle: new Map(),
    sheets: new Map(),
    progress: () => 0,
    onError: () => {},
    load: async () => picture,
  });
  background.startRest();
  background.stop();
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(backgroundBuilt, [], "no builder runs after stop");

  const allNowBuilt: string[] = [];
  const stopper: { stop?: () => void } = {};
  const allNow = createCastLoader({
    units,
    builders: new Map(
      units.map((u) => [
        u.key,
        () => {
          allNowBuilt.push(u.key);
          stopper.stop?.();
        },
      ]),
    ),
    idle: new Map(),
    sheets: new Map(),
    progress: () => 0,
    onError: () => {},
    load: async () => picture,
  });
  stopper.stop = allNow.stop;
  await allNow.loadAll();
  assert.equal(allNowBuilt.length, 1, "the build stops after the current unit");
});

test("the video poster waits until the video is near, with a noscript copy for browsers without JavaScript", async () => {
  const html = read("start/index.html");
  const firstVideo = /<video\b[^>]*>/.exec(html)?.[0] ?? "";
  assert.ok(firstVideo.includes('data-poster="/assets/clips/one-pixel.jpg"'));
  assert.equal(/\sposter=/.test(firstVideo), false, "the main video does not fetch the poster eagerly");
  assert.match(html, /<noscript>.*<video\b[^>]*\bposter="\/assets\/clips\/one-pixel\.jpg".*<\/noscript>/s);

  const video = { dataset: { poster: "/assets/clips/one-pixel.jpg" }, poster: "" };
  let callback: (entries: { isIntersecting: boolean }[]) => void = () => {};
  let disconnected = false;
  const globals: Record<string, unknown> = {
    localStorage: { getItem: () => "" },
    document: {
      querySelectorAll: () => [],
      querySelector: (selector: string) => (selector.includes("video.home-video") ? video : null),
    },
    IntersectionObserver: class {
      constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
        callback = cb;
      }
      observe() {}
      disconnect() {
        disconnected = true;
      }
    },
  };
  for (const [name, value] of Object.entries(globals))
    Object.defineProperty(globalThis, name, { value, configurable: true });
  await import("../src/intro/back.ts");
  assert.equal(video.poster, "");
  callback([{ isIntersecting: false }]);
  assert.equal(video.poster, "");
  callback([{ isIntersecting: true }]);
  assert.equal(video.poster, "/assets/clips/one-pixel.jpg");
  assert.equal(disconnected, true);
});
