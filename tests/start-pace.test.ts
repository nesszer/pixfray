// What the 3D arena on /start does on a slower machine: a smaller picture first, stills when that can't help.
import test from "node:test";
import assert from "node:assert/strict";
import { nextQuality, pacer, PLAIN, QUALITY, softwareGl } from "../src/start-pace.ts";

const run = (ms: number, count = 40) => Array.from({ length: count }, () => ms);
const last = QUALITY.length - 1;

test("nextQuality keeps a smooth picture, shrinks a slow one, and gives up only when nothing helps", () => {
  assert.equal(nextQuality([], 0), 0, "nothing measured yet");
  for (const ms of [7, 16.7, 22]) assert.equal(nextQuality(run(ms), 0), 0, ms + " ms is smooth");
  assert.equal(nextQuality(run(33), 0), 1, "one step down");
  assert.equal(nextQuality(run(70), 0), 2, "far off: two steps");
  assert.equal(nextQuality(run(70), last - 1), last, "never past the last step");
  assert.equal(nextQuality(run(70), last), last, "14 frames a second at the smallest size still plays");
  assert.equal(nextQuality(run(120), last), "still");
  assert.equal(nextQuality(run(250, 8), 0), "still", "hopeless at any size");
});

test("nextQuality ignores a few long frames in a smooth run", () => {
  assert.equal(nextQuality([...run(16), ...run(900, 5)], 0), 0);
});

test("a steady machine settles: from any speed the steps end in at most four rounds", () => {
  for (let ms = 5; ms < 400; ms += 5) {
    let quality = 0,
      rounds = 0;
    for (;;) {
      const next = nextQuality(run(ms), quality);
      if (next === "still" || next === quality) break;
      assert.ok(next > quality, "it only goes down");
      quality = next;
      assert.ok(++rounds <= 4, ms + " ms keeps changing");
    }
  }
});

/** Runs a machine for a while; cost gives a frame's time at a quality step. Returns the last answer and the time it took. */
function play(cost: (quality: number) => number, seconds: number, pace = pacer(), open = true) {
  let state: number | "still" = 0,
    time = 0;
  while (time < seconds * 1000 && state !== "still") {
    const ms = cost(state);
    time += ms;
    state = pace(ms, open);
  }
  return { state, time };
}

test("a frozen page gives up within seconds, even while the arena opens; one long stop doesn't", () => {
  for (const ms of [300, 1000, 4000]) {
    const { state, time } = play(() => ms, 60, pacer(), false);
    assert.equal(state, "still", ms + " ms frames");
    assert.ok(time <= Math.max(2 * ms, 3000), "after " + time + " ms");
  }
  const pace = pacer();
  assert.equal(pace(9000, false), 0, "one stop: the laptop woke up");
  assert.equal(pace(16, false), 0);
  assert.equal(pace(2000, false), 0);
  assert.equal(pace(16, false), 0);
  assert.equal(pace(9000, false), 0);
  assert.equal(pace(260, false), 0, "a slow frame right after waking up");
});

test("a slow graphics card gets a smaller picture; a slow processor keeps the sharp one", () => {
  const graphics = play((q) => 5 + 40 * QUALITY[q]! ** 2, 30); // in range: a quality step
  assert.ok(graphics.state !== "still" && graphics.state > 0, "smaller: " + graphics.state);
  assert.equal(play(() => 40, 30).state, 0, "a smaller picture didn't help, so it goes back");
  assert.equal(play(() => 120, 30).state, "still", "too slow whatever the size");
});

test("the plain step comes first: alone when it is enough, and never judged as a smaller picture", () => {
  // half the time goes to smoothing edges
  assert.equal(play((q) => (q < PLAIN ? 30 : 15), 30).state, PLAIN, "full size, plain edges");
  // plain edges don't help here, a smaller picture does
  const weak = play((q) => 2 + 38 * QUALITY[q]! ** 2, 30); // in range: a quality step
  assert.ok(weak.state !== "still" && weak.state > PLAIN, "it went on to a smaller one: " + weak.state);
});

test("a heavier scene after a light one is judged by its own frames", () => {
  // fixed cost + pixels + smoothing edges; the raid costs twice the duel
  for (const [fixed, pixels, edges] of [
    [2, 18, 10],
    [4, 15, 8],
    [1, 20, 4],
  ] as const) {
    const pace = pacer(),
      cost = (heavy: number) => (q: number) => heavy * (fixed + pixels * QUALITY[q]! ** 2 + (q < PLAIN ? edges : 0)); // in range
    assert.equal(play(cost(1), 20, pace).state, PLAIN, "the light scene needs only plain edges");
    const { state } = play(cost(2), 30, pace);
    assert.ok(state !== "still" && state > PLAIN, "the heavy one gets a smaller picture: " + state);
  }
});

test("a picture made smaller by a busy moment grows back, once", () => {
  const pace = pacer();
  assert.ok(play((q) => (q ? 16 : 40), 3, pace).state !== 0, "a busy moment");
  const seen = new Set<number>();
  let changes = 0,
    state = 2;
  for (let i = 0; i < 4000; i++) {
    const next = pace(state === 1 ? 40 : 16, true); // the step above is too slow after all
    assert.ok(next !== "still");
    if (next !== state) changes++;
    seen.add((state = next));
  }
  assert.ok(seen.has(1), "it tried the bigger one");
  assert.ok(changes <= 4, changes + " changes: it must not keep switching");
});

test("only smooth runs in a row grow the picture back: a machine that is slow half the time stays small", () => {
  const pace = pacer();
  let state: number | "still" = 0;
  const feed = (ms: number, count = 40) => run(ms, count).forEach((gap) => (state = pace(gap, true)));
  feed(70, 36);
  feed(50);
  feed(30);
  assert.equal(state, last, "the smallest size, and each step down helped");
  for (let i = 0; i < 20; i++) {
    feed(16);
    feed(30);
    assert.equal(state, last, "after " + (i + 1) + " smooth runs with slow ones between");
  }
  for (let i = 0; i < 6; i++) feed(16);
  assert.equal(state, last - 1, "six in a row");
});

test("softwareGl knows the drawers that run without a graphics card", () => {
  for (const name of [
    "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)",
    "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0)",
    "llvmpipe (LLVM 17.0.6, 256 bits)",
    "Apple Software Renderer",
  ])
    assert.ok(softwareGl(name), name);
  for (const name of [
    "ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)",
    "Adreno (TM) 610",
    "Mali-G52",
    "WebKit WebGL",
  ])
    assert.ok(!softwareGl(name), name);
});
