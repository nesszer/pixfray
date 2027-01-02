// Six specialized chat boss entrances (done checks): file split, per-boss timeline and arrival, limits, sounds,
// freeze, lifecycle edges, fx off, demo and docs. Run with:
// node --import ./tests/register.ts --test tests/boss-six-entrances-done.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

// ---------- fake clock and timers ----------
let clock = 1_000_000;
Date.now = () => clock;
type FakeTimer = { id: number; fn: (...args: unknown[]) => void; at: number; every: number | null; args: unknown[] };
let timers: FakeTimer[] = [];
let nextTimerId = 1;
const schedule = (fn: (...args: unknown[]) => void, ms: number, every: number | null, args: unknown[]) => {
  const id = nextTimerId++;
  timers.push({ id, fn, at: clock + Math.max(0, ms), every, args });
  return id;
};
const clearTimer = (id: unknown) => {
  timers = timers.filter((t) => t.id !== id);
};
// ---------- fake DOM, recording canvas and audio ----------
type St = {
  fillStyle: unknown;
  strokeStyle: unknown;
  globalAlpha: number;
  font: string;
  lineWidth: number;
  textAlign: string;
  textBaseline: string;
  lineJoin: string;
  lineCap: string;
  filter: string;
  shadowBlur: number;
  imageSmoothingEnabled: boolean;
  m: number[];
};
type Op = Record<string, unknown>;
const ops: Op[] = [];
let arcCalls = 0;
let recording = true;
const filterSets: { at: number; value: string }[] = [];
const shadowBlurSets: { at: number; value: number }[] = [];

const newSt = (): St => ({
  fillStyle: "#000000",
  strokeStyle: "#000000",
  globalAlpha: 1,
  font: "10px sans-serif",
  lineWidth: 1,
  textAlign: "start",
  textBaseline: "alphabetic",
  lineJoin: "miter",
  lineCap: "butt",
  filter: "none",
  shadowBlur: 0,
  imageSmoothingEnabled: true,
  m: [1, 0, 0, 1, 0, 0],
});
let st = newSt();
const stack: St[] = [];
const mul = (a: number[], b: number[]) => {
  const [a0 = 0, a1 = 0, a2 = 0, a3 = 0, a4 = 0, a5 = 0] = a;
  const [b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0] = b;
  return [
    a0 * b0 + a2 * b1,
    a1 * b0 + a3 * b1,
    a0 * b2 + a2 * b3,
    a1 * b2 + a3 * b3,
    a0 * b4 + a2 * b5 + a4,
    a1 * b4 + a3 * b5 + a5,
  ];
};
const pt = (x: number, y: number) => {
  const [m0 = 0, m1 = 0, m2 = 0, m3 = 0, m4 = 0, m5 = 0] = st.m;
  return [m0 * x + m2 * y + m4, m1 * x + m3 * y + m5];
};
const worldRect = (x: number, y: number, w: number, h: number) => {
  const corners = [pt(x, y), pt(x + w, y), pt(x, y + h), pt(x + w, y + h)];
  const xs = corners.map((c) => c[0] ?? 0);
  const ys = corners.map((c) => c[1] ?? 0);
  const x0 = Math.min(...xs),
    x1 = Math.max(...xs),
    y0 = Math.min(...ys),
    y1 = Math.max(...ys);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, bottom: y1, centerX: (x0 + x1) / 2 };
};
const stateSnap = () => ({
  fillStyle: st.fillStyle,
  strokeStyle: st.strokeStyle,
  alpha: st.globalAlpha,
  font: st.font,
  lineWidth: st.lineWidth,
  textAlign: st.textAlign,
  textBaseline: st.textBaseline,
  filter: st.filter,
  shadowBlur: st.shadowBlur,
  smoothing: st.imageSmoothingEnabled,
});
const pushOp = (op: Op) => {
  if (recording) ops.push({ ...op, ...stateSnap(), at: clock });
};
const fontPx = (font: string) => {
  const m = /(\d+(?:\.\d+)?)px/.exec(font);
  return m ? Number(m[1]) : 0;
};
const scaleMag = () => {
  const [m0 = 0, m1 = 0, m2 = 0, m3 = 0] = st.m;
  return Math.sqrt(Math.abs(m0 * m3 - m1 * m2));
};

let stageCanvas: Record<string, unknown>;
let pathRects: { x: number; y: number; w: number; h: number }[] = [];
let pathPoints: number[][] = [];
const makeOffscreen = (w: number, h: number) => {
  const canvas: Record<string, unknown> = { width: w, height: h, style: {}, __filter: "", __sprite: "", __sx: -1 };
  const octx: Record<string, unknown> = {
    canvas,
    filter: "none",
    globalAlpha: 1,
    drawImage(image: unknown, ...args: number[]) {
      // as: the fake image object is read for its test markers
      const src = image as Record<string, unknown> | null;
      canvas.__filter = String(octx.filter ?? "");
      canvas.__sprite = src && typeof src.__sprite === "string" ? src.__sprite : "";
      canvas.__sx = args.length >= 8 ? (args[0] ?? -1) : -1;
    },
    getImageData(_x: number, _y: number, ww: number, hh: number) {
      const data = new Uint8ClampedArray(Math.max(0, ww * hh * 4));
      for (let i = 3; i < data.length; i += 4) data[i] = 255;
      return { data, width: ww, height: hh };
    },
    fillRect() {},
    clearRect() {},
    save() {},
    restore() {},
    setTransform() {},
  };
  canvas.getContext = () => octx;
  return canvas;
};
const stageCtx: Record<string, unknown> = {
  canvas: null,
  save() {
    stack.push({ ...st, m: [...st.m] });
  },
  restore() {
    const prev = stack.pop();
    if (prev) st = prev;
  },
  translate(x: number, y: number) {
    st.m = mul(st.m, [1, 0, 0, 1, x, y]);
    pushOp({ type: "translate", x, y });
  },
  scale(x: number, y: number) {
    st.m = mul(st.m, [x, 0, 0, y, 0, 0]);
  },
  rotate(r: number) {
    const c = Math.cos(r),
      s = Math.sin(r);
    st.m = mul(st.m, [c, s, -s, c, 0, 0]);
  },
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
    st.m = [a, b, c, d, e, f];
  },
  clearRect() {},
  fillRect(x: number, y: number, w: number, h: number) {
    pushOp({ type: "fillRect", x, y, w, h, raw: [x, y, w, h], world: worldRect(x, y, w, h) });
  },
  strokeRect(x: number, y: number, w: number, h: number) {
    pushOp({ type: "strokeRect", x, y, w, h, raw: [x, y, w, h], world: worldRect(x, y, w, h) });
  },
  drawImage(image: unknown, ...args: number[]) {
    let dx = 0,
      dy = 0,
      dw = 0,
      dh = 0;
    let source: Record<string, number> | null = null;
    if (args.length >= 8) {
      source = { x: args[0] ?? 0, y: args[1] ?? 0, w: args[2] ?? 0, h: args[3] ?? 0 };
      dx = args[4] ?? 0;
      dy = args[5] ?? 0;
      dw = args[6] ?? 0;
      dh = args[7] ?? 0;
    } else if (args.length >= 4) {
      dx = args[0] ?? 0;
      dy = args[1] ?? 0;
      dw = args[2] ?? 0;
      dh = args[3] ?? 0;
    } else {
      dx = args[0] ?? 0;
      dy = args[1] ?? 0;
      // as: the fake image object is read for its size fields
      const img = image as Record<string, unknown> | null;
      dw = Number(img?.width ?? img?.naturalWidth ?? 0);
      dh = Number(img?.height ?? img?.naturalHeight ?? 0);
    }
    pushOp({ type: "drawImage", image, source, raw: [dx, dy, dw, dh], world: worldRect(dx, dy, dw, dh) });
  },
  fillText(text: string, x: number, y: number, maxWidth?: number) {
    const [wx, wy] = pt(x, y);
    const fp = fontPx(st.font);
    pushOp({
      type: "fillText",
      text,
      x,
      y,
      wx,
      wy,
      maxWidth,
      fontPx: fp,
      effectiveFontPx: fp * scaleMag(),
    });
  },
  strokeText(text: string, x: number, y: number, maxWidth?: number) {
    const [wx, wy] = pt(x, y);
    const fp = fontPx(st.font);
    pushOp({
      type: "strokeText",
      text,
      x,
      y,
      wx,
      wy,
      maxWidth,
      fontPx: fp,
      effectiveFontPx: fp * scaleMag(),
    });
  },
  measureText(text: string) {
    return { width: Math.max(1, text.length * fontPx(st.font) * 0.55) };
  },
  beginPath() {
    pathRects = [];
    pathPoints = [];
  },
  closePath() {},
  moveTo(x: number, y: number) {
    pathPoints.push(pt(x, y));
  },
  lineTo(x: number, y: number) {
    pathPoints.push(pt(x, y));
  },
  rect(x: number, y: number, w: number, h: number) {
    pathRects.push(worldRect(x, y, w, h));
  },
  roundRect(x: number, y: number, w: number, h: number) {
    pathRects.push(worldRect(x, y, w, h));
  },
  arc(x: number, y: number, r: number) {
    arcCalls++;
    const p = pt(x, y);
    pathPoints.push([(p[0] ?? 0) - r, (p[1] ?? 0) - r], [(p[0] ?? 0) + r, (p[1] ?? 0) + r]);
  },
  ellipse() {
    arcCalls++;
  },
  clip() {
    pushOp({ type: "clip", rects: [...pathRects], points: [...pathPoints] });
  },
  fill() {
    pushOp({ type: "fill" });
  },
  stroke() {
    pushOp({ type: "stroke" });
  },
  createRadialGradient() {
    return { addColorStop() {} };
  },
  setLineDash() {},
  getImageData() {
    return { data: new Uint8ClampedArray(4) };
  },
};
for (const key of [
  "fillStyle",
  "strokeStyle",
  "globalAlpha",
  "font",
  "lineWidth",
  "textAlign",
  "textBaseline",
  "lineJoin",
  "lineCap",
  "filter",
  "shadowBlur",
  "imageSmoothingEnabled",
] as const) {
  Object.defineProperty(stageCtx, key, {
    get() {
      // as: the property name is one of St's keys, read dynamically by key
      return (st as unknown as Record<string, unknown>)[key];
    },
    set(value: unknown) {
      if (key === "filter" && value !== "none" && value !== "") filterSets.push({ at: clock, value: String(value) });
      if (key === "shadowBlur" && Number(value) !== 0) shadowBlurSets.push({ at: clock, value: Number(value) });
      // as: the property name is one of St's keys, assigned the value the caller gave it
      (st as unknown as Record<string, unknown>)[key] = value;
    },
  });
}
stageCanvas = {
  width: 1920,
  height: 1080,
  style: {},
  getContext: () => stageCtx,
};
stageCtx.canvas = stageCanvas;

const rafQueue: ((now: number) => void)[] = [];
let rafId = 0;
const g = globalThis as unknown as Record<string, unknown>; // as: browser globals are installed on globalThis in Node
g.location = {
  search: "?arena=1&channel=nesszerra",
  href: "http://localhost/overlay?arena=1&channel=nesszerra",
  origin: "http://localhost",
  host: "localhost",
  reload() {},
};
g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
g.document = {
  querySelector: (selector: string) => (selector === "#stage" ? stageCanvas : null),
  createElement: (tag: string) => (tag === "canvas" ? makeOffscreen(0, 0) : { style: {}, appendChild() {} }),
  body: { appendChild() {} },
};
g.window = g;
g.parent = { postMessage() {} };
g.addEventListener = () => {};
g.removeEventListener = () => {};
g.innerWidth = 1920;
g.innerHeight = 1080;
g.devicePixelRatio = 1;
g.OffscreenCanvas = undefined;
g.performance = { now: () => clock };
g.requestAnimationFrame = (fn: (now: number) => void) => {
  rafQueue.push(fn);
  return ++rafId;
};
g.cancelAnimationFrame = () => {};
g.setTimeout = (fn: (...a: unknown[]) => void, ms = 0, ...args: unknown[]) => schedule(fn, ms, null, args);
g.setInterval = (fn: (...a: unknown[]) => void, ms = 0, ...args: unknown[]) => schedule(fn, ms, Math.max(1, ms), args);
g.clearTimeout = clearTimer;
g.clearInterval = clearTimer;
g.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
g.Image = class {
  src = "";
  naturalWidth = 0;
  naturalHeight = 0;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  removeAttribute() {}
};

type ParamRec = { events: { method: string; value: number; time: number }[]; value: number; seen: number[] };
type AudioNodeRec = Record<string, unknown> & {
  kind: string;
  at: number;
  modulator?: boolean;
  type?: string;
  frequency?: ParamRec;
  gain?: ParamRec;
  startedAt?: number;
  stoppedAt?: number;
  bufferLen?: number;
};
const audioNodes: AudioNodeRec[] = [];
const makeParam = (initial: number): ParamRec => {
  const rec: ParamRec = { events: [], value: initial, seen: [] };
  return rec;
};
const paramProxy = (rec: ParamRec) => ({
  get value() {
    return rec.value;
  },
  set value(v: number) {
    rec.value = v;
    rec.seen.push(v);
  },
  setValueAtTime(v: number, time: number) {
    rec.value = v;
    rec.seen.push(v);
    rec.events.push({ method: "set", value: v, time });
  },
  linearRampToValueAtTime(v: number, time: number) {
    rec.seen.push(v);
    rec.events.push({ method: "linear", value: v, time });
  },
  exponentialRampToValueAtTime(v: number, time: number) {
    rec.seen.push(v);
    rec.events.push({ method: "exp", value: v, time });
  },
  setTargetAtTime(v: number, time: number) {
    rec.seen.push(v);
    rec.events.push({ method: "target", value: v, time });
  },
  cancelScheduledValues(time: number) {
    rec.events.push({ method: "cancel", value: 0, time });
  },
  setValueCurveAtTime(_values: Float32Array | number[], time: number, _dur: number) {
    void _dur;
    rec.events.push({ method: "curve", value: 0, time });
  },
});
class FakeAudioContext {
  currentTime = 0;
  sampleRate = 44100;
  destination = { kind: "destination" };
  createGain() {
    const gain = makeParam(1);
    const node: AudioNodeRec = { kind: "gain", at: clock, gain };
    const connect = (to?: unknown) => {
      if (to && typeof to === "object" && "setValueAtTime" in to) node.modulator = true; // drives a pitch, not the volume
    };
    const out = { ...paramProxy(gain), gain: paramProxy(gain), connect, node };
    audioNodes.push(node);
    return out;
  }
  createOscillator() {
    const frequency = makeParam(440);
    const node: AudioNodeRec = { kind: "osc", at: clock, frequency, type: "sine" };
    audioNodes.push(node);
    return {
      get type() {
        return node.type ?? "";
      },
      set type(v: string) {
        node.type = v;
      },
      frequency: paramProxy(frequency),
      connect() {},
      start(t: number) {
        node.startedAt = t;
      },
      stop(t: number) {
        node.stoppedAt = t;
      },
    };
  }
  createBuffer(_channels: number, len: number) {
    return { getChannelData: () => new Float32Array(len), length: len };
  }
  createBufferSource() {
    const node: AudioNodeRec = { kind: "noise", at: clock };
    audioNodes.push(node);
    return {
      buffer: null,
      connect() {},
      start(t: number) {
        node.startedAt = t;
      },
      stop(t: number) {
        node.stoppedAt = t;
      },
    };
  }
  createBiquadFilter() {
    const frequency = makeParam(350);
    const node: AudioNodeRec = { kind: "filter", at: clock, frequency, type: "lowpass" };
    audioNodes.push(node);
    return {
      get type() {
        return node.type ?? "";
      },
      set type(v: string) {
        node.type = v;
      },
      frequency: paramProxy(frequency),
      Q: paramProxy(makeParam(1)),
      connect() {},
    };
  }
}
g.AudioContext = FakeAudioContext;

const load = (m: string) => import("../src/served/" + m + ".ts");
const rules = await load("overlay-boss-rules");
const stage = await load("overlay-stage");
const bossMod = await load("overlay-boss");
const fx = await load("overlay-fx");
const spritesMod = await load("overlay-sprites");
const drawMod = await load("overlay-draw");
const demoMod = await load("overlay-demo");

