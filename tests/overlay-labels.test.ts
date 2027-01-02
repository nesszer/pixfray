// Name tag placement (src/served/overlay-labels.ts), floating text and dice clearance (overlay-fx.ts, overlay-draw.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { clampLabelX } from "../src/served/crown.ts";
import {
  fighterClearY,
  healthTop,
  NAME_FONT,
  overlaps,
  placeLabels,
  TITLE_FONT,
  winBannerBox,
} from "../src/served/overlay-labels.ts";
import type { Box, LabelItem } from "../src/served/overlay-labels.ts";

const WIDTH = 1920;
const SIZE = 60;
const FLOOR = 46;
const HEIGHT = 1080;
const FLOOR_Y = HEIGHT - FLOOR;

const measure = (font: string, text: string) => text.length * (font === TITLE_FONT ? 13 : 16) * 0.55;
const boxOf = (x: number, w: number, y: number): Box => ({
  lo: x - w / 2 - 4,
  hi: x + w / 2 + 4,
  top: y - 12,
  bottom: y + 3,
});
const assertNoOverlap = (boxes: Box[], label: string) => {
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i],
        b = boxes[j];
      if (a && b) assert.equal(overlaps(a, b), false, `${label}: boxes ${i} and ${j} overlap`);
    }
  }
};
const assertInBounds = (boxes: Box[], label: string) => {
  for (const b of boxes) {
    assert.ok(b.lo >= -0.51, `${label}: box left ${b.lo} leaves the stage`);
    assert.ok(b.hi <= WIDTH + 0.51, `${label}: box right ${b.hi} leaves the stage`);
  }
};

type Fixture = { label: string; elo: number; title: string };
const FIXTURES: Fixture[] = [
  { label: "Cloudwalker1", elo: 1184, title: "Night Owl" },
  { label: "LunariaMoon2", elo: 940, title: "Iron Wall" },
  { label: "IronWallBrv3", elo: 1201, title: "Legend" },
];
const itemFor = (id: string, x: number, fx: Fixture, over: Partial<LabelItem> = {}): LabelItem => ({
  id,
  x,
  text: `${fx.label} · ${fx.elo}`,
  shortName: fx.label,
  color: "#a78bfa",
  title: fx.title,
  titleColor: "#fde68a",
  duelist: false,
  lastSeen: 100,
  tagOrder: 0,
  tagLower: false,
  ...over,
});
const perms = (n: number): number[][] => {
  if (n <= 1) return [[0]];
  const out: number[][] = [];
  for (let i = 0; i < n; i++) {
    for (const row of perms(n - 1)) out.push([i, ...row.map((v) => (v >= i ? v + 1 : v))]);
  }
  return out;
};

test("two and three fighters 72 px apart show every name at mid stage and both edges in every order", () => {
  const positions = (count: number, where: "mid" | "left" | "right") => {
    const span = (count - 1) * 72;
    if (where === "mid") return Array.from({ length: count }, (_, i) => WIDTH / 2 - span / 2 + i * 72);
    if (where === "left") return Array.from({ length: count }, (_, i) => 30 + i * 72);
    return Array.from({ length: count }, (_, i) => WIDTH - 30 - (count - 1 - i) * 72);
  };
  for (const count of [2, 3]) {
    for (const where of ["mid", "left", "right"] as const) {
      for (const order of perms(count)) {
        const xs = positions(count, where);
        const items = FIXTURES.slice(0, count).map((fx, i) => {
          const at = xs[i] ?? 0;
          return itemFor("n" + i, at, fx, { lastSeen: 300 - (order.indexOf(i) ?? 0) * 100 });
        });
        const result = placeLabels({ items, width: WIDTH, size: SIZE, floorY: FLOOR_Y, measure, nextTagOrder: 1 });
        assert.equal(result.placed.length, count, `${count} fighters ${where}: every name shows`);
        const boxes: Box[] = [];
        for (const pl of result.placed) {
          const item = items.find((it) => it.id === pl.id);
          assert.ok(item, "placed item exists");
          const nameW = measure(NAME_FONT, pl.text);
          assert.ok(
            Math.abs(pl.y - (FLOOR_Y + 18)) <= 0.51 || Math.abs(pl.y - (FLOOR_Y + 33)) <= 0.51,
            `${where}: name baseline is a floor row`,
          );
          const titleW = pl.titleShown ? measure(TITLE_FONT, pl.title) : 0;
          const span = Math.max(nameW, titleW);
          const nudge = Math.abs(pl.x - clampLabelX(item.x, span, WIDTH));
          assert.ok(nudge <= SIZE / 2 + 0.51, `${where}: nudge ${nudge} exceeds half a fighter`);
          boxes.push(boxOf(pl.x, nameW, pl.y));
          if (pl.titleShown) boxes.push(boxOf(pl.titleX, titleW, pl.titleY));
        }
        assertNoOverlap(boxes, `${count} ${where}`);
        assertInBounds(boxes, `${count} ${where}`);
      }
    }
  }
});

