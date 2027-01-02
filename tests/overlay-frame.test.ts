// The overlay draw loop's savings (src/served/overlay-frame.ts): the text width cache, font changes and idle detection.
import test from "node:test";
import assert from "node:assert/strict";
import { createDrawLoop, createTextWidths, sceneIdle, setFont } from "../src/served/overlay-frame.ts";
import type { Scene } from "../src/served/overlay-frame.ts";

/** A canvas that counts font assignments and measureText calls; each character is 10 px wide at any font. */
function fakeCanvas() {
  let font = "10px sans-serif";
  const canvas = {
    fontSets: 0,
    measured: [] as string[], // as: an empty list typed for the pushes below
    get font() {
      return font;
    },
    set font(value: string) {
      canvas.fontSets++;
      font = value;
    },
    measureText(text: string) {
      canvas.measured.push(font + "|" + text);
      return { width: text.length * 10 };
    },
  };
  return canvas;
}

test("overlay frame: a width is measured once per font and text, with that font set", () => {
  const ctx = fakeCanvas(),
    width = createTextWidths();
  assert.equal(width(ctx, "bold 20px a", "alice · 1000"), 120);
  assert.equal(width(ctx, "bold 20px a", "alice · 1000"), 120);
  assert.deepEqual(ctx.measured, ["bold 20px a|alice · 1000"], "the second ask is a cache hit");
  width(ctx, "bold 14px a", "alice · 1000");
  assert.equal(ctx.measured.length, 2, "another font is its own entry");
  assert.equal(ctx.measured[1], "bold 14px a|alice · 1000", "measured with its font");
  const small = createTextWidths(2);
  small(ctx, "f", "a");
  small(ctx, "f", "b");
  small(ctx, "f", "c"); // full: starts over
  small(ctx, "f", "a");
  assert.equal(ctx.measured.length, 6, "a full cache is emptied, so it stays bounded");
});

test("overlay frame: setFont assigns only a different font", () => {
  const ctx = fakeCanvas();
  setFont(ctx, "bold 20px a");
  setFont(ctx, "bold 20px a");
  assert.equal(ctx.fontSets, 1);
  setFont(ctx, "bold 14px a");
  assert.equal(ctx.fontSets, 2);
});

test("overlay frame: an empty, still stage is idle; a fighter or anything still fading keeps the loop running", () => {
  const still: Scene = {
    demo: false,
    fighters: 0,
    trail: 0,
    effects: 0,
    announcements: 0,
    queued: 0,
    loot: false,
    boss: false,
    push: false,
  };
  assert.equal(sceneIdle(still), true);
  const busy: Partial<Scene>[] = [
    { fighters: 1 },
    { trail: 3 },
    { effects: 2 },
    { announcements: 1 },
    { queued: 1 },
    { loot: true },
    { boss: true },
    { push: true },
    { demo: true },
  ];
  for (const change of busy) assert.equal(sceneIdle({ ...still, ...change }), false, JSON.stringify(change));
});

/** createDrawLoop with a fake frame queue and timers: `stage` is what the next idle() sees. */
function fakeLoop() {
  const f = {
    stage: 0, // things on stage; 0 is idle
    paused: false,
    frames: [] as ((now: number) => void)[], // as: an empty queue typed for the pushes below
    timers: new Map<number, () => void>(),
    nextTimer: 1,
    drawn: 0,
    woken: 0,
    checks: 0,
  };
  const loop = createDrawLoop({
    draw: () => {
      f.drawn++;
      loop.next();
    },
    idle: () => f.stage === 0,
    paused: () => f.paused,
    frame: (draw) => f.frames.push(draw),
    later: (check) => {
      const id = f.nextTimer++;
      f.timers.set(id, check);
      return id;
    },
    cancel: (id) => void (id !== undefined && f.timers.delete(id)),
    onWake: () => f.woken++,
    onIdleCheck: () => f.checks++,
    checkMs: 250,
  });
  /** Runs the frames now queued (one browser repaint). */
  const repaint = () => f.frames.splice(0).forEach((draw) => draw(0));
  /** Fires the timers now waiting. */
  const tick = () => {
    const due = [...f.timers.values()];
    f.timers.clear();
    due.forEach((fn) => fn());
  };
  return { f, loop, repaint, tick };
}

