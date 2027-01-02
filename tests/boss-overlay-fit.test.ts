// Chat boss overlay text fits small OBS sources: sign, damage numbers, off-stage hit rows, win/escape banners and
// knock-out text stay inside the stage and never overlap each other. Run with:
// node --import ./tests/register.ts --test tests/boss-overlay-fit.test.ts
import test from "node:test";
import assert from "node:assert/strict";

type Box = { lo: number; hi: number; top: number; bottom: number };
type TextRec = { text: string; box: Box; fontPx: number };
const overlaps = (a: Box, b: Box) => a.lo < b.hi - 1 && a.hi > b.lo + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
const touches = (a: Box, b: Box) => a.lo <= b.hi && a.hi >= b.lo && a.top <= b.bottom && a.bottom >= b.top;

const g = globalThis as unknown as Record<string, unknown>; // as: browser globals are installed on globalThis in Node
let innerW = 1920,
  innerH = 1080;
const texts: TextRec[] = [];
const newState = () => ({
  fillStyle: "",
  strokeStyle: "",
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
  // as: the affine matrix is a plain six-number transform stack
  m: [1, 0, 0, 1, 0, 0] as number[],
});
let st = newState();
const stack: ReturnType<typeof newState>[] = [];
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
const fontPx = (font: string) => Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 0);
const measureFactor = (text: string) => (/w/i.test(text) ? 0.85 : 0.55);
const stageDraw: Record<string, unknown> = {
  canvas: { id: "stage", width: 1920, height: 1080, style: {} },
  save() {
    stack.push({ ...st, m: [...st.m] });
  },
  restore() {
    const prev = stack.pop();
    if (prev) st = prev;
  },
  translate(x: number, y: number) {
    st.m = mul(st.m, [1, 0, 0, 1, x, y]);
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
  fillRect() {},
  strokeRect() {},
  drawImage() {},
  beginPath() {},
  closePath() {},
  rect() {},
  clip() {},
  fill() {},
  stroke() {},
  arc() {},
  ellipse() {},
  setLineDash() {},
  createRadialGradient() {
    return { addColorStop() {} };
  },
  getImageData() {
    return { data: new Uint8ClampedArray(4) };
  },
  measureText(text: string) {
    return { width: Math.max(1, text.length * fontPx(st.font) * measureFactor(text)) };
  },
  strokeText() {},
  fillText(text: string, x: number, y: number) {
    const px = fontPx(st.font);
    const w = Math.max(1, text.length * px * measureFactor(text));
    let x0 = x;
    if (st.textAlign === "right") x0 = x - w;
    else if (st.textAlign === "center") x0 = x - w / 2;
    const corners = [
      pt(x0, y - px * 0.75),
      pt(x0 + w, y - px * 0.75),
      pt(x0, y + px * 0.25),
      pt(x0 + w, y + px * 0.25),
    ];
    const xs = corners.map((p) => p[0] ?? 0);
    const ys = corners.map((p) => p[1] ?? 0);
    texts.push({
      text,
      fontPx: px,
      box: { lo: Math.min(...xs), hi: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) },
    });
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
  Object.defineProperty(stageDraw, key, {
    get() {
      // as: the property name is one of the state keys read dynamically
      return (st as unknown as Record<string, unknown>)[key];
    },
    set(value: unknown) {
      // as: the property name is one of the state keys written dynamically
      (st as unknown as Record<string, unknown>)[key] = value;
    },
  });
}
const stageCanvas = {
  id: "stage",
  width: 1920,
  height: 1080,
  style: {},
  getContext: () => stageDraw,
};
Object.defineProperty(g, "innerWidth", { get: () => innerW, set: (v: number) => (innerW = v) });
Object.defineProperty(g, "innerHeight", { get: () => innerH, set: (v: number) => (innerH = v) });
g.location = { search: "?arena=1&channel=testchannelxyz" };
g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
g.document = {
  querySelector: (selector: string) => (selector === "#stage" ? stageCanvas : null),
  createElement: () => ({ getContext: () => null, style: {}, appendChild() {} }),
  body: { appendChild() {} },
};
g.window = g;
g.self = g;
g.top = g;
g.devicePixelRatio = 1;
g.addEventListener = () => {};
g.removeEventListener = () => {};
g.requestAnimationFrame = () => 1;
g.cancelAnimationFrame = () => {};
g.setTimeout = () => 1;
g.setInterval = () => 1;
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

const load = (m: string) => import("../src/served/" + m + ".ts");
const stage = await load("overlay-stage");
const bossMod = await load("overlay-boss");
const fx = await load("overlay-fx");
stage.setArenaSettled(true);
stage.switches.overlayShown = true;
stage.switches.overlayFx = true;

const SIZES: [number, number][] = [
  [1920, 1080],
  [1280, 720],
  [800, 600],
  [1920, 300],
  [800, 200],
  [400, 300],
];
const setSize = (w: number, h: number) => {
  innerW = w;
  innerH = h;
  stage.resize();
};
const clearStage = () => {
  texts.length = 0;
  bossMod.clearBoss();
  stage.players.clear();
  stage.arena.duels = [];
  fx.clearEffects();
};
const openBoss = (now: number, bossId = "ancient-treant", name = "Ancient Treant") => {
  bossMod.acceptBoss(
    {
      openedAt: now - 20_000,
      closesAt: now + 60_000,
      bossId,
      name,
      hp: 100,
      maxHp: 100,
    },
    now,
  );
};
const checkBoundsAndOverlap = (w: number, h: number, label: string) => {
  for (const rec of texts) {
    assert.ok(rec.box.lo >= -0.5, `${label}: "${rec.text}" clipped left at ${rec.box.lo}`);
    assert.ok(rec.box.hi <= w + 0.5, `${label}: "${rec.text}" clipped right at ${rec.box.hi} > ${w}`);
    assert.ok(rec.box.top >= -0.5, `${label}: "${rec.text}" clipped top at ${rec.box.top}`);
    assert.ok(rec.box.bottom <= h + 0.5, `${label}: "${rec.text}" clipped bottom at ${rec.box.bottom} > ${h}`);
  }
  for (let i = 0; i < texts.length; i++)
    for (let j = i + 1; j < texts.length; j++) {
      const a = texts[i]!; // !: bounded by loop
      const b = texts[j]!; // !: bounded by loop
      assert.equal(overlaps(a.box, b.box), false, `${label}: "${a.text}" overlaps "${b.text}"`);
    }
};

test("boss sign, damage numbers and off-stage hit rows fit every OBS size", () => {
  const now = 5_000_000;
  for (const [w, h] of SIZES) {
    clearStage();
    setSize(w, h);
    openBoss(now);
    bossMod.bossLabels.push(
      { text: "3 hits -59", color: "#fff", start: now, slot: 0 },
      { text: "4 hits -76", color: "#fde047", start: now, slot: 1 },
      { text: "20 hits -400", color: "#fde047", start: now, slot: 2 },
      { text: "-24", color: "#fff", start: now, slot: 3 },
    );
    bossMod.bossNameRows.push(
      { slot: 0, text: "BravePanda -13", start: now },
      { slot: 1, text: "NoodleKing -23", start: now },
      { slot: 2, text: "QuietOtter -16", start: now },
      { slot: 3, text: "MarbleFox -26", start: now },
      { slot: 4, text: "averyveryverylo… -128", start: now },
    );
    texts.length = 0;
    bossMod.drawBossThrows(now);
    bossMod.drawBossFront(now);
    const joined = texts.map((t) => t.text).join("|");
    assert.ok(joined.includes("Type "), `${w}x${h}: Type label is drawn`);
    assert.ok(joined.includes("!hit"), `${w}x${h}: !hit label is drawn`);
    assert.ok(joined.includes("Ancient Treant"), `${w}x${h}: boss name is drawn`);
    assert.ok(joined.includes("20 hits -400"), `${w}x${h}: damage numbers are drawn`);
    checkBoundsAndOverlap(w, h, `fight ${w}x${h}`);
    const box = bossMod.bossTextBox(now);
    const parts = bossMod.bossTextBoxes(now);
    assert.ok(box && parts.length > 0, `${w}x${h}: boss text boxes exist`);
    for (const part of parts)
      assert.ok(
        part.lo >= box.lo && part.hi <= box.hi && part.top >= box.top && part.bottom <= box.bottom,
        `${w}x${h}: boss text part stays inside bossTextBox`,
      );
  }
});

test("win and escape banners shrink and stay on screen at every OBS size", () => {
  const now = 5_100_000;
  for (const [w, h] of SIZES) {
    clearStage();
    setSize(w, h);
    openBoss(now);
    bossMod.acceptBoss(
      {
        openedAt: 0,
        closesAt: 0,
        bossId: "ancient-treant",
        name: "Ancient Treant",
        hp: 0,
        maxHp: 100,
        result: { won: true, hitters: 1, top: { userId: "u1", name: "MintyFresh", damage: 128 }, pay: 10, paid: [] },
      },
      now,
    );
    bossMod.step(now);
    texts.length = 0;
    bossMod.drawBossFront(now + 1200);
    assert.ok(
      texts.some((t) => t.text === "Ancient Treant is down"),
      `${w}x${h}: win title is drawn`,
    );
    checkBoundsAndOverlap(w, h, `win ${w}x${h}`);

    clearStage();
    setSize(w, h);
    openBoss(now);
    bossMod.acceptBoss(
      {
        openedAt: 0,
        closesAt: 0,
        bossId: "ancient-treant",
        name: "Ancient Treant",
        hp: 40,
        maxHp: 100,
        result: { won: false, hitters: 1, top: { userId: "u1", name: "MintyFresh", damage: 128 }, pay: 0, paid: [] },
      },
      now,
    );
    texts.length = 0;
    bossMod.drawBossFront(now + 100);
    assert.ok(
      texts.some((t) => t.text === "Ancient Treant got away"),
      `${w}x${h}: escape title is drawn`,
    );
    checkBoundsAndOverlap(w, h, `escape ${w}x${h}`);
  }
});

test("knock-out text stays out of the boss name on a short stage", () => {
  const now = 5_200_000;
  clearStage();
  setSize(1920, 300);
  openBoss(now);
  const box = bossMod.bossTextBox(now);
  assert.ok(box, "active boss text box exists");
  texts.length = 0;
  fx.drawFloatTexts(
    [
      {
        ft: { text: "K.O.", color: "#ffffff", life: 1400, until: now + 1400 },
        x: 1500,
        clearY: 154,
        healthTopY: null,
        barHalfW: 40,
      },
    ],
    [],
    [],
    now,
    box,
  );
  const ko = texts.find((t) => t.text === "K.O.");
  assert.ok(ko, "K.O. is drawn");
  assert.equal(overlaps(ko.box, box), false, "K.O. does not overlap the boss sign");
  checkBoundsAndOverlap(1920, 300, "knockout 1920x300");
});

test("resizing mid-fight reflows the boss texts", () => {
  const now = 5_300_000;
  clearStage();
  setSize(1920, 1080);
  openBoss(now);
  bossMod.bossLabels.push({ text: "4 hits -76", color: "#fff", start: now, slot: 0 });
  bossMod.bossNameRows.push({ slot: 0, text: "BravePanda -13", start: now });
  const resizeSizes: [number, number][] = [
    [1920, 1080],
    [800, 600],
    [1920, 300],
  ];
  for (const [w, h] of resizeSizes) {
    setSize(w, h);
    const label = bossMod.bossLabels[0];
    const row = bossMod.bossNameRows[0];
    assert.ok(label && row, "test labels exist");
    label.start = now;
    row.start = now;
    texts.length = 0;
    bossMod.drawBossThrows(now);
    bossMod.drawBossFront(now);
    checkBoundsAndOverlap(w, h, `resize ${w}x${h}`);
  }
});

test("final damage numbers and off-stage hit names stay visible at 1920x1080 while the boss falls", () => {
  const now = 5_400_000;
  clearStage();
  setSize(1920, 1080);
  openBoss(now);
  bossMod.acceptBoss(
    {
      openedAt: 0,
      closesAt: 0,
      bossId: "ancient-treant",
      name: "Ancient Treant",
      hp: 0,
      maxHp: 100,
      result: { won: true, hitters: 1, top: { userId: "u1", name: "MintyFresh", damage: 128 }, pay: 10, paid: [] },
    },
    now,
  );
  bossMod.step(now);
  bossMod.bossLabels.push({ text: "4 hits -76", color: "#fde047", start: now + 200, slot: 0 });
  bossMod.bossNameRows.push({ slot: 0, text: "BravePanda -13", start: now + 200 });
  texts.length = 0;
  bossMod.drawBossThrows(now + 300);
  const beforeTitle = texts.map((t) => t.text);
  assert.ok(beforeTitle.includes("4 hits -76"), "damage number stays while the boss falls");
  assert.ok(beforeTitle.includes("BravePanda -13"), "off-stage hit name stays while the boss falls");
  texts.length = 0;
  bossMod.drawBossThrows(now + 1300);
  const withTitle = texts.map((t) => t.text);
  assert.equal(withTitle.includes("4 hits -76"), false, "damage number clears once the win title shows");
  assert.equal(withTitle.includes("BravePanda -13"), false, "off-stage hit name clears once the win title shows");
});

test("several K.O. texts at once stay apart on a short stage", () => {
  const now = 5_500_000;
  clearStage();
  setSize(400, 300);
  openBoss(now);
  const box = bossMod.bossTextBox(now);
  assert.ok(box, "active boss text box exists");
  const parts = bossMod.bossTextBoxes(now);
  assert.ok(parts.length > 0, "boss text boxes exist");
  const items = [255, 285, 315, 345].map((x) => ({
    ft: { text: "K.O.", color: "#ffffff", life: 1400, until: now + 1400 },
    x,
    clearY: 154,
    healthTopY: null,
    barHalfW: 40,
  }));
  texts.length = 0;
  fx.drawFloatTexts(items, [], [], now, box, { bossParts: parts });
  const kos = texts.filter((t) => t.text === "K.O.");
  assert.equal(kos.length, 4, "all four K.O. texts draw");
  for (let i = 0; i < kos.length; i++) {
    const a = kos[i]!; // !: bounded by loop
    for (const part of parts) assert.equal(touches(a.box, part), false, "K.O. clears each boss text part");
    assert.ok(a.box.lo >= 0 && a.box.hi <= 400 && a.box.top >= 0 && a.box.bottom <= 300, "K.O. stays on stage");
    for (let j = i + 1; j < kos.length; j++) {
      const b = kos[j]!; // !: bounded by loop
      assert.equal(overlaps(a.box, b.box), false, "neighbouring K.O. texts stay apart");
    }
  }
});

test("six K.O. texts at 400x300 stack clear of each other, the boss text and fighter names", () => {
  const now = 5_510_000;
  clearStage();
  setSize(400, 300);
  openBoss(now);
  const box = bossMod.bossTextBox(now);
  assert.ok(box, "boss text box exists");
  const parts = typeof bossMod.bossTextBoxes === "function" ? bossMod.bossTextBoxes(now) : [box];
  assert.ok(parts.length > 0, "boss text boxes exist");
  const xs = [80, 130, 190, 250, 310, 360];
  const items = xs.map((x) => ({
    ft: { text: "K.O.", color: "#ffffff", life: 1400, until: now + 1400 },
    x,
    clearY: 154,
    healthTopY: null,
    barHalfW: 40,
  }));
  const floorY = 300 - stage.FLOOR;
  const names: Box[] = xs.map((x) => ({
    lo: x - 45,
    hi: x + 45,
    top: floorY + 18 - 12,
    bottom: floorY + 18 + 3,
  }));
  for (const x of [100, 220, 340])
    names.push({ lo: x - 45, hi: x + 45, top: floorY + 33 - 12, bottom: floorY + 33 + 3 });
  const check = (label: string) => {
    const kos = texts.filter((t) => t.text === "K.O.");
    assert.equal(kos.length, 6, `${label}: all six K.O. texts draw`);
    for (let i = 0; i < kos.length; i++) {
      const a = kos[i]!; // !: bounded by loop
      assert.ok(a.box.lo >= 0 && a.box.hi <= 400 && a.box.top >= 0 && a.box.bottom <= 300, `${label}: on stage`);
      for (const part of parts) assert.equal(touches(a.box, part), false, `${label}: clears boss text`);
      for (const name of names) assert.equal(touches(a.box, name), false, `${label}: clears fighter name`);
      for (let j = i + 1; j < kos.length; j++) {
        const b = kos[j]!; // !: bounded by loop
        assert.equal(overlaps(a.box, b.box), false, `${label}: K.O. labels stay apart`);
      }
    }
    return kos.map((k) => k.box);
  };
  texts.length = 0;
  fx.drawFloatTexts(items, [], [], now, box, { names, bossParts: parts });
  const first = check("t0");
  texts.length = 0;
  fx.drawFloatTexts(items, [], [], now + 700, box, { names, bossParts: parts });
  const later = check("t700");
  for (let i = 0; i < first.length; i++) {
    const a = first[i]!; // !: bounded by loop
    const b = later[i]!; // !: bounded by loop
    assert.ok(
      Math.abs(a.lo - b.lo) < 0.01 && Math.abs(a.top - b.top) < 0.01,
      "a cached K.O. slot stays still while fading",
    );
  }
});

test("a K.O. over a fighter name moves off it", () => {
  const now = 5_520_000;
  const sizes: [number, number][] = [
    [1920, 300],
    [400, 300],
  ];
  for (const [w, h] of sizes) {
    clearStage();
    setSize(w, h);
    openBoss(now);
    const box = bossMod.bossTextBox(now);
    assert.ok(box, `${w}x${h}: boss text box exists`);
    const parts = typeof bossMod.bossTextBoxes === "function" ? bossMod.bossTextBoxes(now) : [box];
    assert.ok(parts.length > 0, `${w}x${h}: boss text boxes exist`);
    const nameBox: Box =
      w === 1920 ? { lo: 1480, hi: 1570, top: 220, bottom: 245 } : { lo: 300, hi: 390, top: 265, bottom: 295 };
    const item = {
      ft: { text: "K.O.", color: "#ffffff", life: 1400, until: now + 1400 },
      x: 1500,
      clearY: 154,
      healthTopY: null,
      barHalfW: 40,
    };
    texts.length = 0;
    fx.drawFloatTexts([item], [], [], now, box, { names: [nameBox], bossParts: parts });
    const ko = texts.find((t) => t.text === "K.O.");
    assert.ok(ko, `${w}x${h}: K.O. draws`);
    assert.equal(touches(ko.box, nameBox), false, `${w}x${h}: K.O. moves off the fighter name`);
    for (const part of parts) assert.equal(touches(ko.box, part), false, `${w}x${h}: K.O. clears boss text`);
    assert.ok(ko.box.lo >= 0 && ko.box.hi <= w && ko.box.top >= 0 && ko.box.bottom <= h, `${w}x${h}: on stage`);
  }
});

test("+$10 payouts clear the win title while the knockout zoom is active", () => {
  const now = 5_600_000;
  const payoutSizes: [number, number][] = [
    [1280, 720],
    [800, 600],
  ];
  for (const [w, h] of payoutSizes) {
    clearStage();
    setSize(w, h);
    openBoss(now);
    bossMod.acceptBoss(
      {
        openedAt: 0,
        closesAt: 0,
        bossId: "ancient-treant",
        name: "Ancient Treant",
        hp: 0,
        maxHp: 100,
        result: { won: true, hitters: 1, top: { userId: "u1", name: "MintyFresh", damage: 128 }, pay: 10, paid: [] },
      },
      now,
    );
    bossMod.step(now);
    const clock = now + 1300;
    const zoom = fx.pushZoom(clock);
    assert.ok(zoom > 1, `${w}x${h}: knockout zoom is active`);
    const titleBox = bossMod.bossTextBox(clock);
    const at = fx.push;
    const unzoom: ((box: Box, at: { x: number; y: number }, zoom: number) => Box) | undefined = fx.unzoomBox;
    assert.ok(titleBox && at && unzoom, `${w}x${h}: title box and zoom helper exist`);
    const inv = unzoom(titleBox, at, zoom);
    const midY = (titleBox.top + titleBox.bottom) / 2;
    const preY = at.y + (midY - at.y) / zoom;
    texts.length = 0;
    fx.drawFloatTexts(
      [
        {
          ft: { text: "+$10", color: "#fde047", life: 1200, until: clock + 1200 },
          x: at.x,
          clearY: preY + 6,
          healthTopY: null,
          barHalfW: 0,
        },
      ],
      [],
      [],
      clock,
      inv,
    );
    const op = texts.find((t) => t.text === "+$10");
    assert.ok(op, `${w}x${h}: +$10 draws`);
    const screenBox: Box = {
      lo: at.x + (op.box.lo - at.x) * zoom,
      hi: at.x + (op.box.hi - at.x) * zoom,
      top: at.y + (op.box.top - at.y) * zoom,
      bottom: at.y + (op.box.bottom - at.y) * zoom,
    };
    assert.equal(overlaps(screenBox, titleBox), false, `${w}x${h}: +$10 clears the title on screen`);
  }
});

test("800x600 keeps five off-stage names with long names clear of the boss sign", () => {
  const now = 5_700_000;
  clearStage();
  setSize(800, 600);
  openBoss(now);
  bossMod.bossLabels.push(
    { text: "3 hits -59", color: "#fff", start: now, slot: 0 },
    { text: "2 hits -44", color: "#fff", start: now, slot: 1 },
  );
  for (let slot = 0; slot < 7; slot++)
    bossMod.bossNameRows.push({ slot, text: "wwwwwwwwwwwwwwwwwwwwwwwww -128", start: now });
  texts.length = 0;
  bossMod.drawBossThrows(now);
  bossMod.drawBossFront(now);
  assert.ok(
    texts.some((t) => t.text.includes("wwww")),
    "off-stage names are drawn",
  );
  checkBoundsAndOverlap(800, 600, "off-stage 800x600");
});

test("a second boss (Frost Dragon) fits the same sizes", () => {
  const now = 5_800_000;
  for (const [w, h] of SIZES) {
    clearStage();
    setSize(w, h);
    openBoss(now, "frost-dragon", "Frost Dragon");
    bossMod.bossLabels.push({ text: "3 hits -59", color: "#fff", start: now, slot: 0 });
    bossMod.bossNameRows.push({ slot: 0, text: "wwwwwwwwwwwwwwwwwwwwwwwww -128", start: now });
    texts.length = 0;
    bossMod.drawBossThrows(now);
    bossMod.drawBossFront(now);
    checkBoundsAndOverlap(w, h, `frost dragon fight ${w}x${h}`);
    bossMod.acceptBoss(
      {
        openedAt: 0,
        closesAt: 0,
        bossId: "frost-dragon",
        name: "Frost Dragon",
        hp: 0,
        maxHp: 100,
        result: { won: true, hitters: 1, top: { userId: "u1", name: "MintyFresh", damage: 128 }, pay: 10, paid: [] },
      },
      now,
    );
    bossMod.step(now + 1);
    texts.length = 0;
    bossMod.drawBossFront(now + 1201);
    assert.ok(
      texts.some((t) => t.text === "Frost Dragon is down"),
      `${w}x${h}: Frost Dragon win title draws`,
    );
    checkBoundsAndOverlap(w, h, `frost dragon win ${w}x${h}`);
  }
});