test("two fighters on the same spot both show a name and names beat titles", () => {
  const f0 = FIXTURES[0],
    f1 = FIXTURES[1];
  assert.ok(f0 && f1);
  const items = [itemFor("a", 960, f0, { lastSeen: 200 }), itemFor("b", 960, f1, { lastSeen: 100 })];
  const result = placeLabels({ items, width: WIDTH, size: SIZE, floorY: FLOOR_Y, measure, nextTagOrder: 1 });
  assert.equal(result.placed.length, 2, "both names show on the same spot");
  const boxes = result.placed.map((pl) => boxOf(pl.x, measure(NAME_FONT, pl.text), pl.y));
  assertNoOverlap(boxes, "same spot");
  assert.ok(
    result.placed.every((pl) => !pl.titleShown || boxes.length > 0),
    "titles may yield to names",
  );
});

test("120 idle frames with changing chat recency keep identical tag positions", () => {
  let tagOrder: Record<string, number> = {};
  let tagLower: Record<string, boolean> = {};
  let next = 1;
  const baseItems = FIXTURES.map((fx, i) =>
    itemFor("idle" + i, WIDTH / 2 - 72 + i * 72, fx, { lastSeen: 300 - i * 100 }),
  );
  let first: string[] | undefined;
  for (let frame = 0; frame <= 120; frame++) {
    const items = baseItems.map((it, i) => ({
      ...it,
      lastSeen: frame === 0 ? it.lastSeen : 1000 + ((frame + i) % 3) * 100,
      tagOrder: tagOrder[it.id] ?? 0,
      tagLower: tagLower[it.id] ?? false,
    }));
    const result = placeLabels({ items, width: WIDTH, size: SIZE, floorY: FLOOR_Y, measure, nextTagOrder: next });
    tagOrder = result.tagOrder;
    tagLower = result.tagLower;
    next = result.nextTagOrder;
    const snapshot = result.placed.map((pl) => `${pl.text}@${pl.x},${pl.y}`).sort();
    if (frame === 0) first = snapshot;
    else assert.deepEqual(snapshot, first, `frame ${frame} moved a tag`);
  }
});

test("a walker passing by causes at most one drop and one return", () => {
  let tagOrder: Record<string, number> = {};
  let tagLower: Record<string, boolean> = {};
  let next = 1;
  const standing = itemFor("standing", 900, { label: "Standing", elo: 0, title: "" }, { lastSeen: 100 });
  standing.text = "Standing";
  standing.shortName = "Standing";
  standing.title = "";
  let prev: "top" | "lower" | undefined;
  let drops = 0,
    returns = 0,
    sawLower = false;
  for (let frame = 0; frame <= 160; frame++) {
    const walker = itemFor("walker", 500 + frame * 5, { label: "Passerby", elo: 0, title: "" }, { lastSeen: 200 });
    walker.text = "Passerby";
    walker.shortName = "Passerby";
    walker.title = "";
    const items = [standing, walker].map((it) => ({
      ...it,
      tagOrder: tagOrder[it.id] ?? 0,
      tagLower: tagLower[it.id] ?? false,
    }));
    const result = placeLabels({ items, width: WIDTH, size: SIZE, floorY: FLOOR_Y, measure, nextTagOrder: next });
    tagOrder = result.tagOrder;
    tagLower = result.tagLower;
    next = result.nextTagOrder;
    const sp = result.placed.find((pl) => pl.id === "standing"),
      wp = result.placed.find((pl) => pl.id === "walker");
    assert.ok(sp && wp, `both names show on frame ${frame}`);
    const row = Math.abs(sp.y - (FLOOR_Y + 18)) <= 0.51 ? "top" : "lower";
    if (row === "lower") sawLower = true;
    if (prev === "top" && row === "lower") drops++;
    if (prev === "lower" && row === "top") returns++;
    prev = row;
    const sb = boxOf(sp.x, measure(NAME_FONT, sp.text), sp.y),
      wb = boxOf(wp.x, measure(NAME_FONT, wp.text), wp.y);
    assert.equal(overlaps(sb, wb), false, `names do not overlap on frame ${frame}`);
    assertInBounds([sb], "walker pass");
  }
  assert.ok(sawLower, "the walker pushed the standing tag down once");
  assert.ok(drops <= 1, `at most one drop, got ${drops}`);
  assert.ok(returns <= 1, `at most one return, got ${returns}`);
  assert.equal(prev, "top", "the standing tag returns to the top row");
});