stage.resize();
await stage.configure();
stage.setArenaSettled(true);
drawMod.startDrawing();

const BOSS_SPECS: [string, number, number][] = [
  ["golem", 126, 100],
  ["frost-dragon", 126, 90],
  ["ancient-treant", 88, 90],
  ["shuten-oni", 128, 85],
  ["eight-head-serpent", 126, 48],
  ["bronze-giant", 126, 75],
];
const spriteImages: Record<string, Record<string, unknown>> = {};
for (const [id, w, h] of BOSS_SPECS) {
  const image: Record<string, unknown> = {
    __sprite: id,
    width: w * 7,
    height: h,
    naturalWidth: w * 7,
    naturalHeight: h,
    src: "",
  };
  spriteImages[id] = image;
  const frames = Array.from({ length: 7 }, (_, i) => ({ x: i * w, y: 0, w, h }));
  const idle = [frames[0], frames[1]];
  const walk = [frames[2], frames[3]];
  const attack = [frames[4], frames[5], frames[6]];
  spritesMod.sprites.set(id, {
    image,
    loaded: true,
    failed: false,
    fps: 8,
    frames: [frames[0]],
    animations: { idle, walk, attack, ko: [frames[0]] },
    load() {},
  });
}

const resetOps = () => {
  ops.length = 0;
  arcCalls = 0;
  filterSets.length = 0;
  shadowBlurSets.length = 0;
};
const resetAudio = () => {
  audioNodes.length = 0;
};
const resetAll = () => {
  bossMod.clearBoss();
  stage.players.clear();
  stage.replays.clear();
  stage.arena.duels = [];
  fx.clearEffects();
  stage.setArenaSettled(true);
  stage.setZoom(1);
  stage.switches.overlayShown = true;
  stage.switches.overlayFx = true;
  stage.switches.overlaySound = true;
  timers = [];
  resetOps();
  resetAudio();
};
const bossFrame = (t: number) => {
  clock = t;
  resetOps();
  bossMod.drawBossBack(t);
  bossMod.drawBossThrows(t);
  bossMod.drawBossFront(t);
  return ops;
};
const fullFrame = (t: number) => {
  clock = t;
  resetOps();
  let cbs = rafQueue.splice(0);
  if (!cbs.length) {
    stage.wake();
    cbs = rafQueue.splice(0);
  }
  for (const cb of cbs) cb(t);
  return ops;
};
const OPEN = (over: Record<string, unknown> = {}) => ({
  openedAt: clock,
  closesAt: clock + 90_000,
  bossId: "frost-dragon",
  name: "Frost Dragon",
  hp: 560,
  maxHp: 560,
  ...over,
});
const openBoss = (base: number, over: Record<string, unknown> = {}) => {
  clock = base;
  bossMod.clearBoss();
  const show = OPEN({ openedAt: base, closesAt: base + 90_000, ...over });
  bossMod.acceptBoss(show, base);
  return show;
};
const spawnPlayer = (userId: string, x: number, extra: Record<string, unknown> = {}) => {
  const p = stage.spawn("k-" + userId, { userId, label: userId, x, lastSeen: Number.MAX_SAFE_INTEGER, ...extra });
  assert.ok(p, "spawned " + userId);
  return p;
};
const normColor = (c: unknown): string => {
  const s = String(c).trim().toLowerCase().replace(/\s+/g, "");
  if (/^#[0-9a-f]{6}$/.test(s)) {
    const r = parseInt(s.slice(1, 3), 16),
      gg = parseInt(s.slice(3, 5), 16),
      b = parseInt(s.slice(5, 7), 16);
    return `rgb(${r},${gg},${b})`;
  }
  if (/^#[0-9a-f]{3}$/.test(s)) {
    const h = s.slice(1);
    const r = parseInt((h[0] ?? "") + (h[0] ?? ""), 16),
      gg = parseInt((h[1] ?? "") + (h[1] ?? ""), 16),
      b = parseInt((h[2] ?? "") + (h[2] ?? ""), 16);
    return `rgb(${r},${gg},${b})`;
  }
  return s;
};
const isColor = (c: unknown, hex: string) => normColor(c) === normColor(hex);
const ofType = (list: Op[], type: string) => list.filter((o) => o.type === type);
const bodyDraws = (list: Op[], id: string) =>
  ofType(list, "drawImage").filter((o) => {
    // as: the fake image object carries the __sprite test marker
    const img = o.image as Record<string, unknown> | null;
    return img && img.__sprite === id;
  });
const rectWorld = (o: Op | undefined) => {
  assert.ok(o, "expected a recorded drawing operation");
  // as: worldRect always stores this shape on the op
  return o.world as { x: number; y: number; w: number; h: number; bottom: number; centerX: number };
};
const fillRectsOf = (list: Op[], hex: string) => ofType(list, "fillRect").filter((o) => isColor(o.fillStyle, hex));
const shadowRects = (list: Op[]) => fillRectsOf(list, "#090c12");
const texts = (list: Op[]) => list.filter((o) => o.type === "fillText" || o.type === "strokeText");
const textOf = (list: Op[], text: string) => texts(list).filter((o) => o.text === text);
const oscNodesAt = (t: number) => audioNodes.filter((n) => n.at === t && n.kind === "osc");
const kOf = () => Math.max(0.8, Math.min(1.3, stage.size / 60));
const cOf = () => Math.max(2, Math.round(stage.size / 16));

// ---------- sprites for the six entrances, an unknown boss and a fighter ----------
type FrameBox = { x: number; y: number; w: number; h: number };
const spriteAnims: Record<string, Record<string, FrameBox[]>> = {};
const registerSprite = (id: string, w: number, h: number, counts: Record<string, number>) => {
  let total = 0;
  for (const n of Object.values(counts)) total += n;
  const image: Record<string, unknown> = {
    __sprite: id,
    width: w * total,
    height: h,
    naturalWidth: w * total,
    naturalHeight: h,
    src: "",
  };
  const frames: FrameBox[] = Array.from({ length: total }, (_, i) => ({ x: i * w, y: 0, w, h }));
  const animations: Record<string, FrameBox[]> = {};
  let cursor = 0;
  for (const [name, count] of Object.entries(counts)) {
    animations[name] = frames.slice(cursor, cursor + count);
    cursor += count;
  }
  spriteAnims[id] = animations;
  spritesMod.sprites.set(id, {
    image,
    loaded: true,
    failed: false,
    fps: 8,
    frames,
    animations,
    load() {},
  });
};
registerSprite("golem", 126, 100, { idle: 1, walk: 1, attack: 12, ko: 1 });
registerSprite("frost-dragon", 126, 90, { idle: 1, walk: 4, attack: 5, ko: 1 });
registerSprite("ancient-treant", 88, 90, { idle: 1, walk: 1, attack: 10, ko: 1 });
registerSprite("shuten-oni", 128, 85, { idle: 1, walk: 1, attack: 3, ko: 1 });
registerSprite("eight-head-serpent", 126, 48, { idle: 1, walk: 1, attack: 3, ko: 1 });
registerSprite("bronze-giant", 126, 75, { idle: 1, walk: 1, attack: 4, ko: 1, jump: 1 });
registerSprite("mystery-boss", 126, 90, { idle: 1, walk: 1, attack: 3, ko: 1 });
registerSprite("test-avatar", 32, 48, { idle: 1, walk: 2, attack: 1, ko: 1 });

type BossCase = {
  id: string;
  name: string;
  w: number;
  h: number;
  nameAt: number;
  endAt: number;
  standsAt: number;
  holdAt: number;
  hush: [number, number];
  bigJolts: number[];
  accent: string;
  closeBefore: number;
  closeAfter: number;
  propColors: string[];
  fxOnlyColors: string[];
};
const CASES: BossCase[] = [
  {
    id: "golem",
    name: "Golem",
    w: 126,
    h: 100,
    nameAt: 3700,
    endAt: 5020,
    standsAt: 2740,
    holdAt: 300,
    hush: [2060, 2600],
    bigJolts: [16, 10],
    accent: "#f59e0b",
    closeBefore: 600,
    closeAfter: 2800,
    propColors: ["#a8a29e", "#78716c", "#65803a", "#f97316", "#fde047", "#fdba74", "#e2e8f0"],
    fxOnlyColors: ["#f97316", "#fde047", "#fdba74", "#e2e8f0"],
  },
  {
    id: "frost-dragon",
    name: "Frost Dragon",
    w: 126,
    h: 90,
    nameAt: 4050,
    endAt: 5370,
    standsAt: 2770,
    holdAt: 900,
    hush: [1900, 2400],
    bigJolts: [14],
    accent: "#38bdf8",
    closeBefore: 600,
    closeAfter: 3500,
    propColors: ["#e0f2fe", "#7dd3fc", "#38bdf8", "#bae6fd"],
    fxOnlyColors: ["#e0f2fe", "#7dd3fc", "#38bdf8", "#bae6fd"],
  },
  {
    id: "ancient-treant",
    name: "Ancient Treant",
    w: 88,
    h: 90,
    nameAt: 4650,
    endAt: 5970,
    standsAt: 3650,
    holdAt: 500,
    hush: [1900, 2300],
    bigJolts: [14],
    accent: "#84cc16",
    closeBefore: 800,
    closeAfter: 3750,
    propColors: [
      "#1c1410",
      "#84cc16",
      "#8a6a4f",
      "#5c4332",
      "#3d2b20",
      "#a3e635",
      "#65a30d",
      "#3f6212",
      "#d6b08c",
      "#bef264",
    ],
    fxOnlyColors: ["#1c1410", "#84cc16", "#8a6a4f", "#a3e635", "#65a30d", "#3f6212", "#4d7c0f", "#d6b08c", "#bef264"],
  },
  {
    id: "shuten-oni",
    name: "Shuten Oni",
    w: 128,
    h: 85,
    nameAt: 3600,
    endAt: 4920,
    standsAt: 3000,
    holdAt: 100,
    hush: [1560, 1900],
    bigJolts: [12],
    accent: "#ef4444",
    closeBefore: 400,
    closeAfter: 3100,
    propColors: ["#dc2626", "#fbbf24", "#fef3c7", "#1c0508", "#ef4444", "#fca5a5", "#f59e0b"],
    fxOnlyColors: ["#dc2626", "#fbbf24", "#fef3c7", "#1c0a0a", "#f59e0b", "#fca5a5"],
  },
  {
    id: "eight-head-serpent",
    name: "Eight Head Serpent",
    w: 126,
    h: 48,
    nameAt: 4050,
    endAt: 5370,
    standsAt: 3000,
    holdAt: 200,
    hush: [2000, 2500],
    bigJolts: [14],
    accent: "#2dd4bf",
    closeBefore: 400,
    closeAfter: 3100,
    propColors: ["#166534", "#4ade80", "#0f766e", "#2dd4bf", "#ccfbf1", "#99f6e4"],
    fxOnlyColors: ["#2dd4bf", "#99f6e4"],
  },
  {
    id: "bronze-giant",
    name: "Bronze Giant",
    w: 126,
    h: 75,
    nameAt: 4050,
    endAt: 5370,
    standsAt: 3230,
    holdAt: 200,
    hush: [2150, 2600],
    bigJolts: [20],
    accent: "#fb923c",
    closeBefore: 260,
    closeAfter: 3300,
    propColors: ["#fde047", "#fb923c", "#f1f5f9", "#cbd5e1", "#fdba74", "#fcd34d", "#b45309", "#57534e"],
    fxOnlyColors: ["#fde047", "#fb923c", "#f1f5f9", "#cbd5e1", "#fdba74", "#fcd34d", "#b45309"],
  },
];
const MYSTERY: BossCase = {
  id: "mystery-boss",
  name: "Mystery Boss",
  w: 126,
  h: 90,
  nameAt: 2950,
  endAt: 4270,
  standsAt: 2120,
  holdAt: 600,
  hush: [1450, 1700],
  bigJolts: [12],
  accent: "#fb7185",
  closeBefore: 600,
  closeAfter: 2200,
  propColors: ["#e2e8f0", "#94a3b8", "#64748b", "#cbd5e1", "#090c12", "#f8fafc"],
  fxOnlyColors: ["#e2e8f0", "#94a3b8", "#64748b", "#cbd5e1", "#090c12", "#f8fafc"],
};
const ALL_CASES = [...CASES, MYSTERY];
const SEPIA = "sepia(1) hue-rotate(165deg) saturate(2.2) brightness(1.15)";
const WIN_TOTAL_MS = 5500;

const layoutFor = (c: BossCase) => {
  const scale = rules.bossScale(c.h, stage.size, stage.height);
  const place = rules.bossPlaceX(c.w, scale, stage.width);
  const bodyW = c.w * scale;
  const bodyH = c.h * scale;
  const floorY = stage.height - stage.FLOOR;
  return { scale, place, bodyW, bodyH, floorY, top: floorY - bodyH };
};
const framesOf = (id: string, anim: string): FrameBox[] => spriteAnims[id]?.[anim] ?? [];
const mainBodies = (list: Op[], id: string) => bodyDraws(list, id).filter((o) => Number(o.alpha) > 0.9);
const frameIndex = (list: Op[], id: string, anim: string) => {
  const frames = framesOf(id, anim);
  const body = mainBodies(list, id)[0] ?? bodyDraws(list, id)[0];
  if (!body) return -1;
  // as: fake offscreen canvases record their source frame x on __sx
  const img = body.image as Record<string, unknown> | null;
  // as: drawImage ops record their source frame with numeric fields
  const src = body.source as Record<string, number> | null;
  const sx = typeof img?.__sx === "number" && img.__sx >= 0 ? img.__sx : Number(src?.x ?? -1);
  return frames.findIndex((f) => f.x === sx);
};
const imageFilter = (o: Op) => {
  // as: fake offscreen canvases carry their filter marker on the image object
  const img = o.image as Record<string, unknown> | null;
  return String(img?.__filter ?? "");
};
const hasFilteredImage = (list: Op[], id: string, part: string) =>
  bodyDraws(list, id).some((o) => imageFilter(o).includes(part));
const hasAnyFiltered = (list: Op[], part: string) =>
  ofType(list, "drawImage").some((o) => imageFilter(o).includes(part));
const filteredDraws = (list: Op[], part: string) =>
  ofType(list, "drawImage").filter((o) => imageFilter(o).includes(part));
const fillsIn = (list: Op[], hexes: string[]) =>
  ofType(list, "fillRect").filter((o) => hexes.some((h) => isColor(o.fillStyle, h)));
const hasFillIn = (list: Op[], hexes: string[]) => fillsIn(list, hexes).length > 0;
const fillCount = (list: Op[], hexes: string[]) => fillsIn(list, hexes).length;
const centerXs = (list: Op[]) => list.map((o) => rectWorld(o).centerX);
const clusters = (xs: number[], gap: number) => {
  const sorted = [...xs].sort((a, b) => a - b);
  let count = 0;
  let last = -Infinity;
  for (const x of sorted) {
    if (x - last > gap) count++;
    last = x;
  }
  return count;
};
const isDrawOp = (o: Op) => o.type === "fillRect" || o.type === "strokeRect" || o.type === "drawImage";
const skyOps = (list: Op[], skyLine: number) =>
  list.filter((o) => {
    if (!isDrawOp(o)) return false;
    const w = rectWorld(o);
    return w.w > 0 && w.h > 0 && w.y < skyLine;
  });
const stageJolt = (list: Op[]) => {
  const first = list[0];
  if (!first || first.type !== "translate") return 0;
  if (Number(first.x) !== 0) return 0;
  return Number(first.y) || 0;
};
const clips = (list: Op[]) => ofType(list, "clip");
const clipBottomOf = (list: Op[]) => {
  let bottom = -Infinity;
  for (const cl of clips(list)) {
    // as: clip ops record their world rects with this shape
    const rects = cl.rects as { bottom: number }[];
    for (const r of rects) bottom = Math.max(bottom, r.bottom);
  }
  return bottom;
};
const textHasAccent = (list: Op[], name: string, hex: string) =>
  textOf(list, name).some((o) => isColor(o.fillStyle, hex));