test("overlay draw loop: an idle stage stops asking for frames; wake() starts it with one frame", () => {
  const { f, loop, repaint, tick } = fakeLoop();
  f.stage = 1;
  f.frames.push(() => loop.next()); // startDrawing's first frame
  repaint();
  assert.equal(f.frames.length, 1, "a busy stage asks for the next frame");
  f.stage = 0;
  repaint();
  assert.deepEqual([loop.drawing, f.frames.length, f.timers.size], [false, 0, 1], "stopped, one idle check waiting");
  tick();
  assert.deepEqual([f.checks, f.frames.length, f.timers.size], [1, 0, 1], "a still-idle check waits again");
  // a fighter spawns, a socket event or a loot push arrives: each calls wake()
  f.stage = 1;
  loop.wake();
  assert.deepEqual([loop.drawing, f.woken, f.frames.length, f.timers.size], [true, 1, 1, 0], "the check is cancelled");
  loop.wake();
  assert.equal(f.frames.length, 1, "a second wake() while drawing asks for no extra frame");
  repaint();
  assert.equal(f.drawn, 2, "the idle frame, then the woken one");
  assert.equal(f.frames.length, 1, "and the loop keeps going while the stage is busy");
});

test("overlay draw loop: the idle check starts a loop nothing woke; a paused demo stays stopped", () => {
  const { f, loop, repaint, tick } = fakeLoop();
  loop.next(); // an idle frame
  assert.equal(loop.drawing, false);
  f.stage = 2; // something came on stage without wake()
  tick();
  assert.deepEqual([loop.drawing, f.woken, f.frames.length, f.checks], [true, 1, 1, 0]);
  repaint();
  assert.equal(f.drawn, 1);
  // the demo scrolled out of view: no frames, and wake() does nothing until it is back
  f.paused = true;
  loop.stop();
  f.frames.length = 0;
  loop.wake();
  assert.deepEqual([loop.drawing, f.frames.length], [false, 0]);
  f.paused = false;
  loop.wake();
  assert.deepEqual([loop.drawing, f.frames.length], [true, 1]);
});

test("overlay draw loop: stop() cancels a pending idle check, so a stopped loop starts only on wake()", () => {
  const { f, loop, tick } = fakeLoop();
  loop.next(); // an idle frame leaves one check waiting
  assert.equal(f.timers.size, 1);
  loop.stop();
  assert.equal(f.timers.size, 0, "the pending check is cancelled");
  tick();
  assert.deepEqual([loop.drawing, f.checks, f.frames.length], [false, 0, 0], "nothing runs while stopped");
  loop.wake();
  assert.deepEqual([loop.drawing, f.frames.length], [true, 1], "wake() starts it again");
});

test("overlay draw loop: a hidden (paused) overlay draws nothing; coming back draws one frame, no backlog", () => {
  const { f, loop, repaint, tick } = fakeLoop();
  loop.next(); // an idle frame before the switch went off
  f.paused = true; // hidden: the hook overlay-draw.ts passes is true
  loop.stop();
  f.stage = 3; // things come on stage while hidden
  loop.wake();
  tick();
  repaint();
  assert.deepEqual([loop.drawing, f.drawn, f.frames.length, f.woken], [false, 0, 0, 0], "hidden: no frame, no wake");
  f.paused = false;
  loop.wake();
  repaint();
  assert.deepEqual([loop.drawing, f.woken, f.drawn, f.frames.length], [true, 1, 1, 1], "one frame, then live");
});