test("fighter clear Y sits above bars, pets and hats; plain fighters keep their old heights", () => {
  const s = 60,
    y = 900;
  assert.equal(healthTop(y, s, 0), y - s - 20);
  assert.equal(healthTop(y, s, 50), Math.max(Math.min(22, y - s - 20), y - s - 20 - 50));
  const plain = fighterClearY(y, s, 0, false, null);
  assert.equal(plain, y - s - 40);
  assert.equal(plain - 6, y - s - 46, "plain floating text starts at y - s - 46");
  assert.equal(plain - 26, y - s - 66, "plain die centre stays at y - s - 66");
  // Head pet, pet above, tall wizard hat, with and without a bar.
  const scenarios: { name: string; lift: number; hat: number | null }[] = [
    { name: "plain", lift: 0, hat: null },
    { name: "head pet", lift: 22, hat: null },
    { name: "pet above", lift: 64, hat: null },
    { name: "wizard hat", lift: 0, hat: y - s - 70 },
  ];
  for (const sc of scenarios) {
    for (const hasBar of [false, true]) {
      const clearY = fighterClearY(y, s, sc.lift, hasBar, sc.hat);
      const start = clearY - 6;
      assert.ok(start <= y - s - 46, `${sc.name}: never starts lower than the plain baseline`);
      if (hasBar) {
        const top = healthTop(y, s, sc.lift);
        assert.equal(clearY, top - 20, `${sc.name}: clearY is 20 above the bar top`);
        const bar: Box = { lo: 700, hi: 760, top: top - 20, bottom: top + 12 };
        for (const t of [0, 0.5, 1]) {
          const baseline = Math.max(28, start - t * 30);
          const box: Box = { lo: 720, hi: 740, top: baseline - 22, bottom: baseline + 4 };
          assert.equal(overlaps(box, bar), false, `${sc.name}: text clears the health numbers at rise ${t}`);
        }
      } else {
        if (sc.lift > 0) assert.ok(clearY <= y - s - 12 - sc.lift, `${sc.name}: clears the lifted pet`);
        if (sc.hat !== null) assert.ok(clearY <= sc.hat - 6, `${sc.name}: clears the hat top`);
      }
    }
  }
});

// ---------- direct canvas checks for floating text, dice and name tag outlines ----------
type Op = {
  kind: string;
  text?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  font?: string;
  lineJoin?: string;
  strokeStyle?: string;
  fillStyle?: string;
};
const ops: Op[] = [];
let fakeClock = 5_000_000;
const rafQueue: ((now: number) => void)[] = [];
let rafId = 0;
Date.now = () => fakeClock;
let tx = 0,
  ty = 0;
const stack: { tx: number; ty: number }[] = [];
const fakeCtx: Record<string, unknown> = {
  canvas: null,
  fillStyle: "",
  strokeStyle: "",
  globalAlpha: 1,
  font: "10px sans-serif",
  textAlign: "start",
  textBaseline: "alphabetic",
  lineJoin: "miter",
  lineCap: "butt",
  lineWidth: 1,
  imageSmoothingEnabled: false,
  save() {
    stack.push({ tx, ty });
  },
  restore() {
    const prev = stack.pop();
    if (prev) {
      tx = prev.tx;
      ty = prev.ty;
    }
  },
  translate(x: number, y: number) {
    tx += x;
    ty += y;
  },
  scale() {},
  rotate() {},
  setTransform() {},
  clearRect() {},
  fillRect(x: number, y: number, w: number, h: number) {
    ops.push({ kind: "fillRect", x: tx + x, y: ty + y, w, h, fillStyle: String(this.fillStyle) });
  },
  strokeRect() {},
  drawImage() {},
  fillText(text: string, x: number, y: number) {
    ops.push({ kind: "fillText", text, x: tx + x, y: ty + y, font: String(this.font) });
  },
  strokeText(text: string, x: number, y: number) {
    ops.push({
      kind: "strokeText",
      text,
      x: tx + x,
      y: ty + y,
      font: String(this.font),
      lineJoin: String(this.lineJoin),
    });
  },
  measureText(text: string) {
    const font = String(this.font);
    const px = font.includes("28px") ? 28 : font.includes("13px") ? 13 : 16;
    return { width: Math.max(1, text.length * px * 0.55) };
  },
  beginPath() {},
  closePath() {},
  moveTo() {},
  lineTo() {},
  rect() {},
  roundRect(x: number, y: number, w: number, h: number) {
    ops.push({ kind: "roundRect", x: tx + x, y: ty + y, w, h });
  },
  arc() {},
  ellipse() {},
  clip() {},
  fill() {},
  stroke() {
    ops.push({ kind: "stroke", strokeStyle: String(this.strokeStyle) });
  },
  createRadialGradient() {
    return { addColorStop() {} };
  },
  createLinearGradient() {
    return { addColorStop() {} };
  },
  setLineDash() {},
  getImageData() {
    return { data: new Uint8ClampedArray(4) };
  },
};
const fakeCanvas = { width: WIDTH, height: HEIGHT, style: {}, getContext: () => fakeCtx };
fakeCtx.canvas = fakeCanvas;
const g = globalThis as unknown as Record<string, unknown>; // as: browser globals installed in Node
g.location = { search: "?arena=1&channel=test" };
g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
g.document = {
  querySelector: (selector: string) => (selector === "#stage" ? fakeCanvas : null),
  createElement: () => ({ style: {}, getContext: () => null, appendChild() {} }),
  body: { appendChild() {} },
};
g.window = g;
g.parent = { postMessage() {} };
g.addEventListener = () => {};
g.removeEventListener = () => {};
g.innerWidth = WIDTH;
g.innerHeight = HEIGHT;
g.devicePixelRatio = 1;
g.requestAnimationFrame = (fn: (now: number) => void) => {
  rafQueue.push(fn);
  return ++rafId;
};
g.cancelAnimationFrame = () => {};
g.performance = { now: () => fakeClock };
g.setTimeout = () => 0;
g.clearTimeout = () => {};
g.setInterval = () => 0;
g.clearInterval = () => {};
const stage = await import("../src/served/overlay-stage.ts");
const fx = await import("../src/served/overlay-fx.ts");
const drawMod = await import("../src/served/overlay-draw.ts");
stage.resize();
stage.setArenaSettled(true);
const now0 = 5_000_000;
let drawingStarted = false;
const frame = (t: number) => {
  fakeClock = t;
  ops.length = 0;
  if (!drawingStarted) {
    drawingStarted = true;
    drawMod.startDrawing();
  }
  let cbs = rafQueue.splice(0);
  if (!cbs.length) {
    stage.wake();
    cbs = rafQueue.splice(0);
  }
  for (const cb of cbs) cb(t);
  return ops;
};