const maxFontOf = (list: Op[], text: string) => {
  const ts = textOf(list, text);
  return ts.length ? Math.max(...ts.map((o) => Number(o.effectiveFontPx))) : 0;
};
const hitTexts = (list: Op[]) =>
  texts(list).filter((o) => String(o.text).includes("!hit") || String(o.text).includes("Type"));
const hasSawtoothAt = (t: number) => oscNodesAt(t).some((o) => o.type === "sawtooth");
const maxGainSeen = () => {
  let max = 0;
  for (const n of audioNodes) {
    if (n.kind !== "gain" || n.modulator) continue;
    // as: gain nodes record the fake ParamRec on this field
    const p = n.gain as ParamRec | undefined;
    if (!p) continue;
    for (const v of p.seen) if (v > max) max = v;
  }
  return max;
};
const hasRumbleIn = (from: number, to: number) =>
  audioNodes.some((n) => {
    if (n.kind !== "filter" || n.type !== "lowpass" || n.at < from || n.at > to) return false;
    // as: filter nodes record the fake ParamRec on this field
    const f = n.frequency as ParamRec | undefined;
    if (!f) return false;
    return f.events.some((e) => e.value === 120) && f.events.some((e) => e.value === 320);
  });
const freeOf = (immune: Set<string>, base: number) =>
  [...stage.players.values()].filter((p) => !immune.has(p.userId) && !(p.koUntil > base) && !(p.koHoldUntil > base));
const avatar = { avatar: "test-avatar", renderAvatar: "test-avatar" };
const FREE_XS = [
  100, 180, 260, 340, 420, 500, 580, 660, 740, 820, 900, 980, 1060, 1100, 1180, 1250, 1320, 1400, 1460, 1520, 1600,
  1660, 1720, 1760, 1800, 1830, 1860,
];
const lineCount = (rel: string) => {
  const text = read(rel);
  return text.endsWith("\n") ? text.slice(0, -1).split("\n").length : text.split("\n").length;
};

// ---------- 1. files, modules, assets and dependencies ----------
test("six entrance modules exist and every overlay-boss file fits 800 lines", () => {
  for (const name of [
    "overlay-boss-entrance.ts",
    "overlay-boss-entrances.ts",
    "overlay-boss-particles.ts",
    "overlay-boss-props.ts",
    "overlay-boss-name.ts",
    "overlay-boss-sounds.ts",
  ]) {
    assert.ok(existsSync(path.join(root, "src/served", name)), `src/served/${name} is missing`);
  }
  const served = readdirSync(path.join(root, "src/served")).filter(
    (f) => f.startsWith("overlay-boss") && f.endsWith(".ts"),
  );
  for (const f of served) {
    const n = lineCount("src/served/" + f);
    assert.ok(n <= 800, `src/served/${f} is ${n} lines, over the 800 line limit`);
  }
});

