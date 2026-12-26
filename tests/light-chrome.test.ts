import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { lighten, PACE } from "./light-chrome.ts";

type Canvas = { width: number; height: number; isConnected?: boolean };
const g = globalThis as unknown as Record<string, unknown>; // as: the fake page globals go on Node's global object
const read = (name: string) => fs.readFileSync("tests/" + name, "utf8");

// A page with a hand-turned clock: 60 Hz animation frames, timers, and a WebGL2 class that counts the draws let through.
async function withPage(t: test.TestContext, run: (page: ReturnType<typeof fake>) => Promise<void> | void) {
  const page = fake();
  const keep = Object.fromEntries(Object.keys(page.globals).map((k) => [k, g[k]]));
  Object.assign(g, page.globals);
  t.mock.method(performance, "now", () => page.now());
  try {
    lighten(PACE);
    await run(page);
  } finally {
    Object.assign(g, keep);
  }
}
function fake() {
  let now = 1000,
    ids = 0;
  const frames = new Map<number, (t: number) => void>();
  let timers: { at: number; fn: () => void }[] = [];
  const errors: unknown[] = [];
  class Gl {
    drawn: string[] = [];
    declare canvas: Canvas;
    constructor(canvas: Canvas) {
      this.canvas = canvas;
    }
    clear() {
      this.drawn.push("clear");
    }
    drawArrays() {
      this.drawn.push("drawArrays");
    }
    drawElements() {
      this.drawn.push("drawElements");
    }
    drawArraysInstanced() {
      this.drawn.push("drawArraysInstanced");
    }
    drawElementsInstanced() {
      this.drawn.push("drawElementsInstanced");
    }
    blitFramebuffer() {
      this.drawn.push("blitFramebuffer");
    }
  }
  return {
    errors,
    Gl,
    now: () => now,
    globals: {
      requestAnimationFrame: (f: (t: number) => void) => (frames.set(++ids, f), ids),
      cancelAnimationFrame: (id: number) => void frames.delete(id),
      reportError: (e: unknown) => void errors.push(e),
      setTimeout: (fn: () => void, ms: number) => void timers.push({ at: now + ms, fn }),
      WebGL2RenderingContext: Gl,
    },
    // lag: how far a frame's own time is behind the clock
    async pass(ms: number, lag = () => 0) {
      for (const end = now + ms; now < end;) {
        now += 1000 / 60;
        const ready = timers.filter((x) => x.at <= now);
        timers = timers.filter((x) => x.at > now);
        for (const x of ready) x.fn();
        const batch = [...frames.values()];
        frames.clear();
        const at = now - lag();
        for (const f of batch) f(at);
        await Promise.resolve();
      }
    },
  };
}
const raf = (f: (t: number) => void) => (g.requestAnimationFrame as (f: (t: number) => void) => number)(f); // as: set above
const cancel = (id: number) => (g.cancelAnimationFrame as (id: number) => void)(id); // as: set above

test("animation frames run at about 20 a second", (t) =>
  withPage(t, async (page) => {
    let n = 0;
    const tick = () => {
      n++;
      raf(tick);
    };
    raf(tick);
    await page.pass(3000);
    assert.ok(n >= 54 && n <= 63, n + " frames in 3 s");
  }));

test("frame times are never under 47 ms apart, also when they lag the clock", (t) =>
  withPage(t, async (page) => {
    const times: number[] = [];
    const tick = (at: number) => {
      times.push(at);
      raf(tick);
    };
    raf(tick);
    let n = 0;
    await page.pass(3000, () => (n++ % 7) * 2);
    const gaps = times.slice(1).map((at, i) => at - times[i]!); // in range: i starts at 0 for the second time
    assert.ok(gaps.length > 40, gaps.length + " gaps");
    assert.ok(Math.min(...gaps) >= 47, "smallest gap " + Math.min(...gaps));
  }));

test("a cancelled frame never runs, a failing one doesn't stop the rest", (t) =>
  withPage(t, async (page) => {
    const ran: string[] = [];
    let later = 0;
    cancel(raf(() => ran.push("cancelled before")));
    raf(() => {
      cancel(later);
      throw new Error("boom");
    });
    later = raf(() => ran.push("cancelled by an earlier callback"));
    raf(() => ran.push("last"));
    await page.pass(200);
    assert.deepEqual(ran, ["last"]);
    assert.equal(page.errors.length, 1);
  }));

test("a WebGL loop draws one whole frame every 5 s", (t) =>
  withPage(t, async (page) => {
    const gl = new page.Gl({ width: 10, height: 10, isConnected: true });
    const tick = () => {
      gl.clear();
      gl.drawElements();
      gl.blitFramebuffer();
      raf(tick);
    };
    raf(tick);
    await page.pass(12000);
    const whole = ["clear", "drawElements", "blitFramebuffer"];
    assert.deepEqual(gl.drawn, [...whole, ...whole, ...whole]);
  }));

test("a draw after a pause, a resized canvas and a canvas outside the page always draw", (t) =>
  withPage(t, async (page) => {
    const canvas = { width: 10, height: 10, isConnected: true };
    const gl = new page.Gl(canvas),
      off = new page.Gl({ width: 10, height: 10, isConnected: false }),
      worker = new page.Gl({ width: 1, height: 1 });
    gl.drawArrays();
    await page.pass(3100);
    gl.drawArrays();
    assert.equal(gl.drawn.length, 2, "after a pause");
    await page.pass(100);
    gl.drawArrays();
    assert.equal(gl.drawn.length, 2, "again at once");
    await page.pass(100);
    canvas.width = 20;
    gl.drawArrays();
    assert.equal(gl.drawn.length, 3, "after a resize");
    for (let i = 0; i < 5; i++) {
      off.drawElements();
      worker.drawElements();
      await page.pass(50);
    }
    assert.equal(off.drawn.length, 5);
    assert.equal(worker.drawn.length, 5);
  }));

test("the page suites use it; the graphics restart test and the overlay bench keep the plain Chrome", () => {
  for (const name of ["ui.ts", "arena-browser.ts", "dev-ui.ts"])
    assert.match(read(name), /(= await|=>) launchLight\(/, name);
  for (const name of ["overlay-gpu-restart.ts", "overlay-bench.ts"])
    assert.doesNotMatch(read(name), /light-chrome/, name);
});
