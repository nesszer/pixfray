import assert from "node:assert/strict";
import test from "node:test";
import { lighten, PACE } from "./light-chrome.ts";

// A page with a hand-turned clock, one canvas in it whose size setters clear it, and a WebGL2 class that counts draws.
class Canvas {
  isConnected = true;
  #width = 300;
  #height = 150;
  get width() {
    return this.#width;
  }
  set width(value: number) {
    this.#width = value;
  }
  get height() {
    return this.#height;
  }
  set height(value: number) {
    this.#height = value;
  }
}
class Gl {
  drawn: string[] = [];
  canvas = new Canvas();
  clear() {
    this.drawn.push("clear");
  }
  drawElements(picture: string) {
    this.drawn.push(picture);
  }
}

type Raf = (frame: (at: number) => void) => void;
async function onPage(
  t: test.TestContext,
  run: (gl: Gl, pass: (ms: number) => Promise<void>, raf: Raf) => Promise<void>,
) {
  let now = 1000;
  let frames: ((at: number) => void)[] = [];
  let timers: { at: number; fn: () => void }[] = [];
  const fakes: Record<string, unknown> = {
    requestAnimationFrame: (frame: (at: number) => void) => frames.push(frame),
    cancelAnimationFrame: () => {},
    reportError: (error: unknown) => {
      throw error;
    },
    setTimeout: (fn: () => void, ms: number) => void timers.push({ at: now + ms, fn }),
    HTMLCanvasElement: Canvas,
    WebGL2RenderingContext: Gl,
  };
  const page = globalThis as unknown as Record<string, unknown>; // as: the fake page globals go on Node's global object
  const keep = Object.fromEntries(Object.keys(fakes).map((name) => [name, page[name]]));
  const protos = [Canvas.prototype, Gl.prototype].map(
    (proto) => [proto, Object.getOwnPropertyDescriptors(proto)] as const,
  );
  Object.assign(page, fakes);
  t.mock.method(performance, "now", () => now);
  try {
    lighten(PACE);
    const pass = async (ms: number) => {
      for (const end = now + ms; now < end;) {
        now += 1000 / 60;
        const ready = timers.filter((timer) => timer.at <= now);
        timers = timers.filter((timer) => timer.at > now);
        for (const timer of ready) timer.fn();
        const batch = frames;
        frames = [];
        for (const frame of batch) frame(now);
        await Promise.resolve();
      }
    };
    await run(new Gl(), pass, page.requestAnimationFrame as Raf); // as: lighten() put its own there
  } finally {
    for (const [proto, own] of protos) Object.defineProperties(proto, own);
    Object.assign(page, keep);
  }
}

test("a loop that ends has its last frame drawn, once", (t) =>
  onPage(t, async (gl, pass, raf) => {
    let n = 0;
    const tick = () => {
      n++;
      gl.clear();
      gl.drawElements("frame " + Math.min(n, 20));
      if (n < 20) raf(tick);
    };
    raf(tick);
    await pass(3000);
    assert.deepEqual(gl.drawn, ["clear", "frame 1", "clear", "frame 20"]);
  }));

test("a picture drawn once per change shows the newest change", (t) =>
  onPage(t, async (gl, pass, raf) => {
    for (const picture of ["adventurer", "soldier", "knight"]) {
      raf(() => gl.drawElements(picture));
      await pass(500);
    }
    assert.deepEqual(gl.drawn, ["adventurer", "soldier", "knight"]);
  }));

test("a canvas cleared and set back to the size it had is drawn, also after a skipped draw in the same task", (t) =>
  onPage(t, async (gl, pass) => {
    gl.drawElements("first");
    await pass(100);
    gl.canvas.width = 0;
    gl.canvas.width = 300;
    gl.drawElements("after a reset");
    await pass(100);
    gl.drawElements("skipped");
    gl.canvas.height = 150;
    gl.drawElements("after a reset in the same task");
    assert.deepEqual(gl.drawn, ["first", "after a reset", "after a reset in the same task"]);
  }));