// ---------- 2. per-boss timeline, arrival, limits and cleanliness ----------
test("all six bosses and an unknown id play distinct entrances within timeline, jolt, sky, hush, name and cap limits", () => {
  stage.setSize(48);
  try {
    for (const c of ALL_CASES) {
      resetAll();
      const base = 5_000_000;
      const lay = layoutFor(c);
      const k = kOf();
      const cell = cOf();
      const skyLine = lay.top - 150 * k;
      for (let idx = 0; idx < FREE_XS.length; idx++) {
        const x = FREE_XS[idx] ?? 0;
        spawnPlayer("f" + idx, x, { ...avatar });
      }
      const duelA = spawnPlayer("duelA", 1200, { ...avatar });
      const duelB = spawnPlayer("duelB", 1300, { ...avatar });
      const repA = spawnPlayer("repA", 1000, { ...avatar });
      const repB = spawnPlayer("repB", 1100, { ...avatar });
      const ko = spawnPlayer("ko", 1400, { ...avatar });
      stage.arena.duels = [{ id: "d1", a: "duelA", b: "duelB", status: "pending" }];
      stage.replays.set("r1", { id: "r1", a: "repA", b: "repB" });
      ko.koUntil = base + 20_000;
      ko.koHoldUntil = base + 20_000;
      const immuneList = [duelA, duelB, repA, repB, ko];
      const immuneKeys = new Set(immuneList.map((p) => String(p.userId)));
      const immuneSnap = immuneList.map((p) => ({
        y: p.y,
        vy: p.vy,
        holdUntil: p.holdUntil,
        bubbleUntil: p.bubbleUntil,
        floatText: p.floatText,
        anim: p.anim,
        shake: p.shake,
        koUntil: p.koUntil,
      }));
      const freePlayers = freeOf(immuneKeys, base);
      const sortedFree = [...freePlayers].sort((a, b) => Math.abs(a.x - lay.place) - Math.abs(b.x - lay.place));
      const nearFree = sortedFree[0];
      assert.ok(nearFree, `${c.id}: a free fighter exists`);
      const leftFree = [...freePlayers].filter((p) => p.x < lay.place - 40).sort((a, b) => b.x - a.x)[0];
      const rightFree = [...freePlayers].filter((p) => p.x > lay.place).sort((a, b) => a.x - b.x)[0];
      assert.ok(leftFree && rightFree, `${c.id}: fighters on both sides of the boss`);
      const farLeft = [...freePlayers].sort((a, b) => a.x - b.x)[0];
      const nearLeft = [...freePlayers].sort((a, b) => Math.abs(a.x - 1100) - Math.abs(b.x - 1100))[0];
      assert.ok(farLeft && nearLeft, `${c.id}: far and near left fighters exist`);
      const leftFreeX0 = leftFree.x;
      const rightFreeX0 = rightFree.x;
      openBoss(base, { bossId: c.id, name: c.name, hp: 560, maxHp: 560 });

      let bigCount = 0;
      let inBig = false;
      const bigSeen: number[] = [];
      let skyFrames = 0;
      let fullScreen = false;
      let badFilter = false;
      let anyArc = 0;
      let maxFills = 0;
      let hushJolt = false;
      let hushSound = false;
      let nameEarly = false;
      let accentAtName = false;
      let whiteAtName = false;
      let popFont = 0;
      let settledFont = 0;
      let signAtEnd = false;
      let noPropsAtEnd = true;
      let noClipAtEnd = true;
      let noSkyAtEnd = true;
      let freeOkAtEnd = true;
      let immuneChanged = "";
      let sawBang = false;
      let maxSnow = 0;
      let oniSlashRed = false;
      let oniSlashWhite = false;
      let oniClusters = 0;
      const oniLensAreas: number[] = [];
      let serpentFirstToss = false;
      let serpentSecondToss = false;
      let serpentBulgeLeft = false;
      let serpentBulgeRight = false;
      let serpentBulgePlace = false;
      const serpentStrikeToss: boolean[] = [false, false, false, false];
      const serpentArcYs: number[] = [];
      const serpentOffsets: number[] = [];
      let serpentNearStrike1 = false;
      let serpentFarStrike4 = false;
      let serpentPuddle = false;
      let serpentColumnAt2680 = false;
      let serpentColumnGone = false;
      let treantCrackBoth = false;
      let treantRootToss = false;
      let treantLeaves = false;
      const treantRiseTops: number[] = [];
      let treantLeftSmash = false;
      let treantRightSmash = false;
      let treantRoarArc = false;
      let golemJolt16 = false;
      let golemJolt10 = false;
      let golemGlow = false;
      let golemDust = false;
      let golemSink = false;
      let golemSlamHop = false;
      let golemKnock = false;
      let golemRoarArc = false;
      const dragonSilhouette: number[] = [];
      let dragonFrostBothSides = false;
      let dragonFrostAtPlace = false;
      let dragonDiveHigh = false;
      let dragonJet = false;
      let dragonJetEdge = false;
      let dragonJetGone = false;
      let dragonFreeze = false;
      let dragonThawed = false;
      let dragonKnock = false;
      const dragonFrames: Record<string, number> = {};
      let bronzeHidden = true;
      const bronzeStepJolts: number[] = [];
      let bronzeStepSparks = true;
      let bronzeStepHops = true;
      const bronzeApex: number[] = [];
      let bronzeGhosts = false;
      let bronzeSunk = false;
      let bronzeTintGone = false;
      let bronzeFreezeHold = true;
      let bronzeRebound = 0;
      let bronzeClimbed = false;
      let bronzeNearThrownEarly = false;
      let bronzeFarNotYet = false;
      let bronzeFarThrownLate = false;
      let bronzeSteam = false;
      let bronzeSteamGone = true;
      let bronzeRoarArc = false;
      let bronzeShockSparks = 0;
      let dropRumble = false;
      let dropShadow = 0;
      let dropFall = false;
      let dropGhosts = false;
      let dropChunks = false;

      const STEP_EXPECT: Record<number, number> = { 200: -80, 750: -100, 1250: -125, 1700: -150, 2100: -185 };
      const STEP_JOLT: Record<number, number> = { 200: 2, 750: 3, 1250: 4, 1700: 5, 2100: 6 };

      const times = new Set<number>();
      for (let t = 0; t <= 6500; t += 20) times.add(t);
      for (const t of [
        c.nameAt - 40,
        c.nameAt + 200,
        c.nameAt + 1100,
        c.endAt,
        100,
        120,
        200,
        310,
        400,
        500,
        600,
        700,
        750,
        800,
        850,
        900,
        1000,
        1200,
        1250,
        1300,
        1400,
        1450,
        1500,
        1600,
        1650,
        1700,
        1750,
        1850,
        1900,
        1910,
        1950,
        2000,
        2010,
        2050,
        2100,
        2200,
        2300,
        2350,
        2400,
        2450,
        2500,
        2520,
        2540,
        2550,
        2560,
        2590,
        2600,
        2640,
        2650,
        2660,
        2680,
        2700,
        2720,
        2760,
        2790,
        2800,
        2840,
        2880,
        2900,
        2950,
        2990,
        3000,
        3010,
        3050,
        3060,
        3070,
        3080,
        3100,
        3120,
        3140,
        3150,
        3160,
        3200,
        3220,
        3240,
        3260,
        3300,
        3320,
        3400,
        3440,
        3480,
        3500,
        3530,
        3600,
        3650,
        3720,
        3750,
        3800,
        3850,
        3900,
        4000,
        4010,
        4050,
        4100,
        4200,
        4230,
        4240,
        4380,
        4300,
        4500,
        4700,
      ]) {
        if (t >= 0 && t <= 6500) times.add(t);
      }
      for (const t of [...times].sort((a, b) => a - b)) {
        const list = fullFrame(base + t);
        const j = stageJolt(list);
        if (Math.abs(j) > 6) {
          if (!inBig) {
            inBig = true;
            bigCount++;
            bigSeen.push(j);
          }
        } else inBig = false;
        for (const o of ofType(list, "fillRect")) {
          const w = rectWorld(o);
          if (w.w >= stage.width * 0.8 && w.h >= stage.height * 0.8) fullScreen = true;
        }
        if (filterSets.length || shadowBlurSets.length) badFilter = true;
        if (arcCalls > 0) anyArc++;
        if (t % 20 === 0 && skyOps(list, skyLine).length > 0) skyFrames++;
        maxFills = Math.max(maxFills, ofType(list, "fillRect").length);
        if (t > c.hush[0] && t < c.hush[1]) {
          if (j !== 0) hushJolt = true;
          if (audioNodes.some((n) => n.at === base + t)) hushSound = true;
        }
        for (let ii = 0; ii < immuneList.length; ii++) {
          const p = immuneList[ii];
          const s = immuneSnap[ii];
          if (!p || !s) continue;
          if (
            p.y !== s.y ||
            p.vy !== s.vy ||
            p.holdUntil !== s.holdUntil ||
            p.bubbleUntil !== s.bubbleUntil ||
            (p.floatText !== s.floatText && (p === ko || p.floatText?.text !== "OOF!")) ||
            p.anim !== s.anim ||
            (p === ko && p.shake !== s.shake) ||
            p.koUntil !== s.koUntil
          ) {
            immuneChanged = `at ${t}`;
          }
        }
        for (const p of freePlayers) if (p.floatText?.text === "!") sawBang = true;

        if (t === c.nameAt - 40 && textOf(list, c.name).length > 0) nameEarly = true;
        if (t === c.nameAt + 200) {
          accentAtName = textHasAccent(list, c.name, c.accent);
          whiteAtName = textOf(list, c.name).some((o) => isColor(o.fillStyle, "#ffffff"));
        }
        if (t === c.nameAt + 1100) popFont = maxFontOf(list, "!hit");
        if (t === c.endAt) {
          settledFont = maxFontOf(list, "!hit");
          signAtEnd = hitTexts(list).length >= 2 && texts(list).some((o) => String(o.text).includes("Type"));
          noPropsAtEnd = !hasFillIn(list, c.propColors);
          noClipAtEnd = clips(list).length === 0;
          noSkyAtEnd = skyOps(list, skyLine).length === 0;
          for (const p of freePlayers) {
            if (p.y !== 0 || p.x < stage.size / 2 - 1 || p.x > stage.width - stage.size / 2 + 1) freeOkAtEnd = false;
          }
        }

        if (c.id === "golem") {
          if (t === 100) {
            assert.equal(bodyDraws(list, "golem").length, 0, "golem: no body before the heap bursts");
            assert.ok(hasFillIn(list, ["#a8a29e", "#78716c", "#57534e"]), "golem: a boulder falls at 100");
          }
          if (t === 2050)
            assert.ok(hasFillIn(list, ["#a8a29e", "#78716c"]), "golem: boulders heap before the hush ends");
          if (t === 2300) golemGlow = hasFillIn(list, ["#f97316"]) && hasFillIn(list, ["#fde047"]);
          if (t === 2600) {
            assert.equal(frameIndex(list, "golem", "attack"), 11, "golem: stands in attack frame 11 at 2600");
            assert.ok(hasFilteredImage(list, "golem", "brightness(2.2)"), "golem: white hit tint at 2600");
            golemJolt16 = Math.abs(Math.abs(j) - 16 * k) <= 1.5;
          }
          if (t === 2660) {
            assert.equal(hasFilteredImage(list, "golem", "brightness(2.2)"), false, "golem: tint ends after 60 ms");
            assert.equal(frameIndex(list, "golem", "attack"), 11, "golem: holds fists up at 2660");
            golemDust = hasFillIn(list, ["#e2e8f0"]) && hasFillIn(list, ["#65803a"]);
          }
          if (t === 2720) {
            assert.equal(nearFree.vy, 0, "golem: no knock-back during the freeze");
            assert.equal(nearFree.y, 0, "golem: fighter on the floor during the freeze");
          }
          if (t === 2760) golemKnock = nearFree.vy < 0 && nearFree.anim?.kind === "dodge";
          if (t === 2900) {
            assert.ok(hasSawtoothAt(base + 2900), "golem: golemRoar sawtooth at 2900");
            golemRoarArc = hasFillIn(list, ["#fdba74"]);
          }
          if (t === 3240)
            assert.ok(
              frameIndex(list, "golem", "attack") >= 0 && frameIndex(list, "golem", "attack") <= 11,
              "golem: fists come down from 3240",
            );
          if (t === 3400)
            assert.ok(frameIndex(list, "golem", "attack") <= 10, "golem: fists still coming down at 3400");
          if (t === 3440) {
            assert.equal(frameIndex(list, "golem", "attack"), 0, "golem: fists reach frame 0 at 3440");
            golemJolt10 = Math.abs(Math.abs(j) - 10 * k) <= 1.5;
            golemSlamHop = nearFree.vy < -150;
          }
          if (t === 3480)
            golemSink = clips(list).length > 0 && rectWorld(mainBodies(list, "golem")[0]).bottom - j > lay.floorY + 1;
          if (t === 3800) assert.equal(frameIndex(list, "golem", "idle"), 0, "golem: idle from 3700");
        }

        if (c.id === "frost-dragon") {
          if (t === 500 || t === 1000) {
            const sil = bodyDraws(list, "frost-dragon").filter((o) => imageFilter(o).includes("brightness(0.15"));
            assert.ok(sil.length > 0, `dragon: flyover silhouette at ${t}`);
            const alpha = Number(sil[0]?.alpha ?? 0);
            assert.ok(Math.abs(alpha - 0.7) <= 0.15, `dragon: silhouette alpha about 0.7, got ${alpha}`);
            dragonSilhouette.push(rectWorld(sil[0]).centerX);
          }
          if (t === 800) {
            const snow = fillsIn(list, ["#ffffff", "#bae6fd"]).filter((o) => {
              const w = rectWorld(o);
              return w.w === w.h && (w.w === cell || w.w === 2 * cell) && w.bottom < lay.floorY - 30;
            });
            maxSnow = Math.max(maxSnow, snow.length);
            assert.ok(snow.length > 0, "dragon: snow falls during the flyover");
          }
          if (t === 1400) {
            assert.equal(
              hasFilteredImage(list, "frost-dragon", "brightness(0.15"),
              false,
              "dragon: flyover is over by 1400",
            );
            const frost = fillsIn(list, ["#e0f2fe", "#7dd3fc"]).filter((o) => {
              const w = rectWorld(o);
              return w.bottom > lay.floorY - 3 * cell - 4 && w.bottom < lay.floorY + 2 * cell + 4;
            });
            const xs = centerXs(frost);
            dragonFrostBothSides = xs.some((x) => x < lay.place - 100) && xs.some((x) => x > lay.place + 100);
          }
          if (t === 1950) {
            const frost = fillsIn(list, ["#e0f2fe", "#7dd3fc"]).filter((o) => {
              const w = rectWorld(o);
              return w.bottom > lay.floorY - 3 * cell - 4 && w.bottom < lay.floorY + 2 * cell + 4;
            });
            dragonFrostAtPlace = frost.some((o) => {
              const w = rectWorld(o);
              return w.x <= lay.place + 10 && w.x + w.w >= lay.place - 10;
            });
          }
          if (t === 2500) {
            dragonDiveHigh =
              mainBodies(list, "frost-dragon").length > 0 &&
              rectWorld(mainBodies(list, "frost-dragon")[0]).bottom < lay.floorY - 50;
            dragonFrames.dive = frameIndex(list, "frost-dragon", "attack");
          }
          if (t === 2650) {
            assert.ok(hasFilteredImage(list, "frost-dragon", "brightness(2.2)"), "dragon: white hit tint at 2650");
            assert.ok(Math.abs(Math.abs(j) - 14 * k) <= 1.5, "dragon: big jolt 14k at 2650");
            assert.ok(hasFillIn(list, ["#bae6fd", "#38bdf8"]), "dragon: ice chunks at 2650");
          }
          if (t === 2700) assert.equal(nearFree.vy, 0, "dragon: no knock-back during the freeze");
          if (t === 2790) dragonKnock = nearFree.vy < 0 && nearFree.anim?.kind === "dodge";
          if (t === 3000) dragonFrames.a0 = frameIndex(list, "frost-dragon", "attack");
          if (t === 3150) dragonFrames.a1 = frameIndex(list, "frost-dragon", "attack");
          if (t === 3400) {
            dragonFrames.a2 = frameIndex(list, "frost-dragon", "attack");
            const jet = fillsIn(list, ["#38bdf8", "#bae6fd"]).filter((o) => {
              const w = rectWorld(o);
              return w.x < lay.place && w.bottom > lay.floorY - 12 * cell && w.y < lay.floorY + 2 * cell;
            });
            dragonJet = jet.length > 0;
          }
          if (t === 3500) dragonFreeze = hasAnyFiltered(list, SEPIA);
          if (t === 3750) {
            const edge = fillsIn(list, ["#38bdf8", "#bae6fd"]).filter((o) => {
              const w = rectWorld(o);
              return w.x < 100 && w.bottom > lay.floorY - 8 * cell && w.y < lay.floorY + 2 * cell;
            });
            dragonJetEdge = edge.length > 0;
          }
          if (t === 3900) dragonFrames.a3 = frameIndex(list, "frost-dragon", "attack");
          if (t === 4000) dragonFrames.a4 = frameIndex(list, "frost-dragon", "attack");
          if (t === 4010)
            dragonJetGone =
              fillsIn(list, ["#38bdf8"]).filter((o) => {
                const w = rectWorld(o);
                return w.x < 500 && w.bottom > lay.floorY - 12 * cell && w.y < lay.floorY + 2 * cell;
              }).length === 0;
          if (t === 4700) dragonThawed = !hasAnyFiltered(list, SEPIA);
        }

        if (c.id === "ancient-treant") {
          if (t === 500) {
            const cracks = fillsIn(list, ["#1c1410", "#84cc16"]).filter((o) => {
              const w = rectWorld(o);
              return w.y > lay.floorY - 2 * cell && w.y < lay.floorY + 3 * cell;
            });
            const xs = centerXs(cracks);
            treantCrackBoth = xs.some((x) => x < lay.place) && xs.some((x) => x > lay.place);
          }
          if (t === 800)
            assert.ok(hasFillIn(list, ["#8a6a4f", "#5c4332", "#3d2b20"]), "treant: a root bursts up at 800");
          if (t === 1000) {
            const crackCells = fillsIn(list, ["#1c1410"]).filter((o) => {
              const w = rectWorld(o);
              return w.y > lay.floorY - 2 * cell && w.y < lay.floorY + 3 * cell;
            });
            assert.ok(
              crackCells.length > 0 && crackCells.length <= 120,
              `treant: crack cells capped at 120, got ${crackCells.length}`,
            );
          }
          if (t >= 700 && t <= 1700 && freePlayers.some((p) => p.vy <= -250)) treantRootToss = true;
          if (t === 1700) {
            const rootRects = fillCount(list, ["#17100c"]);
            assert.ok(rootRects > 0 && rootRects <= 240, `treant: roots capped at 12, outline rects ${rootRects}`);
          }
          if (t === 1910) {
            assert.equal(hasFillIn(list, ["#17100c"]), false, "treant: roots sink back by 1900");
          }
          if (t === 2350 || t === 2650 || t === 3150 || t === 3650) {
            const body = mainBodies(list, "ancient-treant")[0];
            if (body) {
              const w = rectWorld(body);
              treantRiseTops.push(w.y);
              if (t === 2350)
                assert.ok(
                  clips(list).length > 0 && clipBottomOf(list) <= lay.floorY + 1,
                  "treant: rise is clipped at the floor",
                );
            } else treantRiseTops.push(lay.floorY);
          }
          if (t === 2600) treantLeaves = hasFillIn(list, ["#a3e635", "#65a30d", "#3f6212"]);
          if (t === 2300) assert.ok(Math.abs(Math.abs(j) - 3) <= 1, "treant: first heave jolt 3 px");
          if (t === 2800) assert.ok(Math.abs(Math.abs(j) - 4) <= 1, "treant: second heave jolt 4 px");
          if (t === 3300) assert.ok(Math.abs(Math.abs(j) - 5) <= 1, "treant: third heave jolt 5 px");
          if (t === 3650)
            assert.equal(frameIndex(list, "ancient-treant", "attack"), 1, "treant: attack frame 1 at 3650");
          if (t === 3750)
            assert.equal(frameIndex(list, "ancient-treant", "attack"), 2, "treant: attack frame 2 at 3750");
          if (t === 3850) assert.ok(hasSawtoothAt(base + 3850), "treant: roar sound at 3850");
          if (t === 3900) treantRoarArc = hasFillIn(list, ["#bef264"]);
          if (t === 4000)
            assert.equal(frameIndex(list, "ancient-treant", "attack"), 3, "treant: attack frame 3 held 3850-4150");
          if (t === 4200)
            assert.equal(frameIndex(list, "ancient-treant", "attack"), 4, "treant: attack frame 4 at 4200");
          if (t === 4230) assert.ok(Math.abs(Math.abs(j) - 14 * k) <= 1.5, "treant: big jolt 14k at 4230");
          if (t === 4240) {
            assert.equal(frameIndex(list, "ancient-treant", "attack"), 5, "treant: attack frame 5 at 4230");
            assert.ok(hasFillIn(list, ["#8a6a4f", "#d6b08c"]), "treant: splinters at smash");
          }
          if (t >= 4230 && t <= 4400) {
            if (leftFree.vy < -250) treantLeftSmash = true;
            if (rightFree.vy < -100 && rightFree.vy > -250) treantRightSmash = true;
          }
          if (t === 4500)
            assert.ok(
              frameIndex(list, "ancient-treant", "attack") >= 6 && frameIndex(list, "ancient-treant", "attack") <= 9,
              "treant: frames 6-9 to 4650",
            );
          if (t === 4700) assert.equal(frameIndex(list, "ancient-treant", "idle"), 0, "treant: idle from 4650");
        }

        if (c.id === "shuten-oni") {
          if (t === 120) {
            assert.ok(
              freePlayers.every((p) => p.floatText?.text === "!"),
              "oni: every eligible fighter holds with '!' at 100",
            );
            assert.equal(hasFillIn(list, ["#dc2626", "#fbbf24"]), false, "oni: no lantern before 300");
          }
          if (t === 400) assert.ok(hasFillIn(list, ["#dc2626"]), "oni: first lantern at 300");
          if (t === 1600) {
            const red = fillsIn(list, ["#dc2626"]).filter((o) => rectWorld(o).bottom < lay.floorY);
            oniClusters = clusters(centerXs(red), 20);
            assert.equal(oniClusters, 5, `oni: five lanterns lit, got ${oniClusters}`);
            assert.ok(hasFillIn(list, ["#f59e0b"]), "oni: lantern lights glow");
          }
          if (t === 1980) {
            const red = fillsIn(list, ["#ef4444"]).filter((o) => {
              const w = rectWorld(o);
              return w.bottom > lay.floorY - 0.8 * lay.bodyH && w.y < lay.floorY;
            });
            const xs = centerXs(red);
            oniSlashRed =
              red.length > 0 && Math.min(...xs) < stage.width * 0.25 && Math.max(...xs) > stage.width * 0.75;
            oniSlashWhite = hasFillIn(list, ["#ffffff"]);
          }
          if (t === 2010) {
            assert.equal(hasFillIn(list, ["#dc2626", "#fbbf24", "#fef3c7"]), false, "oni: lanterns out at 2000");
            assert.equal(hasFillIn(list, ["#ffffff"]), false, "oni: white core gone at 2000");
            assert.ok(hasFillIn(list, ["#ef4444"]), "oni: red line stays through the hush beat");
          }
          if (t === 2200) assert.equal(hasFillIn(list, ["#ffffff"]), false, "oni: still no white core at 2200");
          if (t === 2500) assert.ok(Math.abs(Math.abs(j) - 12 * k) <= 1.5, "oni: big jolt 12k at 2500");
          if (t === 2520 || t === 2540 || t === 2560) {
            const dark = fillsIn(list, ["#1c0508"]);
            oniLensAreas.push(
              dark.reduce((sum, o) => {
                const w = rectWorld(o);
                return sum + w.w * w.h;
              }, 0),
            );
          }
          if (t === 2540) {
            assert.ok(clips(list).length > 0, "oni: drawn inside the lens clip");
            assert.equal(frameIndex(list, "shuten-oni", "attack"), 1, "oni: attack frame 1 inside the lens");
          }
          if (t === 2600) assert.equal(nearFree.vy, 0, "oni: no blow-aside during the freeze");
          if (t === 2640) {
            assert.ok(
              nearFree.vy < 0 && nearFree.anim?.kind === "dodge",
              "oni: fighters blown aside low and dodging at 2620",
            );
          }
          if (t === 2700) {
            assert.ok(leftFree.x < leftFreeX0, "oni: left fighter blown left");
            assert.ok(rightFree.x > rightFreeX0, "oni: right fighter blown right");
          }
          if (t === 2800) {
            assert.equal(frameIndex(list, "shuten-oni", "attack"), 2, "oni: attack frame 2 while stepping out");
            const w = rectWorld(mainBodies(list, "shuten-oni")[0]);
            assert.ok(
              w.centerX > lay.place && w.centerX < lay.place + 0.25 * lay.bodyW + 2,
              "oni: steps from right of place",
            );
          }
          if (t === 3010) {
            assert.equal(hasFillIn(list, ["#1c0508"]), false, "oni: lens gone by 3000");
          }
          if (t === 3060) assert.equal(frameIndex(list, "shuten-oni", "attack"), 0, "oni: roar frame 0 at 3000");
          if (t === 3150) assert.ok(hasSawtoothAt(base + 3150), "oni: roar sound at 3150");
          if (t === 3200) assert.equal(frameIndex(list, "shuten-oni", "attack"), 1, "oni: roar frame 1 at 3150");
          if (t === 3300) assert.ok(hasFillIn(list, ["#fca5a5"]), "oni: roar arcs at 3150+");
          if (t === 3400) assert.equal(frameIndex(list, "shuten-oni", "attack"), 2, "oni: roar frame 2");
          if (t === 3900) assert.equal(frameIndex(list, "shuten-oni", "idle"), 0, "oni: idle from 3800");
        }

        if (c.id === "eight-head-serpent") {
          if (t === 300) {
            const bulge = fillsIn(list, ["#166534", "#4ade80", "#0f766e", "#ccfbf1"]).filter((o) => {
              const w = rectWorld(o);
              return w.bottom <= lay.floorY + 3 && w.bottom > lay.floorY - 12 * cell;
            });
            if (bulge.length) {
              const xs = centerXs(bulge);
              serpentBulgeRight = Math.min(...xs) > stage.width * 0.6;
            }
          }
          if (t === 1250) {
            const bulge = fillsIn(list, ["#166534", "#4ade80"]).filter((o) => {
              const w = rectWorld(o);
              return w.bottom <= lay.floorY + 3 && w.bottom > lay.floorY - 12 * cell;
            });
            if (bulge.length) serpentBulgeLeft = Math.max(...centerXs(bulge)) < stage.width * 0.4;
          }
          if (t === 1950) {
            const bulge = fillsIn(list, ["#166534", "#4ade80"]).filter((o) => {
              const w = rectWorld(o);
              return w.bottom <= lay.floorY + 3 && w.bottom > lay.floorY - 12 * cell;
            });
            if (bulge.length) {
              const xs = centerXs(bulge);
              const mid = (Math.min(...xs) + Math.max(...xs)) / 2;
              serpentBulgePlace = Math.abs(mid - lay.place) < 140;
            }
          }
          if (t >= 200 && t <= 1300 && freePlayers.some((p) => p.vy <= -280)) serpentFirstToss = true;
          if (t > 1300 && t <= 2000 && freePlayers.some((p) => p.vy <= -340)) serpentSecondToss = true;
          if (t === 2050) {
            const bulge = fillsIn(list, ["#166534", "#4ade80", "#0f766e"]).filter((o) => {
              const w = rectWorld(o);
              return w.bottom <= lay.floorY + 3 && w.bottom > lay.floorY - 4 * cell;
            });
            assert.ok(bulge.length > 0, "serpent: bulge stays in the hush");
            const ys = bulge.map((o) => rectWorld(o));
            const top = Math.min(...ys.map((w) => w.y));
            const bottom = Math.max(...ys.map((w) => w.bottom));
            assert.ok(
              bottom - top <= 4 * cell + 3,
              `serpent: bulge sinks to top two rows in the hush, height ${bottom - top}`,
            );
            const ring = fillsIn(list, ["#ccfbf1"]).filter((o) => {
              const w = rectWorld(o);
              return (
                Math.abs(w.w - cell) <= 1 &&
                Math.abs(w.h - cell) <= 1 &&
                w.bottom <= lay.floorY + 3 * cell &&
                w.bottom > lay.floorY - 3 * cell &&
                Math.abs(w.centerX - lay.place) <= 6 * cell
              );
            });
            assert.ok(ring.length >= 6, `serpent: ring spreads in the hush, got ${ring.length} squares`);
          }
          if (t === 2500) assert.ok(Math.abs(Math.abs(j) - 14 * k) <= 1.5, "serpent: big jolt 14k at 2500");
          if (t === 2520)
            assert.ok(
              nearFree.vy < -100 && nearFree.anim?.kind === "dodge",
              "serpent: thrown at once at 2500 with no freeze",
            );
          if (t === 2550) assert.ok(hasFillIn(list, ["#2dd4bf", "#0f766e"]), "serpent: water column at 2550");
          if (t === 2680) {
            const water = fillsIn(list, ["#2dd4bf", "#0f766e"]);
            serpentColumnAt2680 =
              water.length > 0 && Math.min(...water.map((o) => rectWorld(o).y)) < lay.floorY - 0.9 * lay.bodyH;
          }
          if (t === 2700) {
            assert.ok(clips(list).length > 0, "serpent: rise clipped at the floor");
            assert.equal(frameIndex(list, "eight-head-serpent", "idle"), 0, "serpent: rises in its idle frame");
          }
          if (t === 2990) {
            const body = mainBodies(list, "eight-head-serpent")[0];
            assert.ok(body && Math.abs(rectWorld(body).y - lay.top) <= 4, "serpent: fully risen by 3000");
          }
          if (t === 3180) {
            const water = fillsIn(list, ["#2dd4bf", "#0f766e"]).filter((o) => rectWorld(o).h > 2 * cell + 1);
            assert.ok(
              water.every((o) => rectWorld(o).y > lay.floorY - 0.8 * lay.bodyH),
              "serpent: column falls after 3000",
            );
          }
          if (t === 3320) {
            const tall = fillsIn(list, ["#2dd4bf", "#0f766e"]).filter((o) => rectWorld(o).h > 2 * cell + 1);
            serpentColumnGone = tall.length === 0;
          }
          const strikeFrames: Record<number, number> = {
            3080: 0,
            3160: 1,
            3260: 2,
            3320: 0,
            3400: 1,
            3500: 2,
            3560: 0,
            3640: 1,
            3740: 2,
            3800: 0,
            3880: 1,
            3980: 2,
          };
          if (t in strikeFrames) {
            assert.equal(
              frameIndex(list, "eight-head-serpent", "attack"),
              strikeFrames[t],
              `serpent: attack frame at ${t}`,
            );
          }
          if (t === 3160 || t === 3400 || t === 3640 || t === 3880) {
            const body = mainBodies(list, "eight-head-serpent")[0];
            if (body) serpentOffsets.push(lay.place - rectWorld(body).centerX);
          }
          const arcTimes = [3160, 3400, 3640, 3880];
          if (arcTimes.includes(t)) {
            const arcs = fillsIn(list, ["#99f6e4"]);
            if (arcs.length) {
              const tail = arcs.slice(-7);
              const avgY =
                tail.reduce((sum, o) => {
                  const w = rectWorld(o);
                  return sum + (w.y + w.bottom) / 2;
                }, 0) / tail.length;
              serpentArcYs.push(avgY);
            }
          }
          if (t >= 3050 && t < 3290 && freePlayers.some((p) => p.vy <= -200)) serpentStrikeToss[0] = true;
          if (t >= 3290 && t < 3530 && freePlayers.some((p) => p.vy <= -200)) serpentStrikeToss[1] = true;
          if (t >= 3530 && t < 3770 && freePlayers.some((p) => p.vy <= -200)) serpentStrikeToss[2] = true;
          if (t >= 3770 && t < 4010 && freePlayers.some((p) => p.vy <= -200)) serpentStrikeToss[3] = true;
          if (t >= 3050 && t < 3290 && nearFree.vy < -100) serpentNearStrike1 = true;
          if (t >= 3770 && t < 4010 && farLeft.vy < -100) serpentFarStrike4 = true;
          if (t === 3500) {
            const puddle = fillsIn(list, ["#2dd4bf"]).filter((o) => {
              const w = rectWorld(o);
              return (
                w.bottom > lay.floorY - 3 * cell &&
                w.bottom < lay.floorY + 3 * cell &&
                w.w >= 0.5 * lay.bodyW &&
                w.w <= 1.5 * lay.bodyW
              );
            });
            serpentPuddle = puddle.length > 0 && Number(puddle[0]?.alpha ?? 0) <= 0.7;
          }
          if (t === 4100) assert.equal(frameIndex(list, "eight-head-serpent", "idle"), 0, "serpent: idle from 4050");
        }

        if (c.id === "bronze-giant") {
          if (t === 1000 || t === 2000 || t === 2590) {
            if (bodyDraws(list, "bronze-giant").length > 0) bronzeHidden = false;
          }
          if (t in STEP_JOLT) {
            const want = STEP_JOLT[t] ?? 0;
            bronzeStepJolts.push(j);
            if (Math.abs(Math.abs(j) - want) > 1) bronzeStepJolts.push(999);
            const sparks = fillsIn(list, ["#fde047", "#fb923c", "#ffffff"]).filter(
              (o) => rectWorld(o).centerX > stage.width * 0.6,
            );
            if (!sparks.length) bronzeStepSparks = false;
            const wantVy = STEP_EXPECT[t] ?? 0;
            const hopped = freePlayers.some((p) => Math.abs(p.vy - wantVy) <= 45);
            if (!hopped) bronzeStepHops = false;
          }
          if (t === 2650) {
            assert.equal(frameIndex(list, "bronze-giant", "jump"), 0, "bronze: jump frame during the leap");
            const body = mainBodies(list, "bronze-giant")[0];
            assert.ok(body && rectWorld(body).centerX > lay.place + 100, "bronze: leaps in from the right");
          }
          if (t === 2800 || t === 2840 || t === 2880) {
            const body = mainBodies(list, "bronze-giant")[0];
            if (body) bronzeApex.push(rectWorld(body).bottom);
          }
          if (t === 2800)
            assert.equal(frameIndex(list, "bronze-giant", "attack"), 0, "bronze: attack frame 0 at the apex");
          if (t >= 2970 && t < 3050 && !bronzeGhosts) {
            bronzeGhosts =
              bodyDraws(list, "bronze-giant").length >= 3 &&
              bodyDraws(list, "bronze-giant").some((o) => Number(o.alpha) < 0.9);
          }
          if (t === 3050) {
            assert.equal(frameIndex(list, "bronze-giant", "attack"), 3, "bronze: hammer down frame 3 at 3050");
            assert.ok(hasFilteredImage(list, "bronze-giant", "brightness(2.2)"), "bronze: white hit tint at 3050");
            assert.ok(Math.abs(Math.abs(j) - 20 * k) <= 1.5, "bronze: biggest jolt 20k at 3050");
            bronzeSunk =
              clips(list).length > 0 &&
              rectWorld(mainBodies(list, "bronze-giant")[0]).bottom - j > lay.floorY + 8 * lay.scale;
            assert.ok(hasFillIn(list, ["#fcd34d", "#b45309"]), "bronze: chunks at the hammer hit");
            assert.ok(hasFillIn(list, ["#e2e8f0"]), "bronze: dust at the hammer hit");
          }
          if (t === 3060) {
            bronzeFreezeHold =
              Math.abs(rectWorld(mainBodies(list, "bronze-giant")[0]).bottom - j - (lay.floorY + 14 * lay.scale)) <= 2;
          }
          if (t === 3120)
            assert.ok(hasFilteredImage(list, "bronze-giant", "brightness(2.2)"), "bronze: tint holds to 80 ms");
          if (t === 3140) bronzeTintGone = !hasFilteredImage(list, "bronze-giant", "brightness(2.2)");
          if (t === 3160) bronzeRebound = j;
          if (t === 3220) {
            assert.ok(
              Math.abs(rectWorld(mainBodies(list, "bronze-giant")[0]).bottom - j - (lay.floorY + 14 * lay.scale)) <= 2,
              "bronze: frozen in the dent to 3230",
            );
          }
          if (t === 3260) bronzeClimbed = rectWorld(mainBodies(list, "bronze-giant")[0]).bottom > lay.floorY;
          if (t === 3300) {
            const sparks = fillsIn(list, ["#fde047", "#fb923c", "#ffffff"]).filter((o) => {
              const w = rectWorld(o);
              return w.bottom > lay.floorY - 10 * cell && w.y < lay.floorY + 3 * cell;
            });
            bronzeShockSparks = Math.max(bronzeShockSparks, sparks.length);
            bronzeFarNotYet = farLeft.vy === 0 && farLeft.y === 0;
          }
          if (t === 3340) bronzeNearThrownEarly = nearLeft.vy < 0;
          if (t === 3400) {
            const sparks = fillsIn(list, ["#fde047", "#fb923c", "#ffffff"]).filter((o) => {
              const w = rectWorld(o);
              return w.bottom > lay.floorY - 10 * cell && w.y < lay.floorY + 3 * cell;
            });
            bronzeShockSparks = Math.max(bronzeShockSparks, sparks.length);
            bronzeSteam =
              hasFillIn(list, ["#f1f5f9", "#cbd5e1"]) &&
              fillsIn(list, ["#f1f5f9", "#cbd5e1"]).some((o) => rectWorld(o).y < lay.floorY - 0.3 * lay.bodyH);
          }
          if (t === 3440)
            assert.ok(
              Math.abs(rectWorld(mainBodies(list, "bronze-giant")[0]).bottom - lay.floorY) <= 3,
              "bronze: climbs out by 3450",
            );
          if (t === 3500) assert.equal(frameIndex(list, "bronze-giant", "attack"), 0, "bronze: roar frame 0 at 3450");
          if (t === 3600) assert.ok(hasSawtoothAt(base + 3600), "bronze: roar sound at 3600");
          if (t === 3650) assert.equal(frameIndex(list, "bronze-giant", "attack"), 1, "bronze: roar frame 1");
          if (t === 3700) bronzeRoarArc = hasFillIn(list, ["#fdba74"]);
          if (t === 3720) bronzeFarThrownLate = farLeft.vy < 0;
          if (t === 3850) assert.equal(frameIndex(list, "bronze-giant", "attack"), 2, "bronze: roar frame 2");
          if (t === 4300) {
            bronzeSteamGone =
              fillsIn(list, ["#f1f5f9", "#cbd5e1"]).filter((o) => rectWorld(o).bottom > lay.top - 15).length === 0;
            assert.equal(frameIndex(list, "bronze-giant", "idle"), 0, "bronze: idle from 4250");
          }
        }

        if (c.id === "mystery-boss") {
          if (t === 0) dropRumble = hasRumbleIn(base, base);
          if (t === 310) dropShadow = shadowRects(list).length;
          if (t === 1700)
            dropFall =
              bodyDraws(list, "mystery-boss").length > 0 && rectWorld(mainBodies(list, "mystery-boss")[0]).bottom <= 1;
          if (t === 1850) dropGhosts = bodyDraws(list, "mystery-boss").length >= 3;
          if (t === 2000) {
            assert.ok(Math.abs(Math.abs(j) - 12 * k) <= 1.5, "drop: slam jolt 12k at 2000");
            assert.ok(hasFilteredImage(list, "mystery-boss", "brightness(2.2)"), "drop: white hit tint at 2000");
          }
          if (t === 2100) dropChunks = hasFillIn(list, ["#cbd5e1"]) && hasFillIn(list, ["#e2e8f0"]);
          if (t === 2500) assert.ok(hasSawtoothAt(base + 2500), "drop: roar sound at 2500");
          if (t === 2600) assert.ok(hasFillIn(list, ["#f8fafc"]), "drop: shout arcs");
        }
      }

      // per-boss summary assertions
      assert.equal(nameEarly, false, `${c.id}: no big name before its time`);
      assert.ok(accentAtName, `${c.id}: big name carries its accent ${c.accent}`);
      assert.ok(whiteAtName, `${c.id}: big name has white letters`);
      if (c.id === MYSTERY.id) {
        assert.equal(c.accent, "#fb7185", "the fallback drop keeps the pink accent");
      } else {
        assert.notEqual(c.accent, "#fb7185", `${c.id}: accent is not the shared pink`);
      }
      assert.ok(popFont > settledFont * 1.1, `${c.id}: !hit pops then settles (${popFont} -> ${settledFont})`);
      assert.ok(signAtEnd, `${c.id}: finished sign at ${c.endAt}`);
      assert.ok(noPropsAtEnd, `${c.id}: entrance props and particles are gone by ${c.endAt}`);
      assert.ok(noClipAtEnd, `${c.id}: no clip left at ${c.endAt}`);
      assert.ok(noSkyAtEnd, `${c.id}: sky is clear at ${c.endAt}`);
      assert.ok(freeOkAtEnd, `${c.id}: every free fighter is on the floor and inside the stage at ${c.endAt}`);
      assert.equal(immuneChanged, "", `${c.id}: duelists, replays and KO fighter untouched ${immuneChanged}`);
      assert.ok(sawBang, `${c.id}: fighters held with '!'`);
      assert.ok(bigCount <= 2, `${c.id}: at most two stage jolts over 6 px, got ${bigCount}`);
      for (const px of c.bigJolts) {
        assert.ok(
          bigSeen.some((j) => Math.abs(Math.abs(j) - px * k) <= 1.5),
          `${c.id}: big jolt ${px}px expected, saw ${bigSeen.join(",")}`,
        );
      }
      assert.ok(!fullScreen, `${c.id}: no full-screen fillRect`);
      assert.ok(!badFilter, `${c.id}: no stage ctx.filter or shadowBlur`);
      assert.equal(anyArc, 0, `${c.id}: no ctx.arc during the entrance`);
      assert.ok(maxFills <= 2500, `${c.id}: fillRect count stays bounded, got ${maxFills}`);
      assert.ok(skyFrames * 20 <= 2000, `${c.id}: sky used ${skyFrames * 20} ms, over 2000 ms`);
      assert.ok(!hushJolt, `${c.id}: no jolt in the hush`);
      assert.ok(!hushSound, `${c.id}: no sound in the hush`);
      assert.ok(maxGainSeen() <= 0.120001, `${c.id}: every audio gain <= 0.12, got ${maxGainSeen()}`);
      assert.ok(audioNodes.length > 0, `${c.id}: entrance sounds play`);
      if (c.id === MYSTERY.id) assert.ok(dropRumble, "drop: rumble sound at the opening");
      else assert.equal(hasRumbleIn(base, base + c.endAt), false, `${c.id}: no rumble for the six`);
      assert.equal(bossMod.bossDebug().dust, 0, `${c.id}: no dust left at ${c.endAt}`);

      if (c.id === "golem") {
        assert.ok(golemGlow, "golem: ember glow shows through cracks in the hush");
        assert.ok(golemJolt16, "golem: heap burst jolt 16k");
        assert.ok(golemJolt10, "golem: fist slam jolt 10k at 3440");
        assert.ok(golemDust, "golem: burst chunks and dust at 2600");
        assert.ok(golemKnock, "golem: slam knock-back after the freeze");
        assert.ok(golemSlamHop, "golem: fighters hop at the fist slam");
        assert.ok(golemRoarArc, "golem: roar arcs in #fdba74");
        assert.ok(golemSink, "golem: body sinks and clips at the fist slam");
      }
      if (c.id === "frost-dragon") {
        assert.ok(
          dragonSilhouette.length === 2 && (dragonSilhouette[0] ?? 0) < (dragonSilhouette[1] ?? 0),
          "dragon: flyover crosses left to right",
        );
        assert.ok(dragonFrostBothSides, "dragon: frost grows from both stage edges");
        assert.ok(dragonFrostAtPlace, "dragon: frost meets at place by 1900");
        assert.ok(dragonDiveHigh, "dragon: dives from above before 2650");
        assert.equal(dragonFrames.dive, 4, "dragon: dive uses attack frame 4");
        assert.equal(dragonFrames.a0, 0, "dragon: attack frame 0 to 3100");
        assert.equal(dragonFrames.a1, 1, "dragon: attack frame 1 to 3250");
        assert.equal(dragonFrames.a2, 2, "dragon: breath holds attack frame 2");
        assert.equal(dragonFrames.a3, 3, "dragon: recover frame 3 from 3850");
        assert.equal(dragonFrames.a4, 4, "dragon: recover frame 4 to 4050");
        assert.ok(dragonKnock, "dragon: slam knock-back after freeze");
        assert.ok(dragonJet, "dragon: breath jet along the floor");
        assert.ok(dragonJetEdge, "dragon: breath front reaches the left edge by 3700");
        assert.ok(dragonJetGone, "dragon: breath jet gone by 4000");
        assert.ok(dragonFreeze, "dragon: fighters left of the jet freeze");
        assert.ok(dragonThawed, "dragon: frozen fighters thaw");
        assert.ok(maxSnow <= 30, `dragon: snow capped at 30, got ${maxSnow}`);
      }
      if (c.id === "ancient-treant") {
        assert.ok(treantCrackBoth, "treant: cracks race from both sides");
        assert.ok(treantRootToss, "treant: roots toss fighters upward");
        assert.ok(treantLeaves, "treant: leaves swirl during the rise");
        assert.equal(treantRiseTops.length, 4, "treant: three heaves and the top measured");
        const [r0 = 0, r1 = 0, r2 = 0, r3 = 0] = treantRiseTops;
        assert.ok(r0 > lay.floorY - 0.2 * lay.bodyH, "treant: barely risen at 2350");
        assert.ok(r1 < lay.floorY - 0.2 * lay.bodyH && r1 > lay.floorY - 0.55 * lay.bodyH, "treant: about 35% at 2650");
        assert.ok(r2 < lay.floorY - 0.5 * lay.bodyH && r2 > lay.floorY - 0.85 * lay.bodyH, "treant: about 65% at 3150");
        assert.ok(Math.abs(r3 - lay.top) <= 4, "treant: full height by 3650");
        assert.ok(treantRoarArc, "treant: roar arcs in #bef264");
        assert.ok(treantLeftSmash && treantRightSmash, "treant: smash throws left hard and right low");
      }
      if (c.id === "shuten-oni") {
        assert.ok(oniSlashRed && oniSlashWhite, "oni: red slash with white core crosses the stage 1900-2000");
        const [l0 = 0, , l2 = 0] = oniLensAreas;
        assert.ok(oniLensAreas.length === 3 && l2 > l0, "oni: lens opens over 80 ms");
        assert.ok(oniClusters === 5, "oni: five lanterns before the hush");
      }
      if (c.id === "eight-head-serpent") {
        assert.ok(
          serpentBulgeRight && serpentBulgeLeft && serpentBulgePlace,
          "serpent: bulge enters right, runs left, returns to place",
        );
        assert.ok(serpentFirstToss, "serpent: first bulge pass tosses at -320");
        assert.ok(serpentSecondToss, "serpent: return pass tosses at -380");
        assert.ok(serpentColumnAt2680, "serpent: water column rises to full height");
        assert.ok(serpentColumnGone, "serpent: water column falls by 3300");
        assert.ok(serpentStrikeToss.every(Boolean), "serpent: every strike tosses a quarter of the fighters");
        assert.ok(serpentNearStrike1, "serpent: nearest fighter tossed first");
        assert.ok(serpentFarStrike4, "serpent: farthest fighter tossed last");
        assert.equal(serpentOffsets.length, 4, "serpent: four strike shifts measured");
        for (let i = 0; i < serpentOffsets.length; i++) {
          const want = 0.03 * (i + 1) * lay.bodyW;
          const got = serpentOffsets[i] ?? 0;
          assert.ok(
            Math.abs(got - want) <= Math.max(4, 0.03 * lay.bodyW),
            `serpent: strike ${i + 1} shifts left ${want}px, got ${got}`,
          );
        }
        assert.ok(
          new Set(serpentArcYs.map((y) => Math.round(y / 10))).size >= 3,
          "serpent: each strike calls from a different height",
        );
        assert.ok(serpentPuddle, "serpent: puddle stays at the floor after the column");
      }
      if (c.id === "bronze-giant") {
        assert.ok(bronzeHidden, "bronze: hidden before 2600");
        assert.equal(bronzeStepJolts.length, 5, "bronze: five footsteps");
        for (const sj of bronzeStepJolts)
          assert.ok(Math.abs(sj) <= 6, `bronze: small step jolt within 6 px, got ${sj}`);
        assert.ok(bronzeStepSparks, "bronze: sparks with every footstep");
        assert.ok(bronzeStepHops, "bronze: fighters hop at every footstep");
        assert.equal(bronzeApex.length, 3, "bronze: apex measured at 2800-2880");
        const apex = lay.floorY - 1.6 * lay.bodyH;
        for (const y of bronzeApex) assert.ok(Math.abs(y - apex) <= 6, `bronze: leap apex ${apex}, got ${y}`);
        assert.ok(Math.max(...bronzeApex) - Math.min(...bronzeApex) <= 2, "bronze: holds still at the apex");
        assert.ok(bronzeGhosts, "bronze: two ghosts on the way down");
        assert.ok(bronzeSunk, "bronze: hammer pushes body into the floor and clips");
        assert.ok(bronzeFreezeHold, "bronze: dent holds through the freeze");
        assert.ok(bronzeTintGone, "bronze: white tint ends after 80 ms");
        assert.ok(bronzeRebound > 0 && bronzeRebound <= 6, `bronze: rebound <= 6 px, got ${bronzeRebound}`);
        assert.ok(bronzeClimbed, "bronze: climbs out of the dent");
        assert.ok(bronzeNearThrownEarly, "bronze: near fighter thrown when the shock wave passes");
        assert.ok(bronzeFarNotYet, "bronze: far fighter not thrown until the wave reaches it");
        assert.ok(bronzeFarThrownLate, "bronze: far fighter thrown as the wave reaches the left edge");
        assert.ok(
          bronzeShockSparks > 0 && bronzeShockSparks <= 60,
          `bronze: shock wave sparks capped at 60, got ${bronzeShockSparks}`,
        );
        assert.ok(bronzeSteam, "bronze: steam puffs rise after the hit");
        assert.ok(bronzeSteamGone, "bronze: steam gone by 4250");
        assert.ok(bronzeRoarArc, "bronze: roar arcs in #fdba74");
      }
      if (c.id === MYSTERY.id) {
        assert.equal(dropShadow, 3, "drop: growing shadow has three rows");
        assert.ok(dropFall, "drop: falls from above at 1700");
        assert.ok(dropGhosts, "drop: two ghosts during the fall");
        assert.ok(dropChunks, "drop: chunks and dust at slam");
      }
    }
  } finally {
    stage.setSize(60);
  }
});

