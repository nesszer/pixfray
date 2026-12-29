// The steady head (src/served/steady-head.ts): one head size per sheet and a head path that ignores raised weapons, so
// hats, crowns and pets stay put. Measures are in frame heights: cx from the frame's centre, top from its top.
import test from "node:test";
import assert from "node:assert/strict";
import {
  computeSteadySheet,
  computeSteadyWalk,
  headFor,
  indexSteadyHeads,
  steadyHead,
  validHead,
} from "../src/served/steady-head.ts";
import type { RawFrameMeasure, RawLyingInfo } from "../src/served/steady-head.ts";
import * as hats from "../src/served/hats.ts";

function must<T>(value: T | null | undefined, message?: string): T {
  assert.ok(value !== undefined && value !== null, message ?? "expected a value");
  return value;
}

type Rgb = readonly [number, number, number];
const FRAME = { x: 0, y: 0, w: 1000, h: 1000 };
const raw = (cx: number, top: number, w = 0.3, bodyH = 0.9): RawFrameMeasure => ({ cx, top, w, bodyH });
const list = (measures: (RawFrameMeasure | null)[]) => measures.map((m) => ({ frame: FRAME, raw: m }));
const IDLE = list([raw(0, 0.1), raw(0, 0.1), raw(0, 0.1)]);
const back = (h: { top: number; left: number; right: number }) => ({
  cx: (h.left + h.right) / 2 - 0.5,
  top: h.top,
  w: h.right - h.left,
});
const near = (actual: number, expected: number, what: string, tol = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tol, what + ": " + actual + " is not " + expected);
const steadied = (name: string, measures: (RawFrameMeasure | null)[]) =>
  must(computeSteadySheet({ frames: IDLE, animations: { idle: IDLE, [name]: list(measures) } }).animations[name]).map(
    back,
  );
// a stand-in image that fails the test when any pixel is read
const untouchable = new Proxy(
  {},
  {
    get() {
      throw new Error("pixels must not be read");
    },
  },
) as unknown as CanvasImageSource; // reason: only passed through, never drawn

test("a catalog hint is returned as it is for every frame, without reading pixels", () => {
  const hint = { top: 0.1, left: 0.3, right: 0.7 };
  assert.equal(Boolean(validHead(hint)), true);
  assert.equal(Boolean(validHead(null)), false);
  assert.equal(Boolean(validHead({ top: 0.1, left: 0.7, right: 0.3 })), false);
  assert.equal(headFor(untouchable, FRAME, hint), hint);
  assert.equal(steadyHead({ frames: [FRAME], head: hint }, untouchable, FRAME), hint);
  assert.equal(hats.headFor, headFor);
  assert.equal(hats.steadyHead, steadyHead);
});

test("home is the median of idle and walk, and every head has the home width", () => {
  const idle = list([raw(0, 0.08), raw(0, 0.1), raw(0, 0.12)]);
  const out = computeSteadySheet({
    frames: idle,
    animations: { idle, attack: list([raw(0, 0.1, 0.25), raw(0, 0.1, 0.62)]) },
  });
  near(must(out.home).top, 0.1, "home top");
  near(must(out.home).w, 0.3, "home width");
  for (const h of [...must(out.animations.idle), ...must(out.animations.attack)]) near(back(h).w, 0.3, "width");
  near(must(computeSteadySheet({ frames: idle }).home).top, 0.1, "a sheet without animations uses its frames");
});

test("a raised weapon or a wide arm takes the nearest believable head, the earlier one on a tie", () => {
  const raised = steadied("attack", [raw(0.02, 0.12), raw(0, 0.02, 0.55), raw(-0.04, 0.1)]);
  near(must(raised[1]).cx, 0.02, "tie: the earlier frame's cx");
  near(must(raised[1]).top, 0.12, "tie: the earlier frame's top");
  const arm = steadied("attack", [raw(0, 0.1), raw(0.22, 0.1), raw(0.3, 0.1), raw(0.05, 0.12)]);
  near(must(arm[1]).cx, 0, "nearest is the frame before");
  near(must(arm[2]).cx, 0.05, "nearest is the frame after");
  const narrow = steadied("walk", [raw(0, 0.1), raw(0.1, 0.1, 0.2), raw(0, 0.1), raw(0, 0.1), raw(0, 0.1)]);
  near(must(narrow[1]).cx, 0, "a sliver is not a head");
  for (const h of steadied("attack", [raw(0, 0.01), raw(0.3, 0.1), null])) {
    near(h.cx, 0, "none believable: home cx");
    near(h.top, 0.1, "none believable: home top");
  }
});

test("a real nod is followed; a bigger step is limited to 0.08 a frame", () => {
  const tops = [0.1, 0.13, 0.16, 0.13];
  for (const name of ["attack", "cheer"])
    steadied(
      name,
      tops.map((t) => raw(0, t)),
    ).forEach((h, i) => near(h.top, must(tops[i]), name + " " + i));
  const step = steadied("attack", [raw(0, 0.1), raw(0, 0.26), raw(0, 0.26), raw(0, 0.1)]).map((h) => h.top);
  [0.1, 0.18, 0.26, 0.18].forEach((want, i) => near(must(step[i]), want, "step " + i));
  near(must(steadied("attack", [raw(0, 0.1), raw(0.13, 0.1)])[1]).cx, 0.08, "sideways too");
});

