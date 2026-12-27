// Runs in the page tests/browser-match.ts opens: plays one set 3D scene on a clock the test steps by hand, and hands
// back every graphics call and some of the pictures, so two browsers can be compared number by number.
import { createFighter3D, type Look } from "../src/fighter3d.ts";

const FRAME = 1000 / 60;
let now = 1000,
  nextId = 1,
  seed = 7;
let queue = new Map<number, FrameRequestCallback>();
const realFrame = window.requestAnimationFrame.bind(window);
performance.now = () => now;
Date.now = () => 1_700_000_000_000 + now;
Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
window.requestAnimationFrame = (run) => (queue.set(nextId, run), nextId++);
window.cancelAnimationFrame = (id) => void queue.delete(id);

let calls: string[] = [];
const names = new WeakMap<object, string>();
const counts: Record<string, number> = {};
const show = (v: unknown): string => {
  if (v === null || v === undefined || typeof v === "boolean" || typeof v === "string") return String(v);
  if (typeof v === "number") return String(Number(v.toPrecision(5)));
  if (ArrayBuffer.isView(v) || Array.isArray(v)) {
    // as: a typed array or a plain list, checked above
    const list = Array.from(v as ArrayLike<number>);
    let hash = 0;
    for (const n of list) hash = (hash * 31 + Math.round(n * 1000)) | 0;
    return "[" + list.length + ":" + hash + "]";
  }
  // as: every other kind of value returned above
  const kind = (v as object).constructor.name;
  // as: every other kind of value returned above
  if (!names.has(v as object)) names.set(v as object, kind + (counts[kind] = (counts[kind] ?? 0) + 1));
  // !: set on the line above; as: see kind
  return names.get(v as object)!;
};
// Both browsers get the same limits: three.js picks texture slots by what the driver offers, and drivers offer more or less.
const LIMITS: Record<number, number> = { 34930: 16, 35660: 16, 35661: 32, 34921: 16 };
const ask = WebGL2RenderingContext.prototype.getParameter;
WebGL2RenderingContext.prototype.getParameter = function (key: number) {
  return LIMITS[key] ?? ask.call(this, key);
};
// the browser's own, so the test's use of them is not in the list of calls
const { enable, disable } = WebGL2RenderingContext.prototype;
// Questions to the driver are left out: their answers and number may differ between two correct browsers.
const ASKS = /^(get|is[A-Z]|check|fence|clientWait|deleteSync|waitSync|readPixels|flush|finish)/;
// as: the methods are wrapped by name below
const gl2 = WebGL2RenderingContext.prototype as unknown as Record<string, unknown>;
for (const name of Object.getOwnPropertyNames(gl2)) {
  const field = Object.getOwnPropertyDescriptor(gl2, name);
  if (typeof field?.value !== "function" || name === "constructor" || ASKS.test(name)) continue;
  // as: checked to be a function above
  const run = field.value as (...a: unknown[]) => unknown;
  gl2[name] = function (this: unknown, ...a: unknown[]) {
    const out = run.apply(this, a);
    calls.push(name + "(" + a.map(show).join(",") + ")" + (out && typeof out === "object" ? "=" + show(out) : ""));
    return out;
  };
}

const look = (n: number): Look => {
  const body = Object.assign(document.createElement("canvas"), { width: 32, height: 48 });
  // !: a 2D context is always available in the browser
  const g = body.getContext("2d")!;
  // !: n is 0 to 2
  g.fillStyle = ["#b03a3a", "#3a6fb0", "#3ab06a"][n]!;
  g.fillRect(4, 4, 24, 40);
  g.fillStyle = "#222222";
  g.fillRect(10, 8 + n * 2, 4 + n, 4);
  return { key: "look" + n, body, frameH: 48, pet: null, petH: 0 };
};
const SIZE = 400;
const canvas = document.createElement("canvas"); // left at its default size: the scene sizes it on its first frame
canvas.style.cssText = "position:fixed;top:0;left:0;width:400px;height:400px";
document.body.appendChild(canvas);
const fighter = createFighter3D(canvas);
const STEPS: Record<number, () => void> = {
  0: () => fighter.set(look(0)),
  60: () => fighter.setRival(look(1)),
  70: () => fighter.duel(0),
  130: () => fighter.duel(null),
  140: () => (fighter.setRival(null), fighter.set(look(2))),
};
const FRAMES = 200;
const PICTURES = [30, 65, 100, 150, 199];
// Every frame makes all its graphics calls, but only a picture's frame and the one before it are drawn: nothing looks at
// the others, and without a GPU drawing takes most of the time.
const isDrawn = (i: number) => PICTURES.includes(i) || PICTURES.includes(i + 1);

async function scene() {
  const frames: string[][] = [],
    pictures: string[] = [];
  // the browser's own observers tell the scene it is on screen before the clock starts
  for (let i = 0; i < 5; i++) await new Promise((r) => realFrame(r));
  for (let i = 0; i < FRAMES; i++) {
    now += FRAME;
    STEPS[i]?.();
    const due = queue;
    queue = new Map();
    // !: the scene made this canvas's WebGL2 context
    const gl = canvas.getContext("webgl2")!;
    if (!isDrawn(i)) enable.call(gl, gl.RASTERIZER_DISCARD);
    for (const run of due.values()) run(now);
    disable.call(gl, gl.RASTERIZER_DISCARD);
    if (PICTURES.includes(i)) {
      const copy = Object.assign(document.createElement("canvas"), { width: SIZE, height: SIZE });
      // !: a 2D context is always available in the browser
      const g = copy.getContext("2d", { willReadFrequently: true })!;
      g.fillStyle = "#808080";
      g.fillRect(0, 0, SIZE, SIZE);
      g.drawImage(canvas, 0, 0, SIZE, SIZE);
      const px = g.getImageData(0, 0, SIZE, SIZE).data;
      let out = "";
      // !: k stays inside the picture, 4 bytes a pixel
      for (let k = 0; k < px.length; k += 4) out += String.fromCharCode(px[k]!, px[k + 1]!, px[k + 2]!);
      pictures.push(btoa(out));
    }
    frames.push(calls);
    calls = [];
    await new Promise((r) => setTimeout(r, 0));
  }
  return { frames, pictures };
}
// Three callbacks asked for in the same frame must run together, with the same time, while the 3D scene draws.
async function together() {
  let split = 0;
  for (let i = 0; i < 40; i++) {
    now += FRAME;
    const due = queue;
    queue = new Map();
    for (const run of due.values()) run(now);
    const at: number[] = [];
    let between = 0;
    await new Promise<void>((done) => {
      for (let k = 0; k < 3; k++)
        realFrame((t) => (at.push(t), k === 0 && setTimeout(() => (between = at.length), 0), k === 2 && done()));
    });
    await new Promise((r) => setTimeout(r, 0));
    if (new Set(at).size !== 1 || between !== 3) split++;
  }
  return split;
}
export type Match = { scene: typeof scene; together: typeof together };
// as: read back by name in tests/browser-match.ts
(window as unknown as { match: Match }).match = { scene, together };