// ---------- 3. Frost Dragon freeze, frozen thrower, thaw shake and shards ----------
test("Frost Dragon breath freezes eligible fighters left of the jet for 900 ms, holds their pose, skips frozen swings and thaws with a shake", () => {
  resetAll();
  const base = 6_000_000;
  const dragonCase = CASES[1];
  assert.ok(dragonCase);
  const lay = layoutFor(dragonCase);
  const thrower = spawnPlayer("thrower", 850, { ...avatar });
  const leftFighter = spawnPlayer("left", 600, { ...avatar });
  const rightFighter = spawnPlayer("right", 1750, { ...avatar });
  openBoss(base, { bossId: "frost-dragon", name: "Frost Dragon", hp: 560, maxHp: 560 });
  let freezeStart = -1;
  let freezeEnd = -1;
  let frozeThrower = false;
  let frozeLeft = false;
  let frozeRight = false;
  let feetSquares = 0;
  let throwerX = 0;
  let throwerMoved = false;
  let throwerSwung = false;
  let tomatoSeen = false;
  let hpBeforeLand = 560;
  let hpAfterLand = 560;
  let thawShake = false;
  let shardsAfterThaw = 0;
  let shakeGone = false;
  for (let t = 0; t <= 4800; t += 20) {
    if (t === 3500) {
      bossMod.acceptBoss(
        OPEN({
          openedAt: base,
          closesAt: base + 90_000,
          bossId: "frost-dragon",
          name: "Frost Dragon",
          hp: 550,
          maxHp: 560,
          hit: { n: 1, userId: "thrower", name: "thrower", damage: 10 },
        }),
        base + t,
      );
    }
    const list = fullFrame(base + t);
    const sepia = filteredDraws(list, SEPIA);
    const sepiaX = centerXs(sepia);
    const nearThrower = sepiaX.some((x) => Math.abs(x - thrower.x) < 60);
    const nearLeft = sepiaX.some((x) => Math.abs(x - leftFighter.x) < 60);
    const nearRight = sepiaX.some((x) => Math.abs(x - rightFighter.x) < 60);
    if (nearThrower) {
      frozeThrower = true;
      if (freezeStart < 0) {
        freezeStart = t;
        throwerX = thrower.x;
      } else if (thrower.x !== throwerX) throwerMoved = true;
      freezeEnd = t;
      if (thrower.anim?.kind === "attack") throwerSwung = true;
    }
    if (nearLeft) frozeLeft = true;
    if (nearRight) frozeRight = true;
    if (nearThrower || nearLeft) {
      for (const o of fillsIn(list, ["#e0f2fe"])) {
        const w = rectWorld(o);
        if (w.w === w.h && w.w === cOf() && w.bottom > lay.floorY - 3 * cOf() && w.bottom < lay.floorY + 3 * cOf())
          feetSquares++;
      }
    }
    if (t >= 3680 && t <= 4230 && hasFillIn(list, ["#ef4444"])) tomatoSeen = true;
    if (t === 4220) hpBeforeLand = bossMod.bossDebug().shownHp;
    if (t === 4240) hpAfterLand = bossMod.bossDebug().shownHp;
    if (freezeEnd > 0 && t > freezeEnd && t <= freezeEnd + 40) {
      if (thrower.shake && thrower.shake.mag === 4) thawShake = true;
      const ice = fillsIn(list, ["#e0f2fe", "#bae6fd", "#7dd3fc", "#ffffff"]).filter((o) => {
        const w = rectWorld(o);
        return (
          Math.abs(w.centerX - thrower.x) < 60 &&
          w.y >= lay.floorY - stage.size * 1.5 &&
          w.bottom <= lay.floorY + 4 * cOf()
        );
      });
      if (ice.length >= 3) shardsAfterThaw = ice.length;
    }
    if (freezeEnd > 0 && t > freezeEnd + 320) {
      shakeGone = !thrower.shake || thrower.shake.until <= base + t;
    }
  }
  assert.ok(frozeThrower && frozeLeft, "thrower and left fighter are frozen by the jet");
  assert.equal(frozeRight, false, "a fighter right of the jet is not frozen");
  assert.ok(freezeStart > 0 && freezeEnd > freezeStart, "freeze interval found");
  const dur = freezeEnd - freezeStart;
  assert.ok(dur >= 860 && dur <= 940, `freeze lasts about 900 ms, got ${dur}`);
  assert.equal(throwerMoved, false, "frozen fighter position is held still");
  assert.equal(throwerSwung, false, "frozen thrower skips its swing");
  assert.ok(tomatoSeen, "frozen thrower's tomato still flies");
  assert.equal(hpBeforeLand, 560, "hit has not landed before the tomato arrives");
  assert.equal(hpAfterLand, 550, "hit lands once the tomato arrives");
  assert.ok(feetSquares >= 3, `three ice squares at the feet while frozen, saw ${feetSquares}`);
  assert.ok(thawShake, "thaw shakes the fighter with mag 4");
  assert.ok(shardsAfterThaw >= 3, `thaw drops 3 shards, saw ${shardsAfterThaw}`);
  assert.ok(shakeGone, "shake is over within 250 ms");
});