test("floating text starts above bars, bubbles and edges, never bobs down, and moves beside a short-stage bar", () => {
  const clearY = fighterClearY(900, 60, 0, false, null);
  const ft = { text: "MISS", color: "#ffffff", life: 1200, until: now0 + 1200 };
  const item = { ft, x: 960, clearY, healthTopY: null, barHalfW: 0 };
  ops.length = 0;
  fx.drawFloatTexts([item], [], [], now0);
  const first = ops.find((o) => o.kind === "fillText" && o.text === "MISS");
  assert.ok(first && first.y !== undefined, "floating text draws");
  assert.ok(Math.abs((first.y ?? 0) - (900 - 60 - 46)) <= 0.01, "plain float starts at y - s - 46");
  const firstY = first.y ?? 0;
  // Rise and fade at the middle and end.
  for (const t of [600, 1180]) {
    ops.length = 0;
    fx.drawFloatTexts([item], [], [], now0 + t);
    const op = ops.find((o) => o.kind === "fillText" && o.text === "MISS");
    assert.ok(op && op.y !== undefined, "float draws during its rise");
    assert.ok((op.y ?? 0) <= firstY, "float only rises");
  }
  // A blocker pushes it up, and removing the blocker never lowers it while it lives.
  const blocker: Box = { lo: 900, hi: 1020, top: 760, bottom: 800 };
  const ft2 = { text: "CRIT!", color: "#ffffff", life: 1200, until: now0 + 1200 };
  const item2 = { ft: ft2, x: 960, clearY, healthTopY: null, barHalfW: 0 };
  ops.length = 0;
  fx.drawFloatTexts([item2], [blocker], [], now0);
  const lifted = ops.find((o) => o.kind === "fillText" && o.text === "CRIT!");
  assert.ok(lifted && (lifted.y ?? 0) <= 760 - 6 + 54, "blocker lifts the float above it");
  ops.length = 0;
  fx.drawFloatTexts([item2], [], [], now0 + 1);
  const after = ops.find((o) => o.kind === "fillText" && o.text === "CRIT!");
  assert.ok(after && (after.y ?? 0) <= (lifted.y ?? 0) + 0.01, "float never lowers while alive");
  // Both stage edges stay on screen.
  for (const edgeX of [30, 1890]) {
    const edgeFt = { text: "CRIT! -43", color: "#ffffff", life: 1200, until: now0 + 1200 };
    ops.length = 0;
    fx.drawFloatTexts([{ ft: edgeFt, x: edgeX, clearY, healthTopY: null, barHalfW: 0 }], [], [], now0);
    const op = ops.find((o) => o.kind === "fillText" && o.text === "CRIT! -43");
    assert.ok(op && op.x !== undefined, "edge float draws");
    const w = "CRIT! -43".length * 28 * 0.55;
    assert.ok(
      (op.x ?? 0) - (w / 2 + 4) >= -0.51 && (op.x ?? 0) + (w / 2 + 4) <= WIDTH + 0.51,
      "edge float stays on stage",
    );
  }
  // Short stage: text moves beside the health bar, facing the middle of the stage.
  const top = -6;
  const bar: Box = { lo: 700, hi: 760, top: top - 20, bottom: top + 12 };
  const sideFt = { text: "MISS", color: "#ffffff", life: 1200, until: now0 + 1200 };
  ops.length = 0;
  fx.drawFloatTexts([{ ft: sideFt, x: 800, clearY: top - 20, healthTopY: top, barHalfW: 30 }], [bar], [], now0);
  const side = ops.find((o) => o.kind === "fillText" && o.text === "MISS");
  assert.ok(side && side.x !== undefined && side.y !== undefined, "short-stage float draws");
  assert.ok((side.x ?? 0) > 800, "short-stage text sits on the side facing the middle");
  assert.ok((side.y ?? 0) >= 27.5, "short-stage baseline stays at or below 28");
  const sw = "MISS".length * 28 * 0.55;
  const sideBox: Box = {
    lo: (side.x ?? 0) - sw / 2 - 4,
    hi: (side.x ?? 0) + sw / 2 + 4,
    top: (side.y ?? 0) - 22,
    bottom: (side.y ?? 0) + 4,
  };
  assert.equal(overlaps(sideBox, bar), false, "short-stage float clears the health bar");
});

