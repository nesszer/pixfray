// A chatter can't wear a boss-only character: not with !avatar, and not from a look saved in the browser earlier.
import test, { mock } from "node:test";
import assert from "node:assert/strict";

// any: the page globals are set by hand here, and the sprites and the chat line are partial, so no fixed type fits.
type Loose = any;

// The overlay modules read the page when they load. These stubs let them load in Node; nothing is drawn or fetched.
const g = globalThis as Loose;
mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
g.location = { search: "" };
g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
g.document = { querySelector: () => null, createElement: () => ({ getContext: () => null }) };
g.window = g;
g.requestAnimationFrame = () => 0;

// computed imports: this file is type-checked without DOM types, and the stubs above must be set first
const load = (m: string) => import("../src/served/" + m + ".ts");
const { onMessage } = await load("overlay-sync");
const { players, settings } = await load("overlay-stage");
const { ids, sprites } = await load("overlay-sprites");

const sprite: Loose = { image: {}, loaded: true, failed: false, frames: [], animations: {}, fps: 8, load() {} };
sprites.set("knight", sprite);
sprites.set("robot", sprite);
sprites.set("seraph", { ...sprite, boss: true });
ids.push("knight");
const say = (text: string) => {
  onMessage({ username: "viewer1", userId: "55", displayName: "Viewer1", text });
  return players.get("viewer1")?.avatar;
};

test("!avatar takes a fighter but not a boss-only character", () => {
  assert.equal(say("!avatar robot"), "robot");
  assert.equal(say("!avatar seraph"), "robot");
  assert.equal(settings.viewer1?.avatar, "robot");
});

test("a saved boss-only look is not worn", () => {
  players.clear();
  settings.viewer1 = { avatar: "seraph", color: "#ffffff" };
  assert.equal(say("hi"), "knight");
});