// ---------- 4. immunity and dropping freeze/knockback on entering a duel ----------
test("every landing shocks duelists and replays without moving them, spares the knocked out, and a duel drops knock-back or freeze at once", () => {
  for (const c of CASES) {
    resetAll();
    const base = 6_200_000;
    const duel = spawnPlayer("duel", 1200, { ...avatar });
    const opp = spawnPlayer("opp", 1300, { ...avatar });
    const replay = spawnPlayer("replay", 1000, { ...avatar });
    const replayOpp = spawnPlayer("replayopp", 1100, { ...avatar });
    const ko = spawnPlayer("ko", 1400, { ...avatar });
    const free = spawnPlayer("free", 900, { ...avatar });
    stage.arena.duels = [{ id: "d1", a: "duel", b: "opp", status: "active" }];
    stage.replays.set("r1", { id: "r1", a: "replay", b: "replayopp" });
    ko.koUntil = base + 20_000;
    ko.koHoldUntil = base + 20_000;
    const snap = (p: Record<string, unknown>) => ({
      x: p.x,
      y: p.y,
      direction: p.direction,
      vy: p.vy,
      holdUntil: p.holdUntil,
      bubbleUntil: p.bubbleUntil,
      anim: p.anim,
    });
    const before = [duel, opp, replay, replayOpp, ko].map(snap);
    openBoss(base, { bossId: c.id, name: c.name, hp: 560, maxHp: 560 });
    for (let t = 0; t <= c.endAt; t += 50) bossFrame(base + t);
    const after = [duel, opp, replay, replayOpp, ko].map(snap);
    assert.deepEqual(after, before, `${c.id}: duelists, replaying and KO fighters are never moved`);
    for (const p of [duel, opp, replay, replayOpp]) {
      assert.equal(p.floatText?.text, "OOF!", `${c.id}: the landing shows on a duelist`);
      assert.ok(p.shake, `${c.id}: a duelist shakes`);
    }
    assert.equal(ko.floatText, undefined, `${c.id}: a knocked-out fighter is not marked`);
    assert.equal(ko.shake, undefined, `${c.id}: a knocked-out fighter does not shake`);
    assert.ok(
      free.floatText?.text === "!" || (free.holdUntil ?? 0) >= base + c.holdAt,
      `${c.id}: a free fighter at the same spot was affected`,
    );
  }

  // knock-back dropped when a fighter enters a duel mid-air
  resetAll();
  const base = 6_400_000;
  const near = spawnPlayer("near", 1500, { ...avatar });
  const control = spawnPlayer("control", 1300, { ...avatar });
  openBoss(base, { bossId: "golem", name: "Golem", hp: 560, maxHp: 560 });
  for (let t = 0; t <= 2760; t += 20) fullFrame(base + t);
  const nearX = near.x;
  const controlX = control.x;
  stage.arena.duels = [{ id: "d2", a: "near", b: "opp", status: "pending" }];
  for (let t = 2780; t <= 2840; t += 20) fullFrame(base + t);
  assert.ok(Math.abs(near.x - nearX) <= 0.01, "a fighter entering a duel drops the knock-back sideways push at once");
  assert.ok(control.x < controlX, "the control fighter keeps moving with the knock-back");

  // freeze dropped when a fighter enters a duel mid-freeze
  resetAll();
  const base2 = 6_600_000;
  const frozen = spawnPlayer("frozen", 700, { ...avatar });
  openBoss(base2, { bossId: "frost-dragon", name: "Frost Dragon", hp: 560, maxHp: 560 });
  let sawSepia = false;
  for (let t = 0; t <= 3600; t += 20) {
    const list = fullFrame(base2 + t);
    if (t === 3600) sawSepia = filteredDraws(list, SEPIA).length > 0;
  }
  assert.ok(sawSepia, "fighter is frozen before entering the duel");
  stage.arena.duels = [{ id: "d3", a: "frozen", b: "opp", status: "pending" }];
  let stillSepia = false;
  for (let t = 3620; t <= 3700; t += 20) {
    const list = fullFrame(base2 + t);
    if (filteredDraws(list, SEPIA).length > 0) stillSepia = true;
  }
  assert.equal(stillSepia, false, "a fighter entering a duel drops the freeze tint at once");
  assert.equal(frozen.y, 0, "fighter stays on the floor after the duel starts");
});