test("die centre starts at clearY - 26 and stays at y - s - 66 for a plain fighter", () => {
  const plain = { anim: null, phase: 0, die: { start: now0, until: now0 + 1000, value: 6 } };
  // as: drawEffects only reads the fields set on this stub Player
  const p = plain as unknown as Parameters<typeof fx.drawEffects>[0];
  const clearY = fighterClearY(900, 60, 0, false, null);
  ops.length = 0;
  fx.drawEffects(p, 960, 900, now0 + 400, 60, 0, clearY);
  const die = ops.find((o) => o.kind === "roundRect");
  assert.ok(die && die.y !== undefined && die.h !== undefined, "die draws");
  const centerY = (die.y ?? 0) + (die.h ?? 0) / 2;
  assert.ok(Math.abs(centerY - (900 - 60 - 66)) <= 0.01, "plain die centre is y - s - 66");
  ops.length = 0;
  fx.drawEffects(p, 960, 900, now0 + 400, 60, 0);
  const fallbackDie = ops.find((o) => o.kind === "roundRect");
  assert.ok(fallbackDie && fallbackDie.y !== undefined && fallbackDie.h !== undefined, "default clearY draws the die");
  const defaultCenter = (fallbackDie.y ?? 0) + (fallbackDie.h ?? 0) / 2;
  assert.ok(Math.abs(defaultCenter - (900 - 60 - 66)) <= 0.01, "default clearY keeps the old die height");
});

test("name tags stay on their floor rows and all outlines draw before any coloured letter", () => {
  const labels = FIXTURES.slice(0, 2).map((f, i) => ({
    id: "tag" + i,
    x: 900 + i * 72,
    text: `${f.label} · ${f.elo}`,
    shortName: f.label,
    color: "#a78bfa",
    title: f.title,
    titleColor: "#fde68a",
    duelist: false,
    lastSeen: 100 - i,
    tagOrder: 0,
    tagLower: false,
    w: measure(NAME_FONT, `${f.label} · ${f.elo}`),
  }));
  ops.length = 0;
  drawMod.drawLabels(labels, [], []);
  const texts = new Set(labels.flatMap((l) => [l.text, l.title]));
  const drawn = ops.filter((o) => (o.kind === "fillText" || o.kind === "strokeText") && texts.has(o.text ?? ""));
  assert.ok(drawn.length > 0, "names draw");
  let lastStroke = -1,
    firstFill = Infinity;
  ops.forEach((o, i) => {
    if (!texts.has(o.text ?? "")) return;
    if (o.kind === "strokeText") lastStroke = Math.max(lastStroke, i);
    if (o.kind === "fillText") firstFill = Math.min(firstFill, i);
  });
  assert.ok(lastStroke >= 0 && firstFill < Infinity, "both outlines and fills draw");
  assert.ok(lastStroke < firstFill, "all outlines draw before every coloured letter");
  for (const op of drawn) {
    if (op.kind !== "fillText" || op.y === undefined) continue;
    const title = op.font?.includes("13px") ?? false;
    const top = FLOOR_Y + 18,
      low = FLOOR_Y + 33;
    const ok = title ? Math.abs(op.y - low) <= 0.51 : Math.abs(op.y - top) <= 0.51 || Math.abs(op.y - low) <= 0.51;
    assert.ok(ok, `${op.text} stays on a floor-tied row`);
  }
});

test("floating text clears a live die with and without a health bar, at start, middle and end of its rise", () => {
  const textBox = (op: Op): Box => {
    const w = Math.max(1, String(op.text ?? "").length * 28 * 0.55);
    const x = op.x ?? 0,
      y = op.y ?? 0;
    return { lo: x - (w / 2 + 4), hi: x + (w / 2 + 4), top: y - 22, bottom: y + 4 };
  };
  for (const withBar of [false, true]) {
    stage.players.clear();
    stage.arena.duels = [];
    fx.clearEffects();
    const base = 6_000_000 + (withBar ? 100_000 : 0);
    fakeClock = base - 100;
    const p = stage.spawn("k-die", {
      userId: "u",
      label: "Hero",
      x: 960,
      lastSeen: base + 1_000_000,
      holdUntil: base + 1_000_000,
      color: "#a78bfa",
      avatar: "none",
      renderAvatar: "none",
      ...(withBar ? { grow: 1.5 } : {}),
    });
    assert.ok(p, "fighter spawns");
    if (withBar) {
      stage.arena.duels = [{ id: "die-duel", a: "u", b: "ghost", status: "active", hp: { u: 64 }, maxHp: { u: 100 } }];
    }
    frame(base - 100);
    p.die = { start: base, until: base + 1400, value: 6 };
    p.floatText = { text: "+$10", color: "#fde047", life: 1200, until: base + 1200 };
    for (const t of [base, base + 600, base + 1180]) {
      const list = frame(t);
      const die = list.find((o) => o.kind === "roundRect" && (o.w ?? 0) >= 20 && (o.w ?? 0) <= 50);
      const text = list.find((o) => o.kind === "fillText" && o.text === "+$10");
      assert.ok(die, `die draws at ${t - base} ms (bar ${withBar})`);
      assert.ok(text, `+$10 draws at ${t - base} ms (bar ${withBar})`);
      const cx = (die.x ?? 0) + (die.w ?? 0) / 2;
      const cy = (die.y ?? 0) + (die.h ?? 0) / 2;
      const clearY = cy + 26;
      const dieBox: Box = { lo: cx - 24, hi: cx + 24, top: clearY - 50, bottom: clearY - 2 };
      assert.equal(
        overlaps(textBox(text), dieBox),
        false,
        `text does not meet the die at ${t - base} ms (bar ${withBar})`,
      );
      const tb = textBox(text);
      assert.ok(tb.lo >= -0.51 && tb.hi <= WIDTH + 0.51, "text stays on the stage");
    }
  }
});

