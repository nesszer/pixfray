// With effects off (fx=off or the Hit effects switch) a raging boss keeps its own colours.
import test from "node:test";
import assert from "node:assert/strict";

let clock = 1_000_000;
Date.now = () => clock;
// the page globals the overlay reads as it loads
const g = globalThis as unknown as Record<string, unknown>;
g.location = {
  search: "?arena=1&channel=test",
  href: "http://localhost/overlay?arena=1&channel=test",
  origin: "http://localhost",
  host: "localhost",
  reload() {},
};
g.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const drawnImages: { image: unknown; args: number[] }[] = [];
const makeOffscreen = (w: number, h: number) => {
  const canvas: Record<string, unknown> = { width: w, height: h, style: {}, __filter: "" };
  const octx: Record<string, unknown> = {
    canvas,
    filter: "none",
    globalAlpha: 1,
    fillStyle: "",
    strokeStyle: "",
    drawImage() {
      canvas.__filter = String(octx.filter ?? "");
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
const stageDraw = {
  canvas: { width: 1920, height: 1080, style: {} },
  fillStyle: "",
  strokeStyle: "",
  globalAlpha: 1,
  font: "",
  textBaseline: "alphabetic",
  lineJoin: "round",
  imageSmoothingEnabled: false,
  save() {},
  restore() {},
  translate() {},
  scale() {},
  rotate() {},
  setTransform() {},
  clearRect() {},
  fillRect() {},
  strokeRect() {},
  drawImage(image: unknown, ...args: number[]) {
    drawnImages.push({ image, args });
  },
  fillText() {},
  strokeText() {},
  measureText(text: string) {
    return { width: Math.max(1, text.length * 10) };
  },
  beginPath() {},
  rect() {},
  clip() {},
  fill() {},
  stroke() {},
  createRadialGradient() {
    return { addColorStop() {} };
  },
  setLineDash() {},
};
const stageCanvas = { width: 1920, height: 1080, style: {}, getContext: () => stageDraw };
stageDraw.canvas = stageCanvas;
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
// timers that never fire, so the test drives the frames itself
g.setTimeout = (() => 1) as unknown as typeof setTimeout;
// timers that never fire, so the test drives the frames itself
g.setInterval = (() => 1) as unknown as typeof setInterval;
g.clearTimeout = () => {};
g.clearInterval = () => {};
g.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
g.Image = class {
  src = "";
  naturalWidth = 0;
  naturalHeight = 0;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  removeAttribute() {}
};

const bossMod = await import("../src/served/overlay-boss.ts");
const stage = await import("../src/served/overlay-stage.ts");
const spritesMod = await import("../src/served/overlay-sprites.ts");
stage.resize();
stage.setArenaSettled(true);

test("fx off does not recolor a raging boss", () => {
  bossMod.clearBoss();
  stage.players.clear();
  stage.switches.overlayFx = false;
  const w = 126,
    h = 100;
  const frames = Array.from({ length: 7 }, (_, i) => ({ x: i * w, y: 0, w, h }));
  const image = {
    width: w * 7,
    height: h,
    naturalWidth: w * 7,
    naturalHeight: h,
    src: "",
    // as: the stand-in only needs the image's size
  } as unknown as HTMLImageElement;
  spritesMod.sprites.set("golem", {
    image,
    imageFor: () => image,
    loaded: true,
    failed: false,
    fps: 8,
    frames,
    animations: {
      idle: frames.slice(0, 2),
      walk: frames.slice(2, 4),
      attack: frames.slice(4),
      ko: frames.slice(0, 1),
    },
    load() {},
  });
  const base = clock + 400_000;
  clock = base;
  bossMod.acceptBoss(
    {
      openedAt: base - 20_000,
      closesAt: base + 90_000,
      bossId: "golem",
      name: "Golem",
      hp: 100,
      maxHp: 560,
    },
    base,
  );
  bossMod.step(base + 10);
  drawnImages.length = 0;
  bossMod.drawBossBack(base + 20);
  // our own fake canvas: __filter is what makeOffscreen stored
  const filters = drawnImages.map((d) => String((d.image as Record<string, unknown>)?.__filter ?? ""));
  assert.ok(filters.length > 0, "boss body drawn");
  assert.ok(
    filters.every((f) => !f.includes("sepia")),
    "fx off: no rage recolor, got " + filters.join(" | "),
  );
});