// ---------- 5. lifecycle edges for every boss ----------
test("reloads, stale opens and suppressFresh show every boss standing with its finished sign and no replay", () => {
  for (const c of CASES) {
    resetAll();
    const base = 6_800_000;
    const p = spawnPlayer("idle", 800, { ...avatar });
    clock = base;
    bossMod.acceptBoss(OPEN({ openedAt: base - 1600, closesAt: base + 88_400, bossId: c.id, name: c.name }), base);
    let list = bossFrame(base);
    assert.equal(bossMod.bossDebug().x, Math.round(layoutFor(c).place), `${c.id}: stale open stands at place`);
    assert.equal(audioNodes.length, 0, `${c.id}: stale open plays no sounds`);
    assert.ok(bodyDraws(list, c.id).length > 0, `${c.id}: stale open draws the standing boss`);
    assert.ok(hitTexts(list).length >= 2, `${c.id}: stale open shows the finished sign`);
    assert.equal(hasFillIn(list, c.propColors), false, `${c.id}: stale open draws no entrance props`);
    assert.equal(clips(list).length, 0, `${c.id}: stale open is not clipped`);
    assert.equal(p.holdUntil ?? 0, 0, `${c.id}: stale open does not hold fighters`);
    assert.notEqual(p.floatText?.text, "!", `${c.id}: stale open does not mark fighters`);

    resetAll();
    const p2 = spawnPlayer("idle2", 800, { ...avatar });
    clock = base;
    bossMod.acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000, bossId: c.id, name: c.name }), base, true);
    list = bossFrame(base);
    assert.equal(audioNodes.length, 0, `${c.id}: suppressFresh plays no sounds`);
    assert.ok(hitTexts(list).length >= 2, `${c.id}: suppressFresh shows the finished sign`);
    assert.equal(hasFillIn(list, c.propColors), false, `${c.id}: suppressFresh draws no props`);
    assert.equal(p2.holdUntil ?? 0, 0, `${c.id}: suppressFresh does not hold fighters`);
  }
});

test("15 early !hit messages during every entrance cap throws at 12, bar never jumps up and ends at server hp", () => {
  for (const c of ALL_CASES) {
    resetAll();
    const base = 7_000_000;
    const hpStart = 1000;
    for (let i = 0; i < 15; i++) spawnPlayer("u" + i, 200 + i * 80, { ...avatar });
    openBoss(base, { bossId: c.id, name: c.name, hp: hpStart, maxHp: hpStart });
    resetAudio();
    let lastShown = hpStart;
    let sawFirstLanding = false;
    for (let t = 0; t <= c.endAt; t += 10) {
      if (t === 300) {
        for (let i = 0; i < 15; i++) {
          bossMod.acceptBoss(
            OPEN({
              openedAt: base,
              closesAt: base + 90_000,
              bossId: c.id,
              name: c.name,
              hp: hpStart - (i + 1) * 10,
              maxHp: hpStart,
              hit: { n: i + 1, userId: "u" + i, name: "u" + i, damage: 10 },
            }),
            base + t,
          );
        }
        assert.equal(bossMod.bossDebug().throws, 12, `${c.id}: only 12 tomatoes drawn`);
        assert.equal(bossMod.bossDebug().shownHp, hpStart, `${c.id}: shownHp includes all 15 waiting hits`);
      }
      const list = fullFrame(base + t);
      const shown = bossMod.bossDebug().shownHp;
      assert.ok(shown <= lastShown + 0.001, `${c.id}: shownHp jumped up at ${t}: ${lastShown} -> ${shown}`);
      assert.ok(shown <= hpStart, `${c.id}: shownHp never exceeds maxHp`);
      lastShown = shown;
      if (t === c.nameAt - 50) {
        sawFirstLanding = true;
        assert.equal(shown, hpStart - 40, `${c.id}: first tomato plus 3 undrawn hits land at name-50`);
        assert.equal(bossMod.bossDebug().throws, 11, `${c.id}: 11 drawn tomatoes remain at name-50`);
      }
      if (t === c.nameAt - 60) assert.equal(hitTexts(list).length, 0, `${c.id}: no sign yet at name-60`);
    }
    assert.ok(sawFirstLanding, `${c.id}: checked the first landing`);
    assert.equal(bossMod.bossDebug().shownHp, hpStart - 150, `${c.id}: final shownHp equals server hp`);
  }
});

test("a boss beaten before its name shows no name or sign, starts its win once at name+200, thaws frozen fighters and clears", () => {
  for (const c of CASES) {
    resetAll();
    const base = 7_200_000;
    const thrower = spawnPlayer("u1", 900, { ...avatar });
    openBoss(base, { bossId: c.id, name: c.name, hp: 20, maxHp: 20 });
    bossMod.acceptBoss(
      OPEN({
        openedAt: base,
        closesAt: base + 90_000,
        bossId: c.id,
        name: c.name,
        hp: 0,
        maxHp: 20,
        hit: { n: 1, userId: "u1", name: "u1", damage: 20 },
        result: {
          won: true,
          hitters: 1,
          top: { userId: "u1", name: "u1", damage: 20 },
          pay: 10,
          paid: ["u1"],
        },
      }),
      base + 800,
    );
    assert.ok(thrower);
    let sawWin = false;
    let winAt = -1;
    let noNameSign = true;
    let winOnce = true;
    let thawedAtWin = true;
    const winEnd = c.nameAt + 200 + WIN_TOTAL_MS;
    const winTimes = new Set<number>();
    for (let t = 0; t <= winEnd + 40; t += 20) winTimes.add(t);
    for (const t of [
      c.nameAt + 100,
      c.nameAt + 1100,
      c.nameAt + 200 - 20,
      c.nameAt + 200,
      c.nameAt + 220,
      winEnd - 20,
      winEnd + 20,
    ]) {
      if (t >= 0) winTimes.add(t);
    }
    for (const t of [...winTimes].sort((a, b) => a - b)) {
      const list = fullFrame(base + t);
      if (t === c.nameAt + 100 || t === c.nameAt + 1100) {
        if (textOf(list, c.name).length > 0 || hitTexts(list).length > 0 || fillRectsOf(list, "#fb7185").length > 0) {
          noNameSign = false;
        }
      }
      if (t === c.nameAt + 200 - 20 && bossMod.bossDebug().phase !== "active") winOnce = false;
      if (t === winEnd - 20 && !bossMod.bossShowing()) winOnce = false;
      if (t === winEnd + 20 && bossMod.bossShowing()) winOnce = false;
      if (t === c.nameAt + 200) {
        if (bossMod.bossDebug().phase === "win") {
          sawWin = true;
          winAt = t;
        }
      }
      if (sawWin && bossMod.bossDebug().phase === "active") winOnce = false;
      if (c.id === "frost-dragon" && t === c.nameAt + 1100 && hasAnyFiltered(list, SEPIA)) thawedAtWin = false;
    }
    assert.ok(noNameSign, `${c.id}: no big name or sign for a beaten boss`);
    assert.ok(sawWin, `${c.id}: win starts at name+200`);
    assert.equal(winAt, c.nameAt + 200, `${c.id}: win starts at name+200`);
    assert.ok(winOnce, `${c.id}: win plays once`);
    assert.ok(thawedAtWin, "dragon: a win before the name thaws frozen fighters");
    assert.equal(bossMod.bossShowing(), false, `${c.id}: boss and entrance clear after WIN_TOTAL_MS`);
    assert.equal(bossMod.bossDebug().phase, "", `${c.id}: no stuck phase after the win`);
  }
});

test("silent closes clear in the same frame before stands and clear props/freeze then walk off after stands, and a new boss replaces an ending", () => {
  for (const c of CASES) {
    // before stands: clears boss, props, particles, holds in the same frame
    resetAll();
    const base = 7_400_000;
    const keep = spawnPlayer("keep", 400, { ...avatar, holdUntil: base + 9000 });
    const free = spawnPlayer("free", 900, { ...avatar });
    openBoss(base, { bossId: c.id, name: c.name, hp: 560, maxHp: 560 });
    for (let t = 0; t < c.closeBefore; t += 20) fullFrame(base + t);
    bossMod.acceptBoss(OPEN({ openedAt: 0, closesAt: 0, bossId: "", name: "", hp: 0, maxHp: 0 }), base + c.closeBefore);
    assert.equal(bossMod.bossShowing(), false, `${c.id}: silent close before stands clears the boss at once`);
    assert.equal(keep.holdUntil, base + 9000, `${c.id}: pre-existing hold is restored`);
    assert.ok(!((free.holdUntil ?? 0) > base + c.closeBefore), `${c.id}: entrance hold is released`);
    const after = bossFrame(base + c.closeBefore + 20);
    assert.equal(bodyDraws(after, c.id).length, 0, `${c.id}: no body left after early silent close`);
    assert.equal(ofType(after, "fillRect").length, 0, `${c.id}: no props or particles left after early silent close`);
    assert.equal(clips(after).length, 0, `${c.id}: no clip left after early silent close`);

    // after stands: props/freeze/holds clear in the same frame and the boss walks off
    resetAll();
    const base2 = 7_600_000;
    const keep2 = spawnPlayer("keep2", 400, { ...avatar, holdUntil: base2 + 9000 });
    const free2 = spawnPlayer("free2", 1000, { ...avatar });
    openBoss(base2, { bossId: c.id, name: c.name, hp: 560, maxHp: 560 });
    for (let t = 0; t < c.closeAfter; t += 20) fullFrame(base2 + t);
    const beforeX = bossMod.bossDebug().x;
    bossMod.acceptBoss(OPEN({ openedAt: 0, closesAt: 0, bossId: "", name: "", hp: 0, maxHp: 0 }), base2 + c.closeAfter);
    assert.equal(bossMod.bossDebug().phase, "silent", `${c.id}: silent phase starts after stands`);
    assert.equal(bossMod.bossShowing(), true, `${c.id}: walks off for SILENT_MS`);
    assert.equal(keep2.holdUntil, base2 + 9000, `${c.id}: pre-existing hold stays after stands close`);
    assert.ok(!((free2.holdUntil ?? 0) > base2 + c.closeAfter), `${c.id}: entrance hold cleared after stands close`);
    const closeList = fullFrame(base2 + c.closeAfter + 20);
    assert.equal(hasAnyFiltered(closeList, SEPIA), false, `${c.id}: freeze recolor is cleared at once`);
    const propsList = bossFrame(base2 + c.closeAfter + 20);
    assert.equal(hasFillIn(propsList, c.propColors), false, `${c.id}: entrance props clear at once after stands`);
    assert.equal(clips(propsList).length, 0, `${c.id}: no clip left after stands close`);
    fullFrame(base2 + c.closeAfter + 320);
    assert.ok(bossMod.bossDebug().x > beforeX, `${c.id}: walks off to the right`);
    fullFrame(base2 + c.closeAfter + 2000 + 60);
    assert.equal(bossMod.bossShowing(), false, `${c.id}: gone after SILENT_MS`);
  }

  // a new boss opening while the previous ending plays replaces it and plays its full entrance
  for (let i = 0; i < CASES.length; i++) {
    const prev = CASES[i];
    const next = CASES[(i + 1) % CASES.length];
    assert.ok(prev && next);
    resetAll();
    const base = 7_800_000 + i * 10_000;
    openBoss(base, { bossId: prev.id, name: prev.name, hp: 560, maxHp: 560 });
    for (let t = 0; t < prev.closeAfter; t += 20) fullFrame(base + t);
    bossMod.acceptBoss(
      OPEN({ openedAt: 0, closesAt: 0, bossId: "", name: "", hp: 0, maxHp: 0 }),
      base + prev.closeAfter,
    );
    for (let t = prev.closeAfter + 20; t <= prev.closeAfter + 200; t += 20) fullFrame(base + t);
    const newBase = base + prev.closeAfter + 220;
    bossMod.acceptBoss(
      OPEN({ openedAt: newBase, closesAt: newBase + 90_000, bossId: next.id, name: next.name, hp: 560, maxHp: 560 }),
      newBase,
    );
    assert.equal(bossMod.bossDebug().bossId, next.id, `${prev.id}->${next.id}: new boss replaces the ending`);
    assert.equal(bossMod.bossDebug().phase, "active", `${prev.id}->${next.id}: new boss is active`);
    let earlySign = false;
    let oldBody = false;
    let finished = false;
    const nextTimes = new Set<number>();
    for (let t = 0; t <= next.endAt; t += 20) nextTimes.add(t);
    nextTimes.add(next.endAt);
    for (const t of [...nextTimes].sort((a, b) => a - b)) {
      const list = fullFrame(newBase + t);
      if (t === 20 && hitTexts(list).length > 0) earlySign = true;
      if (bodyDraws(list, prev.id).length > 0) oldBody = true;
      if (t === next.endAt && hitTexts(list).length >= 2) finished = true;
    }
    assert.equal(earlySign, false, `${prev.id}->${next.id}: new entrance does not start with a finished sign`);
    assert.equal(oldBody, false, `${prev.id}->${next.id}: old boss is gone`);
    assert.ok(finished, `${prev.id}->${next.id}: new entrance reaches its finished sign`);
  }
});

test("all six entrance sounds are silent when overlaySound is off", () => {
  for (const c of CASES) {
    resetAll();
    const base = 8_000_000;
    stage.switches.overlaySound = false;
    openBoss(base, { bossId: c.id, name: c.name, hp: 560, maxHp: 560 });
    resetAudio();
    for (let t = 0; t <= c.endAt; t += 50) bossFrame(base + t);
    assert.equal(audioNodes.length, 0, `${c.id}: no audio nodes when overlaySound is off`);
  }
});

// ---------- 6. fx off ----------
test("fx=off skips particles, jolts, pushes, recolors and touches but each boss still arrives, holds with '!', roars, names and signs", () => {
  for (const c of CASES) {
    resetAll();
    stage.switches.overlayFx = false;
    const base = 8_200_000;
    const lay = layoutFor(c);
    const p1 = spawnPlayer("p1", 900, { ...avatar });
    const p2 = spawnPlayer("p2", 1500, { ...avatar });
    openBoss(base, { bossId: c.id, name: c.name, hp: 560, maxHp: 560 });
    let sawBang = false;
    let sawAccent = false;
    let sawSign = false;
    let arrival = false;
    let fxColorSeen = false;
    let filterSeen = false;
    let joltSeen = false;
    let moved = false;
    const fxTimes = new Set<number>();
    for (let t = 0; t <= c.endAt; t += 20) fxTimes.add(t);
    fxTimes.add(c.nameAt + 200);
    fxTimes.add(c.endAt);
    for (const t of [...fxTimes].sort((a, b) => a - b)) {
      const list = fullFrame(base + t);
      if (stageJolt(list) !== 0) joltSeen = true;
      if (ofType(list, "drawImage").some((o) => imageFilter(o).length > 0)) filterSeen = true;
      if (hasFillIn(list, c.fxOnlyColors)) fxColorSeen = true;
      for (const p of [p1, p2]) {
        if (p.vy !== 0 || p.y !== 0) moved = true;
        if (p.floatText?.text === "!") sawBang = true;
      }
      if (t === c.nameAt + 200) sawAccent = textHasAccent(list, c.name, c.accent);
      if (t === c.endAt) sawSign = hitTexts(list).length >= 2;

      if (c.id === "golem") {
        if (t === 500) assert.ok(hasFillIn(list, ["#a8a29e", "#78716c"]), "golem fx off: boulders still fall");
        if (t === 2700) {
          assert.equal(frameIndex(list, "golem", "attack"), 11, "golem fx off: stands with fists up");
          arrival = true;
        }
      }
      if (c.id === "frost-dragon") {
        if (t === 2500) {
          const body = mainBodies(list, "frost-dragon")[0];
          arrival = Boolean(body && rectWorld(body).bottom < lay.floorY - 50);
        }
        if (t === 2800) assert.ok(bodyDraws(list, "frost-dragon").length > 0, "dragon fx off: dives in");
      }
      if (c.id === "ancient-treant") {
        if (t === 2700) {
          const body = mainBodies(list, "ancient-treant")[0];
          arrival = Boolean(body && clips(list).length > 0);
        }
        if (t === 3700)
          assert.ok(
            Math.abs(rectWorld(mainBodies(list, "ancient-treant")[0]).y - lay.top) <= 4,
            "treant fx off: still rises out of the floor",
          );
      }
      if (c.id === "shuten-oni") {
        if (t === 1960) assert.ok(hasFillIn(list, ["#ef4444"]), "oni fx off: slash line still draws");
        if (t === 3020)
          assert.equal(hasFillIn(list, ["#1c0508", "#ef4444"]), false, "oni fx off: lens and slash gone by 3000");
        if (t === 2540) {
          assert.ok(hasFillIn(list, ["#1c0508"]), "oni fx off: lens still opens");
          arrival = bodyDraws(list, "shuten-oni").length > 0;
        }
      }
      if (c.id === "eight-head-serpent") {
        if (t === 500)
          assert.ok(hasFillIn(list, ["#166534", "#4ade80"]), "serpent fx off: bulge still runs under the floor");
        if (t === 2700) {
          const body = mainBodies(list, "eight-head-serpent")[0];
          arrival = Boolean(body && clips(list).length > 0);
        }
      }
      if (c.id === "bronze-giant") {
        if (t === 2700) {
          arrival = frameIndex(list, "bronze-giant", "jump") === 0 || frameIndex(list, "bronze-giant", "attack") === 0;
        }
        if (t === 3060)
          assert.equal(frameIndex(list, "bronze-giant", "attack"), 3, "bronze fx off: hammer still comes down");
      }
    }
    assert.equal(joltSeen, false, `${c.id} fx off: no stage jolt`);
    assert.equal(filterSeen, false, `${c.id} fx off: no recolor or silhouette filter`);
    assert.equal(fxColorSeen, false, `${c.id} fx off: no entrance particles, light, water, frost or touch colors`);
    assert.equal(moved, false, `${c.id} fx off: fighters are not hopped, pushed or frozen`);
    assert.ok(sawBang, `${c.id} fx off: fighters still hold with '!'`);
    assert.ok(audioNodes.length > 0, `${c.id} fx off: sounds still play`);
    assert.ok(sawAccent, `${c.id} fx off: big name keeps its accent`);
    assert.ok(sawSign, `${c.id} fx off: finished sign still appears`);
    assert.ok(arrival, `${c.id} fx off: its own arrival still draws`);
  }
});