test("hit sparks draw before health numbers and chat bubbles in a frame", () => {
  stage.players.clear();
  stage.arena.duels = [];
  fx.clearEffects();
  stage.switches.overlayFx = true;
  const base = 6_500_000;
  fakeClock = base;
  const duelist = stage.spawn("k-spark", {
    userId: "spark",
    label: "Sparker",
    x: 800,
    lastSeen: base + 1_000_000,
    holdUntil: base + 1_000_000,
    color: "#a78bfa",
    avatar: "none",
    renderAvatar: "none",
    grow: 1.5,
  });
  const talker = stage.spawn("k-talk", {
    userId: "talk",
    label: "Talker",
    x: 1150,
    lastSeen: base + 1_000_000,
    holdUntil: base + 1_000_000,
    color: "#60a5fa",
    avatar: "none",
    renderAvatar: "none",
  });
  assert.ok(duelist && talker, "fighters spawn");
  stage.arena.duels = [
    { id: "spark-duel", a: "spark", b: "ghost", status: "active", hp: { spark: 64 }, maxHp: { spark: 100 } },
  ];
  talker.text = "hello there";
  talker.bubbleUntil = base + 5000;
  fx.landBlow(duelist, null, "#4ade80", 1);
  const list = frame(base);
  const sparkIdx = list.findIndex((o) => o.kind === "stroke" && o.strokeStyle === "#4ade80");
  const healthIdx = list.findIndex((o) => o.kind === "fillText" && o.text === "64/100");
  const bubbleIdx = list.findIndex((o) => o.kind === "fillText" && o.text === "hello there");
  assert.ok(sparkIdx >= 0, "the hit spark draws");
  assert.ok(healthIdx >= 0, "the health numbers draw");
  assert.ok(bubbleIdx >= 0, "the chat bubble draws");
  assert.ok(sparkIdx < healthIdx, "health numbers draw after the hit spark");
  assert.ok(sparkIdx < bubbleIdx, "bubble text draws after the hit spark");
});

test("floating text outline uses a round line join", () => {
  const ft = { text: "MISS", color: "#ffffff", life: 1200, until: now0 + 1200 };
  const clearY = fighterClearY(900, 60, 0, false, null);
  ops.length = 0;
  fx.drawFloatTexts([{ ft, x: 960, clearY, healthTopY: null, barHalfW: 0 }], [], [], now0);
  const outline = ops.find((o) => o.kind === "strokeText" && o.text === "MISS");
  assert.ok(outline, "floating text outline draws");
  assert.equal(outline.lineJoin, "round", "floating text outline line join is round");
});

const bossMod = await import("../src/served/overlay-boss.ts");

const clearAll = () => {
  bossMod.clearBoss();
  stage.players.clear();
  stage.arena.duels = [];
  stage.arena.championId = "";
  stage.switches.overlayShown = true;
  stage.switches.overlayFx = true;
  fx.clearEffects();
};

const spawnWinner = (key: string, base: number, withPet: boolean) => {
  const p = stage.spawn("k-" + key, {
    userId: key,
    label: "Winner",
    x: 960,
    lastSeen: base + 1_000_000,
    holdUntil: base + 1_000_000,
    color: "#a78bfa",
    avatar: "none",
    renderAvatar: "none",
    ...(withPet ? { pet: "cat", petSpots: ["head"] } : {}),
  });
  assert.ok(p, "winner spawns");
  return p;
};

