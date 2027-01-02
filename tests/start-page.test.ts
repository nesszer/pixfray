import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { castUnits, missingCast, nextCastUnit } from "../src/start-cast.ts";

const read = (file: string) => fs.readFileSync(file, "utf8");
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
  const done = new Set(units.map((u) => u.key));
  assert.deepEqual(missingCast(units, done, 1), []);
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

test("the start page uses the small dom module and defers the rest of the cast", () => {
  for (const file of ["src/start.ts", "src/start-tags.ts", "src/start-turnstile.ts"])
    assert.ok(read(file).includes('from "./dom.ts"'), file + " imports dom.ts");
  assert.ok(read("src/ui.ts").includes('from "./dom.ts"'), "ui.ts re-exports dom.ts");
  const scene = read("src/start-scene.ts");
  assert.ok(scene.includes("castUnits("), "the scene plans the background cast");
  assert.ok(scene.includes("startRest()"), "the rest starts after the first drawing");
  assert.equal(scene.includes("const ids = new Set("), false, "all 27 fighters are not loaded before the first frame");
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