const lying: RawLyingInfo = {
  figLeft: 100,
  figRight: 899,
  leftTop: 700,
  rightTop: 650,
  leftRgb: [190, 50, 45],
  rightRgb: [30, 30, 220],
};
const knockout = (standingRgb: Rgb | null, info: RawLyingInfo = lying) =>
  must(
    computeSteadySheet({
      frames: IDLE,
      animations: {
        idle: IDLE,
        ko: [
          { frame: FRAME, raw: raw(0, 0.12) },
          { frame: FRAME, raw: raw(0, 0.65, 0.8, 0.3), lying: info },
          { frame: FRAME, raw: null },
        ],
      },
      standingRgb,
    }).animations.ko,
  ).map(back);

test("a fallen fighter's head is the end that has the head's colours, without the step limit", () => {
  const left = knockout([200, 40, 40]),
    right = knockout([25, 30, 215]);
  near(must(left[0]).top, 0.12, "still upright: its own head");
  near(must(left[1]).cx, -0.25, "left end", 0.002);
  near(must(left[1]).top, 0.7, "left end top", 0.002);
  near(must(right[1]).cx, 0.25, "right end", 0.002);
  near(must(right[1]).top, 0.65, "right end top", 0.002);
  near(must(right[2]).cx, must(right[1]).cx, "an empty frame keeps the last head");
  near(must(knockout(null)[1]).cx, -0.25, "unknown colours: left", 0.002);
  const tie = { ...lying, leftRgb: [50, 100, 100], rightRgb: [150, 100, 100] } satisfies RawLyingInfo;
  near(must(knockout([100, 100, 100], tie)[1]).cx, -0.25, "a tie: left", 0.002);
});

test("a fallen frame that is only a little shorter still uses the lying end, not the upright head", () => {
  const fallen = (standingRgb: Rgb) =>
    must(
      computeSteadySheet({
        frames: IDLE,
        animations: {
          idle: IDLE,
          ko: [
            { frame: FRAME, raw: raw(0, 0.12) },
            // bodyH 0.65 is ~0.72x home 0.9, top 0.34 is +0.24 below home 0.1, w 0.18 is narrow: not believable,
            // and not under 0.65x home, so only the little-shorter lying rule can place this head.
            { frame: FRAME, raw: raw(0, 0.34, 0.18, 0.65), lying },
          ],
        },
        standingRgb,
      }).animations.ko,
    ).map(back);
  const left = fallen([200, 40, 40]);
  const right = fallen([25, 30, 215]);
  near(must(left[1]).cx, -0.25, "left end", 0.002);
  near(must(left[1]).top, 0.7, "left end top", 0.002);
  near(must(right[1]).cx, 0.25, "right end", 0.002);
  near(must(right[1]).top, 0.65, "right end top", 0.002);
  assert.ok(Math.abs(must(left[1]).top - 0.12) > 0.1, "does not snap back up to the upright ko frame");
});

test("indexSteadyHeads prefers the clamped walk head over the unclamped frames head for a shared frame", () => {
  const f0 = { x: 0, y: 0, w: 1000, h: 1000 };
  const f1 = { x: 1000, y: 0, w: 1000, h: 1000 };
  const idleAt = [2000, 3000, 4000].map((x) => ({ frame: { x, y: 0, w: 1000, h: 1000 }, raw: raw(0, 0.1) }));
  const walkEntries = [
    { frame: f0, raw: raw(0, 0.1) },
    { frame: f1, raw: raw(0, 0.26) },
  ];
  const result = computeSteadySheet({ frames: walkEntries, animations: { idle: idleAt, walk: walkEntries } });
  near(must(result.frames[1]).top, 0.26, "the frames list itself is unclamped");
  near(must(must(result.animations.walk)[1]).top, 0.18, "the walk list clamps the step to 0.08");
  const indexed = indexSteadyHeads(
    [f0, f1],
    {
      idle: idleAt.map((e) => e.frame),
      walk: [f0, f1],
    },
    result,
  );
  near(must(indexed.get("1000,0,1000,1000")).top, 0.18, "the clamped walk head wins over the frames head");
});

test("a walk sheet with wider cells keeps the head's size and centre", () => {
  const home = raw(0.02, 0.1);
  const wide = { x: 0, y: 0, w: 2000, h: 1000 };
  const head = must(computeSteadyWalk([{ frame: wide, raw: raw(0.02, 0.12) }], home)[0]);
  near((head.right - head.left) * 2, 0.3, "width in frame heights");
  near(((head.left + head.right) / 2 - 0.5) * 2, 0.02, "centre in frame heights");
  near(head.top, 0.12, "top");
});