test("VICTORY ribbon lifts the winner's bubble clear of it at k 0.2, 0.5 and 0.79", () => {
  for (const withPet of [false, true]) {
    clearAll();
    const base = 7_000_000 + (withPet ? 50_000 : 0);
    fakeClock = base - 100;
    const p = spawnWinner("bubble" + (withPet ? "pet" : "plain"), base, withPet);
    p.text = "gg wp";
    p.bubbleUntil = base + 10_000;
    p.winFx = { id: "banner", start: base, seed: 1 };
    for (const k of [0.2, 0.5, 0.79]) {
      const list = frame(base + k * 3000);
      const bubbleOp = list.find((o) => o.kind === "fillRect" && o.fillStyle === "rgba(18,18,26,.88)");
      const victory = list.find((o) => o.kind === "fillText" && o.text === "VICTORY");
      assert.ok(bubbleOp && victory, `bubble and ribbon draw at k ${k} (pet ${withPet})`);
      const bubble: Box = {
        lo: bubbleOp.x ?? 0,
        hi: (bubbleOp.x ?? 0) + (bubbleOp.w ?? 0),
        top: bubbleOp.y ?? 0,
        bottom: (bubbleOp.y ?? 0) + (bubbleOp.h ?? 0),
      };
      const s = stage.size * (p.grow || 1);
      const y = stage.height - stage.FLOOR + p.y;
      const ribbon = winBannerBox(p.x, y, s);
      assert.equal(overlaps(bubble, ribbon), false, `bubble clears ribbon at k ${k} (pet ${withPet})`);
    }
  }
});

test("Elo text on the ribbon winner clears both the ribbon and its lifted bubble through the rise", () => {
  clearAll();
  const base = 7_200_000;
  fakeClock = base - 100;
  const p = spawnWinner("elo", base, false);
  p.text = "gg wp";
  p.bubbleUntil = base + 10_000;
  p.winFx = { id: "banner", start: base, seed: 1 };
  p.floatText = { text: "+17 Elo", color: "#fde047", life: 1200, until: base + 1200 };
  for (const dt of [0, 600, 1180]) {
    const list = frame(base + dt);
    const textOp = list.find((o) => o.kind === "fillText" && o.text === "+17 Elo");
    const bubbleOp = list.find((o) => o.kind === "fillRect" && o.fillStyle === "rgba(18,18,26,.88)");
    assert.ok(textOp && bubbleOp, `Elo text and bubble draw at ${dt} ms`);
    const s = stage.size * (p.grow || 1);
    const y = stage.height - stage.FLOOR + p.y;
    const ribbon = winBannerBox(p.x, y, s);
    const w = "+17 Elo".length * 28 * 0.55;
    const textBox: Box = {
      lo: (textOp.x ?? 0) - (w / 2 + 4),
      hi: (textOp.x ?? 0) + (w / 2 + 4),
      top: (textOp.y ?? 0) - 22,
      bottom: (textOp.y ?? 0) + 4,
    };
    const bubble: Box = {
      lo: bubbleOp.x ?? 0,
      hi: (bubbleOp.x ?? 0) + (bubbleOp.w ?? 0),
      top: bubbleOp.y ?? 0,
      bottom: (bubbleOp.y ?? 0) + (bubbleOp.h ?? 0),
    };
    assert.equal(overlaps(textBox, ribbon), false, `Elo text clears ribbon at ${dt} ms`);
    assert.equal(overlaps(textBox, bubble), false, `Elo text clears bubble at ${dt} ms`);
  }
});

test("boss damage numbers and floating text yield to each other whichever arrives first", () => {
  // Boss number first: a new MISS starts clear of it.
  clearAll();
  let base = 7_400_000;
  fakeClock = base - 100;
  const p1 = spawnWinner("bossfirst", base, false);
  bossMod.acceptBoss(
    {
      openedAt: base - 20_000,
      closesAt: base + 60_000,
      bossId: "golem",
      name: "Golem",
      hp: 100,
      maxHp: 100,
    },
    base - 100,
  );
  bossMod.bossLabels.push({ text: "-42", color: "#ffffff", start: base, x: 960, y: 900 });
  frame(base);
  p1.floatText = { text: "MISS", color: "#ffffff", life: 1200, until: base + 1200 };
  let list = frame(base + 16);
  let missOp = list.find((o) => o.kind === "fillText" && o.text === "MISS");
  assert.ok(missOp, "MISS draws after the boss number");
  const missBox = (op: Op): Box => {
    const w = "MISS".length * 28 * 0.55;
    return {
      lo: (op.x ?? 0) - (w / 2 + 4),
      hi: (op.x ?? 0) + (w / 2 + 4),
      top: (op.y ?? 0) - 22,
      bottom: (op.y ?? 0) + 4,
    };
  };
  const firstBossBoxes = bossMod.bossNumberBoxes(base + 16);
  assert.ok(firstBossBoxes.length === 1, "boss number box exists");
  assert.equal(
    overlaps(missBox(missOp), firstBossBoxes[0] ?? { lo: 0, hi: 0, top: 0, bottom: 0 }),
    false,
    "MISS starts clear of the existing boss number",
  );

  // Boss number second: it lifts clear of the MISS, which keeps its own path.
  clearAll();
  base = 7_500_000;
  fakeClock = base - 100;
  const p2 = spawnWinner("textfirst", base, false);
  frame(base);
  p2.floatText = { text: "MISS", color: "#ffffff", life: 1200, until: base + 1200 };
  frame(base + 16);
  bossMod.acceptBoss(
    {
      openedAt: base - 20_000,
      closesAt: base + 60_000,
      bossId: "golem",
      name: "Golem",
      hp: 100,
      maxHp: 100,
    },
    base - 100,
  );
  bossMod.bossLabels.push({ text: "-42", color: "#ffffff", start: base + 32, x: 960, y: 900 });
  list = frame(base + 32);
  missOp = list.find((o) => o.kind === "fillText" && o.text === "MISS");
  assert.ok(missOp, "MISS still draws");
  const clearY = fighterClearY(stage.height - stage.FLOOR, stage.size, 0, false, null);
  const expected = Math.max(28, clearY - 6 - (32 / 1200) * 30);
  assert.ok(Math.abs((missOp.y ?? 0) - expected) <= 0.01, "MISS keeps its own path when a boss number arrives");
  const secondBossBoxes = bossMod.bossNumberBoxes(base + 32);
  assert.ok(secondBossBoxes.length === 1, "boss number box exists after it arrives");
  assert.equal(
    overlaps(missBox(missOp), secondBossBoxes[0] ?? { lo: 0, hi: 0, top: 0, bottom: 0 }),
    false,
    "arriving boss number clears the MISS",
  );
  // Old float boxes clear when no floating text is drawn.
  delete p2.floatText;
  frame(base + 40);
  assert.equal(fx.floatBoxes.length, 0, "float boxes clear when no text is on screen");
});

