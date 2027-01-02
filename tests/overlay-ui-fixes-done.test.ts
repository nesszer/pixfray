// Overlay UI finishing fixes (done checks): Bronze Giant shock sparks, the shared stepped pixel glow (Oni lanterns,
// Golem hush light, Bronze Giant footsteps), the Frost Dragon jet joint, floating text and dice clearance, name tag
// placement and stability, and the docs/tsconfig notes. Run with:
// node --import ./tests/register.ts --test tests/overlay-ui-fixes-done.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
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

// ---------- fake DOM and recording canvas ----------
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
  globalCompositeOperation: string;
  m: number[];
};
type Op = Record<string, unknown>;
const ops: Op[] = [];
let arcCalls = 0;
let radialGradientCalls = 0;
let linearGradientCalls = 0;
let measureCalls = 0;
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
  globalCompositeOperation: "source-over",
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
  composite: st.globalCompositeOperation,
});
const pushOp = (op: Op) => {
  ops.push({ ...op, ...stateSnap(), at: clock });
};
const fontPx = (font: string) => {
  const m = /(\d+(?:\.\d+)?)px/.exec(font);
  return m ? Number(m[1]) : 0;
};
const scaleMag = () => {
  const [m0 = 0, m1 = 0, m2 = 0, m3 = 0] = st.m;
  return Math.sqrt(Math.abs(m0 * m3 - m1 * m2));
};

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
    createLinearGradient() {
      return { addColorStop() {} };
    },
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
    measureCalls++;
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
    pushOp({ type: "roundRect", x, y, w, h, world: worldRect(x, y, w, h) });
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
    radialGradientCalls++;
    return { addColorStop() {} };
  },
  createLinearGradient() {
    linearGradientCalls++;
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
  "globalCompositeOperation",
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
const stageCanvas: Record<string, unknown> = {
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

const load = (m: string) => import("../src/served/" + m + ".ts");
const stage = await load("overlay-stage");
const rules = await load("overlay-boss-rules");
const props = await load("overlay-boss-props");
const extra = await load("overlay-boss-props-extra");
const bossMod = await load("overlay-boss");
const fx = await load("overlay-fx");
const loot = await load("overlay-loot");
const drawMod = await load("overlay-draw");
const spritesMod = await load("overlay-sprites");

stage.resize();
await stage.configure();
stage.setArenaSettled(true);
drawMod.startDrawing();

// One loaded hero sheet for full frames: idle and walk frames, a head hint for hats and pets.
const heroFrames = Array.from({ length: 4 }, (_, i) => ({ x: i * 126, y: 0, w: 126, h: 90 }));
spritesMod.sprites.set("hero", {
  image: {
    __sprite: "hero",
    width: 126 * 4,
    height: 90,
    naturalWidth: 126 * 4,
    naturalHeight: 90,
    src: "",
  },
  loaded: true,
  failed: false,
  fps: 8,
  frames: heroFrames,
  animations: {
    idle: [heroFrames[0]],
    walk: heroFrames,
    attack: [heroFrames[0]],
    ko: [heroFrames[0]],
  },
  head: { top: 0.1, left: 0.25, right: 0.75 },
  load() {},
});

const resetOps = () => {
  ops.length = 0;
  arcCalls = 0;
  radialGradientCalls = 0;
  linearGradientCalls = 0;
  measureCalls = 0;
  filterSets.length = 0;
  shadowBlurSets.length = 0;
};
const resetStage = () => {
  bossMod.clearBoss();
  stage.players.clear();
  stage.replays.clear();
  stage.arena.duels = [];
  stage.arena.championId = "";
  fx.clearEffects();
  loot.clearLoot();
  stage.setArenaSettled(true);
  stage.setZoom(1);
  stage.switches.overlayShown = true;
  stage.switches.overlayFx = true;
  stage.switches.overlaySound = false;
  timers = [];
  resetOps();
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
const spawnFighter = (key: string, x: number, extraInit: Record<string, unknown> = {}) => {
  const p = stage.spawn("k-" + key, {
    userId: key,
    label: key,
    x,
    lastSeen: clock + 1000,
    holdUntil: clock + 10_000_000,
    color: "#a78bfa",
    avatar: "hero",
    renderAvatar: "hero",
    ...extraInit,
  });
  assert.ok(p, "spawned " + key);
  return p;
};
const metricsFor = (h0: number, cellW: number) => {
  const scale = rules.bossScale(h0, stage.size, stage.height);
  const bodyW = cellW * scale;
  const bodyH = h0 * scale;
  const place = rules.bossPlaceX(cellW, scale, stage.width);
  const floorY = stage.height - stage.FLOOR;
  const m = {
    h0,
    rawW: cellW,
    cellW,
    cellH: h0,
    centerX: place,
    bottomY: floorY,
    scale,
    bodyW,
    bodyH,
    top: floorY - bodyH,
  };
  return { m, place, floorY, bodyW, bodyH };
};

type RGB = { r: number; g: number; b: number };
const parseColor = (c: unknown): RGB | null => {
  const s = String(c).trim().toLowerCase().replace(/\s+/g, "");
  if (/^#[0-9a-f]{6}$/.test(s)) {
    return {
      r: Number.parseInt(s.slice(1, 3), 16),
      g: Number.parseInt(s.slice(3, 5), 16),
      b: Number.parseInt(s.slice(5, 7), 16),
    };
  }
  if (/^#[0-9a-f]{3}$/.test(s)) {
    const h = s.slice(1);
    return {
      r: Number.parseInt((h[0] ?? "") + (h[0] ?? ""), 16),
      g: Number.parseInt((h[1] ?? "") + (h[1] ?? ""), 16),
      b: Number.parseInt((h[2] ?? "") + (h[2] ?? ""), 16),
    };
  }
  const m = /^rgba?\((\d+),(\d+),(\d+)/.exec(s);
  if (m) return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
  return null;
};
const isWarm = (c: unknown) => {
  const rgb = parseColor(c);
  return Boolean(rgb && rgb.r > 200 && rgb.g >= 50 && rgb.b < 120);
};
const isWhite = (c: unknown) => {
  const rgb = parseColor(c);
  return Boolean(rgb && rgb.r >= 245 && rgb.g >= 245 && rgb.b >= 245);
};
const isPaleBody = (c: unknown) => {
  const rgb = parseColor(c);
  return Boolean(
    rgb && rgb.r >= 160 && rgb.r <= 220 && rgb.g >= 215 && rgb.b >= 235 && rgb.b >= rgb.g && rgb.g >= rgb.r,
  );
};
type Rect = { x: number; y: number; w: number; h: number; bottom: number; centerX: number };
const worldOf = (o: Op): Rect => {
  // as: every recorded rect op stores its world-space rect under world
  return o.world as Rect;
};
type Fill = Rect & { color: unknown; alpha: number; index: number };
const fillOps = (list: Op[]): Fill[] =>
  list
    .map((o, index) => ({ o, index }))
    .filter(({ o }) => o.type === "fillRect")
    .map(({ o, index }) => {
      const r = worldOf(o);
      return { ...r, color: o.fillStyle, alpha: Number(o.alpha), index };
    });
type Box = { lo: number; hi: number; top: number; bottom: number };
const overlap = (a: Box, b: Box) =>
  a.lo < b.hi - 0.01 && a.hi > b.lo + 0.01 && a.top < b.bottom - 0.01 && a.bottom > b.top + 0.01;
const assertNoOverlap = (boxes: Box[], label: string) => {
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    if (!a) continue;
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      if (!b) continue;
      assert.equal(overlap(a, b), false, `${label}: boxes ${i} and ${j} overlap`);
    }
  }
};
const floorLine = () => stage.height - stage.FLOOR;
const clampLabelX = (x: number, span: number, width: number) =>
  span + 8 >= width ? Math.round(width / 2) : Math.round(Math.max(span / 2 + 4, Math.min(width - span / 2 - 4, x)));

// ---------- 1. Bronze Giant shock wave (A) ----------
test("bronze shock wave is separate 1c-3c pixel sparks pouring from originX, white at the front, dying out", () => {
  resetStage();
  const { m, place, floorY, bodyW } = metricsFor(73, 126);
  const c = props.cellPx();
  const originX = place - 0.7 * bodyW;
  resetOps();
  extra.drawBronzeShock(m, place, floorY, 3230);
  assert.equal(fillOps(ops).length, 0, "no shock fill before the wave leaves originX at 3230 ms");
  stage.switches.overlayFx = false;
  resetOps();
  extra.drawBronzeShock(m, place, floorY, 3400);
  assert.equal(fillOps(ops).length, 0, "fx off draws no shock fills");
  stage.switches.overlayFx = true;
  const times = [3260, 3300, 3400, 3500, 3600, 3700];
  for (const t of times) {
    resetOps();
    extra.drawBronzeShock(m, place, floorY, t);
    const fills = fillOps(ops);
    assert.ok(fills.length <= 60, `${t} ms: shock has at most 60 fills, got ${fills.length}`);
    for (const f of fills) {
      assert.ok(f.w <= 3 * c + 0.01, `${t} ms: a shock fill is ${f.w} wide, over 3c=${3 * c}`);
      assert.ok(f.h <= 3 * c + 0.01, `${t} ms: a shock fill is ${f.h} tall, over 3c=${3 * c}`);
    }
    const left = fills.filter((f) => f.x + f.w <= originX + 0.01);
    const right = fills.filter((f) => f.x >= originX - 0.01);
    assert.equal(left.length + right.length, fills.length, `${t} ms: every shock fill stays on one side of originX`);
    const checkSide = (side: Fill[], name: string) => {
      for (let i = 0; i < side.length; i++) {
        const a = side[i];
        if (!a) continue;
        for (let j = i + 1; j < side.length; j++) {
          const b = side[j];
          if (!b) continue;
          const hit: boolean =
            a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01;
          assert.equal(hit, false, `${t} ms: two ${name} shock fills overlap`);
        }
      }
      const sorted = [...side].sort((a, b) => a.x - b.x);
      const clusters: { lo: number; hi: number; ground: Fill }[] = [];
      for (const f of sorted) {
        const last = clusters[clusters.length - 1];
        if (last && f.x < last.hi - 0.01) {
          last.hi = Math.max(last.hi, f.x + f.w);
          if (f.y + f.h > last.ground.y + last.ground.h) last.ground = f;
        } else {
          clusters.push({ lo: f.x, hi: f.x + f.w, ground: f });
        }
      }
      for (let i = 1; i < clusters.length; i++) {
        const prev = clusters[i - 1];
        const next = clusters[i];
        if (!prev || !next) continue;
        assert.ok(
          next.lo - prev.hi >= c - 0.01,
          `${t} ms: ${name} ground sparks gap ${next.lo - prev.hi} is under 1c=${c}`,
        );
      }
      const p = Math.min(1, Math.max(0, (t - 3230) / 500));
      const front = name === "left" ? originX * (1 - p) : originX + (stage.width - originX) * p;
      const ground = clusters.map((cl) => cl.ground);
      const whites = ground.filter((f) => isWhite(f.color));
      const others = ground.filter((f) => !isWhite(f.color));
      if (whites.length && others.length) {
        const dist = (f: Fill) => Math.abs(f.x + f.w / 2 - front);
        const maxWhite = Math.max(...whites.map(dist));
        const minOther = Math.min(...others.map(dist));
        assert.ok(
          maxWhite <= minOther + 0.01,
          `${t} ms: ${name} white sparks nearest the front (${maxWhite}) vs others (${minOther})`,
        );
      }
      return { left: clusters.length };
    };
    checkSide(left, "left");
    checkSide(right, "right");
    if (t === 3400) {
      assert.ok(left.length > 0 && right.length > 0, "both sides have sparks at 3400 ms");
    }
  }
});

// ---------- 2. Shared stepped floor light (B) ----------
test("shared pixel glow: Oni lanterns, Golem hush light and Bronze Giant footsteps use stepped round rows", () => {
  resetStage();
  assert.equal(
    typeof props.drawPixelGlow,
    "function",
    "drawPixelGlow must be exported from src/served/overlay-boss-props.ts",
  );
  const callGlow = (spec: {
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    cell: number;
    rings: [number, string, number][];
    strength: number;
    floorY?: number;
  }) => {
    // as: the exported helper may take one spec object or positional arguments; both are accepted here
    const fn = props.drawPixelGlow as (...args: unknown[]) => void;
    if (fn.length >= 2) {
      fn(spec.cx, spec.cy, spec.rx, spec.ry, spec.cell, spec.rings, spec.strength, spec.floorY);
    } else {
      fn(spec);
    }
  };
  // Direct helper behaviour: stepped rows, no gradient/arc/shadow/filter, clipped at floorY.
  resetOps();
  const cell = 4;
  callGlow({
    cx: 500,
    cy: 400,
    rx: 100,
    ry: 60,
    cell,
    rings: [
      [1, "#f97316", 0.5],
      [0.7, "#fb923c", 0.7],
      [0.4, "#fde047", 0.9],
    ],
    strength: 0.5,
    floorY: 430,
  });
  assert.equal(radialGradientCalls, 0, "drawPixelGlow uses no radial gradient");
  assert.equal(linearGradientCalls, 0, "drawPixelGlow uses no linear gradient");
  assert.equal(arcCalls, 0, "drawPixelGlow uses no ctx.arc or ellipse");
  assert.equal(shadowBlurSets.length, 0, "drawPixelGlow uses no shadowBlur");
  assert.equal(filterSets.length, 0, "drawPixelGlow uses no ctx.filter");
  const direct = fillOps(ops);
  assert.ok(direct.length > 0, "drawPixelGlow draws rows");
  const groups = new Map<string, Fill[]>();
  for (const f of direct) {
    const rgb = parseColor(f.color);
    const key = rgb ? `${rgb.r},${rgb.g},${rgb.b}` : String(f.color);
    const list = groups.get(key) ?? [];
    list.push(f);
    groups.set(key, list);
  }
  assert.equal(groups.size, 3, "three glow rings are drawn");
  for (const rows of groups.values()) {
    const sorted = [...rows].sort((a, b) => a.y - b.y);
    let prev: Fill | undefined;
    for (const r of sorted) {
      assert.ok(r.h > 0 && r.h <= cell + 0.01, `row height ${r.h} must be at most cell ${cell}`);
      assert.ok(r.bottom <= 430.01, `row bottom ${r.bottom} must be clipped at floorY 430`);
      assert.ok(Math.abs(r.w % cell) < 0.01, `row width ${r.w} must be whole cells`);
      assert.ok(Math.abs(r.centerX - 500) <= 0.51, `row must be centred on cx 500, got ${r.centerX}`);
      if (prev) {
        assert.ok(r.y >= prev.y + prev.h - 0.01, "rows within one ring never overlap");
      }
      prev = r;
    }
  }

  // Golem's hush glow at 2500 ms: warm rows drawn before the boulders.
  const golem = metricsFor(99, 126);
  stage.switches.overlayFx = true;
  resetOps();
  props.drawGolemProps(golem.m, golem.place, golem.floorY, 2500);
  const allGolem = fillOps(ops);
  const glowRows: Fill[] = [];
  for (const f of allGolem) {
    if (!isWarm(f.color)) break;
    glowRows.push(f);
  }
  assert.ok(glowRows.length > 0, "Golem draws its glow before the boulders at 2500 ms");
  const golemGroups = new Map<string, Fill[]>();
  for (const f of glowRows) {
    const key = `${String(f.color)}@${f.alpha.toFixed(3)}`;
    const list = golemGroups.get(key) ?? [];
    list.push(f);
    golemGroups.set(key, list);
  }
  assert.ok(golemGroups.size >= 4, `Golem draws its heap and floor rings, got ${golemGroups.size} groups`);
  const c = props.cellPx();
  let overallTop: Fill | undefined;
  let overallWidest = 0;
  for (const rows of golemGroups.values()) {
    const sorted = [...rows].sort((a, b) => a.y - b.y);
    let widestIdx = 0;
    for (let i = 0; i < sorted.length; i++) {
      const r = sorted[i];
      if (!r) continue;
      assert.ok(r.h <= 2 * c + 0.01, `Golem glow row height ${r.h} exceeds 2c=${2 * c}`);
      assert.ok(r.bottom <= golem.floorY + 0.01, "Golem glow row is cut at floorY");
      if (r.w > (sorted[widestIdx]?.w ?? 0)) widestIdx = i;
    }
    for (let i = widestIdx; i > 0; i--) {
      const lower = sorted[i];
      const upper = sorted[i - 1];
      if (!lower || !upper) continue;
      assert.ok(upper.w <= lower.w + 0.01, "Golem glow rows never widen going up from the widest row");
    }
    const widest = sorted[widestIdx];
    if (widest) overallWidest = Math.max(overallWidest, widest.w);
    const top = sorted[0];
    if (top && (!overallTop || top.y < overallTop.y)) overallTop = top;
  }
  assert.ok(overallTop, "Golem has a top glow row");
  assert.ok(
    (overallTop?.w ?? Infinity) <= 0.5 * overallWidest + 0.01,
    `Golem top glow row ${overallTop?.w} must be at most half the widest ${overallWidest}`,
  );
  stage.switches.overlayFx = false;
  resetOps();
  props.drawGolemProps(golem.m, golem.place, golem.floorY, 2500);
  assert.equal(fillOps(ops).filter((f) => isWarm(f.color)).length, 0, "Golem draws no glow with fx off");
  stage.switches.overlayFx = true;

  // Bronze Giant's stage-edge footsteps at 1000 and 1750 ms.
  const heatTimes = [1000, 1750];
  for (const t of heatTimes) {
    resetOps();
    extra.drawBronzeHeat(golem.floorY, t);
    const rows = fillOps(ops);
    assert.ok(rows.length > 0, `Bronze footsteps draw light at ${t} ms`);
    const byRing = new Map<string, Fill[]>();
    for (const f of rows) {
      const rgb = parseColor(f.color);
      const key = rgb ? `${rgb.r},${rgb.g},${rgb.b}` : String(f.color);
      const list = byRing.get(key) ?? [];
      list.push(f);
      byRing.set(key, list);
    }
    assert.equal(byRing.size, 3, `Bronze footsteps draw three rings at ${t} ms`);
    for (const ring of byRing.values()) {
      const up = [...ring].sort((a, b) => b.y - a.y);
      let runX: number | undefined;
      let runLen = 0;
      for (let i = 0; i < up.length; i++) {
        const r = up[i];
        if (!r) continue;
        assert.ok(r.h <= 2 * c + 0.01, "Bronze footstep row height is at most 2c");
        assert.ok(r.bottom <= golem.floorY + 0.01, "Bronze footstep light is cut at floorY");
        const prev = up[i - 1];
        if (prev) assert.ok(r.x >= prev.x - 0.01, "Bronze left edge moves right or stays going up");
        if (runX !== undefined && Math.abs(r.x - runX) < 0.01) runLen++;
        else {
          runX = r.x;
          runLen = 1;
        }
        assert.ok(runLen <= 3, `Bronze left edge stays in one place for ${runLen} rows at ${t} ms`);
      }
    }
  }
  stage.switches.overlayFx = false;
  resetOps();
  extra.drawBronzeHeat(golem.floorY, 1000);
  assert.equal(fillOps(ops).length, 0, "Bronze footsteps draw nothing with fx off");
  stage.switches.overlayFx = true;

  // Oni lanterns at 330 ms (first 60 ms, radius 7n) and 400 ms (radius 9n), through the shared helper.
  const oni = metricsFor(83, 128);
  const n = Math.round(1.5 * c);
  const glowCell = 2 * n;
  const amberRows = (t: number) => {
    resetOps();
    extra.drawOniProps(oni.m, oni.place, oni.floorY, t);
    return fillOps(ops).filter((f) => {
      const rgb = parseColor(f.color);
      return Boolean(rgb && rgb.r > 230 && rgb.g >= 140 && rgb.g <= 175 && rgb.b < 50);
    });
  };
  const rows330 = amberRows(330);
  const rows400 = amberRows(400);
  assert.ok(rows330.length > 0 && rows400.length > 0, "Oni lantern glow is drawn at 330 and 400 ms");
  for (const r of [...rows330, ...rows400]) {
    assert.ok(Math.abs(r.h - glowCell) <= 0.01, `lantern glow row height ${r.h} must be 2n=${glowCell}`);
  }
  const maxHalf = (rows: Fill[]) => Math.max(...rows.map((r) => r.w / 2));
  const h330 = maxHalf(rows330);
  const h400 = maxHalf(rows400);
  assert.ok(h330 >= 7 * n - n - 0.5 && h330 <= 7 * n + n + 0.5, `lantern glow radius at 330 ms is about 7n=${7 * n}`);
  assert.ok(h400 >= 9 * n - n - 0.5 && h400 <= 9 * n + n + 0.5, `lantern glow radius at 400 ms is about 9n=${9 * n}`);
  assert.ok(h400 > h330, "lantern glow grows from 7n to 9n radius after the first 60 ms");
  assert.ok(rows400.length > rows330.length, "lantern glow adds rows as its radius grows");
});

// ---------- 3. Frost Dragon breath joint (C) ----------
test("frost dragon jet is one continuous shared-grid run from mouth to floor, no gap, overlap or raised fleck at the joint", () => {
  resetStage();
  const { m, place, floorY, bodyW, bodyH } = metricsFor(88, 126);
  const c = props.cellPx();
  const F = Math.round(place - 0.85 * bodyW);
  const joinX = place - 0.51 * bodyW;
  const spriteEdge = place - 0.5 * bodyW;
  const expectedTop = floorY - 0.5 * bodyH;
  const expectedBottom = floorY - 0.2 * bodyH;
  for (const t of [3300, 3500, 3750, 3840]) {
    resetOps();
    props.drawDragonJet(m, place, floorY, t);
    const pale = fillOps(ops)
      .filter((f) => isPaleBody(f.color))
      .sort((a, b) => a.x - b.x);
    assert.ok(pale.length > 8, `${t} ms: the pale jet body is drawn`);
    for (let i = 1; i < pale.length; i++) {
      const prev = pale[i - 1];
      const cur = pale[i];
      if (!prev || !cur) continue;
      assert.ok(
        Math.abs(cur.x - (prev.x + prev.w)) <= 0.01,
        `${t} ms: jet columns meet with gap 0 and overlap 0 at x ${prev.x + prev.w} -> ${cur.x}`,
      );
    }
    const slant = pale.filter((f) => f.x >= F - 0.01);
    assert.ok(slant.length >= 4, `${t} ms: slanted jet columns are drawn`);
    for (let i = 1; i < slant.length; i++) {
      const prev = slant[i - 1];
      const cur = slant[i];
      if (!prev || !cur) continue;
      assert.ok(
        Math.abs(cur.y - prev.y) <= 2 * c + 0.01,
        `${t} ms: slanted column tops jump ${Math.abs(cur.y - prev.y)} over 2c=${2 * c}`,
      );
      const prevBottom = prev.y + prev.h;
      const curBottom = cur.y + cur.h;
      assert.ok(
        Math.abs(curBottom - prevBottom) <= 2 * c + 0.01,
        `${t} ms: slanted column bottoms jump ${Math.abs(curBottom - prevBottom)} over 2c=${2 * c}`,
      );
    }
    const atEdge = slant.find((f) => f.x <= spriteEdge + 0.01 && f.x + f.w >= spriteEdge - 0.01);
    assert.ok(atEdge, `${t} ms: a jet column covers the sprite's left edge`);
    assert.ok(
      Math.abs(atEdge.y - expectedTop) <= 2,
      `${t} ms: jet top ${atEdge.y} at the sprite edge is within 2 px of ${expectedTop}`,
    );
    assert.ok(
      Math.abs(atEdge.y + atEdge.h - expectedBottom) <= 2,
      `${t} ms: jet bottom ${atEdge.y + atEdge.h} at the sprite edge is within 2 px of ${expectedBottom}`,
    );
    const zoneStart = joinX - 4 * c;
    const all = fillOps(ops);
    for (const f of all) {
      if (f.x < zoneStart - 0.01) continue;
      assert.ok(
        f.y >= expectedTop - 2,
        `${t} ms: a jet fill at x ${f.x} sits at y ${f.y}, above the joint top ${expectedTop}`,
      );
    }
  }
  resetOps();
  props.drawDragonJet(m, place, floorY, 3900);
  const fading = fillOps(ops).filter((f) => isPaleBody(f.color));
  assert.equal(
    fading.filter((f) => f.x >= F - 0.01).length,
    0,
    "at 3900 ms no slanted jet fill draws while the floor part fades",
  );
  assert.ok(
    fading.some((f) => f.x < F - 0.01),
    "at 3900 ms the floor part still fades",
  );
  resetOps();
  props.drawDragonJet(m, place, floorY, 4000);
  assert.equal(fillOps(ops).filter((f) => isPaleBody(f.color)).length, 0, "at 4000 ms nothing of the jet draws");
});

// ---------- 4. Floating text and dice clearance (D1) ----------
test("floating text and dice start clear of bars, pets, hats, bubbles and stage edges, with its own draw pass", () => {
  const barBoxOf = (list: Op[]): Box | null => {
    for (const f of fillOps(list)) {
      const rgb = parseColor(f.color);
      if (rgb && rgb.r === 9 && rgb.g === 12 && rgb.b === 18 && Math.abs(f.h - 12) <= 0.01) {
        return { lo: f.x, hi: f.x + f.w, top: f.y - 18, bottom: f.y + 14 };
      }
    }
    return null;
  };
  const bubbleBoxOf = (list: Op[]): Box | null => {
    for (const f of fillOps(list)) {
      const rgb = parseColor(f.color);
      if (rgb && rgb.r === 18 && rgb.g === 18 && rgb.b === 26 && Math.abs(f.h - 25) <= 0.01) {
        return { lo: f.x, hi: f.x + f.w, top: f.y, bottom: f.y + f.h };
      }
    }
    return null;
  };
  const floatOpOf = (list: Op[], text: string) =>
    list.find((o) => o.type === "fillText" && o.text === text && Number(o.fontPx) >= 28);
  const textWidthOf = (text: string, px: number) => Math.max(1, text.length * px * 0.55);
  const floatBox = (op: Op, px = 28): Box => {
    const w = textWidthOf(String(op.text), px);
    const wx = Number(op.wx);
    const wy = Number(op.wy);
    return { lo: wx - (w / 2 + 4), hi: wx + (w / 2 + 4), top: wy - 22, bottom: wy + 4 };
  };
  const dieOpOf = (list: Op[]) =>
    list.find((o) => {
      if (o.type !== "roundRect") return false;
      const r = worldOf(o);
      return r.w >= 20 && r.w <= 50 && Math.abs(r.w - r.h) <= 0.1;
    });

  const scenarios: { name: string; extraInit: Record<string, unknown> }[] = [
    { name: "plain", extraInit: {} },
    { name: "head pet", extraInit: { pet: "cat", petSpots: ["head"] } },
    { name: "above pet", extraInit: { pet: "cat", petSpots: ["above"] } },
    { name: "wizard hat", extraInit: { hat: "wizard" } },
  ];
  let base = 3_000_000;
  for (const sc of scenarios) {
    for (const withBar of [false, true]) {
      resetStage();
      base += 10_000;
      clock = base - 100;
      const p = spawnFighter("hero", 960, {
        ...sc.extraInit,
        ...(withBar ? { grow: 1.5 } : {}),
        holdUntil: base + 10_000_000,
      });
      if (withBar) {
        stage.arena.duels = [
          { id: "d1", a: p.userId, b: "ghost", status: "active", hp: { [p.userId]: 64 }, maxHp: { [p.userId]: 100 } },
        ];
      }
      fullFrame(base - 100); // settle pet motion and overhead lift
      p.floatText = { text: "MISS", color: "#ffffff", life: 1200, until: base + 1200 };
      const times = [base, base + 600, base + 1180];
      let startX = 0;
      let startBase = 0;
      for (const t of times) {
        const list = fullFrame(t);
        const op = floatOpOf(list, "MISS");
        assert.ok(op, `${sc.name}${withBar ? " + bar" : ""}: floating text draws at ${t - base} ms`);
        const wx = Number(op.wx);
        const wy = Number(op.wy);
        if (t === base) {
          startX = wx;
          startBase = wy;
          if (!withBar && sc.name === "plain") {
            const y = stage.height - stage.FLOOR + p.y;
            const s = stage.size * (p.grow || 1);
            assert.ok(
              Math.abs(wy - (y - s - 46)) <= 0.6,
              `plain fighter floating text starts at y - s - 46: ${wy} vs ${y - s - 46}`,
            );
          }
        }
        const box = floatBox(op);
        const whole: Box = {
          lo: startX - (textWidthOf("MISS", 28) / 2 + 4),
          hi: startX + (textWidthOf("MISS", 28) / 2 + 4),
          top: startBase - 54,
          bottom: startBase + 4,
        };
        assert.ok(box.lo >= -0.01 && box.hi <= stage.width + 0.01, "floating text stays on the stage");
        if (withBar) {
          const bar = barBoxOf(list);
          assert.ok(bar, "health bar box is drawn");
          assert.equal(overlap(box, bar), false, `${sc.name} + bar: text box clears the health numbers`);
          assert.equal(overlap(whole, bar), false, `${sc.name} + bar: whole rise clears the health numbers`);
        }
      }
    }
  }

  // Plain die centre stays at y - s - 66; dice with bars/pets/hats clear what stands overhead.
  for (const sc of scenarios) {
    for (const withBar of [false, true]) {
      resetStage();
      base += 10_000;
      clock = base - 100;
      const p = spawnFighter("hero", 960, {
        ...sc.extraInit,
        ...(withBar ? { grow: 1.5 } : {}),
        holdUntil: base + 10_000_000,
      });
      if (withBar) {
        stage.arena.duels = [
          { id: "d1", a: p.userId, b: "ghost", status: "active", hp: { [p.userId]: 64 }, maxHp: { [p.userId]: 100 } },
        ];
      }
      fullFrame(base - 100);
      p.die = { start: base, until: base + 1000, value: 6 };
      const list = fullFrame(base);
      const die = dieOpOf(list);
      assert.ok(die, `${sc.name}${withBar ? " + bar" : ""}: die is drawn`);
      const r = worldOf(die);
      const centerY = r.y + r.h / 2;
      const y = stage.height - stage.FLOOR + p.y;
      const s = stage.size * (p.grow || 1);
      if (!withBar && sc.name === "plain") {
        assert.ok(Math.abs(centerY - (y - s - 66)) <= 0.6, `plain die centre is y - s - 66: ${centerY}`);
      }
      if (withBar) {
        const bar = barBoxOf(list);
        assert.ok(bar, "health bar box is drawn with the die");
        assert.ok(r.y + r.h <= bar.top + 0.5, `${sc.name}: die clears the health bar and numbers`);
      } else if (sc.name !== "plain") {
        const fills = fillOps(list);
        assert.ok(fills.length > 0, "pet or hat draws its pixels");
        const top = Math.min(...fills.map((f) => f.y));
        assert.ok(r.y + r.h <= top + 0.5, `${sc.name}: die clears the pet or hat`);
      }
    }
  }

  // Chat bubble box is avoided too.
  resetStage();
  base += 10_000;
  clock = base - 100;
  const bubbled = spawnFighter("hero", 960, {
    pet: "cat",
    petSpots: ["head"],
    holdUntil: base + 10_000_000,
  });
  fullFrame(base - 100);
  bubbled.text = "hello there";
  bubbled.bubbleUntil = base + 5000;
  bubbled.floatText = { text: "MISS", color: "#ffffff", life: 1200, until: base + 1200 };
  const bubbleFrame = fullFrame(base);
  const bubble = bubbleBoxOf(bubbleFrame);
  assert.ok(bubble, "chat bubble box is drawn");
  const bubbleText = floatOpOf(bubbleFrame, "MISS");
  assert.ok(bubbleText, "floating text draws beside a chat bubble");
  assert.equal(overlap(floatBox(bubbleText), bubble), false, "floating text clears the chat bubble box");

  // Both stage edges.
  for (const edgeX of [30, 1890]) {
    resetStage();
    base += 10_000;
    clock = base - 100;
    const p = spawnFighter("edge", edgeX, { holdUntil: base + 10_000_000 });
    p.floatText = { text: "CRIT! -43", color: "#ffffff", life: 1200, until: base + 1200 };
    const list = fullFrame(base);
    const op = floatOpOf(list, "CRIT! -43");
    assert.ok(op, `floating text draws at the stage edge x=${edgeX}`);
    const box = floatBox(op);
    assert.ok(box.lo >= -0.01 && box.hi <= stage.width + 0.01, `floating text stays on stage at x=${edgeX}`);
  }

  // Own pass: after drawImpacts and before drawLootFront.
  resetStage();
  base += 10_000;
  clock = base;
  const passP = spawnFighter("pass", 960, { holdUntil: base + 10_000_000 });
  fx.landBlow(passP, null, "#4ade80", 1);
  loot.acceptLoot({ openedAt: base, closesAt: base + 10_000, grabs: [] }, base, false);
  passP.floatText = { text: "MISS", color: "#ffffff", life: 1200, until: base + 1200 };
  const orderList = fullFrame(base);
  const floatIdx = orderList.findIndex((o) => o.type === "fillText" && o.text === "MISS");
  const impactIdx = orderList.findIndex((o) => {
    if (o.type !== "stroke") return false;
    const rgb = parseColor(o.strokeStyle);
    return Boolean(rgb && rgb.r === 74 && rgb.g === 222 && rgb.b === 128);
  });
  const lootIdx = orderList.findIndex((o) => (o.type === "fillText" || o.type === "strokeText") && o.text === "!loot");
  assert.ok(floatIdx >= 0, "floating text draws in the order frame");
  assert.ok(impactIdx >= 0, "impact sparks draw in the order frame");
  assert.ok(lootIdx >= 0, "loot front draws in the order frame");
  assert.ok(floatIdx > impactIdx, "floating text draws after drawImpacts");
  assert.ok(floatIdx < lootIdx, "floating text draws before drawLootFront");

  // Extra lift never drops while the text lives when an obstacle clears.
  resetStage();
  base += 10_000;
  clock = base - 100;
  const liftedP = spawnFighter("lifted", 960, { holdUntil: base + 10_000_000 });
  const blocker = spawnFighter("blocker", 960, {
    pet: "cat",
    petSpots: ["head"],
    grow: 1.5,
    holdUntil: base + 10_000_000,
  });
  stage.arena.duels = [
    {
      id: "db",
      a: blocker.userId,
      b: "ghost",
      status: "active",
      hp: { [blocker.userId]: 64 },
      maxHp: { [blocker.userId]: 100 },
    },
  ];
  fullFrame(base - 100);
  liftedP.floatText = { text: "MISS", color: "#ffffff", life: 1200, until: base + 1200 };
  const firstLift = fullFrame(base);
  const firstOp = floatOpOf(firstLift, "MISS");
  assert.ok(firstOp, "lifted floating text draws");
  const nominal = stage.height - stage.FLOOR + liftedP.y - stage.size * (liftedP.grow || 1) - 46;
  assert.ok(Number(firstOp.wy) <= nominal - 2, "an obstacle pushes the floating text up");
  stage.players.delete(blocker.key);
  const secondLift = fullFrame(base + 1);
  const secondOp = floatOpOf(secondLift, "MISS");
  assert.ok(secondOp, "lifted floating text still draws after the obstacle clears");
  assert.ok(
    Number(secondOp.wy) <= Number(firstOp.wy) + 0.01,
    "the extra lift never lowers while the floating text lives",
  );

  // 300 px tall stage: beside the health bar when clearY - 6 is under 28.
  g.innerHeight = 300;
  stage.resize();
  resetStage();
  base += 10_000;
  clock = base - 100;
  const shortP = spawnFighter("short", 800, { grow: 1.5, holdUntil: base + 10_000_000, y: -150, vy: 0 });
  stage.arena.duels = [
    {
      id: "ds",
      a: shortP.userId,
      b: "ghost",
      status: "active",
      hp: { [shortP.userId]: 64 },
      maxHp: { [shortP.userId]: 100 },
    },
  ];
  shortP.floatText = { text: "MISS", color: "#ffffff", life: 1200, until: base + 1200 };
  const shortList = fullFrame(base);
  const shortOp = floatOpOf(shortList, "MISS");
  assert.ok(shortOp, "floating text draws on a 300 px tall stage");
  assert.ok(Number(shortOp.wy) >= 27.5, "floating text baseline stays at or below y = 28 near the top");
  const shortBox = floatBox(shortOp);
  assert.ok(shortBox.lo >= -0.01 && shortBox.hi <= stage.width + 0.01, "short-stage floating text stays on stage");
  const shortBar = barBoxOf(shortList);
  assert.ok(shortBar, "short-stage health bar is drawn");
  assert.equal(overlap(shortBox, shortBar), false, "short-stage floating text clears the health bar");
  assert.ok(Number(shortOp.wx) > shortP.x, "short-stage text moves to the side facing the middle of the stage");
  g.innerHeight = 1080;
  stage.resize();

  // resetPlayerPoses clears floating text, dice and tag order state.
  resetStage();
  base += 10_000;
  clock = base;
  const resetP = spawnFighter("reset", 960, { holdUntil: base + 10_000_000 });
  resetP.floatText = { text: "MISS", color: "#ffffff", life: 1200, until: base + 1200 };
  resetP.die = { start: base, until: base + 1000, value: 6 };
  stage.resetPlayerPoses();
  assert.equal(resetP.floatText, undefined, "resetPlayerPoses clears floatText");
  assert.equal(resetP.die, undefined, "resetPlayerPoses clears the die");
  // Tag order state: two fighters on one spot, newest gets the top row; after a reset the new newest gets it.
  resetStage();
  clock = base;
  const tagA = spawnFighter("tagA", 960, {
    label: "Aaaaaaaaaaaa",
    lastSeen: base + 100,
    arenaProfile: { registered: true, elo: 1184 },
    title: "owl",
    holdUntil: base + 10_000_000,
  });
  const tagB = spawnFighter("tagB", 960, {
    label: "Bbbbbbbbbbbb",
    lastSeen: base + 200,
    arenaProfile: { registered: true, elo: 1184 },
    title: "wall",
    holdUntil: base + 10_000_000,
  });
  const firstTags = fullFrame(base);
  const baselineOf = (list: Op[], prefix: string) => {
    const op = list.find((o) => o.type === "fillText" && Number(o.fontPx) === 16 && String(o.text).startsWith(prefix));
    return op ? Number(op.wy) : NaN;
  };
  const aFirst = baselineOf(firstTags, "Aaaaaaaaaaaa");
  const bFirst = baselineOf(firstTags, "Bbbbbbbbbbbb");
  assert.ok(Number.isFinite(aFirst) && Number.isFinite(bFirst), "both crowded names draw");
  assert.ok(bFirst < aFirst, "the newest chatter starts in the top row");
  tagA.lastSeen = base + 300;
  stage.resetPlayerPoses();
  tagA.holdUntil = base + 10_000_000;
  tagB.holdUntil = base + 10_000_000;
  const secondTags = fullFrame(base + 16);
  const aSecond = baselineOf(secondTags, "Aaaaaaaaaaaa");
  assert.equal(aSecond, floorLine() + 18, "after resetPlayerPoses the new newest chatter gets the top row");
});

// ---------- 5. Name tags placement and stability (D2) ----------
test("name tags: two rows, sideways nudge, short-name retry, stable order, no overlaps and cached measuring", async () => {
  const labelFile = "src/served/overlay-labels.ts";
  assert.ok(existsSync(path.join(root, labelFile)), labelFile + " is missing");
  const labelsMod = await load("overlay-labels");
  assert.ok(
    Object.values(labelsMod).some((v) => typeof v === "function"),
    "overlay-labels.ts exports at least one placement function",
  );
  const fixtures = [
    { label: "Cloudwalker1", elo: 1184, titleKey: "owl", titleText: "Night Owl" },
    { label: "LunariaMoon2", elo: 940, titleKey: "wall", titleText: "Iron Wall" },
    { label: "IronWallBrv3", elo: 1201, titleKey: "legend", titleText: "Legend" },
  ];
  const fixtureAt = (i: number) => {
    const f = fixtures[i];
    assert.ok(f, "fixture " + i);
    return f;
  };
  const shortName = (text: string) => (text.length <= 12 ? text : text.slice(0, 11) + "…");
  const nameTexts = (fx0: (typeof fixtures)[number]) => {
    const full = `${fx0.label} · ${fx0.elo}`;
    return [full, shortName(full)];
  };
  const nameOpFor = (list: Op[], fx0: (typeof fixtures)[number]) => {
    const texts = nameTexts(fx0);
    return list.find((o) => o.type === "fillText" && Number(o.fontPx) === 16 && texts.includes(String(o.text)));
  };
  const titleOpFor = (list: Op[], fx0: (typeof fixtures)[number]) =>
    list.find((o) => o.type === "fillText" && Number(o.fontPx) === 13 && o.text === fx0.titleText);
  const tagBox = (op: Op, px: number): Box => {
    const w = Math.max(1, String(op.text).length * px * 0.55);
    const wx = Number(op.wx);
    const wy = Number(op.wy);
    return { lo: wx - (w / 2 + 4), hi: wx + (w / 2 + 4), top: wy - 12, bottom: wy + 3 };
  };
  const assertTagsFrame = (list: Op[], fighters: { p: Record<string, unknown>; fx0: (typeof fixtures)[number] }[]) => {
    const boxes: Box[] = [];
    for (const { p, fx0 } of fighters) {
      const op = nameOpFor(list, fx0);
      assert.ok(op, `name is drawn for ${fx0.label}`);
      assert.equal(Number(op.fontPx), 16, "names keep the 16 px font");
      const wy = Number(op.wy);
      const floor = floorLine();
      assert.ok(
        Math.abs(wy - (floor + 18)) <= 0.51 || Math.abs(wy - (floor + 33)) <= 0.51,
        `${fx0.label} baseline ${wy} must be the floor-tied +18 or +33 row`,
      );
      const titleOp = titleOpFor(list, fx0);
      const titleW = Math.max(1, fx0.titleText.length * 13 * 0.55);
      const w = Math.max(1, String(op.text).length * 16 * 0.55);
      const span = titleOp && Math.abs(wy - (floor + 18)) <= 0.51 ? Math.max(w, titleW) : w;
      const normalX = clampLabelX(Number(p.x), span, stage.width);
      const nudge = Math.abs(Number(op.wx) - normalX);
      assert.ok(nudge <= stage.size / 2 + 1.5, `${fx0.label} nudge ${nudge} must be at most half a fighter`);
      const box = tagBox(op, 16);
      assert.ok(box.lo >= -0.01 && box.hi <= stage.width + 0.01, `${fx0.label} tag stays on screen`);
      boxes.push(box);
      if (titleOp) {
        const tbox = tagBox(titleOp, 13);
        assert.ok(tbox.lo >= -0.01 && tbox.hi <= stage.width + 0.01, `${fx0.label} title stays on screen`);
        boxes.push(tbox);
      }
    }
    assertNoOverlap(boxes, "name tags");
  };
  const perms = (n: number): number[][] => {
    if (n <= 1) return [[0]];
    const out: number[][] = [];
    for (let i = 0; i < n; i++) {
      const rest = perms(n - 1).map((row) => row.map((v) => (v >= i ? v + 1 : v)));
      for (const row of rest) out.push([i, ...row]);
    }
    return out;
  };
  let base = 4_000_000;
  const positions = (count: number, where: "mid" | "left" | "right") => {
    const span = (count - 1) * 72;
    if (where === "mid") {
      const start = stage.width / 2 - span / 2;
      return Array.from({ length: count }, (_, i) => start + i * 72);
    }
    if (where === "left") return Array.from({ length: count }, (_, i) => 30 + i * 72);
    return Array.from({ length: count }, (_, i) => stage.width - 30 - (count - 1 - i) * 72);
  };
  for (const count of [2, 3]) {
    for (const where of ["mid", "left", "right"] as const) {
      for (const order of perms(count)) {
        resetStage();
        base += 100;
        clock = base;
        const xs = positions(count, where);
        const fighters = fixtures.slice(0, count).map((fx0, i) => {
          const rank = order.indexOf(i);
          const p = spawnFighter("n" + i, xs[i] ?? 0, {
            label: fx0.label,
            lastSeen: base + 300 - rank * 100,
            arenaProfile: { registered: true, elo: fx0.elo },
            title: fx0.titleKey,
            holdUntil: base + 10_000_000,
          });
          return { p, fx0 };
        });
        const list = fullFrame(base);
        assertTagsFrame(list, fighters);
      }
    }
  }

  // Two fighters on the same spot both show names, overriding titles.
  resetStage();
  base += 100;
  clock = base;
  const sameA = spawnFighter("sA", 960, {
    label: fixtureAt(0).label,
    lastSeen: base + 100,
    arenaProfile: { registered: true, elo: fixtureAt(0).elo },
    title: fixtureAt(0).titleKey,
    holdUntil: base + 10_000_000,
  });
  const sameB = spawnFighter("sB", 960, {
    label: fixtureAt(1).label,
    lastSeen: base + 200,
    arenaProfile: { registered: true, elo: fixtureAt(1).elo },
    title: fixtureAt(1).titleKey,
    holdUntil: base + 10_000_000,
  });
  const sameList = fullFrame(base);
  assertTagsFrame(sameList, [
    { p: sameA, fx0: fixtureAt(0) },
    { p: sameB, fx0: fixtureAt(1) },
  ]);
  const sameTitles = sameList.filter((o) => o.type === "fillText" && Number(o.fontPx) === 13);
  assert.ok(sameTitles.length < 2, "names beat titles on the same spot");

  // Baselines stay floor-tied while jumping.
  resetStage();
  base += 100;
  clock = base;
  const jumpA = spawnFighter("jA", 960, {
    label: "JumperA",
    lastSeen: base + 200,
    y: -25,
    vy: 0,
    holdUntil: base + 10_000_000,
  });
  const jumpB = spawnFighter("jB", 960, {
    label: "JumperB",
    lastSeen: base + 100,
    y: -25,
    vy: 0,
    holdUntil: base + 10_000_000,
  });
  const jumpList = fullFrame(base);
  const jumpAOp = jumpList.find((o) => o.type === "fillText" && Number(o.fontPx) === 16 && o.text === "JumperA");
  const jumpBOp = jumpList.find((o) => o.type === "fillText" && Number(o.fontPx) === 16 && o.text === "JumperB");
  assert.ok(jumpAOp && jumpBOp, "both jumping fighters show their names");
  assert.equal(Number(jumpAOp.wy), floorLine() + 18, "top tag baseline stays floor-tied while jumping");
  assert.equal(Number(jumpBOp.wy), floorLine() + 33, "lower tag baseline stays floor-tied while jumping");
  void jumpA;
  void jumpB;

  // 120 idle frames with new chat lines arriving keep every tag in place.
  resetStage();
  base += 100;
  clock = base;
  const idleFighters = fixtures.map((fx0, i) => {
    const p = spawnFighter("idle" + i, stage.width / 2 - 72 + i * 72, {
      label: fx0.label,
      lastSeen: base + 300 - i * 100,
      arenaProfile: { registered: true, elo: fx0.elo },
      title: fx0.titleKey,
      holdUntil: base + 10_000_000,
    });
    return { p, fx0 };
  });
  const snapshotOf = (list: Op[]) =>
    list
      .filter((o) => o.type === "fillText" && (Number(o.fontPx) === 16 || Number(o.fontPx) === 13))
      .map((o) => `${String(o.text)}@${Number(o.wx).toFixed(2)},${Number(o.wy).toFixed(2)}`)
      .sort();
  const firstIdle = snapshotOf(fullFrame(base));
  for (let frame = 1; frame <= 120; frame++) {
    const t = base + frame * 16;
    const who = idleFighters[frame % idleFighters.length];
    if (who) who.p.lastSeen = t;
    const list = fullFrame(t);
    assert.deepEqual(snapshotOf(list), firstIdle, `tags stay put on idle frame ${frame}`);
  }

  // A walker passing by causes at most one drop and one return.
  resetStage();
  base += 100;
  clock = base;
  const standing = spawnFighter("standing", 900, {
    label: "Standing",
    lastSeen: base + 100,
    holdUntil: base + 10_000_000,
  });
  const walker = spawnFighter("walker", 500, {
    label: "Passerby",
    lastSeen: base + 200,
    holdUntil: base + 10_000_000,
  });
  fullFrame(base); // assign first-frame tag order: the newest walker has priority
  let prevRow: "top" | "lower" | undefined;
  let drops = 0;
  let returns = 0;
  let sawLower = false;
  for (let frame = 0; frame <= 150; frame++) {
    const t = base + 16 + frame * 16;
    walker.x = 500 + frame * 5;
    const list = fullFrame(t);
    const op = list.find(
      (o) => o.type === "fillText" && Number(o.fontPx) === 16 && String(o.text).startsWith("Standing"),
    );
    assert.ok(op, `standing name shows while the walker passes at frame ${frame}`);
    const row: "top" | "lower" = Math.abs(Number(op.wy) - (floorLine() + 18)) <= 0.51 ? "top" : "lower";
    if (row === "lower") sawLower = true;
    if (prevRow === "top" && row === "lower") drops++;
    if (prevRow === "lower" && row === "top") returns++;
    prevRow = row;
    const wOp = list.find(
      (o) => o.type === "fillText" && Number(o.fontPx) === 16 && String(o.text).startsWith("Passerby"),
    );
    assert.ok(wOp, `walker name shows at frame ${frame}`);
    assert.equal(
      overlap(tagBox(op, 16), tagBox(wOp, 16)),
      false,
      `standing and walker tags do not overlap at frame ${frame}`,
    );
    const box = tagBox(op, 16);
    assert.ok(box.lo >= -0.01 && box.hi <= stage.width + 0.01, "standing tag stays on screen");
  }
  assert.ok(sawLower, "the passing walker pushes the standing tag to the lower row");
  assert.ok(drops <= 1, `walker causes at most one move down, got ${drops}`);
  assert.ok(returns <= 1, `walker causes at most one move back, got ${returns}`);
  assert.equal(prevRow, "top", "the standing tag returns to the top row after the walker passes");
  void standing;

  // Outlines are all drawn before fills, and steady frames do not measure text again.
  resetStage();
  base += 100;
  clock = base;
  const unique = [
    { label: "ZuluAlpha123", elo: 1111, titleKey: "owl", titleText: "Night Owl" },
    { label: "YankeeBeta22", elo: 2222, titleKey: "wall", titleText: "Iron Wall" },
  ];
  unique.forEach((fx0, i) => {
    spawnFighter("u" + i, 888 + i * 72, {
      label: fx0.label,
      lastSeen: base + 200 - i * 100,
      arenaProfile: { registered: true, elo: fx0.elo },
      title: fx0.titleKey,
      holdUntil: base + 10_000_000,
    });
  });
  fullFrame(base);
  const steady = fullFrame(base + 16);
  assert.equal(measureCalls, 0, "steady name tag frames call measureText zero times");
  const drawnTexts = new Set(
    steady
      .filter((o) => o.type === "fillText" && (Number(o.fontPx) === 16 || Number(o.fontPx) === 13))
      .map((o) => String(o.text)),
  );
  assert.ok(drawnTexts.size > 0, "names or titles draw on the steady frame");
  let lastStroke = -1;
  let firstFill = Infinity;
  steady.forEach((o, i) => {
    if (!drawnTexts.has(String(o.text))) return;
    if (o.type === "strokeText") lastStroke = Math.max(lastStroke, i);
    if (o.type === "fillText") firstFill = Math.min(firstFill, i);
  });
  assert.ok(lastStroke >= 0 && firstFill < Infinity, "names draw with both outlines and fills");
  assert.ok(lastStroke < firstFill, "every name/title outline is drawn before every coloured letter");
  assert.equal(
    read("src/served/overlay-move.ts").includes("LABEL_ROW"),
    false,
    "LABEL_ROW is gone from overlay-move.ts",
  );
});

// ---------- 6. Docs, changes and tsconfig ----------
test("docs, changes and tsconfig describe the UI fixes", () => {
  const design = read("DESIGN.md");
  const start = design.indexOf("## 6. Overlay");
  const end = design.indexOf("## 7.", start);
  assert.ok(start >= 0 && end > start, "DESIGN.md section 6 exists");
  const section6 = design.slice(start, end);
  const section6Flat = section6.replace(/\s+/g, " ");
  assert.equal(section6.includes("solid dark plate"), false, "DESIGN.md drops the old solid dark plate rule");
  assert.ok(
    section6Flat.includes(
      "Name tags are outlined game text (16 px bold, title 13 px), never a plate. They share two rows under the floor line: a tag in the way slides sideways up to half a fighter, then drops to the title row; a name beats a title. Floating text and dice start above the health numbers, pets and hats.",
    ),
    "DESIGN.md section 6 states the new name tag and floating text rules",
  );
  assert.ok(
    section6Flat.includes("Light is a stepped round pixel glow (drawPixelGlow), never stacked boxes."),
    "DESIGN.md section 6 states the shared pixel glow rule",
  );

  const contracts = read("docs/CONTRACTS.md");
  const contractsFlat = contracts.replace(/\s+/g, " ");
  assert.ok(contracts.includes("overlay-labels.ts"), "docs/CONTRACTS.md lists overlay-labels.ts");
  assert.ok(
    contractsFlat.includes("places name tags: two rows, sideways nudge, stable order"),
    "docs/CONTRACTS.md describes overlay-labels.ts",
  );

  const changes = read("changes/chat-boss.md");
  assert.ok(
    changes.includes(
      "- Fixed: Fighter names stay visible when fighters stand close together, and hit text no longer covers health numbers.",
    ),
    "changes/chat-boss.md has the new Fixed bullet",
  );
  assert.ok(
    changes.split("\n").filter((line) => line.startsWith("- ")).length >= 10,
    "changes/chat-boss.md keeps every existing bullet and adds the Fixed one",
  );
  for (const line of [
    "Chat boss fights: a mod or the broadcaster types `!boss` while live and everyone in chat types `!hit` to beat a giant together before time runs out.",
    "- New: `!boss` (broadcaster or mod, live only) brings a giant to the stream, and everyone types `!hit` to beat it together for PixFray dollars.",
    '- New: The top hitter on a beaten boss wins the "Boss Slayer" title.',
    "- New: Each of the six bosses arrives in its own way, from a golem built out of falling boulders to a serpent that bursts up from below.",
    "- New: `overlay.html?demo=1&arena=1&boss=1` or `boss=<id>` previews a full chat boss fight.",
  ]) {
    assert.ok(changes.includes(line), "changes/chat-boss.md keeps its existing line: " + line);
  }

  assert.ok(existsSync(path.join(root, "tests/overlay-labels.test.ts")), "tests/overlay-labels.test.ts exists");
  // as: tsconfig JSON is read as a plain object to inspect its files/exclude lists
  const nodeDom = JSON.parse(read("tsconfig.node-dom.json")) as { files?: string[] };
  // as: tsconfig JSON is read as a plain object to inspect its files/exclude lists
  const node = JSON.parse(read("tsconfig.node.json")) as { exclude?: string[] };
  assert.ok(
    nodeDom.files?.includes("tests/overlay-labels.test.ts"),
    "tsconfig.node-dom.json includes tests/overlay-labels.test.ts",
  );
  assert.ok(
    node.exclude?.includes("tests/overlay-labels.test.ts"),
    "tsconfig.node.json excludes tests/overlay-labels.test.ts",
  );
});
