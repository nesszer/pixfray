// Chat boss drop-in entrance (done checks): the four-beat timeline, caps, hits and endings during it, fx off,
// duel/replay/KO immunity, the demo and the docs. Run with:
// node --import ./tests/register.ts --test tests/boss-entrance-done.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { BOSSES } from "../server/boss.ts";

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

type ParamRec = { events: { method: string; value: number; time: number }[]; value: number };
type AudioNodeRec = Record<string, unknown> & {
  kind: string;
  at: number;
  type?: string;
  frequency?: ParamRec;
  gain?: ParamRec;
  startedAt?: number;
  stoppedAt?: number;
  bufferLen?: number;
};
const audioNodes: AudioNodeRec[] = [];
const makeParam = (initial: number): ParamRec => {
  const rec: ParamRec = { events: [], value: initial };
  return rec;
};
const paramProxy = (rec: ParamRec) => ({
  get value() {
    return rec.value;
  },
  set value(v: number) {
    rec.value = v;
  },
  setValueAtTime(v: number, time: number) {
    rec.value = v;
    rec.events.push({ method: "set", value: v, time });
  },
  linearRampToValueAtTime(v: number, time: number) {
    rec.events.push({ method: "linear", value: v, time });
  },
  exponentialRampToValueAtTime(v: number, time: number) {
    rec.events.push({ method: "exp", value: v, time });
  },
  setTargetAtTime(v: number, time: number) {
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
    const out = { ...paramProxy(gain), gain: paramProxy(gain), connect() {}, node };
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
const entranceMod = await load("overlay-boss-entrance");
const fx = await load("overlay-fx");
const spritesMod = await load("overlay-sprites");
const drawMod = await load("overlay-draw");
const demoMod = await load("overlay-demo");
const syncMod = await load("overlay-sync");
const nameMod = await load("overlay-boss-name");
const entrancesMod = await load("overlay-boss-entrances");
const particlesMod = await load("overlay-boss-particles");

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
const SPRITE_COUNTS: Record<string, [number, number, Record<string, number>]> = {
  golem: [126, 100, { idle: 1, walk: 1, attack: 12, ko: 1 }],
  "frost-dragon": [126, 90, { idle: 1, walk: 4, attack: 5, ko: 1 }],
  "ancient-treant": [88, 90, { idle: 1, walk: 1, attack: 10, ko: 1 }],
  "shuten-oni": [128, 85, { idle: 1, walk: 1, attack: 3, ko: 1 }],
  "eight-head-serpent": [126, 48, { idle: 1, walk: 1, attack: 3, ko: 1 }],
  "bronze-giant": [126, 75, { idle: 1, walk: 1, attack: 4, ko: 1, jump: 1 }],
  "mystery-boss": [126, 90, { idle: 1, walk: 1, attack: 3, ko: 1 }],
};
for (const [id, [w, h, counts]] of Object.entries(SPRITE_COUNTS)) {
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
  const frames = Array.from({ length: total }, (_, i) => ({ x: i * w, y: 0, w, h }));
  const animations: Record<string, { x: number; y: number; w: number; h: number }[]> = {};
  let cursor = 0;
  for (const [name, n] of Object.entries(counts)) {
    animations[name] = frames.slice(cursor, cursor + n);
    cursor += n;
  }
  spritesMod.sprites.set(id, {
    image,
    loaded: true,
    failed: false,
    fps: 8,
    frames,
    animations,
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
// The drop fallback is tested with an unknown boss id; the six catalog ids have their own entrances.
const OPEN = (over: Record<string, unknown> = {}) => ({
  openedAt: clock,
  closesAt: clock + 90_000,
  bossId: "mystery-boss",
  name: "Mystery Boss",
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
  const p = stage.spawn("k-" + userId, { userId, label: userId, x, ...extra });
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
const gritRects = (list: Op[]) =>
  ofType(list, "fillRect").filter(
    (o) =>
      (isColor(o.fillStyle, "#e2e8f0") || isColor(o.fillStyle, "#94a3b8") || isColor(o.fillStyle, "#64748b")) &&
      Math.abs(Number(o.w) - Number(o.h)) < 0.01 &&
      Number(o.w) === Math.max(2, Math.round(stage.size / 16)),
  );
const dustRects = (list: Op[]) =>
  fillRectsOf(list, "#e2e8f0").filter((o) => {
    const c = Math.max(2, Math.round(stage.size / 16));
    return [2 * c, 3 * c, 4 * c].includes(Number(o.w)) && Number(o.w) === Number(o.h);
  });
const chunkCount = (list: Op[]) => fillRectsOf(list, "#cbd5e1").length;
const shoutRects = (list: Op[]) => fillRectsOf(list, "#f8fafc");
const texts = (list: Op[]) => list.filter((o) => o.type === "fillText" || o.type === "strokeText");
const textOf = (list: Op[], text: string) => texts(list).filter((o) => o.text === text);
const audioBetween = (from: number, to: number) => audioNodes.filter((n) => n.at >= from && n.at <= to);
const noiseNodesAt = (t: number) => audioNodes.filter((n) => n.at === t && n.kind === "noise");
const filterNodesAt = (t: number) => audioNodes.filter((n) => n.at === t && n.kind === "filter");
const oscNodesAt = (t: number) => audioNodes.filter((n) => n.at === t && n.kind === "osc");
const hasRumbleAt = (t: number) =>
  noiseNodesAt(t).length > 0 &&
  filterNodesAt(t).some((f) => f.type === "lowpass") &&
  audioNodes.some((n) => n.at === t && n.kind === "gain");
const kOf = () => Math.max(0.8, Math.min(1.3, stage.size / 60));
const cOf = () => Math.max(2, Math.round(stage.size / 16));

// ---------- 1. rules and structure ----------
test("entrance structure, constants and unchanged scale/placement", async () => {
  assert.ok(
    existsSync(path.join(root, "src/served/overlay-boss-entrance.ts")),
    "src/served/overlay-boss-entrance.ts is missing: the entrance must live in its own file",
  );
  const main = read("src/served/overlay-boss.ts");
  const lines = main.endsWith("\n") ? main.slice(0, -1).split("\n").length : main.split("\n").length;
  assert.ok(lines <= 800, `src/served/overlay-boss.ts is ${lines} lines, over the 800 line limit`);
  assert.equal(rules.FRESH_MS, 1500, "FRESH_MS must be 1500");
  assert.equal(rules.ENTRANCE_MS, 4270, "ENTRANCE_MS must be 4270");
  assert.equal("WALK_MS" in rules, false, "WALK_MS must be removed from overlay-boss-rules.ts");
  const table: [string, number, number, number][] = [
    ["golem", 99, 126, 3],
    ["frost-dragon", 88, 126, 3],
    ["ancient-treant", 88, 88, 3],
    ["shuten-oni", 83, 128, 3],
    ["eight-head-serpent", 46, 126, 6],
    ["bronze-giant", 73, 126, 4],
  ];
  for (const [id, h0, cellW, want] of table) {
    assert.equal(rules.bossScale(h0, 60, 1080), want, id + " scale changed");
    assert.equal(rules.bossPlaceX(cellW, rules.bossScale(h0, 60, 1080), 1920), 1536, id + " placement changed");
  }
});

// ---------- 2. full four-beat timeline ----------
test("warning beats: shadow grows, grit hops, fighters hop, turn and hold with '!', hush is silent", () => {
  resetAll();
  const base = 1_000_000;
  const place = 1536;
  const far = spawnPlayer("far", 300);
  const near = spawnPlayer("near", 1400);
  const busy = spawnPlayer("busy", 800, {
    bubbleUntil: base + 4000,
    floatText: { text: "+$5", color: "#fde047", life: 2600, until: base + 5000 },
  });
  openBoss(base);
  const bodyW = 126 * 3;
  const c = cOf();
  // frame 0: rumble starts, no body yet
  let list = bossFrame(base);
  assert.ok(hasRumbleAt(base), "rumble sound must start at the entrance opening");
  assert.equal(bodyDraws(list, "mystery-boss").length, 0, "no boss body before 1700 ms");
  assert.equal(texts(list).length, 0, "no text at the opening");
  const checkShadow = (at: number, frac: number, alpha: number) => {
    const rows = shadowRects(bossFrame(base + at));
    assert.equal(rows.length, 3, `shadow at ${at} has 3 stepped rows`);
    const byY = [...rows].sort((a, b) => rectWorld(a).y - rectWorld(b).y).map((r) => rectWorld(r).w);
    const maxW = byY[1] ?? 0;
    const wantW = frac * bodyW;
    assert.ok(Math.abs(maxW - wantW) <= 2 * c + 1, `shadow width at ${at}: ${maxW} vs ${wantW}`);
    assert.ok(Math.abs((byY[0] ?? 0) - 0.7 * maxW) <= 2 * c + 1, `top side row is 70% at ${at}`);
    assert.ok(Math.abs((byY[2] ?? 0) - 0.7 * maxW) <= 2 * c + 1, `bottom side row is 70% at ${at}`);
    for (const r of rows) {
      const w = rectWorld(r);
      assert.ok(Math.abs(w.h - c) <= 0.01, "shadow row height is c");
      assert.ok(Number.isInteger(w.x) && Number.isInteger(w.y) && Number.isInteger(w.w) && Number.isInteger(w.h));
    }
    const alphas = rows.map((r) => Number(r.alpha));
    assert.ok(Math.abs(Math.max(...alphas) - alpha) <= 0.03, `shadow alpha at ${at}: ${alphas.join(",")}`);
  };
  const beats: [number, number, number, number, number][] = [
    [150, 6, -60, 310, 0.25],
    [600, 10, -80, 760, 0.45],
    [1000, 14, -100, 1160, 0.7],
    [1350, 18, -130, 1510, 1],
  ];
  let maxGrit = 0;
  for (const [beat, count, vy, shadowAt, shadowFrac] of beats) {
    list = bossFrame(base + beat);
    const grit = gritRects(list);
    assert.equal(grit.length, count, `beat at ${beat} spawns ${count} grit pixels`);
    maxGrit = Math.max(maxGrit, grit.length);
    for (const p of [far, near, busy]) assert.equal(p.vy, vy, `fighter hop at beat ${beat}`);
    assert.equal(texts(list).length, 0, `no text before 2950 at ${beat}`);
    if (beat === 600) {
      for (const p of [far, near, busy]) {
        assert.equal(p.direction, p.x < place ? 1 : -1, "beat 2 turns toward the boss");
        assert.ok(p.holdUntil >= base + 3150, "beat 2 holds until at least 3150");
        assert.equal(p.bubbleUntil, base + 600, "beat 2 ends the chat bubble");
      }
      assert.equal(far.floatText?.text, "!", "free fighter shows '!'");
      assert.equal(far.floatText?.color, "#fde047", "'!' is yellow");
      assert.equal(far.floatText?.life, 900, "'!' lasts 900 ms");
      assert.equal(busy.floatText?.text, "+$5", "existing floating text is not overwritten");
    }
    let beforeHush = 0;
    if (beat === 1350) {
      beforeHush = far.vy;
      for (const t of [1450, 1500]) {
        list = bossFrame(base + t);
        assert.equal(far.vy, beforeHush, "no new hop during the hush");
        assert.equal(texts(list).length, 0, `no text at ${t}`);
      }
    }
    const shadowAlpha = [0.25, 0.35, 0.45, 0.6][beats.findIndex(([b]) => b === beat)] ?? 0;
    checkShadow(shadowAt, shadowFrac, shadowAlpha);
    if (beat === 1350) {
      for (const t of [1600, 1690]) {
        list = bossFrame(base + t);
        assert.equal(far.vy, beforeHush, "no new hop during the hush");
        assert.equal(texts(list).length, 0, `no text at ${t}`);
        if (t === 1690) assert.equal(bodyDraws(list, "mystery-boss").length, 0, "no body before 1700");
      }
      assert.equal(audioBetween(base + 1450, base + 1700).length, 0, "hush starts no new sound");
    }
  }
  assert.ok(maxGrit <= 48, "grit cap is 48 live");
  list = bossFrame(base + 1700);
  assert.equal(bodyDraws(list, "mystery-boss").length > 0, true, "boss appears at 1700");
  assert.equal(shadowRects(list).length, 3, "shadow holds through the fall");
  assert.equal(filterSets.length, 0, "no stage ctx.filter");
  assert.equal(shadowBlurSets.length, 0, "no shadowBlur");
});

test("fall, slam freeze, jolt, dust, chunks, knockback, roar, name and sign", () => {
  resetAll();
  const base = 1_500_000;
  const place = 1536;
  const scale = 3;
  const bodyW = 126 * scale;
  const floorY = 1080 - 46;
  const c = cOf();
  const k = kOf();
  openBoss(base);
  // fall from above: 1700 feet at -8, 1850 midway, 2000 lands
  let list = bossFrame(base + 1700);
  let body = bodyDraws(list, "mystery-boss");
  assert.equal(body.length, 1, "one body draw at 1700");
  let w = rectWorld(body[0]);
  assert.ok(w.bottom <= 0, "boss starts fully above the screen, feet y=" + w.bottom);
  assert.ok(Math.abs(w.centerX - place) <= 2, "boss falls at x=place");
  list = bossFrame(base + 1850);
  body = bodyDraws(list, "mystery-boss");
  assert.ok(body.length >= 3, "fx on draws two afterimages during the fall");
  const alphas = body.map((b) => Number(b.alpha)).sort((a, b) => a - b);
  assert.ok(
    alphas.some((a) => Math.abs(a - 0.18) <= 0.05),
    "faint afterimage alpha 0.18: " + alphas.join(","),
  );
  assert.ok(
    alphas.some((a) => Math.abs(a - 0.35) <= 0.05),
    "afterimage alpha 0.35: " + alphas.join(","),
  );
  const main = body.find((b) => Number(b.alpha) > 0.9);
  assert.ok(main, "main body draw present");
  const expectedY = -8 + (floorY + 8) * 0.5 * 0.5;
  assert.ok(Math.abs(rectWorld(main).bottom - expectedY) <= 3, "quadratic fall position at 1850");
  assert.equal(fx.push, null, "no pushFocus zoom during the entrance");
  // slam at 2000: sound, sunk clipped body, hit tint first 60 ms
  list = bossFrame(base + 2000);
  assert.equal(texts(list).length, 0, "no name, bar or !hit at 2000");
  assert.equal(
    oscNodesAt(base + 2000).some((o) => o.type === "square"),
    true,
    "slam square oscillator at 2000",
  );
  assert.ok(noiseNodesAt(base + 2000).length > 0, "slam noise at 2000");
  body = bodyDraws(list, "mystery-boss");
  assert.ok(body.length >= 1, "body drawn at slam");
  w = rectWorld(body[0]);
  assert.ok(w.bottom > floorY + 5, "slam body is sunk into the floor");
  const clips = ofType(list, "clip");
  assert.ok(
    clips.some((cl) => {
      // as: clip ops record world rects with this shape
      const rects = cl.rects as { bottom: number; w: number }[];
      return rects.some((r) => r.bottom <= floorY + 1 && r.w >= bodyW);
    }),
    "sunk body is clipped at FLOOR_Y",
  );
  assert.equal(
    // as: the tinted offscreen canvas records its filter marker
    body.some((b) => String((b.image as Record<string, unknown>).__filter ?? "").includes("brightness(2.2)")),
    true,
    "hit tint on boss body during the first 60 ms",
  );
  // dust and chunks spawn frozen at 2000, then move after 2120
  const sunkY = rectWorld(bodyDraws(list, "mystery-boss")[0]).bottom;
  list = bossFrame(base + 2010);
  const dust0 = dustRects(list);
  assert.equal(dust0.length, 40, "40 dust squares at slam");
  assert.equal(chunkCount(list), 14, "14 floor chunks at slam");
  const dustBefore = dust0.map((d) => rectWorld(d)).map((r) => [r.x, r.y]);
  list = bossFrame(base + 2080);
  const frozen = bodyDraws(list, "mystery-boss")[0];
  assert.ok(frozen, "body still drawn in freeze");
  assert.ok(Math.abs(rectWorld(frozen).bottom - sunkY) <= 0.5, "body frozen for 120 ms");
  assert.equal(
    // as: the tinted offscreen canvas records its filter marker
    String((frozen.image as Record<string, unknown>).__filter ?? "").includes("brightness(2.2)"),
    false,
    "hit tint is over after 60 ms",
  );
  list = bossFrame(base + 2110);
  const dustStill = dustRects(list)
    .map((d) => rectWorld(d))
    .map((r) => [r.x, r.y]);
  assert.deepEqual(dustStill, dustBefore, "dust holds still through the freeze");
  list = bossFrame(base + 2250);
  const dustMoved = dustRects(list)
    .map((d) => rectWorld(d))
    .map((r) => [r.x, r.y]);
  assert.notDeepEqual(dustMoved, dustBefore, "dust moves after the freeze");
  assert.ok(dustMoved.some(([x = 0]) => x < place) && dustMoved.some(([x = 0]) => x > place), "dust thrown both ways");
  // shadow fades in settle and is gone by 2350; settle to floor and idle
  list = bossFrame(base + 2200);
  const midShadow = shadowRects(list);
  assert.ok(midShadow.length === 3 && Number(midShadow[0]?.alpha) > 0 && Number(midShadow[0]?.alpha) < 0.6);
  list = bossFrame(base + 2350);
  assert.equal(shadowRects(list).filter((r) => Number(r.alpha) > 0.01).length, 0, "shadow gone at 2350");
  body = bodyDraws(list, "mystery-boss");
  assert.ok(body.length >= 1, "body at 2350");
  assert.ok(Math.abs(rectWorld(body[0]).bottom - floorY) <= 1, "body back on the floor at 2350");
  assert.equal(texts(list).length, 0, "no name, bar or !hit at 2350");
  // knockback launch at 2120 exact vy and dodge
  const nearF = Math.max(0, 1 - Math.abs(1500 - place) / (900 * k));
  const edgeF = Math.max(0, 1 - Math.abs(1880 - place) / (900 * k));
  assert.ok(nearF >= 0.4 && edgeF >= 0.4, "near/edge are inside the strong knock-back zone");
  // re-open to check exact launch values cleanly
  resetAll();
  const n2 = spawnPlayer("near", 1500);
  const e2 = spawnPlayer("edge", 1880);
  const f2 = spawnPlayer("far", 300);
  openBoss(base);
  for (const t of [0, 150, 600, 1000, 1350, 1700, 2000, 2120]) bossFrame(base + t);
  assert.ok(Math.abs(n2.vy - -(150 + 330 * nearF)) <= 2, "near knock-back vy");
  assert.ok(Math.abs(e2.vy - -(150 + 330 * edgeF)) <= 2, "edge knock-back vy");
  assert.ok(Math.abs(f2.vy - -150) <= 2, "far fighter still gets the base hop");
  assert.equal(n2.anim?.kind, "dodge", "near fighter dodges");
  assert.equal(e2.anim?.kind, "dodge", "edge fighter dodges");
  assert.notEqual(f2.anim?.kind, "dodge", "far fighter does not dodge");
  for (const p of [n2, e2, f2]) assert.notEqual(p.anim?.kind, "hit", "never uses the pink-ring hit anim");
  assert.equal(n2.direction, 1, "near fighter faces the boss");
  assert.equal(e2.direction, -1, "edge fighter faces the boss");
  // roar 2350-3150: attack frames, lean back, lunge left, shout arcs
  const seenFrames = new Set<number>();
  list = bossFrame(base + 2400);
  const f2400 = bodyDraws(list, "mystery-boss")[0];
  // as: drawImage ops record their source frame with numeric fields
  if (f2400) seenFrames.add(Number((f2400.source as Record<string, number> | null)?.x ?? -1));
  list = bossFrame(base + 2500);
  assert.equal(
    oscNodesAt(base + 2500).some((o) => o.type === "sawtooth"),
    true,
    "roar sawtooth at 2500",
  );
  assert.ok(
    filterNodesAt(base + 2500).some((f) => f.type === "bandpass"),
    "roar bandpass noise at 2500",
  );
  const leaned = bodyDraws(list, "mystery-boss")[0];
  assert.ok(leaned, "body at 2500");
  assert.ok(rectWorld(leaned).centerX > place + 4 * scale - 2, "lean back right at 2500");
  list = bossFrame(base + 2580);
  const lunged = bodyDraws(list, "mystery-boss")[0];
  assert.ok(lunged, "body at 2580");
  assert.ok(rectWorld(lunged).centerX < place - 4 * scale, "lunge left past place at 2580");
  const shots2580 = shoutRects(list);
  assert.ok(shots2580.length > 0 && shots2580.length <= 21, "pixel shout squares capped at 21");
  list = bossFrame(base + 2700);
  const f2700 = bodyDraws(list, "mystery-boss")[0];
  // as: drawImage ops record their source frame with numeric fields
  if (f2700) seenFrames.add(Number((f2700.source as Record<string, number> | null)?.x ?? -1));
  list = bossFrame(base + 2800);
  const shots = shoutRects(list);
  assert.ok(shots.length > 7 && shots.length <= 21, "three shout arcs, capped at 21 squares: " + shots.length);
  for (const s of shots) {
    const r = rectWorld(s);
    assert.ok(Math.abs(r.w - 2 * c) <= 0.01 && Math.abs(r.h - 2 * c) <= 0.01, "shout square is 2c");
    assert.ok(Number.isInteger(r.x) && Number.isInteger(r.y), "shout positions are whole pixels");
    assert.ok(Math.abs(r.x % c) < 0.01 && Math.abs(r.y % c) < 0.01, "shout positions snap to multiples of c");
  }
  assert.equal(arcCalls, 0, "shout arcs are pixels, not ctx.arc");
  // big name 2950: 1.6x, reaches 1x by 3070, holds to 3450, red drop layer, outline
  list = bossFrame(base + 2950);
  assert.equal(
    oscNodesAt(base + 2950).some((o) => o.type === "square"),
    true,
    "name lands with hit sound",
  );
  const bigAtStart = textOf(list, "Mystery Boss");
  assert.ok(bigAtStart.length > 0, "big boss name at 2950");
  const startFonts = bigAtStart.map((o) => Number(o.effectiveFontPx));
  assert.ok(Math.max(...startFonts) > 96 * 1.3, "big name appears at 1.6x: " + startFonts.join(","));
  assert.equal(fillRectsOf(list, "#fb7185").length, 0, "no red bar fill at 2950");
  list = bossFrame(base + 3000);
  const f3000 = bodyDraws(list, "mystery-boss")[0];
  // as: drawImage ops record their source frame with numeric fields
  if (f3000) seenFrames.add(Number((f3000.source as Record<string, number> | null)?.x ?? -1));
  assert.ok(seenFrames.size >= 3, "3 attack frames play across the roar");
  assert.equal(
    texts(list).some((o) => String(o.text).includes("!hit") || String(o.text).includes("Type")),
    false,
    "no Type !hit at 3000",
  );
  list = bossFrame(base + 3070);
  const held = textOf(list, "Mystery Boss");
  assert.ok(held.length > 0, "big name holds after pop");
  const heldFonts = held.map((o) => Number(o.effectiveFontPx));
  assert.ok(Math.abs(Math.max(...heldFonts) - 96) <= 2, "big name reaches 96 px: " + heldFonts.join(","));
  assert.ok(
    held.some((o) => isColor(o.fillStyle, "#fb7185")),
    "red drop layer under the big name",
  );
  assert.ok(
    held.some((o) => isColor(o.fillStyle, "#ffffff")),
    "white top layer on the big name",
  );
  assert.ok(
    held.some(
      (o) => o.type === "strokeText" && normColor(o.strokeStyle).includes("0,0,0") && Number(o.lineWidth) >= 11,
    ),
    "dark outline on the big name",
  );
  list = bossFrame(base + 3100);
  assert.equal(fillRectsOf(list, "#fb7185").length, 0, "no red bar fill at 3100");
  list = bossFrame(base + 3150);
  body = bodyDraws(list, "mystery-boss");
  assert.ok(body.length >= 1, "body at 3150");
  assert.ok(Math.abs(rectWorld(body[0]).centerX - place) <= 2, "body returns to place at 3150");
  list = bossFrame(base + 3300);
  assert.equal(shoutRects(list).length, 0, "shout squares gone by 3300");
  list = bossFrame(base + 3400);
  assert.ok(
    textOf(list, "Mystery Boss").some((o) => isColor(o.fillStyle, "#fb7185")),
    "red layer still at 3400",
  );
  list = bossFrame(base + 3550);
  const sliding = textOf(list, "Mystery Boss");
  assert.ok(sliding.length > 0, "name slides into the sign");
  const slideFont = Math.max(...sliding.map((o) => Number(o.effectiveFontPx)));
  assert.ok(slideFont < 90 && slideFont > 22, "slide font shrinks between 96 and 22: " + slideFont);
  assert.equal(
    sliding.some((o) => isColor(o.fillStyle, "#fb7185")),
    false,
    "red drop layer dropped as slide starts",
  );
  list = bossFrame(base + 3600);
  assert.equal(fillRectsOf(list, "#fb7185").length, 0, "no red bar fill at 3600");
  assert.equal(
    texts(list).some((o) => String(o.text).includes("!hit") || String(o.text).includes("Type")),
    false,
    "no Type !hit at 3600",
  );
  // sign builds 3650-4050: backing appears at 3650, red fill grows, no trail until 4050, no !hit until 4050
  list = bossFrame(base + 3650);
  assert.ok(
    ofType(list, "fillRect").some((o) => normColor(o.fillStyle).startsWith("rgba(9,12,18,")),
    "dark bar backing appears at 3650",
  );
  const fillAtStart = fillRectsOf(list, "#fb7185").reduce((m, o) => Math.max(m, rectWorld(o).w), 0);
  assert.equal(fillAtStart, 0, "bar starts empty at 3650");
  list = bossFrame(base + 3660);
  const signName = textOf(list, "Mystery Boss");
  assert.ok(signName.length > 0, "sign name at 3660");
  assert.ok(Math.max(...signName.map((o) => Number(o.effectiveFontPx))) <= 24, "sign name is 22k px");
  assert.equal(textOf(list, "Mystery Boss").length <= 2, true, "only one name (outline + fill) on screen");
  list = bossFrame(base + 3800);
  const fillMid = fillRectsOf(list, "#fb7185").reduce((m, o) => Math.max(m, rectWorld(o).w), 0);
  assert.ok(fillMid > 0, "bar fills after 3650");
  assert.equal(fillRectsOf(list, "#ffffff").length, 0, "no white trail during the fill");
  assert.equal(
    texts(list).some((o) => String(o.text).includes("!hit")),
    false,
    "no !hit before 4050",
  );
  list = bossFrame(base + 3900);
  assert.equal(dustRects(list).length, 0, "dust gone by 3900");
  assert.equal(chunkCount(list), 0, "chunks gone by 3900");
  list = bossFrame(base + 4050);
  assert.equal(
    oscNodesAt(base + 4050).some((o) => o.type === "triangle"),
    true,
    "chime when !hit pops",
  );
  const hitText = texts(list).filter((o) => String(o.text).includes("!hit") || String(o.text).includes("Type"));
  assert.ok(hitText.length >= 2, "Type !hit pops at 4050");
  const hitFont = Math.max(
    ...hitText.filter((o) => String(o.text).includes("!hit")).map((o) => Number(o.effectiveFontPx)),
  );
  assert.ok(hitFont > 48 * 1.1, "Type !hit pops in large: " + hitFont);
  list = bossFrame(base + 4270);
  const settledHit = texts(list).filter((o) => String(o.text).includes("!hit"));
  assert.ok(settledHit.length > 0, "Type !hit stays");
  assert.ok(Math.max(...settledHit.map((o) => Number(o.effectiveFontPx))) <= 50, "Type !hit settles by 4270");
  // full stage draw jolt at slam: up first, then down, then 0; fx off removes it
  resetAll();
  openBoss(base);
  for (const t of [0, 300, 600, 1000, 1350, 1700, 1990]) fullFrame(base + t);
  let joltOps = fullFrame(base + 2000);
  const jolt = joltOps
    .filter((o) => o.type === "translate" && Number(o.x) === 0)
    .map((o) => Number(o.y))
    .filter((y) => y !== 0);
  assert.ok(jolt.includes(-12 * k), "slam jolt goes up first by -12k: " + jolt.join(","));
  joltOps = fullFrame(base + 2080);
  const joltDown = joltOps
    .filter((o) => o.type === "translate" && Number(o.x) === 0)
    .map((o) => Number(o.y))
    .filter((y) => y !== 0);
  assert.ok(joltDown.includes(4 * k), "slam jolt rebounds +4k: " + joltDown.join(","));
  joltOps = fullFrame(base + 2140);
  assert.equal(
    joltOps.some((o) => o.type === "translate" && Number(o.x) === 0 && Number(o.y) !== 0),
    false,
    "jolt is exactly 0 by 2140",
  );
  // filter/shadow checks over the whole run
  assert.equal(filterSets.length, 0, "no stage ctx.filter anywhere in the entrance");
  assert.equal(shadowBlurSets.length, 0, "no shadowBlur anywhere in the entrance");
});

test("knock-back moves fighters away, clamps to the stage, lands on the floor and resumes", () => {
  resetAll();
  const base = 1_700_000;
  const near = spawnPlayer("near", 1500);
  const edge = spawnPlayer("edge", 1880);
  const far = spawnPlayer("far", 300);
  openBoss(base);
  // start the full draw loop from the opening
  fullFrame(base);
  for (let t = base + 16; t < base + 2120; t += 16) fullFrame(t);
  const nearX0 = near.x,
    farX0 = far.x,
    edgeX0 = edge.x;
  fullFrame(base + 2120);
  // launch was applied at 2120; advance in 16 ms steps to landing, and note where each one lands: an early lander may
  // stroll off again before the last one is down
  let nearLand = 0,
    farLand = 0,
    edgeLand = 0;
  let nearLandX = 0,
    farLandX = 0,
    edgeLandX = 0;
  for (let t = base + 2136; t <= base + 4000; t += 16) {
    fullFrame(t);
    if (!nearLand && near.y === 0 && near.vy === 0) {
      nearLand = t;
      nearLandX = near.x;
    }
    if (!farLand && far.y === 0 && far.vy === 0) {
      farLand = t;
      farLandX = far.x;
    }
    if (!edgeLand && edge.y === 0 && edge.vy === 0) {
      edgeLand = t;
      edgeLandX = edge.x;
    }
    if (nearLand && farLand && edgeLand) break;
  }
  assert.ok(nearLand > 0 && farLand > 0 && edgeLand > 0, "all knocked-up fighters land");
  assert.ok(nearLandX < nearX0, "near fighter is pushed away from the boss (left)");
  assert.ok(edgeLandX >= edgeX0 - 1, "edge fighter is pushed right");
  assert.ok(edgeLandX <= 1920 - stage.size / 2 + 0.5, "edge fighter is clamped to the stage right bound: " + edgeLandX);
  assert.ok(farLandX <= farX0 + 1, "far fighter stays near its spot");
  for (const p of [near, edge, far]) {
    assert.equal(p.y, 0, "fighter lands on the floor");
    assert.ok(p.x >= stage.size / 2 - 0.5 && p.x <= 1920 - stage.size / 2 + 0.5, "fighter stays inside the stage");
  }
  assert.ok(near.holdUntil >= Math.max(base + 3150, nearLand + 200) - 32, "hold extends to 200 ms after landing");
  assert.ok(far.holdUntil >= Math.max(base + 3150, farLand + 200) - 32, "far hold also extends");
  // mid-air duel drops sideways push immediately
  resetAll();
  const base2 = base + 10_000;
  const free = spawnPlayer("free", 1000);
  const mid = spawnPlayer("mid", 1300);
  openBoss(base2);
  for (const t of [0, 600, 2000, 2120]) fullFrame(base2 + t);
  const midX = mid.x;
  const freeX = free.x;
  stage.arena.duels = [{ id: "d-mid", a: "mid", b: "opp", status: "pending" }];
  for (const t of [2140, 2160, 2180]) fullFrame(base2 + t);
  assert.ok(Math.abs(mid.x - midX) <= 0.01, "mid-air duel drops the sideways push at once");
  assert.ok(free.x < freeX, "control fighter keeps moving");
});

test("the landing shows on duelists and replays without moving them, and never touches the knocked out", () => {
  resetAll();
  const base = 1_900_000;
  const place = 1536;
  const duel = spawnPlayer("duel", 1200);
  const opp = spawnPlayer("opp", 1300);
  const replay = spawnPlayer("replay", 1000);
  const replayOpp = spawnPlayer("replayopp", 1100);
  const ko = spawnPlayer("ko", 1400);
  const free = spawnPlayer("free", 1400);
  stage.arena.duels = [{ id: "d1", a: "duel", b: "opp", status: "active" }];
  stage.replays.set("r1", { id: "r1", a: "replay", b: "replayopp" });
  ko.koUntil = base + 20_000;
  ko.koHoldUntil = base + 20_000;
  openBoss(base);
  const snap = (p: Record<string, unknown>) => ({
    x: p.x,
    direction: p.direction,
    vy: p.vy,
    holdUntil: p.holdUntil,
    bubbleUntil: p.bubbleUntil,
    anim: p.anim,
  });
  const before = [duel, opp, replay, replayOpp, ko].map(snap);
  for (const t of [150, 600, 1000, 1350, 1700, 2000, 2120, 2350, 2500]) bossFrame(base + t);
  const after = [duel, opp, replay, replayOpp, ko].map(snap);
  assert.deepEqual(after, before, "duelists, replaying and KO fighters are never moved");
  for (const p of [duel, opp, replay, replayOpp]) assert.equal(p.floatText?.text, "OOF!", "the landing shows on them");
  assert.equal(ko.floatText, undefined, "a knocked-out fighter is not marked");
  assert.ok(free.vy < 0, "a free fighter at the same spot was affected");
  assert.ok(free.holdUntil >= base + 3150, "free fighter was held");
  assert.ok(free.floatText?.text === "!", "free fighter got the '!'");
  assert.equal(free.direction, free.x < place ? 1 : -1, "free fighter turned to the boss");
});

// ---------- 3. late frames skip overdue one-shots ----------
test("a late frame skips overdue one-shots instead of piling them up", () => {
  resetAll();
  const base = 2_100_000;
  const p = spawnPlayer("late", 900);
  openBoss(base);
  bossFrame(base);
  resetAudio();
  // jump from 0 straight to 1400: beats 1-3 are >250 ms late and must be skipped; beat 4 fires once
  let list = bossFrame(base + 1400);
  assert.equal(gritRects(list).length, 18, "only beat 4's 18 grit spawns, none pile up");
  assert.equal(audioBetween(base + 1, base + 1400).filter((n) => n.kind === "noise").length, 0, "no piled rumble");
  // jump past the slam: it is skipped; the roar at 2500 is late by 100 ms and plays once
  resetAudio();
  bossFrame(base + 2600);
  assert.equal(oscNodesAt(base + 2600).filter((o) => o.type === "sawtooth").length, 1, "only one roar sawtooth plays");
  assert.equal(
    oscNodesAt(base + 2600).some((o) => o.type === "square"),
    false,
    "no overdue slam square oscillator",
  );
  assert.equal(
    oscNodesAt(base + 2600).some((o) => o.type === "sawtooth"),
    true,
    "the late roar sound still fires",
  );
  assert.equal(
    audioNodes.some((n) => n.kind === "osc" && n.at < base + 2600),
    false,
    "no overdue slam sound",
  );
  // repeated frames at the same clock never duplicate sounds
  const countBefore = audioNodes.length;
  bossFrame(base + 2600);
  bossFrame(base + 2600);
  assert.equal(audioNodes.length, countBefore, "a frame does not retrigger the same one-shot");
  assert.ok(!(p.holdUntil >= base + 3150), "skipped beat 2 does not hold fighters");
});

// ---------- 4. reload / suppressFresh / stale open ----------
test("reloads, second overlays, stale opens and suppressFresh show the finished boss standing still", () => {
  resetAll();
  const base = 2_300_000;
  const place = 1536;
  const p = spawnPlayer("idle", 800);
  // stale open (> 1500 ms)
  clock = base;
  bossMod.acceptBoss(OPEN({ openedAt: base - 1600, closesAt: base + 88_400 }), base);
  let list = bossFrame(base);
  assert.equal(bossMod.bossDebug().x, place, "stale open stands at place immediately");
  assert.equal(audioNodes.length, 0, "stale open plays no entrance sounds");
  assert.equal(shadowRects(list).length, 0, "stale open draws no shadow");
  assert.equal(gritRects(list).length, 0, "stale open draws no grit");
  assert.equal(dustRects(list).length, 0, "stale open draws no dust");
  assert.equal(p.holdUntil ?? 0, 0, "stale open does not hold fighters");
  assert.ok(bodyDraws(list, "mystery-boss").length > 0, "stale open draws the standing boss");
  assert.ok(
    texts(list).some((o) => String(o.text).includes("!hit")),
    "stale open shows the finished sign",
  );
  // fresh open with suppressFresh (second overlay / return from hidden)
  resetAll();
  const p2 = spawnPlayer("idle2", 800);
  clock = base;
  bossMod.acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000 }), base, true);
  list = bossFrame(base);
  assert.equal(bossMod.bossDebug().x, place, "suppressFresh stands at place immediately");
  assert.equal(audioNodes.length, 0, "suppressFresh plays no entrance sounds");
  assert.equal(shadowRects(list).length, 0, "suppressFresh draws no shadow");
  assert.equal(p2.holdUntil ?? 0, 0, "suppressFresh does not hold fighters");
  assert.ok(
    texts(list).some((o) => String(o.text).includes("!hit")),
    "suppressFresh shows the finished sign",
  );
  // fresh open just under 1500 ms still plays the entrance
  resetAll();
  clock = base;
  bossMod.acceptBoss(OPEN({ openedAt: base - 100, closesAt: base + 89_900 }), base);
  list = bossFrame(base);
  assert.ok(shadowRects(list).length > 0 || audioNodes.length > 0, "a fresh open under 1500 ms plays the entrance");
  // overlay-sync passes suppressFresh on the first boss word after page load
  const syncSource = read("src/served/overlay-sync.ts");
  assert.match(
    syncSource,
    /onBoss[\s\S]{0,400}acceptBoss\([^)]*,[^)]*,[^)]*\)/,
    "overlay-sync onBoss must pass a suppressFresh argument",
  );
  assert.doesNotMatch(
    syncSource,
    /onBoss:\s*\(\w+\)\s*=>\s*acceptBoss\(\w+,\s*Date\.now\(\),\s*suppressFreshBoss\)/,
    "overlay-sync onBoss must suppress the first boss word after page load, not only suppressFreshBoss",
  );
  void syncMod;
});

// ---------- 5. early !hit burst and health bar ----------
test("early !hit burst: 12 drawn, undrawn batched at 2900, swings delayed, bar ends at server hp", () => {
  resetAll();
  const base = 2_500_000;
  const hpStart = 1000;
  const players: ReturnType<typeof spawnPlayer>[] = [];
  for (let i = 0; i < 15; i++) players.push(spawnPlayer("u" + i, 200 + i * 80));
  openBoss(base, { hp: hpStart, maxHp: hpStart });
  resetAudio();
  let hp = hpStart;
  for (let i = 0; i < 15; i++) {
    hp -= 10;
    bossMod.acceptBoss(
      OPEN({
        openedAt: base,
        closesAt: base + 90_000,
        hp,
        maxHp: hpStart,
        hit: { n: i + 1, userId: "u" + i, name: "u" + i, damage: 10 },
      }),
      base + 500,
    );
  }
  assert.equal(bossMod.bossDebug().throws, 12, "bossDebug().throws counts only the 12 drawn tomatoes");
  assert.equal(bossMod.bossDebug().shownHp, hpStart, "shownHp includes all 15 hits while they wait");
  const p0 = players[0];
  assert.ok(p0, "thrower 0 exists");
  assert.notEqual(p0.anim?.kind, "attack", "thrower swing does not start on message arrival");
  bossFrame(base + 1000);
  assert.notEqual(p0.anim?.kind, "attack", "thrower still waits at 1000");
  bossFrame(base + 2170);
  assert.equal(p0.anim?.kind, "attack", "thrower swings 180 ms before its launch");
  assert.ok(Math.abs(Number(p0.anim?.start) - (base + 2170)) <= 2, "swing starts at launchAt - 180");
  // at 2900: first drawn tomato + 3 undrawn hits land together
  bossFrame(base + 2900);
  assert.equal(bossMod.bossDebug().shownHp, hpStart - 40, "first tomato and 3 undrawn hits land at 2900");
  assert.equal(bossMod.bossDebug().throws, 11, "11 drawn tomatoes still in flight at 2900");
  // advance through all landings and track shownHp never jumping up
  let lastShown = bossMod.bossDebug().shownHp;
  for (let t = base + 2910; t <= base + 3750; t += 20) {
    bossFrame(t);
    const shown = bossMod.bossDebug().shownHp;
    assert.ok(shown <= lastShown + 0.001, `shownHp jumped up at ${t - base}: ${lastShown} -> ${shown}`);
    assert.ok(shown <= hpStart, "shownHp never exceeds maxHp");
    lastShown = shown;
  }
  assert.equal(bossMod.bossDebug().shownHp, hp, "all 15 hits landed: shownHp equals server hp");
  // as: bossDebug().labelTexts is a string array
  const labels = bossMod.bossDebug().labelTexts as string[];
  const totalDamage = labels.reduce((sum, t) => {
    const m = /-(\d+)$/.exec(t);
    return sum + (m ? Number(m[1]) : 0);
  }, 0);
  assert.equal(totalDamage, 150, "all 15 hits' damage lands in batched labels: " + labels.join(", "));
  assert.ok(
    labels.some((t) => /\d+ hits -\d+/.test(t)),
    "batched label: " + labels.join(", "),
  );
  // a hit landing during the 3650-4050 bar fill, on a fresh boss
  resetAll();
  const base2 = base + 10_000;
  spawnPlayer("u0", 900);
  openBoss(base2, { hp: hpStart, maxHp: hpStart });
  let fillMax = 0;
  let lastShown2 = bossMod.bossDebug().shownHp;
  let hitAccepted = false;
  for (let t = base2; t <= base2 + 4270; t += 20) {
    if (!hitAccepted && t >= base2 + 3300) {
      hitAccepted = true;
      bossMod.acceptBoss(
        OPEN({
          openedAt: base2,
          closesAt: base2 + 90_000,
          hp: hpStart - 100,
          maxHp: hpStart,
          hit: { n: 1, userId: "u0", name: "u0", damage: 100 },
        }),
        t,
      );
    }
    const frame = bossFrame(t);
    const shown = bossMod.bossDebug().shownHp;
    assert.ok(shown <= lastShown2 + 0.001, `shownHp jumped up at ${t - base2}: ${lastShown2} -> ${shown}`);
    assert.ok(shown <= hpStart, "shownHp never exceeds maxHp");
    lastShown2 = shown;
    if (t >= base2 + 3650 && t <= base2 + 4050) {
      const redW = fillRectsOf(frame, "#fb7185").reduce((m, o) => Math.max(m, rectWorld(o).w), 0);
      fillMax = Math.max(fillMax, redW);
      if (t < base2 + 4050) assert.equal(fillRectsOf(frame, "#ffffff").length, 0, "no white trail before 4050");
    }
  }
  assert.equal(bossMod.bossDebug().shownHp, hpStart - 100, "final shownHp equals server hp after the fill");
  assert.ok(fillMax > 0, "bar filled during 3650-4050");
  // final bar red fill matches server hp ratio (4 px steps, bar width 320 at size 60)
  const finalList = bossFrame(base2 + 4270);
  const finalRed = fillRectsOf(finalList, "#fb7185").reduce((m, o) => Math.max(m, rectWorld(o).w), 0);
  const expectedFill = Math.min(320, Math.round((320 * ((hpStart - 100) / hpStart)) / 4) * 4);
  assert.ok(Math.abs(finalRed - expectedFill) <= 4, `final bar fill ${finalRed} vs server hp fill ${expectedFill}`);
  assert.equal(bossMod.bossDebug().shownHp <= hpStart - 100, true, "bar is never above server health");
});

// ---------- 6. early win ----------
test("a boss beaten during the entrance shows no name or sign, then wins once after 3150", () => {
  resetAll();
  const base = 2_700_000;
  const thrower = spawnPlayer("u1", 900);
  openBoss(base, { hp: 20, maxHp: 20 });
  bossMod.acceptBoss(
    OPEN({
      openedAt: base,
      closesAt: base + 90_000,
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
  for (const t of [0, 150, 600, 1000, 1350, 1700, 2000, 2120, 2350, 2900, 2950, 3100, 3140]) {
    const list = bossFrame(base + t);
    if (t >= 2950) {
      assert.equal(textOf(list, "Mystery Boss").length, 0, `no big name for a beaten boss at ${t}`);
      assert.equal(fillRectsOf(list, "#fb7185").length, 0, `no sign for a beaten boss at ${t}`);
    }
    if (t < 3150) assert.equal(bossMod.bossDebug().phase, "active", `still active at ${t}`);
  }
  bossFrame(base + 3150);
  assert.equal(bossMod.bossDebug().phase, "win", "win starts at 3150 (after fall/slam/roar)");
  bossFrame(base + 3200);
  assert.equal(bossMod.bossDebug().phase, "win", "win plays once");
  bossFrame(base + 3150 + 5500 - 10);
  assert.equal(bossMod.bossShowing(), true, "still in the win clip just before its end");
  bossFrame(base + 3150 + 5500 + 10);
  assert.equal(bossMod.bossShowing(), false, "boss and entrance clear after WIN_TOTAL_MS");
  assert.equal(bossMod.bossDebug().phase, "", "no stuck state after the win");
});

// ---------- 7. early non-win close, hide and clearBoss ----------
test("early silent close clears everything before 2120, walks off from 2120, and clearBoss hides it", () => {
  resetAll();
  const base = 2_900_000;
  const p = spawnPlayer("free", 900, { bubbleUntil: base + 4000 });
  const duelist = spawnPlayer("duel", 1200);
  stage.arena.duels = [{ id: "d1", a: "duel", b: "opp", status: "active" }];
  duelist.holdUntil = base + 9000;
  openBoss(base);
  bossFrame(base + 600);
  assert.ok(p.holdUntil >= base + 3150, "beat 2 held the free fighter");
  bossMod.acceptBoss(OPEN({ openedAt: 0, closesAt: 0, bossId: "", name: "", hp: 0, maxHp: 0 }), base + 800);
  assert.equal(bossMod.bossShowing(), false, "silent close before 2120 clears the boss at once");
  const list = bossFrame(base + 820);
  assert.equal(shadowRects(list).length, 0, "no shadow left");
  assert.equal(dustRects(list).length, 0, "no entrance particles left");
  assert.equal(bodyDraws(list, "mystery-boss").length, 0, "no boss body left");
  assert.ok(!(p.holdUntil > base + 820), "entrance-held fighter is released");
  assert.equal(duelist.holdUntil, base + 9000, "a non-entrance duel hold stays");
  // silent close at >= 2120 plays the present walk-off from place
  resetAll();
  const base2 = 3_100_000;
  openBoss(base2);
  for (const t of [0, 600, 2000, 2200]) bossFrame(base2 + t);
  bossMod.acceptBoss(OPEN({ openedAt: 0, closesAt: 0, bossId: "", name: "", hp: 0, maxHp: 0 }), base2 + 2200);
  assert.equal(bossMod.bossDebug().phase, "silent", "silent phase starts");
  assert.equal(bossMod.bossShowing(), true, "walks off for SILENT_MS");
  const beforeX = bossMod.bossDebug().x;
  bossFrame(base2 + 3200);
  assert.ok(bossMod.bossDebug().x > beforeX, "walk-off moves right from place");
  bossFrame(base2 + 2200 + 2100);
  assert.equal(bossMod.bossShowing(), false, "gone after the silent walk-off");
  // clearBoss clears everything and leaves bossShowing false
  resetAll();
  openBoss(base2);
  bossFrame(base2 + 600);
  bossMod.clearBoss();
  assert.equal(bossMod.bossShowing(), false, "clearBoss leaves bossShowing false");
  const after = bossFrame(base2 + 620);
  assert.equal(after.length, 0, "nothing draws after clearBoss");
  // hiding clears the boss and entrance
  resetAll();
  openBoss(base2);
  bossFrame(base2 + 600);
  stage.switches.overlayShown = false;
  bossMod.acceptBoss(OPEN({ openedAt: base2, closesAt: base2 + 90_000 }), base2 + 610);
  assert.equal(bossMod.bossShowing(), false, "hiding the overlay clears the boss");
  stage.switches.overlayShown = true;
});

// ---------- 8. fx off ----------
test("fx=off removes jolt, grit, dust, chunks, afterimages, shout arcs, hops and knock-back but keeps the show", () => {
  resetAll();
  stage.switches.overlayFx = false;
  const base = 3_300_000;
  const p = spawnPlayer("free", 1500);
  openBoss(base);
  let list = bossFrame(base);
  assert.equal(hasRumbleAt(base), true, "rumble still plays with fx off");
  list = bossFrame(base + 151);
  assert.equal(gritRects(list).length, 0, "no grit with fx off at beat 1");
  assert.equal(p.vy, 0, "no hop with fx off at beat 1");
  list = bossFrame(base + 310);
  assert.equal(shadowRects(list).length, 3, "shadow still steps up with fx off");
  list = bossFrame(base + 600);
  assert.equal(gritRects(list).length, 0, "no grit with fx off at beat 2");
  assert.equal(p.vy, 0, "no hop with fx off at beat 2");
  assert.equal(p.direction, 1, "beat 2 still turns with fx off");
  assert.ok(p.holdUntil >= base + 3150, "beat 2 still holds with fx off");
  assert.equal(p.floatText?.text, "!", "beat 2 still shows '!' with fx off");
  list = bossFrame(base + 1001);
  assert.equal(gritRects(list).length, 0, "no grit with fx off at beat 3");
  assert.equal(p.vy, 0, "no hop with fx off at beat 3");
  list = bossFrame(base + 1351);
  assert.equal(gritRects(list).length, 0, "no grit with fx off at beat 4");
  assert.equal(p.vy, 0, "no hop with fx off at beat 4");
  // fall: no afterimages
  list = bossFrame(base + 1850);
  assert.equal(bodyDraws(list, "mystery-boss").length, 1, "no afterimages with fx off");
  // slam: no tint? no jolt, no dust/chunks, no knock-back
  list = bossFrame(base + 2000);
  assert.equal(dustRects(list).length, 0, "no dust with fx off");
  assert.equal(chunkCount(list), 0, "no chunks with fx off");
  list = bossFrame(base + 2120);
  assert.equal(p.vy, 0, "no knock-back with fx off");
  assert.notEqual(p.anim?.kind, "dodge", "no dodge with fx off");
  // roar still plays, no shout squares
  list = bossFrame(base + 2500);
  assert.ok(
    oscNodesAt(base + 2500).some((o) => o.type === "sawtooth"),
    "roar sound still plays",
  );
  assert.equal(shoutRects(list).length, 0, "no shout arcs with fx off");
  assert.ok(bodyDraws(list, "mystery-boss").length > 0, "roar body still draws");
  // name and sign still run
  list = bossFrame(base + 3000);
  assert.ok(textOf(list, "Mystery Boss").length > 0, "big name still draws with fx off");
  list = bossFrame(base + 4050);
  assert.ok(
    texts(list).some((o) => String(o.text).includes("!hit")),
    "sign still builds with fx off",
  );
  // jolt off in full draw
  resetAll();
  stage.switches.overlayFx = false;
  openBoss(base);
  for (const t of [0, 300, 600, 1000, 1350, 1700, 1990]) fullFrame(base + t);
  const joltOps = fullFrame(base + 2000);
  assert.equal(
    joltOps.some((o) => o.type === "translate" && Number(o.x) === 0 && Number(o.y) !== 0),
    false,
    "no slam jolt with fx off",
  );
});

test("turning fx off mid-entrance drops frozen tints, holds and knock-back at once", () => {
  resetAll();
  const base = 3_400_000;
  const left = spawnPlayer("left", 600, { avatar: "mystery-boss", renderAvatar: "mystery-boss" });
  openBoss(base, { bossId: "frost-dragon", name: "Frost Dragon", hp: 560, maxHp: 560 });
  for (let t = 0; t <= 3500; t += 20) fullFrame(base + t);
  const sepiaDraws = (list: Op[]) =>
    ofType(list, "drawImage").filter((o) => {
      // as: the fake offscreen canvas records its filter marker on __filter
      const img = o.image as Record<string, unknown> | null;
      return String(img?.__filter ?? "").includes("sepia");
    });
  const frozenList = fullFrame(base + 3500);
  assert.ok(sepiaDraws(frozenList).length > 0, "frost dragon tints the fighter while fx is on");
  assert.equal(entranceMod.isFighterFrozen(left, base + 3500), true, "fighter is frozen while fx is on");
  stage.switches.overlayFx = false;
  const offList = fullFrame(base + 3520);
  assert.equal(sepiaDraws(offList).length, 0, "no frozen tint after fx turns off");
  assert.equal(entranceMod.isFighterFrozen(left, base + 3520), false, "frozen hold drops after fx turns off");
  assert.equal(entranceMod.frozenFighterState(left), undefined, "frozen state clears after fx turns off");

  resetAll();
  const base2 = 3_500_000;
  const pushed = spawnPlayer("pushed", 1200);
  openBoss(base2, { bossId: "golem", name: "Golem", hp: 560, maxHp: 560 });
  for (let t = 0; t <= 2760; t += 16) fullFrame(base2 + t);
  const movingX = pushed.x;
  stage.switches.overlayFx = false;
  fullFrame(base2 + 2776);
  fullFrame(base2 + 2792);
  assert.equal(pushed.x, movingX, "knock-back stops as soon as fx turns off");
});

// ---------- 9. all six bosses ----------
test("each of the six bosses plays its own entrance frames with crisp pixels, caps and no filter", () => {
  type SixCase = {
    id: string;
    name: string;
    nameAt: number;
    endAt: number;
    checks: [number, string, number][];
  };
  const cases: SixCase[] = [
    {
      id: "golem",
      name: "Golem",
      nameAt: 3700,
      endAt: 5020,
      checks: [
        [2600, "attack", 11],
        [3440, "attack", 0],
        [3700, "idle", 0],
      ],
    },
    {
      id: "frost-dragon",
      name: "Frost Dragon",
      nameAt: 4050,
      endAt: 5370,
      checks: [
        [2500, "attack", 4],
        [3000, "attack", 0],
        [3150, "attack", 1],
        [3400, "attack", 2],
        [3900, "attack", 3],
        [4000, "attack", 4],
        [4050, "idle", 0],
      ],
    },
    {
      id: "ancient-treant",
      name: "Ancient Treant",
      nameAt: 4650,
      endAt: 5970,
      checks: [
        [3650, "attack", 1],
        [3750, "attack", 2],
        [4000, "attack", 3],
        [4200, "attack", 4],
        [4240, "attack", 5],
        [4700, "idle", 0],
      ],
    },
    {
      id: "shuten-oni",
      name: "Shuten Oni",
      nameAt: 3600,
      endAt: 4920,
      checks: [
        [2540, "attack", 1],
        [2800, "attack", 2],
        [3060, "attack", 0],
        [3200, "attack", 1],
        [3400, "attack", 2],
        [3900, "idle", 0],
      ],
    },
    {
      id: "eight-head-serpent",
      name: "Eight Head Serpent",
      nameAt: 4050,
      endAt: 5370,
      checks: [
        [2700, "idle", 0],
        [3080, "attack", 0],
        [3160, "attack", 1],
        [3260, "attack", 2],
        [4100, "idle", 0],
      ],
    },
    {
      id: "bronze-giant",
      name: "Bronze Giant",
      nameAt: 4050,
      endAt: 5370,
      checks: [
        [2650, "jump", 0],
        [2800, "attack", 0],
        [3050, "attack", 3],
        [3220, "attack", 3],
        [3500, "attack", 0],
        [3650, "attack", 1],
        [3850, "attack", 2],
        [4300, "idle", 0],
      ],
    },
  ];
  for (const c of cases) {
    const spec = BOSS_SPECS.find(([id]) => id === c.id);
    assert.ok(spec, `${c.id}: spec exists`);
    const [, w, h] = spec;
    resetAll();
    const base = 3_500_000;
    const scale = rules.bossScale(h, 60, 1080);
    openBoss(base, { bossId: c.id, name: c.name });
    let maxDust = 0,
      maxChunks = 0,
      maxShout = 0;
    const times = new Set<number>([
      0, 150, 310, 500, 600, 760, 900, 1000, 1160, 1350, 1510, 1700, 1850, 1900, 2000, 2050, 2080, 2200, 2300, 2350,
      2400, 2500, 2580, 2600, 2650, 2700, 2800, 2900, 2950, 3000, 3050, 3070, 3100, 3150, 3200, 3230, 3300, 3400, 3440,
      3500, 3600, 3650, 3700, 3750, 3800, 3850, 3900, 4000, 4050, 4100, 4200, 4230, 4250, 4300, 4360, 4500, 4650, 4700,
      4900, 5100,
    ]);
    times.add(c.nameAt + 150);
    times.add(c.endAt);
    for (const [t] of c.checks) times.add(t);
    const sorted = [...times].sort((a, b) => a - b);
    let list: Op[] = [];
    for (const t of sorted) {
      list = bossFrame(base + t);
      assert.equal(arcCalls, 0, `${c.id}: no ctx.arc at ${t}`);
      assert.equal(filterSets.length, 0, `${c.id}: no stage ctx.filter at ${t}`);
      assert.equal(shadowBlurSets.length, 0, `${c.id}: no shadowBlur at ${t}`);
      for (const d of bodyDraws(list, c.id)) {
        assert.equal(d.smoothing, false, `${c.id}: image smoothing is off for the boss`);
      }
      maxDust = Math.max(maxDust, dustRects(list).length);
      if (t < 3300) maxChunks = Math.max(maxChunks, chunkCount(list));
      maxShout = Math.max(maxShout, shoutRects(list).length);
      for (const [at, anim, idx] of c.checks) {
        if (t !== at) continue;
        const body = bodyDraws(list, c.id)[0];
        assert.ok(body, `${c.id}: body drawn at ${at}`);
        const frames = SPRITE_COUNTS[c.id]?.[2];
        assert.ok(frames, `${c.id}: frame counts exist`);
        let cursor = 0;
        for (const [name, n] of Object.entries(frames)) {
          if (name === anim) break;
          cursor += n;
        }
        const wantX = (cursor + idx) * w;
        // as: the fake image object carries its recorded source frame on __sx
        const img = body.image as Record<string, unknown> | null;
        // as: drawImage ops record their source frame with numeric fields
        const src = body.source as Record<string, number> | null;
        const gotX = typeof img?.__sx === "number" && img.__sx >= 0 ? img.__sx : Number(src?.x ?? -1);
        assert.equal(gotX, wantX, `${c.id}: ${anim} frame ${idx} at ${at}`);
      }
      if (t === c.nameAt + 150) {
        const nt = textOf(list, c.name);
        assert.ok(nt.length > 0, `${c.id}: big name drawn at nameAt+150`);
        assert.ok(
          Math.max(...nt.map((o) => Number(o.effectiveFontPx))) <= 96 * 1.5,
          `${c.id}: big name fits the stage`,
        );
        assert.ok(
          nt.every((o) => Number.isInteger(Number(o.fontPx))),
          `${c.id}: whole-pixel font sizes`,
        );
      }
      if (t === c.endAt) {
        assert.ok(
          texts(list).some((o) => String(o.text).includes("!hit")),
          `${c.id}: Type !hit at ${c.endAt}`,
        );
      }
    }
    assert.ok(maxDust <= 40, `${c.id}: dust cap ${maxDust}`);
    assert.ok(maxChunks <= 14, `${c.id}: chunk cap ${maxChunks}`);
    assert.ok(maxShout <= 21, `${c.id}: shout cap ${maxShout}`);
    assert.ok(scale >= 1, `${c.id}: scale`);
  }
});

test("frost dragon dives in from 300k right of place and lands on place", () => {
  resetAll();
  const base = 2_500_000;
  const place = 1536;
  const k = kOf();
  openBoss(base, { bossId: "frost-dragon", name: "Frost Dragon" });
  const mainAt = (t: number) => {
    const list = bossFrame(base + t);
    const body = bodyDraws(list, "frost-dragon").find((b) => Number(b.alpha) > 0.9);
    assert.ok(body, `dragon main body drawn at ${t}`);
    return rectWorld(body).centerX;
  };
  const x2400 = mainAt(2400);
  const x2500 = mainAt(2500);
  const x2600 = mainAt(2600);
  const x2640 = mainAt(2640);
  const x2650 = mainAt(2650);
  assert.ok(x2400 >= place + 250 * k, `dive starts right of place at 2400: ${x2400}`);
  assert.ok(x2400 <= place + 350 * k, `dive starts 300k right at 2400: ${x2400}`);
  assert.ok(x2500 < x2400 && x2600 < x2500 && x2640 < x2600, "dive moves left toward place");
  assert.ok(x2640 - place < 30 * k, `dive nearly at place by 2640: ${x2640}`);
  assert.ok(Math.abs(x2650 - place) <= 2, `dive lands on place at 2650: ${x2650}`);
});

test("late one-shots that would run inside a hush are skipped", () => {
  resetAll();
  const base = 2_700_000;
  const p = spawnPlayer("free", 800);
  openBoss(base, { bossId: "golem", name: "Golem" });
  bossFrame(base + 1990);
  bossFrame(base + 2100);
  assert.equal(audioBetween(base + 2060, base + 2600).length, 0, "golem hush starts no sound");
  assert.equal(p.vy, 0, "late boulder4 does not hop fighters in the hush");

  resetAll();
  const base2 = 2_800_000;
  const p2 = spawnPlayer("free", 800);
  openBoss(base2);
  bossFrame(base2 + 1340);
  const list = bossFrame(base2 + 1500);
  assert.equal(audioBetween(base2 + 1450, base2 + 1700).length, 0, "drop hush starts no sound");
  assert.equal(p2.vy, 0, "late beat3 does not hop fighters in the hush");
  assert.equal(gritRects(list).length, 0, "late beat3 spawns no grit in the hush");
});

// ---------- 10. demo and docs ----------
test("demo boss=<id> opens at 2 s, hits from 8.4 s every 663 ms, falls near 27 s and ends by 33 s", async () => {
  const specs: [string, string][] = [
    ...BOSSES.map(([id, name]): [string, string] => [id, name]),
    ["not-a-boss", "Frost Dragon"],
  ];
  for (const [param, expectedName] of specs) {
    resetAll();
    const base = 4_000_000;
    clock = base;
    g.location = {
      search: "?demo=1&arena=1&channel=nesszerra&boss=" + encodeURIComponent(param),
      href: "http://localhost/overlay?demo=1&arena=1&channel=nesszerra&boss=" + encodeURIComponent(param),
      origin: "http://localhost",
      host: "localhost",
      reload() {},
    };
    demoMod.setupDemoArena();
    const timeouts = timers.filter((t) => t.every === null);
    assert.equal(timeouts.length, 29, `${param}: one open timer and 28 hit timers`);
    const openTimer = timeouts.find((t) => t.at === base + 2000);
    assert.ok(openTimer, `${param}: boss opens at 2000 ms`);
    const hitTimers = timeouts.filter((t) => t.at >= base + 8000).sort((a, b) => a.at - b.at);
    assert.equal(hitTimers.length, 28, `${param}: 28 hits`);
    for (let i = 0; i < hitTimers.length; i++) {
      assert.equal(hitTimers[i]?.at, base + 8400 + i * 663, `${param}: hit ${i + 1} at 8400 + 663*i ms`);
    }
    // open the boss, then draw at its own nameAt + 150 to read its big name
    clearTimer(openTimer.id);
    clock = openTimer.at;
    openTimer.fn(...openTimer.args);
    const bossId = param === "not-a-boss" ? "frost-dragon" : param;
    assert.equal(bossMod.bossDebug().bossId, bossId, `${param}: boss id`);
    const NAME_AT: Record<string, number> = {
      golem: 3700,
      "frost-dragon": 4050,
      "ancient-treant": 4650,
      "shuten-oni": 3600,
      "eight-head-serpent": 4050,
      "bronze-giant": 4050,
    };
    const nameAt = NAME_AT[bossId] ?? 4050;
    const bigAt = base + 2000 + nameAt + 150;
    const list = bossFrame(bigAt);
    assert.ok(
      textOf(list, expectedName).length > 0,
      `${param}: big name is ${expectedName}, got ${texts(list)
        .map((o) => o.text)
        .join("|")}`,
    );
    // play all hits with frames in between; find when the win phase starts and when it ends
    let lastT = bigAt;
    const stepFrames = (to: number) => {
      for (let t = lastT + 50; t <= to; t += 50) bossFrame(t);
      lastT = to;
    };
    for (const h of hitTimers) {
      stepFrames(h.at - 1);
      clock = h.at;
      h.fn(...h.args);
      lastT = h.at;
    }
    let winStart = 0,
      endAt = 0;
    for (let t = lastT + 20; t <= base + 33_000; t += 20) {
      bossFrame(t);
      if (!winStart && bossMod.bossDebug().phase === "win") winStart = t;
      if (winStart && !bossMod.bossShowing()) {
        endAt = t;
        break;
      }
    }
    assert.ok(
      winStart > base + 26_000 && winStart < base + 28_500,
      `${param}: boss falls near 27 s, got ${winStart - base}`,
    );
    assert.ok(endAt > 0 && endAt <= base + 33_000, `${param}: clip ends by 33 s, got ${endAt - base}`);
    // interval timer cleaned
    timers = [];
    g.location = {
      search: "?arena=1&channel=nesszerra",
      href: "http://localhost/overlay?arena=1&channel=nesszerra",
      origin: "http://localhost",
      host: "localhost",
      reload() {},
    };
  }
  // without boss= the demo schedules no boss
  resetAll();
  clock = 4_100_000;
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
  for (const [id] of BOSS_SPECS) assert.ok(bossRow.includes(id), `PAGES.md boss row must name ${id}`);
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

// ---------- 11. big name touches and clipping ----------
const bigNameInput = (bossId: string, name: string, age: number) => ({
  name,
  bossId,
  accent: "#fb7185",
  accentOffset: 5,
  m: {
    h0: 60,
    rawW: 126,
    cellW: 126,
    cellH: 90,
    centerX: 1536,
    bottomY: 900,
    scale: 3,
    bodyW: 378,
    bodyH: 270,
    top: 630,
  },
  place: 1536,
  elapsed: 10_000 + age,
  nameAt: 10_000,
  nameHoldEnd: 10_500,
  signAt: 10_700,
});
const drawBigNameAt = (bossId: string, name: string, age: number) => {
  resetOps();
  clock = 10_000 + age;
  nameMod.drawBigName(bigNameInput(bossId, name, age));
  return [...ops];
};

test("serpent big name draws without a clip from 120 ms on", () => {
  const early = drawBigNameAt("eight-head-serpent", "Eight Head Serpent", 40);
  assert.ok(textOf(early, "Eight Head Serpent").length > 0, "serpent name draws during the arrival");
  assert.ok(ofType(early, "clip").length > 0, "serpent name is clipped while it rises from its baseline");
  const later = drawBigNameAt("eight-head-serpent", "Eight Head Serpent", 200);
  assert.ok(textOf(later, "Eight Head Serpent").length > 0, "serpent name still draws at name + 200 ms");
  assert.equal(ofType(later, "clip").length, 0, "serpent name has no clip at name + 200 ms");
});

test("no boss touch draws before its arrival ends, except the oni cut line", () => {
  const six: [string, string][] = [
    ["golem", "Golem"],
    ["frost-dragon", "Frost Dragon"],
    ["ancient-treant", "Ancient Treant"],
    ["shuten-oni", "Shuten Oni"],
    ["eight-head-serpent", "Eight Head Serpent"],
    ["bronze-giant", "Bronze Giant"],
  ];
  for (const [id, name] of six) {
    const early = drawBigNameAt(id, name, 40);
    assert.ok(textOf(early, name).length > 0, `${id}: big name draws during the arrival`);
    const fills = ofType(early, "fillRect");
    if (id === "shuten-oni") {
      assert.ok(
        fills.length > 0 && fills.every((o) => isColor(o.fillStyle, "#ef4444")),
        "shuten-oni: only the red cut line shows before the arrival ends",
      );
    } else {
      assert.equal(fills.length, 0, `${id}: no touch before the arrival ends`);
    }
    const after = drawBigNameAt(id, name, 200);
    assert.ok(ofType(after, "fillRect").length > 0, `${id}: touch draws after the arrival ends`);
  }
});

// ---------- 12. hit flash, drop grit and shout arcs, caps and silent close ----------
test("hits and the win fall flash the boss with effects on and off", () => {
  for (const fxOn of [true, false]) {
    resetAll();
    stage.switches.overlayFx = fxOn;
    const base = 5_000_000 + (fxOn ? 0 : 100_000);
    spawnPlayer("u1", 900);
    clock = base;
    bossMod.clearBoss();
    bossMod.acceptBoss(
      OPEN({ openedAt: base, closesAt: base + 90_000, bossId: "golem", name: "Golem", hp: 40, maxHp: 40 }),
      base,
      true,
    );
    const flashOf = (list: Op[]) =>
      bodyDraws(list, "golem").some((o) => {
        // as: the fake offscreen canvas records its filter marker on __filter
        const img = o.image as Record<string, unknown> | null;
        return String(img?.__filter ?? "").includes("brightness(2.2)");
      });
    bossMod.acceptBoss(
      OPEN({
        openedAt: base,
        closesAt: base + 90_000,
        bossId: "golem",
        name: "Golem",
        hp: 20,
        maxHp: 40,
        hit: { n: 1, userId: "u1", name: "u1", damage: 20 },
      }),
      base,
    );
    let hitFlash = false;
    for (let t = base; t <= base + 1500; t += 20) {
      if (flashOf(fullFrame(t))) hitFlash = true;
    }
    assert.equal(hitFlash, true, `hit flash on boss with fx ${fxOn ? "on" : "off"}`);
    const t2 = base + 1520;
    bossMod.acceptBoss(
      OPEN({
        openedAt: base,
        closesAt: base + 90_000,
        bossId: "golem",
        name: "Golem",
        hp: 0,
        maxHp: 40,
        hit: { n: 2, userId: "u1", name: "u1", damage: 20 },
        result: {
          won: true,
          hitters: 1,
          top: { userId: "u1", name: "u1", damage: 20 },
          pay: 10,
          paid: ["u1"],
        },
      }),
      t2,
    );
    let winAt = 0;
    let winFlash = false;
    for (let t = t2; t <= t2 + 3000 && !winAt; t += 20) {
      const frame = fullFrame(t);
      if (bossMod.bossDebug().phase === "win") {
        winAt = t;
        if (flashOf(frame)) winFlash = true;
      }
    }
    assert.ok(winAt > 0, `win phase starts with fx ${fxOn ? "on" : "off"}`);
    for (let t = winAt + 20; t <= winAt + 200; t += 20) {
      if (flashOf(fullFrame(t))) winFlash = true;
    }
    assert.equal(winFlash, true, `win fall flash on boss with fx ${fxOn ? "on" : "off"}`);
  }
});

test("drop grit is spread evenly and shout arcs lie over the boss", () => {
  resetAll();
  const base = 5_300_000;
  openBoss(base);
  const list = bossFrame(base + 1350);
  const grit = gritRects(list);
  assert.equal(grit.length, 18, "beat 4 spawns 18 grit squares");
  const xs = grit.map((o) => rectWorld(o).centerX).sort((a, b) => a - b);
  for (let i = 0; i < 18; i++) {
    const x = xs[i] ?? 0;
    const low = (i * 1920) / 18 - 3;
    const high = ((i + 1) * 1920) / 18 + 3;
    assert.ok(x >= low && x <= high, `grit square ${i} at ${x} lies in its even band [${low}, ${high}]`);
  }
  resetAll();
  openBoss(base);
  const roarList = bossFrame(base + 2600);
  const shoutIndex = roarList.findIndex((o) => o.type === "fillRect" && isColor(o.fillStyle, "#f8fafc"));
  assert.ok(shoutIndex >= 0, "shout arc squares draw at 2600");
  const draws = bodyDraws(roarList, "mystery-boss");
  const lastBody = draws[draws.length - 1];
  assert.ok(lastBody, "boss body draws at 2600");
  const lastBodyIndex = roarList.lastIndexOf(lastBody);
  assert.ok(shoutIndex > lastBodyIndex, "shout arcs draw over the boss body");
});

test("particle caps hold for all six entrances", () => {
  const ids = ["golem", "frost-dragon", "ancient-treant", "shuten-oni", "eight-head-serpent", "bronze-giant"];
  for (const id of ids) {
    resetAll();
    const base = 5_500_000;
    for (let i = 0; i < 30; i++) spawnPlayer("f" + i, ((i + 0.5) * 1920) / 30);
    openBoss(base, { bossId: id, name: id });
    const endAt = entrancesMod.entranceFor(id).times.endAt;
    const check = (t: number) => {
      bossFrame(base + t);
      const counts = particlesMod.bossParticleCounts();
      assert.ok(counts.moving <= 110, `${id} at ${t}: moving ${counts.moving} over 110`);
      assert.ok(counts.grit <= 48, `${id} at ${t}: grit ${counts.grit} over 48`);
      assert.ok(counts.dust <= 40, `${id} at ${t}: dust ${counts.dust} over 40`);
      assert.ok(counts.chunks <= 14, `${id} at ${t}: chunks ${counts.chunks} over 14`);
      assert.ok(counts.flying <= 5, `${id} at ${t}: flying ${counts.flying} over 5`);
    };
    for (let t = 0; t < endAt; t += 20) check(t);
    check(endAt);
    const atEnd = particlesMod.bossParticleCounts();
    assert.equal(atEnd.moving, 0, `${id}: moving particles cleared at endAt`);
    assert.equal(atEnd.grit, 0, `${id}: grit cleared at endAt`);
    assert.equal(atEnd.dust, 0, `${id}: dust cleared at endAt`);
    assert.equal(atEnd.chunks, 0, `${id}: chunks cleared at endAt`);
    assert.equal(atEnd.flying, 0, `${id}: flying boulders cleared at endAt`);
    for (let i = 0; i < 150; i++) {
      particlesMod.spawnParticle({ x: i, y: 0, life: 1000, born: clock });
    }
    assert.equal(particlesMod.movingParticleCount(), 110, "moving particle list caps at 110");
    particlesMod.clearBossParticles();
  }
});

test("a silent close at any moment of any entrance leaves nothing behind", () => {
  const ids = ["golem", "frost-dragon", "ancient-treant", "shuten-oni", "eight-head-serpent", "bronze-giant"];
  for (const id of ids) {
    const times = entrancesMod.entranceFor(id).times;
    const moments: number[] = [];
    for (let m = 50; m < times.endAt; m += 250) moments.push(m);
    moments.push(times.endAt);
    for (const moment of moments) {
      resetAll();
      const base = 6_000_000;
      const fighters = [spawnPlayer("a", 300), spawnPlayer("b", 900), spawnPlayer("c", 1500)];
      openBoss(base, { bossId: id, name: id });
      for (let t = 0; t <= moment; t += 50) fullFrame(base + t);
      clock = base + moment;
      bossMod.acceptBoss(OPEN({ openedAt: 0, closesAt: 0, bossId: "", name: "", hp: 0, maxHp: 0 }), base + moment);
      const counts = particlesMod.bossParticleCounts();
      assert.equal(counts.moving, 0, `${id} at ${moment}: moving particles cleared`);
      assert.equal(counts.grit, 0, `${id} at ${moment}: grit cleared`);
      assert.equal(counts.dust, 0, `${id} at ${moment}: dust cleared`);
      assert.equal(counts.chunks, 0, `${id} at ${moment}: chunks cleared`);
      assert.equal(counts.flying, 0, `${id} at ${moment}: flying boulders cleared`);
      const beforeStands = moment < times.standsAt;
      if (beforeStands) {
        assert.equal(bossMod.bossShowing(), false, `${id} at ${moment}: boss gone before it stands`);
      } else {
        assert.equal(bossMod.bossDebug().phase, "silent", `${id} at ${moment}: walks off from standsAt`);
      }
      const after = bossFrame(base + moment + 10);
      assert.equal(ofType(after, "clip").length, 0, `${id} at ${moment}: no clip left behind`);
      if (beforeStands) {
        assert.equal(ofType(after, "fillRect").length, 0, `${id} at ${moment}: nothing drawn before it stands`);
      }
      for (let t = base + moment; t <= base + moment + 2100; t += 20) fullFrame(t);
      assert.equal(bossMod.bossShowing(), false, `${id} at ${moment}: boss gone after the walk-off`);
      for (const p of fighters) assert.equal(p.y, 0, `${id} at ${moment}: fighter back on the floor`);
    }
  }
});