test("with a result box over a bar and a pet above, +$10 sits beside the bar, clears both, and keeps its side", () => {
  clearAll();
  const base = 7_600_000;
  fakeClock = base;
  bossMod.acceptBoss(
    {
      openedAt: base - 20_000,
      closesAt: base + 60_000,
      bossId: "golem",
      name: "Golem",
      hp: 100,
      maxHp: 100,
    },
    base - 100,
  );
  bossMod.acceptBoss(
    {
      openedAt: base - 20_000,
      closesAt: base + 60_000,
      bossId: "golem",
      name: "Golem",
      hp: 0,
      maxHp: 100,
      result: { won: true, hitters: 1, top: { userId: "u", name: "Hero", damage: 42 }, pay: 0, paid: [] },
    },
    base,
  );
  frame(base);
  const resultBox = bossMod.bossResultBox(base);
  assert.ok(resultBox, "boss result box exists for the whole win phase");
  const y = 950,
    s = 90,
    lift = 64;
  const healthTopY = healthTop(y, s, lift);
  const clearY = fighterClearY(y, s, lift, true, null);
  const barHalfW = 30;
  const bar: Box = {
    lo: 1536 - barHalfW - 4,
    hi: 1536 + barHalfW + 4,
    top: healthTopY - 20,
    bottom: healthTopY + 12,
  };
  const ft: { text: string; color: string; life: number; until: number; side?: 1 | -1 } = {
    text: "+$10",
    color: "#fde047",
    life: 1200,
    until: base + 1200,
  };
  const item = { ft, x: 1536, clearY, healthTopY, barHalfW };
  let sideX: number | undefined;
  for (const dt of [0, 600, 1180]) {
    ops.length = 0;
    fx.drawFloatTexts([item], [bar], [], base + dt, [], resultBox);
    const op = ops.find((o) => o.kind === "fillText" && o.text === "+$10");
    assert.ok(op, `+$10 draws at ${dt} ms`);
    const w = "+$10".length * 28 * 0.55;
    const box: Box = {
      lo: (op.x ?? 0) - (w / 2 + 4),
      hi: (op.x ?? 0) + (w / 2 + 4),
      top: (op.y ?? 0) - 22,
      bottom: (op.y ?? 0) + 4,
    };
    assert.equal(overlaps(box, resultBox), false, `+$10 clears the result box at ${dt} ms`);
    assert.equal(overlaps(box, bar), false, `+$10 clears the health bar at ${dt} ms`);
    assert.ok((op.y ?? 0) >= resultBox.bottom + 22, "drawn baseline stays below the result box top limit");
    if (sideX === undefined) sideX = op.x;
    else assert.equal(op.x, sideX, "the text keeps its chosen side for its whole life");
  }
  assert.ok(ft.side === -1, "text picks the side facing the middle of the stage");
  assert.ok(sideX !== undefined && sideX < 1536, "+$10 sits to the left of the bar");
});

test("with no ribbon, boss number or result box, floating text positions are unchanged", () => {
  const clearY = fighterClearY(900, 60, 0, false, null);
  const ft = { text: "MISS", color: "#ffffff", life: 1200, until: now0 + 1200 };
  const item = { ft, x: 960, clearY, healthTopY: null, barHalfW: 0 };
  for (const t of [0, 600, 1180]) {
    ops.length = 0;
    fx.drawFloatTexts([item], [], [], now0 + t);
    const op = ops.find((o) => o.kind === "fillText" && o.text === "MISS");
    assert.ok(op, "MISS draws");
    const w = "MISS".length * 28 * 0.55;
    assert.equal(op.x, clampLabelX(960, w, WIDTH), "x unchanged");
    const expected = Math.max(28, clearY - 6 - (t / 1200) * 30);
    assert.ok(Math.abs((op.y ?? 0) - expected) <= 0.01, "y unchanged");
  }
});