// ---------- 7. demo and docs ----------
test("demo boss=<id> opens at 2 s, hits at 8400 + 663*i, falls near 27 s and ends by 33 s", () => {
  const ids = CASES.map((c) => c.id);
  for (const id of ids) {
    resetAll();
    const base = 9_000_000;
    clock = base;
    g.location = {
      search: "?demo=1&arena=1&channel=nesszerra&boss=" + encodeURIComponent(id),
      href: "http://localhost/overlay?demo=1&arena=1&channel=nesszerra&boss=" + encodeURIComponent(id),
      origin: "http://localhost",
      host: "localhost",
      reload() {},
    };
    demoMod.setupDemoArena();
    const timeouts = timers.filter((t) => t.every === null);
    assert.equal(timeouts.length, 29, `${id}: one open timer and 28 hit timers`);
    const openTimer = timeouts.find((t) => t.at === base + 2000);
    assert.ok(openTimer, `${id}: boss opens at 2000 ms`);
    const hitTimers = timeouts.filter((t) => t.at >= base + 8000).sort((a, b) => a.at - b.at);
    assert.equal(hitTimers.length, 28, `${id}: 28 hits`);
    for (let i = 0; i < hitTimers.length; i++) {
      assert.equal(hitTimers[i]?.at, base + 8400 + i * 663, `${id}: hit ${i + 1} at 8400 + 663*i ms`);
    }
    assert.ok((hitTimers[0]?.at ?? 0) >= base + 5970, `${id}: first demo hit waits for the longest sign`);
    clearTimer(openTimer.id);
    clock = openTimer.at;
    openTimer.fn(...openTimer.args);
    assert.equal(bossMod.bossDebug().bossId, id, `${id}: demo boss id`);
    let lastT = base + 2000;
    const stepFrames = (to: number) => {
      for (let t = lastT + 20; t <= to; t += 20) bossFrame(t);
      lastT = to;
    };
    for (const h of hitTimers) {
      stepFrames(h.at - 1);
      clock = h.at;
      h.fn(...h.args);
      lastT = h.at;
    }
    let winStart = 0;
    let endAt = 0;
    for (let t = lastT + 20; t <= base + 33_000; t += 20) {
      bossFrame(t);
      if (!winStart && bossMod.bossDebug().phase === "win") winStart = t;
      if (winStart && !bossMod.bossShowing()) {
        endAt = t;
        break;
      }
    }
    assert.ok(
      winStart > base + 26_000 && winStart < base + 29_000,
      `${id}: boss falls near 27 s, got ${winStart - base}`,
    );
    assert.ok(endAt > 0 && endAt <= base + 33_000, `${id}: clip ends by 33 s, got ${endAt - base}`);
    timers = [];
    g.location = {
      search: "?arena=1&channel=nesszerra",
      href: "http://localhost/overlay?arena=1&channel=nesszerra",
      origin: "http://localhost",
      host: "localhost",
      reload() {},
    };
  }
  resetAll();
  clock = 9_100_000;
  demoMod.setupDemoArena();
  assert.equal(timers.filter((t) => t.every === null).length, 0, "without boss= the demo schedules no boss");
  timers = [];
});

test("docs describe the six specialized entrances, the limits, the fx=off list, the new modules and one boss fragment", () => {
  const design = read("DESIGN.md");
  const section = design.slice(design.indexOf("## 6. Overlay"), design.indexOf("## 7."));
  assert.match(section, /Each chat boss has its own entrance/i, "DESIGN.md section 6 must describe the six entrances");
  assert.match(section, /assembled from falling boulders/i, "DESIGN.md must describe the Golem entrance");
  assert.match(section, /flies over and dives/i, "DESIGN.md must describe the Frost Dragon entrance");
  assert.match(section, /grows out of the floor/i, "DESIGN.md must describe the Ancient Treant entrance");
  assert.match(section, /steps out of a red cut/i, "DESIGN.md must describe the Shuten Oni entrance");
  assert.match(section, /erupts from below/i, "DESIGN.md must describe the Eight Head Serpent entrance");
  assert.match(section, /leaps in with his hammer/i, "DESIGN.md must describe the Bronze Giant entrance");
  assert.match(section, /4\.5 to 6\.5 seconds/i, "DESIGN.md must give the 4.5 to 6.5 s bound");
  assert.match(section, /two jolts/i, "DESIGN.md must state at most two jolts");
  assert.match(section, /6 px/i, "DESIGN.md must give the 6 px jolt limit");
  assert.match(section, /2 seconds/i, "DESIGN.md must give the 2 s sky limit");
  assert.match(section, /no dimming/i, "DESIGN.md must say the game is not dimmed");
  assert.doesNotMatch(section, /drops in from above the screen/i, "DESIGN.md must replace the old shared drop bullet");

  const pages = read("docs/PAGES.md");
  assert.match(pages, /boss=1/, "docs/PAGES.md must keep boss=1");
  assert.match(pages, /boss=<[^>]*id|boss=<id/i, "docs/PAGES.md must document boss=<id>");
  const bossRow = pages.split("\n").find((l) => l.includes("boss=<id>")) ?? "";
  for (const id of CASES.map((c) => c.id)) assert.ok(bossRow.includes(id), `PAGES.md boss row must name ${id}`);
  assert.match(bossRow, /own entrance/i, "PAGES.md must say each of the six ids plays its own entrance");
  assert.match(bossRow, /makes its entrance at about 2 s/i, "PAGES.md must say the entrance is at about 2 s");
  assert.match(bossRow, /hit it from about 8 s/i, "PAGES.md must say the demo hits start about 8 s");
  assert.doesNotMatch(bossRow, /drops in from above/i, "PAGES.md boss row must drop the old shared drop wording");
  const fxRow = pages.split("\n").find((l) => l.includes("`fx=off`")) ?? "";
  assert.match(fxRow, /boss splats/i, "PAGES.md fx=off row must mention boss splats");
  assert.match(fxRow, /boss entrance particles/i, "PAGES.md fx=off row must mention boss entrance particles");
  assert.match(fxRow, /boss jolts/i, "PAGES.md fx=off row must mention boss jolts");
  assert.match(fxRow, /boss knock-?back/i, "PAGES.md fx=off row must mention boss knock-back");
  assert.match(fxRow, /light/i, "PAGES.md fx=off row must mention light");
  assert.match(fxRow, /water/i, "PAGES.md fx=off row must mention water");
  assert.match(fxRow, /frost/i, "PAGES.md fx=off row must mention frost");
  assert.match(fxRow, /recolor/i, "PAGES.md fx=off row must mention recolor");
  assert.match(
    fxRow,
    /each boss still arrives in its own way/i,
    "PAGES.md fx=off row must say each boss still arrives its own way",
  );
  assert.match(fxRow, /roars and gets its sign/i, "PAGES.md fx=off row must say each boss roars and gets its sign");

  const contracts = read("docs/CONTRACTS.md");
  assert.match(contracts, /plays its own entrance/i, "CONTRACTS.md must say each boss plays its own entrance");
  assert.doesNotMatch(contracts, /drops in from above/i, "CONTRACTS.md must replace 'drops in from above'");
  assert.match(contracts, /boss entrance particles/i, "CONTRACTS.md fx list must mention boss entrance particles");
  assert.match(contracts, /boss jolts/i, "CONTRACTS.md fx list must mention boss jolts");
  assert.match(contracts, /boss knock-?back/i, "CONTRACTS.md fx list must mention boss knock-back");
  for (const f of [
    "overlay-boss-entrances.ts",
    "overlay-boss-particles.ts",
    "overlay-boss-props.ts",
    "overlay-boss-name.ts",
    "overlay-boss-sounds.ts",
  ]) {
    assert.ok(contracts.includes(f), `CONTRACTS.md module row must list ${f}`);
  }

  const fragment = read("changes/chat-boss.md");
  assert.ok(
    fragment.includes(
      "- New: Each of the six bosses arrives in its own way, from a golem built out of falling boulders to a serpent that bursts up from below.",
    ),
    "changes/chat-boss.md must add the six entrances line",
  );
  assert.match(
    fragment,
    /own entrance/i,
    "changes/chat-boss.md overlay bullet must describe the specialized entrances",
  );
  assert.match(fragment, /boss=<[^>]*id|boss=<id/i, "changes/chat-boss.md must document boss=<id>");
  const fragments = readdirSync(path.join(root, "changes")).filter((f) => f.endsWith(".md") && f !== "README.md");
  assert.equal(fragments.includes("chat-boss.md"), true, "the chat-boss fragment exists");
  assert.equal(
    fragments.filter((f) => /boss/i.test(f)).length,
    1,
    "there must be only one boss changes fragment: " + fragments.join(", "),
  );
});

test("a quiet chatter still leaves the stage after 10 minutes while a boss is up", () => {
  resetAll();
  const base = clock + 1_000_000;
  openBoss(base);
  spawnPlayer("quiet", 300, { lastSeen: base - 599_000 });
  spawnPlayer("chatty", 600, { lastSeen: base });
  fullFrame(base + 100);
  assert.ok(stage.players.has("k-quiet"), "still here just under 10 minutes");
  fullFrame(base + 2_200);
  assert.ok(bossMod.bossShowing(), "the boss is still up");
  assert.ok(!stage.players.has("k-quiet"), "the quiet chatter left");
  assert.ok(stage.players.has("k-chatty"), "an active chatter stays");
  resetAll();
});

test("a landing tosses duelists by distance, keeps a blow's own text, and does nothing with effects off", async () => {
  const { shockHop } = await load("overlay-boss-shock");
  const at = 2740; // golem's burst
  const run = (fxOn: boolean) => {
    resetAll();
    stage.switches.overlayFx = fxOn;
    const base = clock + 500_000;
    const near = spawnPlayer("near", 1450, {});
    const far = spawnPlayer("far", 1000, {});
    const away = spawnPlayer("away", 60, {});
    const awayOpp = spawnPlayer("awayopp", 120, {});
    stage.arena.duels = [
      { id: "d1", a: "near", b: "far", status: "active" },
      { id: "d2", a: "away", b: "awayopp", status: "active" },
    ];
    openBoss(base, { bossId: "golem", name: "Golem" });
    for (let t = 0; t < at; t += 20) bossFrame(base + t);
    const blow = { text: "CRIT! -43", color: "#fde047", life: 1200, until: base + at + 600 };
    far.floatText = blow;
    bossFrame(base + at);
    return { near, far, away, awayOpp, blow, mid: base + at + 210, end: base + at + 420 };
  };
  const on = run(true);
  assert.ok(shockHop(on.near, on.mid) > shockHop(on.far, on.mid), "the nearer duelist is tossed higher");
  assert.ok(shockHop(on.far, on.mid) > 0, "the farther duelist is tossed too");
  assert.equal(shockHop(on.away, on.mid), 0, "a duel across the stage is out of reach");
  assert.equal(shockHop(on.near, on.end), 0, "back on the floor after the hop");
  assert.equal(on.far.floatText, on.blow, "a blow's own text stays");
  const off = run(false);
  assert.equal(shockHop(off.near, off.mid), 0, "effects off: no toss");
  assert.equal(off.near.floatText?.text === "OOF!", false, "effects off: no text");
  resetAll();
});

test("boss damage numbers stay above a duelist's die at every overlay size, with and without a pet overhead", () => {
  const pet = "duck";
  const sizeBefore = stage.size;
  const ids = ["golem", "ancient-treant", "eight-head-serpent"];
  for (const id of ids) {
    for (const px of [24, 28, 48, 60, 96]) {
      for (const spot of ["", "above"]) {
        resetAll();
        stage.setSize(px);
        const base = clock + 500_000;
        clock = base;
        const a = spawnPlayer("a", 1375, {});
        spawnPlayer("b", 1565, {});
        if (spot) Object.assign(a, { pet, petSpots: [spot], petSpot: spot });
        stage.arena.duels = [{ id: "d1", a: "a", b: "b", status: "active", hp: { a: 100, b: 100 } }];
        bossMod.acceptBoss(OPEN({ bossId: id, openedAt: base - 20_000, closesAt: base + 60_000 }), base);
        for (let t = 0; t <= 1500; t += 50) fullFrame(base + t);
        bossMod.bossLabels.push({ text: "3 hits -62", color: "#ffffff", start: base + 1500, slot: 0 });
        const list = fullFrame(base + 1550);
        const number = list.find((o) => o.type === "fillText" && o.text === "3 hits -62");
        const health = list.find(
          (o) => o.type === "fillText" && /^\d+\/\d+$/.test(String(o.text)) && Math.abs(Number(o.x) - a.x) < 5,
        );
        const where = `${id} at ${px} px ${spot || "without a pet"}`;
        assert.ok(number && health, `${where}: the number and the health text draw`);
        const dieTop = Number(health.y) - 58; // the die is drawn 58 px over the health text's baseline
        assert.ok(Number(number.y) + 6 <= dieTop, `${where}: number at ${String(number.y)}, die from ${dieTop}`);
      }
    }
  }
  stage.setSize(sizeBefore);
  resetAll();
});

test("a duelist's OOF! keeps one side through the hop at every overlay size", () => {
  const sizeBefore = stage.size;
  const seen: string[] = [];
  for (const id of ["golem", "frost-dragon", "ancient-treant", "shuten-oni", "eight-head-serpent", "bronze-giant"]) {
    for (const px of [24, 42, 48, 60]) {
      for (const spot of [1185, 1280, 1375]) {
        resetAll();
        stage.setSize(px);
        const base = clock + 500_000;
        clock = base;
        spawnPlayer("a", spot, {});
        spawnPlayer("b", spot + 190, {});
        stage.arena.duels = [{ id: "d1", a: "a", b: "b", status: "active", hp: { a: 100, b: 100 } }];
        bossMod.acceptBoss(OPEN({ bossId: id, openedAt: base, closesAt: base + 90_000 }), base);
        let first: number[] | null = null;
        for (let t = 0; t <= 4600; t += 40) {
          const xs = fullFrame(base + t)
            .filter((o) => o.type === "fillText" && o.text === "OOF!")
            .map((o) => Number(o.x));
          if (xs.length !== 2) continue;
          first ??= xs;
          const where = `${id} at ${px} px, x ${spot}, ${t} ms`;
          const from = first;
          assert.ok(
            xs.every((x, i) => Math.abs(x - (from[i] ?? Number.NaN)) < 12),
            `${where}: ${String(from)} to ${String(xs)}`,
          );
        }
        if (first) seen.push(id);
      }
    }
  }
  assert.equal(new Set(seen).size, 6, "every boss's landing says OOF!");
  stage.setSize(sizeBefore);
  resetAll();
});
