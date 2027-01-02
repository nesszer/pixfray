// The chat boss overlay (src/served/overlay-boss.ts, parse.ts, arena-client.ts): wire parsing, scale and placement,
// the 20-hits-a-second caps, entrance suppression on reload, silent endings and the bossShowing lifecycle.
import test from "node:test";
import assert from "node:assert/strict";
import { parseArenaSnapshot, parseBossShow, resetWarnings } from "../src/served/parse.ts";
import type { BossShow } from "../src/served/parse.ts";

// The overlay modules read the page when they load. These stubs let them load in Node; nothing is drawn.
const g = globalThis as unknown as Record<string, unknown>;
g.location ??= { search: "?arena=1&channel=test" };
g.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const drawnFills: { color: string; x: number; y: number; w: number; h: number; alpha: number }[] = [];
const alphaStack: number[] = [];
const stageDraw = {
  canvas: { width: 1920, height: 1080, style: {} },
  fillStyle: "",
  strokeStyle: "",
  globalAlpha: 1,
  font: "",
  textBaseline: "alphabetic",
  lineJoin: "round",
  imageSmoothingEnabled: false,
  save() {
    alphaStack.push(this.globalAlpha);
  },
  restore() {
    const prev = alphaStack.pop();
    if (prev !== undefined) this.globalAlpha = prev;
  },
  translate() {},
  scale() {},
  rotate() {},
  setTransform() {},
  clearRect() {},
  fillRect(x: number, y: number, w: number, h: number) {
    drawnFills.push({ color: this.fillStyle, x, y, w, h, alpha: this.globalAlpha });
  },
  strokeRect() {},
  drawImage() {},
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
const stageCanvas = {
  width: 1920,
  height: 1080,
  style: {},
  getContext: () => stageDraw,
};
stageDraw.canvas = stageCanvas;
g.document ??= {
  querySelector: (selector: string) => (selector === "#stage" ? stageCanvas : null),
  createElement: () => ({ getContext: () => null }),
};
g.window ??= g;
g.innerWidth = 1920;
g.innerHeight = 1080;
g.devicePixelRatio = 1;

const bossMod = await import("../src/served/overlay-boss.ts");
const stage = await import("../src/served/overlay-stage.ts");
const rules = await import("../src/served/overlay-boss-rules.ts");
const entrance = await import("../src/served/overlay-boss-entrance.ts");
const { createArenaClient } = await import("../src/served/arena-client.ts");
const spritesMod = await import("../src/served/overlay-sprites.ts");
const bossProps = await import("../src/served/overlay-boss-props.ts");
const bossPropsExtra = await import("../src/served/overlay-boss-props-extra.ts");
const { MOVES } = await import("../src/served/overlay-boss-strike.ts");
const { acceptBoss, clearBoss, bossShowing, bossDebug, drawBossBack, bossScale, bossPlaceX, BOSS_CAPS, step } = bossMod;
stage.setArenaSettled(true);

const resetBossTest = () => {
  clearBoss();
  stage.players.clear();
  stage.replays.clear();
  stage.arena.duels = [];
  stage.switches.overlayShown = true;
  stage.switches.overlayFx = true;
};

// The drop fallback is tested with an unknown boss id; the six catalog ids have their own entrances.
const OPEN = (over: Partial<BossShow> = {}): BossShow => ({
  openedAt: 1000,
  closesAt: 91_000,
  bossId: "mystery-boss",
  name: "Mystery Boss",
  hp: 560,
  maxHp: 560,
  ...over,
});

test("parseBossShow: snapshot and push shapes, bad fields refused", () => {
  const open = OPEN();
  assert.deepEqual(parseBossShow(open), open);
  const hit = { n: 1, userId: "u1", name: "alice", damage: 24 };
  const result = { won: true, hitters: 2, top: { userId: "u1", name: "alice", damage: 88 }, pay: 10, paid: ["u1"] };
  const push = { ...open, hit, result };
  assert.deepEqual(parseBossShow(push), push);
  for (const bad of [
    null,
    [],
    { ...open, openedAt: "1" },
    { ...open, hp: NaN },
    { ...open, name: 7 },
    { ...open, hit: { ...hit, damage: "24" } },
    { ...open, result: { ...result, won: "yes" } },
    { ...open, result: { ...result, top: { userId: "u1", name: "alice" } } },
    { ...open, result: { ...result, paid: [1] } },
  ])
    assert.equal(parseBossShow(bad), null, JSON.stringify(bad));
});

test("parseArenaSnapshot: a good boss stays, a bad boss is dropped without failing the snapshot", (t) => {
  resetWarnings();
  t.mock.method(console, "warn", () => {});
  const base = { revision: 1, paused: false, chat: null, build: "x", players: [], duels: [], events: [] };
  const good = parseArenaSnapshot({ ...base, boss: OPEN() });
  assert.equal(good.ok, true);
  assert.equal(good.value?.boss?.bossId, "mystery-boss");
  const bad = parseArenaSnapshot({ ...base, boss: { bossId: 3 } });
  assert.equal(bad.ok, true, "a bad boss never fails the frame");
  assert.equal(bad.value?.boss, undefined);
  const absent = parseArenaSnapshot(base);
  assert.equal(absent.ok, true);
  assert.equal(absent.value?.boss, undefined);
});

test("random fighters leave out boss-only characters and uploads", () => {
  const saved = new Map(spritesMod.sprites);
  spritesMod.sprites.clear();
  const sprite = { image: {}, loaded: true, failed: false, frames: [], animations: {}, fps: 8, load() {} };
  for (const [id, extra] of Object.entries({
    knight: {},
    seraph: { boss: true },
    "c-own": { custom: true },
    golem: {},
  }))
    // a stand-in for the browser's image: fighterIds reads only the flags
    spritesMod.sprites.set(id, { ...sprite, ...extra } as never);
  assert.deepEqual(spritesMod.fighterIds(), ["knight", "golem"]);
  spritesMod.sprites.clear();
  for (const [id, s] of saved) spritesMod.sprites.set(id, s);
});

test("scale and placement for all six catalog bosses", () => {
  // Opaque heights of idle[0] measured from public/assets/characters.json and each sheet (pixels.ts opaqueBox).
  const bosses: [string, number, number, number][] = [
    ["golem", 99, 126, 3],
    ["frost-dragon", 88, 126, 3],
    ["ancient-treant", 88, 88, 3],
    ["shuten-oni", 83, 128, 3],
    ["eight-head-serpent", 46, 126, 6],
    ["bronze-giant", 73, 126, 4],
  ];
  for (const [id, h0, cellW, want] of bosses) {
    const scale = bossScale(h0, 60, 1080);
    assert.equal(scale, want, id + " scale");
    const height = h0 * scale;
    assert.ok(height >= 249 && height <= 297, `${id} is ${height} px tall`);
    assert.ok(height <= 0.45 * 1080, `${id} stays under 45% of the stage`);
    assert.equal(bossPlaceX(cellW, scale, 1920), 1536, id + " sits on the right at 1920");
  }
  assert.equal(bossScale(99, 60, 500), 2, "a short stage lowers the scale until it fits under 45%");
  assert.ok(bossScale(500, 60, 100) >= 1, "never below 1");
  assert.equal(bossPlaceX(126, 3, 1920), 1536);
});

test("entrance plays only for a fresh open; a reload, stale open or suppressFresh stands still", () => {
  resetBossTest();
  assert.equal(bossShowing(), false);
  const now = Date.now();
  acceptBoss(OPEN({ openedAt: now - 6000, closesAt: now + 90_000 }), now);
  assert.equal(bossDebug().open, true);
  step(now + 150);
  assert.equal(entrance.entranceDebug().grit, 0, "a stale open has no warning beats");
  clearBoss();
  acceptBoss(OPEN({ openedAt: now - 100, closesAt: now + 90_000 }), now);
  step(now + 150);
  assert.ok(entrance.entranceDebug().grit > 0, "a fresh open plays the drop-in warning beats");
  clearBoss();
  acceptBoss(OPEN({ openedAt: now - 100, closesAt: now + 90_000 }), now, true);
  step(now + 150);
  assert.equal(entrance.entranceDebug().grit, 0, "suppressFresh (returning from hidden) skips the entrance");
  clearBoss();
});

test("silent end walks off in 2 s and ignores an ending for a fight it is not showing", () => {
  clearBoss();
  const now = Date.now();
  // No boss: a result is ignored.
  acceptBoss(
    OPEN({
      openedAt: 0,
      closesAt: 0,
      result: { won: true, hitters: 1, top: { userId: "u1", name: "alice", damage: 10 }, pay: 10, paid: ["u1"] },
    }),
    now,
  );
  assert.equal(bossShowing(), false, "an ending with no fight is ignored");
  acceptBoss(OPEN({ openedAt: now - 6000, closesAt: now + 90_000 }), now);
  // A result for another boss is ignored.
  acceptBoss(
    OPEN({
      bossId: "golem",
      name: "Golem",
      openedAt: 0,
      closesAt: 0,
      result: { won: false, hitters: 0, top: null, pay: 0, paid: [] },
    }),
    now,
  );
  assert.equal(bossDebug().phase, "active", "a different boss's ending is ignored");
  // The closed push without a result ends it silently.
  acceptBoss(OPEN({ openedAt: 0, closesAt: 0 }), now);
  assert.equal(bossDebug().phase, "silent");
  assert.equal(bossDebug().open, false);
  assert.equal(bossShowing(), true, "still walking off");
  drawBossBack(now + 2100);
  assert.equal(bossShowing(), false, "gone after 2 s");
});

test("20 hits in a second: caps hold and numbers batch in 250 ms windows", () => {
  clearBoss();
  stage.players.clear();
  const p = stage.spawn("alice", { userId: "u1", label: "Alice" });
  assert.ok(p, "a demo fighter is on stage");
  const base = Date.now();
  acceptBoss(OPEN({ openedAt: base - 6000, closesAt: base + 90_000, hp: 10_000, maxHp: 10_000 }), base);
  let hp = 10_000;
  for (let i = 1; i <= 20; i++) {
    hp -= 10;
    acceptBoss(
      OPEN({
        openedAt: base - 6000,
        closesAt: base + 90_000,
        hp,
        maxHp: 10_000,
        hit: { n: i, userId: "u1", name: "alice", damage: 10 },
      }),
      base,
    );
  }
  const atCap = bossDebug();
  assert.equal(atCap.throws, BOSS_CAPS.MAX_AIR_TOMATOES, "only 12 tomatoes are in the air");
  assert.equal(atCap.splats, BOSS_CAPS.MAX_SPLAT_PIXELS, "immediate hits cap splats at 64");
  drawBossBack(base + 730);
  drawBossBack(base + 990);
  const after = bossDebug();
  assert.equal(after.throws, 0, "all tomatoes landed");
  assert.ok(after.labels <= BOSS_CAPS.MAX_FLOAT_LABELS, "at most 6 number labels");
  assert.ok(after.splats <= BOSS_CAPS.MAX_SPLAT_PIXELS, "splats stay capped");
  assert.ok(
    after.labelTexts.some((t) => /hits -/.test(t)),
    "many hits share one label: " + after.labelTexts.join(", "),
  );
  assert.ok(after.labelTexts.every((t) => t.startsWith("-") || /^\d+ hits -\d+$/.test(t)));
  // Off-stage hitters fill 6 name rows and one overflow row.
  clearBoss();
  acceptBoss(OPEN({ openedAt: base - 6000, closesAt: base + 90_000, hp: 10_000, maxHp: 10_000 }), base);
  for (let i = 1; i <= 12; i++) {
    hp -= 10;
    acceptBoss(
      OPEN({
        openedAt: base - 6000,
        closesAt: base + 90_000,
        hp,
        maxHp: 10_000,
        hit: { n: i, userId: "ghost-" + i, name: "Ghost" + i, damage: 10 },
      }),
      base,
    );
  }
  drawBossBack(base + 730);
  const rows = bossDebug();
  assert.ok(rows.nameRows <= BOSS_CAPS.MAX_NAME_ROWS, "at most 6 name rows");
  assert.ok(rows.overflow >= 1, "overflow row counts the rest");
  clearBoss();
  stage.players.clear();
});

test("win waits for the last tomato, then the clip ends and bossShowing goes idle", () => {
  clearBoss();
  const base = Date.now();
  acceptBoss(OPEN({ openedAt: base - 6000, closesAt: base + 90_000, hp: 10, maxHp: 10 }), base);
  acceptBoss(
    OPEN({
      openedAt: base - 6000,
      closesAt: base + 90_000,
      hp: 0,
      maxHp: 10,
      hit: { n: 1, userId: "u1", name: "alice", damage: 10 },
      result: {
        won: true,
        hitters: 1,
        top: { userId: "u1", name: "alice", damage: 10 },
        pay: 10,
        paid: ["u1"],
      },
    }),
    base,
  );
  assert.equal(bossDebug().phase, "active", "the fall waits for the tomato in the air");
  drawBossBack(base + 730);
  assert.equal(bossDebug().phase, "win", "the fall starts when the bar is empty");
  assert.equal(bossShowing(), true);
  drawBossBack(base + 730 + 1160);
  assert.equal(bossDebug().phase, "win");
  drawBossBack(base + 730 + 5600);
  assert.equal(bossShowing(), false, "cleared after the 5.5 s clip");
});

test("a snapshot never cancels a decided win, but still ends an open fight silently", () => {
  clearBoss();
  const base = Date.now();
  const won = {
    won: true,
    hitters: 1,
    top: { userId: "u1", name: "alice", damage: 10 },
    pay: 10,
    paid: ["u1"],
  };
  acceptBoss(OPEN({ openedAt: base - 6000, closesAt: base + 90_000, hp: 10, maxHp: 10 }), base);
  acceptBoss(
    OPEN({
      openedAt: base - 6000,
      closesAt: base + 90_000,
      hp: 0,
      maxHp: 10,
      hit: { n: 1, userId: "u1", name: "alice", damage: 10 },
      result: won,
    }),
    base,
  );
  acceptBoss(OPEN({ openedAt: 0, closesAt: 0, bossId: "", name: "", hp: 0, maxHp: 0 }), base + 100);
  drawBossBack(base + 730);
  assert.equal(bossDebug().phase, "win", "the decided win is not replaced by a silent ending");
  drawBossBack(base + 730 + 1160);
  assert.equal(bossDebug().labels, 0, "old damage numbers clear at the thud");
  clearBoss();

  const openBase = Date.now();
  acceptBoss(OPEN({ openedAt: openBase - 6000, closesAt: openBase + 90_000 }), openBase);
  acceptBoss(OPEN({ openedAt: 0, closesAt: 0, bossId: "", name: "", hp: 0, maxHp: 0 }), openBase + 100);
  assert.equal(bossDebug().phase, "silent", "an open fight with no result still ends silently");
  clearBoss();
});

test("overkill killing hit: bar never rises past the old health, number shows full damage", () => {
  clearBoss();
  stage.players.clear();
  const p = stage.spawn("alice", { userId: "u1", label: "Alice" });
  assert.ok(p, "a demo fighter is on stage");
  const base = Date.now();
  acceptBoss(OPEN({ openedAt: base - 6000, closesAt: base + 90_000, hp: 10, maxHp: 70 }), base);
  acceptBoss(
    OPEN({
      openedAt: base - 6000,
      closesAt: base + 90_000,
      hp: 0,
      maxHp: 70,
      hit: { n: 1, userId: "u1", name: "alice", damage: 20 },
      result: {
        won: true,
        hitters: 1,
        top: { userId: "u1", name: "alice", damage: 20 },
        pay: 10,
        paid: ["u1"],
      },
    }),
    base,
  );
  assert.ok(bossDebug().shownHp <= 10, "shown health stays at or below 10, got " + bossDebug().shownHp);
  drawBossBack(base + 730);
  assert.equal(bossDebug().shownHp, 0, "bar empties when the tomato lands");
  drawBossBack(base + 990);
  assert.ok(
    bossDebug().labelTexts.some((t) => t.includes("20")),
    "the damage label shows the full 20: " + bossDebug().labelTexts.join(", "),
  );
  clearBoss();
  stage.players.clear();
});

// ---------- drop-in entrance timeline, hits, endings, fx off, immunity, caps, cleanup ----------
test("drop-in timeline beats, slam, roar, big name and sign build in order within 4270 ms", () => {
  resetBossTest();
  const base = 5_000_000;
  const p = stage.spawn("alice", { userId: "u1", label: "Alice", x: 300 });
  assert.ok(p);
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000 }), base);
  assert.equal(rules.ENTRANCE_MS, 4270);
  assert.equal(rules.FRESH_MS, 1500);
  assert.equal("WALK_MS" in rules, false);
  // as: the pairs are fixed test data, each a time and its expected grit count
  const beatCounts: [number, number][] = [
    [150, 6],
    [600, 10],
    [1000, 14],
    [1350, 18],
  ];
  for (const [at, count] of beatCounts) {
    step(base + at);
    assert.equal(entrance.entranceDebug().grit, count, "grit at beat " + at);
  }
  step(base + 600);
  assert.ok((p.holdUntil || 0) >= base + 3150, "beat 2 holds fighters");
  assert.equal(p.floatText?.text, "!", "beat 2 shows '!'");
  assert.equal(p.direction, -1, "beat 2 turns toward the boss");
  step(base + 2000);
  assert.ok(entrance.entranceDebug().chunks > 0, "slam spawns floor chunks");
  assert.ok(bossDebug().dust > 0, "slam spawns dust");
  step(base + 3150);
  assert.equal(entrance.entranceDebug().chunks <= rules.MAX_CHUNKS, true);
  step(base + 4270);
  assert.equal(entrance.entranceDebug().grit, 0, "grit cleared by the end");
});

test("late frames skip overdue one-shots instead of firing them late", () => {
  resetBossTest();
  const base = 5_100_000;
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000 }), base);
  step(base);
  step(base + 1400);
  assert.equal(entrance.entranceDebug().grit, 18, "only the due beat fires, none pile up");
  step(base + 2600);
  assert.equal(entrance.entranceDebug().chunks, 0, "overdue slam is skipped");
});

// A fight of 20 fighters' attacks in one round, with each fighter on stage.
function bigRound(base: number, bossSounds: string) {
  resetBossTest();
  stage.arena.config.bossSounds = bossSounds as typeof stage.arena.config.bossSounds; // as: a style id from the test
  const show = OPEN({ openedAt: base - 20_000, closesAt: base + 70_000, hp: 1000, maxHp: 1000 });
  acceptBoss(show, base);
  const hits = Array.from({ length: 20 }, (_, i) => ({ n: i + 1, userId: "r" + i, name: "R" + i, damage: 10 }));
  const crowd = hits.map((h, i) => stage.spawn(h.name, { userId: h.userId, label: h.name, x: 60 + i * 80 }));
  for (const p of crowd) if (p) stage.players.set(p.key, p); // this stub stage has room for one: put the others back
  acceptBoss({ ...show, hp: 800, round: { n: 1, hits, struck: [], downMs: 0 } }, base + 10);
}

test("a round with more than 12 attackers lands each attack at its own time, and all of them swing", () => {
  const base = 5_900_000;
  bigRound(base, "classic");
  assert.equal(bossDebug().throws, BOSS_CAPS.MAX_AIR_TOMATOES, "only 12 are drawn");
  assert.equal(bossDebug().shownHp, 1000, "nothing lands before its swing");
  const swung = new Set<string>();
  let last = 1000;
  for (let t = base + 10; t <= base + 2500; t += 20) {
    step(t);
    const shown = bossDebug().shownHp;
    assert.ok(last - shown <= 20 && shown <= last, "one or two attacks land at a time, got " + (last - shown));
    last = shown;
    for (const p of stage.players.values()) if (p.anim?.kind === "attack") swung.add(p.userId ?? "");
  }
  assert.equal(last, 800);
  assert.equal(swung.size, 20);
});

test("boss sounds off: the fight is silent, and classic is not", () => {
  let starts = 0;
  const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {}, value: 0 };
  const node = () => ({ connect() {}, start: () => void starts++, stop() {}, frequency: param, gain: param, Q: param });
  g.AudioContext = class {
    currentTime = 0;
    sampleRate = 8000;
    destination = {};
    createGain = node;
    createOscillator = node;
    createBufferSource = node;
    createBiquadFilter = node;
    createBuffer = (_: number, len: number) => ({ getChannelData: () => new Float32Array(len) });
  };
  const was = stage.switches.overlaySound;
  stage.switches.overlaySound = true;
  const heard = (style: string, base: number) => {
    starts = 0;
    bigRound(base, style);
    for (let t = base + 10; t <= base + 2500; t += 20) step(t);
    return starts;
  };
  assert.ok(heard("classic", 6_000_000) > 0);
  assert.equal(heard("off", 6_100_000), 0);
  stage.switches.overlaySound = was;
  stage.arena.config.bossSounds = "classic";
});

test("early !hit queues tomatoes, delays the swing, caps at 12 and ends at server health", () => {
  resetBossTest();
  const base = 5_200_000;
  const p = stage.spawn("alice", { userId: "u1", label: "Alice", x: 300 });
  assert.ok(p);
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000, hp: 1000, maxHp: 1000 }), base);
  let hp = 1000;
  for (let i = 1; i <= 15; i++) {
    hp -= 10;
    acceptBoss(
      OPEN({
        openedAt: base,
        closesAt: base + 90_000,
        hp,
        maxHp: 1000,
        hit: { n: i, userId: "u1", name: "Alice", damage: 10 },
      }),
      base + 500,
    );
  }
  assert.equal(bossDebug().throws, BOSS_CAPS.MAX_AIR_TOMATOES, "only 12 tomatoes drawn");
  assert.equal(bossDebug().shownHp, 1000, "early damage counts as in the air");
  step(base + 1000);
  assert.notEqual(p.anim?.kind, "attack", "thrower does not swing on message arrival");
  step(base + 2170);
  assert.equal(p.anim?.kind, "attack", "thrower swings 180 ms before launch");
  step(base + 2900);
  assert.equal(bossDebug().shownHp, 960, "first tomato and 3 undrawn hits land together");
  let last = bossDebug().shownHp;
  for (let t = base + 2910; t <= base + 3750; t += 20) {
    step(t);
    const shown = bossDebug().shownHp;
    assert.ok(shown <= last + 0.001, "shown health never jumps up");
    assert.ok(shown <= 1000, "never above max health");
    last = shown;
  }
  assert.equal(bossDebug().shownHp, hp, "bar ends at server health");
  assert.equal(bossDebug().throws, 0);
});

test("a win during the entrance shows no name or sign and starts once after 3150, then clears", () => {
  resetBossTest();
  const base = 5_300_000;
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000, hp: 20, maxHp: 20 }), base);
  acceptBoss(
    OPEN({
      openedAt: base,
      closesAt: base + 90_000,
      hp: 0,
      maxHp: 20,
      hit: { n: 1, userId: "u1", name: "Alice", damage: 20 },
      result: { won: true, hitters: 1, top: { userId: "u1", name: "Alice", damage: 20 }, pay: 10, paid: ["u1"] },
    }),
    base + 800,
  );
  for (const t of [0, 600, 1700, 2000, 2120, 2500, 2900, 3100, 3140]) {
    step(base + t);
    assert.equal(bossDebug().phase, "active", "still active at " + t);
  }
  step(base + 3150);
  assert.equal(bossDebug().phase, "win", "win starts at 3150");
  step(base + 3150 + 5500 + 10);
  assert.equal(bossShowing(base + 3150 + 5500 + 10), false, "boss and entrance clear after the win");
  assert.equal(entrance.entranceDebug().grit, 0);
  assert.equal(entrance.entranceDebug().chunks, 0);
});

test("only a boss beaten before its name shows loses its sign", () => {
  resetBossTest();
  const base = 5_350_000;
  const won = {
    won: true,
    hitters: 1,
    top: { userId: "u1", name: "Alice", damage: 20 },
    pay: 10,
    paid: ["u1"],
  };
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000, hp: 20, maxHp: 20 }), base);
  acceptBoss(
    OPEN({
      openedAt: base,
      closesAt: base + 90_000,
      hp: 0,
      maxHp: 20,
      hit: { n: 1, userId: "u1", name: "Alice", damage: 20 },
      result: won,
    }),
    base + 800,
  );
  assert.equal(bossDebug().beatenEarly, true, "beaten at 800 ms is early");

  resetBossTest();
  const base2 = base + 20_000;
  acceptBoss(OPEN({ openedAt: base2, closesAt: base2 + 90_000, hp: 20, maxHp: 20 }), base2);
  acceptBoss(
    OPEN({
      openedAt: base2,
      closesAt: base2 + 90_000,
      hp: 0,
      maxHp: 20,
      hit: { n: 1, userId: "u1", name: "Alice", damage: 20 },
      result: won,
    }),
    base2 + 3000,
  );
  assert.equal(bossDebug().beatenEarly, false, "beaten at 3000 ms keeps the name and sign");
  assert.equal(bossDebug().phase, "active");
  step(base2 + 3730);
  assert.equal(bossDebug().phase, "win");

  resetBossTest();
  const base3 = base + 40_000;
  acceptBoss(OPEN({ openedAt: base3, closesAt: base3 + 90_000, hp: 20, maxHp: 20 }), base3);
  acceptBoss(
    OPEN({
      openedAt: base3,
      closesAt: base3 + 90_000,
      hp: 0,
      maxHp: 20,
      hit: { n: 1, userId: "u1", name: "Alice", damage: 20 },
      result: won,
    }),
    base3 + 20_000,
  );
  assert.equal(bossDebug().beatenEarly, false, "beaten after the entrance keeps the sign");
  assert.equal(bossDebug().phase, "active");
  assert.equal(bossDebug().shownHp, 20, "the hit is still in the air");
  step(base3 + 20_730);
  assert.equal(bossDebug().phase, "win");
  assert.equal(bossDebug().shownHp, 0);
});

test("early non-win close releases held fighters and clears at once; later close walks off", () => {
  resetBossTest();
  const base = 5_400_000;
  const p = stage.spawn("alice", { userId: "u1", label: "Alice", x: 300 });
  assert.ok(p);
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000 }), base);
  step(base + 600);
  assert.ok((p.holdUntil || 0) >= base + 3150);
  acceptBoss(OPEN({ openedAt: 0, closesAt: 0, bossId: "", name: "", hp: 0, maxHp: 0 }), base + 800);
  assert.equal(bossShowing(base + 800), false, "early close clears the boss at once");
  assert.ok(!((p.holdUntil || 0) > base + 800), "held fighter is released");
  resetBossTest();
  const base2 = 5_410_000;
  acceptBoss(OPEN({ openedAt: base2, closesAt: base2 + 90_000 }), base2);
  step(base2 + 2200);
  acceptBoss(OPEN({ openedAt: 0, closesAt: 0, bossId: "", name: "", hp: 0, maxHp: 0 }), base2 + 2200);
  assert.equal(bossDebug().phase, "silent", "late close walks off from place");
  step(base2 + 2200 + 2100);
  assert.equal(bossShowing(base2 + 2200 + 2100), false);
});

test("early close restores a fighter's pre-existing holdUntil instead of clearing it", () => {
  resetBossTest();
  const base = 5_450_000;
  const p = stage.spawn("alice", { userId: "u1", label: "Alice", x: 300 });
  assert.ok(p);
  p.holdUntil = base + 3000;
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000 }), base);
  step(base + 600);
  assert.ok((p.holdUntil || 0) >= base + 3150);
  acceptBoss(OPEN({ openedAt: 0, closesAt: 0, bossId: "", name: "", hp: 0, maxHp: 0 }), base + 800);
  assert.equal(bossShowing(base + 800), false, "early close clears the boss at once");
  assert.equal(p.holdUntil, base + 3000, "pre-existing hold is restored");
  resetBossTest();
});

test("fx off removes grit, dust, chunks, hops and knock-back but keeps beats, drop, roar and sign", () => {
  resetBossTest();
  stage.switches.overlayFx = false;
  const base = 5_500_000;
  const p = stage.spawn("alice", { userId: "u1", label: "Alice", x: 300 });
  assert.ok(p);
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000 }), base);
  for (const at of [150, 600, 1000, 1350]) {
    step(base + at);
    assert.equal(entrance.entranceDebug().grit, 0, "no grit with fx off");
    assert.equal(p.vy, 0, "no hop with fx off");
  }
  step(base + 600);
  assert.ok((p.holdUntil || 0) >= base + 3150, "beat 2 still holds");
  assert.equal(p.floatText?.text, "!", "beat 2 still shows '!'");
  step(base + 2000);
  assert.equal(entrance.entranceDebug().chunks, 0, "no chunks with fx off");
  assert.equal(bossDebug().dust, 0, "no dust with fx off");
  step(base + 2120);
  assert.equal(p.vy, 0, "no knock-back with fx off");
  assert.notEqual(p.anim?.kind, "dodge");
  stage.switches.overlayFx = true;
});

test("duelists, replaying and knocked-out fighters are untouched by the entrance", () => {
  resetBossTest();
  const base = 5_600_000;
  const duel = stage.spawn("duel", { userId: "duel", label: "Duel", x: 300 });
  const replay = stage.spawn("replay", { userId: "replay", label: "Replay", x: 320 });
  const ko = stage.spawn("ko", { userId: "ko", label: "Ko", x: 340 });
  const free = stage.spawn("free", { userId: "free", label: "Free", x: 360 });
  assert.ok(duel && replay && ko && free);
  stage.arena.duels = [{ id: "d1", a: "duel", b: "opp", status: "active", hp: {} }];
  stage.replays.set("r1", { id: "r1", a: "replay", b: "replayopp", status: "active", hp: {} });
  ko.koUntil = base + 20_000;
  ko.koHoldUntil = base + 20_000;
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000 }), base);
  const snap = (p: typeof duel) => ({
    direction: p.direction,
    vy: p.vy,
    holdUntil: p.holdUntil,
    bubbleUntil: p.bubbleUntil,
    floatText: p.floatText,
    anim: p.anim,
  });
  const before = [duel, replay, ko].map(snap);
  for (const t of [150, 600, 1000, 1350, 1700, 2000, 2120, 2500]) step(base + t);
  assert.deepEqual([duel, replay, ko].map(snap), before, "immune fighters untouched");
  assert.ok((free.holdUntil || 0) >= base + 3150, "free fighter held");
  assert.equal(free.floatText?.text, "!");
});

test("particle caps hold and every list clears at the end; demo bosses match the server list", () => {
  resetBossTest();
  assert.equal(rules.MAX_GRIT, 48);
  assert.equal(rules.MAX_ENTRANCE_DUST, 40);
  assert.equal(rules.MAX_CHUNKS, 14);
  assert.equal(rules.MAX_SHOUT_SQUARES, 21);
  assert.equal(BOSS_CAPS.MAX_AIR_TOMATOES, 12);
  assert.deepEqual(
    rules.DEMO_BOSSES.map(([id, name]) => [id, name]),
    [
      ["golem", "Golem"],
      ["frost-dragon", "Frost Dragon"],
      ["ancient-treant", "Ancient Treant"],
      ["shuten-oni", "Shuten Oni"],
      ["eight-head-serpent", "Eight Head Serpent"],
      ["bronze-giant", "Bronze Giant"],
      ["lava-colossus", "Lava Colossus"],
      ["thunder-titan", "Thunder Titan"],
      ["void-devourer", "Void Devourer"],
      ["seraph", "Seraph"],
      ["skeleton-lord", "Skeleton Lord"],
      ["stone-golem", "Stone Golem"],
      ["gashadokuro", "Gashadokuro"],
      ["fallen-immortal", "Fallen Immortal"],
      ["jiaolong", "Jiaolong"],
      ["nine-tail-spirit", "Nine Tail Spirit"],
      ["jade-golem", "Jade Golem"],
      ["jade-treant", "Jade Treant"],
    ],
    "demo bosses match server/boss.ts BOSSES",
  );
  for (const [id] of rules.DEMO_BOSSES) assert.ok(MOVES[id], `${id} has its own strike, not the grey default`);
  assert.equal(rules.demoBossFor(null), null);
  assert.equal(rules.demoBossFor(""), null);
  assert.deepEqual(rules.demoBossFor("golem"), { bossId: "golem", name: "Golem" });
  assert.deepEqual(rules.demoBossFor("not-a-boss"), { bossId: "frost-dragon", name: "Frost Dragon" });
  const base = 5_700_000;
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000 }), base);
  step(base + 1350);
  assert.ok(entrance.entranceDebug().grit <= 48, "grit cap");
  step(base + 2000);
  assert.ok(entrance.entranceDebug().chunks <= 14, "chunk cap");
  assert.ok(bossDebug().dust <= 40, "dust cap");
  clearBoss();
  assert.equal(bossShowing(base + 2000), false, "clearBoss clears everything");
  assert.deepEqual(entrance.entranceDebug(), { grit: 0, chunks: 0 });
  assert.equal(bossDebug().dust, 0);
  assert.equal(bossDebug().throws, 0);
});

test("slam jolt, roar sway and mid-air duel knock-back cancellation", () => {
  resetBossTest();
  const base = 5_800_000;
  const place = bossMod.bossPlaceX(126, bossMod.bossScale(90, stage.size, stage.height), stage.width);
  const p = stage.spawn("alice", { userId: "u1", label: "Alice", x: place - 10 });
  assert.ok(p);
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000 }), base);
  const k = entrance.scaleK();
  assert.equal(bossMod.bossStageJolt(base + 1999), 0, "no jolt before the slam");
  assert.equal(bossMod.bossStageJolt(base + 2000), Math.round(-12 * k), "jolt up at the slam");
  assert.equal(bossMod.bossStageJolt(base + 2079), Math.round(-12 * k), "jolt stays up through 2080");
  assert.equal(bossMod.bossStageJolt(base + 2080), Math.round(4 * k), "small rebound after 2080");
  assert.equal(bossMod.bossStageJolt(base + 2139), Math.round(4 * k), "rebound holds to 2140");
  assert.equal(bossMod.bossStageJolt(base + 2140), 0, "jolt ends at 2140");
  assert.equal(entrance.roarOffsetX(rules.ROAR_START, 2), 0, "no sway at roar start");
  assert.equal(entrance.roarOffsetX(2400, 2), 2, "leans back partway at 2400");
  assert.equal(entrance.roarOffsetX(rules.ROAR_LUNGE_AT, 2), 8, "leans back right at 2500");
  assert.equal(entrance.roarOffsetX(rules.ROAR_HOLD_AT, 2), -12, "lunges left past place at 2580");
  assert.equal(entrance.roarOffsetX(2700, 2), -12, "holds the lunge");
  assert.equal(entrance.roarOffsetX(rules.ROAR_END, 2), 0, "returns to place by 3150");
  stage.switches.overlayFx = false;
  assert.equal(bossMod.bossStageJolt(base + 2000), 0, "no jolt with fx off");
  stage.switches.overlayFx = true;
  step(base + rules.FREEZE_END);
  const duel = { id: "d1", a: "u1", b: "opp", status: "active", hp: {} };
  const beforeX = p.x;
  entrance.stepBossKnockback(p, null, base + rules.FREEZE_END, 0.05, -1000, 1000);
  assert.ok(p.x < beforeX, "knock-back pushes a fighter away from the boss");
  const pushedX = p.x;
  entrance.stepBossKnockback(p, duel, base + rules.FREEZE_END + 50, 0.05, -1000, 1000);
  assert.equal(p.x, pushedX, "entering a duel mid-air drops the sideways push");
  entrance.stepBossKnockback(p, null, base + rules.FREEZE_END + 100, 0.05, -1000, 1000);
  assert.equal(p.x, pushedX, "no push resumes after the duel cancelled it");
  clearBoss();
  stage.players.clear();
});

test("each of the six bosses plays its own attack frames and poses at its own times", () => {
  type BossSpec = {
    id: string;
    w: number;
    h: number;
    counts: Record<string, number>;
    checks: [number, string, number][];
  };
  const specs: BossSpec[] = [
    {
      id: "golem",
      w: 126,
      h: 99,
      counts: { idle: 1, walk: 1, attack: 12, ko: 1 },
      checks: [
        [2600, "attack", 11],
        [3440, "attack", 0],
        [3700, "idle", 0],
      ],
    },
    {
      id: "frost-dragon",
      w: 126,
      h: 88,
      counts: { idle: 1, walk: 4, attack: 5, ko: 1 },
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
      w: 88,
      h: 88,
      counts: { idle: 1, walk: 1, attack: 10, ko: 1 },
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
      w: 128,
      h: 83,
      counts: { idle: 1, walk: 1, attack: 3, ko: 1 },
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
      w: 126,
      h: 46,
      counts: { idle: 1, walk: 1, attack: 3, ko: 1 },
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
      w: 126,
      h: 73,
      counts: { idle: 1, walk: 1, attack: 4, ko: 1, jump: 1 },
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
  const saved = new Map(spritesMod.sprites);
  try {
    for (const spec of specs) {
      const { id, w, h, counts } = spec;
      let total = 0;
      for (const n of Object.values(counts)) total += n;
      const frames = Array.from({ length: total }, (_, i) => ({ x: i * w, y: 0, w, h }));
      const animations: Record<string, { x: number; y: number; w: number; h: number }[]> = {};
      let cursor = 0;
      for (const [name, n] of Object.entries(counts)) {
        animations[name] = frames.slice(cursor, cursor + n);
        cursor += n;
      }
      // as: the Node test stub only needs the image's width and height
      const image = { width: w * total, height: h } as unknown as HTMLImageElement;
      spritesMod.sprites.set(id, {
        image,
        imageFor: () => image,
        loaded: true,
        failed: false,
        fps: 8,
        frames,
        animations,
        load() {},
      });
      const scale = 2;
      const m = {
        h0: h,
        rawW: w,
        cellW: w,
        cellH: h,
        centerX: w / 2,
        bottomY: h,
        scale,
        bodyW: w * scale,
        bodyH: h * scale,
        top: 1080 - 46 - h * scale,
      };
      const base = 5_900_000;
      const b = {
        openedAt: base,
        enteredAt: base,
        fresh: true,
        phase: "active",
        beatenEarly: false,
        result: null,
        bossId: id,
        name: id,
        // as: the entrance layout only reads these boss fields
      } as Parameters<typeof entrance.entranceBodyLayout>[0];
      const place = 1536;
      for (const [at, anim, idx] of spec.checks) {
        const lay = entrance.entranceBodyLayout(b, m, place, 1034, base + at);
        assert.ok(lay.draw && lay.frame, `${id}: draws at ${at}`);
        const want = animations[anim]?.[idx];
        assert.ok(want, `${id}: ${anim} frame ${idx} exists`);
        assert.equal(lay.frame.x, want.x, `${id}: ${anim} frame ${idx} at ${at}`);
      }
      if (id === "frost-dragon") {
        const dive = entrance.entranceBodyLayout(b, m, place, 1034, base + 2500);
        assert.ok(dive.x > place, "frost-dragon: dives in from the right");
      }
      if (id === "shuten-oni") {
        const lean = entrance.entranceBodyLayout(b, m, place, 1034, base + 3150);
        assert.ok(lean.x > place, "shuten-oni: leans back at 3150");
        const lunge = entrance.entranceBodyLayout(b, m, place, 1034, base + 3230);
        assert.ok(lunge.x < place, "shuten-oni: lunges forward at 3230");
      }
      if (id === "bronze-giant") {
        const lean = entrance.entranceBodyLayout(b, m, place, 1034, base + 3600);
        assert.ok(lean.x > place, "bronze-giant: leans back at 3600");
        const lunge = entrance.entranceBodyLayout(b, m, place, 1034, base + 3680);
        assert.ok(lunge.x < place, "bronze-giant: lunges forward at 3680");
      }
      if (id === "ancient-treant") {
        const rising = entrance.entranceBodyLayout(b, m, place, 1034, base + 2350);
        assert.ok(rising.draw && rising.clipFloor === 1034, "ancient-treant: rises clipped at the floor");
      }
      if (id === "eight-head-serpent") {
        const rising = entrance.entranceBodyLayout(b, m, place, 1034, base + 2700);
        assert.ok(rising.draw && rising.clipFloor === 1034, "eight-head-serpent: rises clipped at the floor");
        const strike = entrance.entranceBodyLayout(b, m, place, 1034, base + 3160);
        assert.ok(strike.x < place, "eight-head-serpent: shifts left on a strike");
      }
    }
  } finally {
    spritesMod.sprites.clear();
    for (const [id, sprite] of saved) spritesMod.sprites.set(id, sprite);
  }
});

test("a snapshot whose clock offset moved by a few ms keeps the same fight: entrance, tomatoes and win go on", (t) => {
  resetBossTest();
  const base = 6_000_000;
  let clock = base;
  t.mock.method(Date, "now", () => clock);
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((message: { data: string }) => void) | null = null;
    constructor() {
      sockets.push(this);
    }
    send() {}
    close() {}
  }
  const none = OPEN({ openedAt: 0, closesAt: 0, bossId: "", name: "", hp: 0, maxHp: 0 });
  const open = OPEN({ openedAt: base, closesAt: base + 90_000, hp: 40, maxHp: 40 });
  const snapshot = (latency: number, boss: BossShow) => ({
    revision: 1,
    players: [],
    duels: [],
    events: [],
    serverNow: clock - latency,
    boss,
  });
  const client = createArenaClient({
    channel: "test",
    first: { state: snapshot(30, none), at: clock },
    onBoss: (show) => acceptBoss(show, clock),
    pingMs: 0,
    watchdogMs: 0,
    // as: the client only uses the socket members the fake has
    WebSocketImpl: FakeSocket as unknown as new (url: string) => WebSocket,
  });
  const send = (message: unknown) => sockets[0]?.onmessage?.({ data: JSON.stringify(message) });
  sockets[0]?.onopen?.();
  send(snapshot(30, none));
  send({ type: "boss", ...open });
  const enteredAt = bossMod.boss?.enteredAt;
  clock = base + 1000;
  send({ type: "boss", ...open, hp: 20, hit: { n: 1, userId: "u1", name: "Alice", damage: 20 } });
  for (const [time, latency] of [
    [1200, 34],
    [1800, 27],
    // as: each pair is a known [time, latency] literal
  ] as [number, number][]) {
    clock = base + time;
    send(snapshot(latency, { ...open, hp: 20 }));
    assert.equal(bossMod.boss?.fresh, true);
    assert.equal(bossMod.boss?.enteredAt, enteredAt);
    assert.equal(bossDebug().throws, 1);
    assert.equal(bossDebug().shownHp, 40);
  }
  clock = base + 5000;
  send({ ...snapshot(40, none), revision: 0 });
  send({
    type: "boss",
    ...open,
    closesAt: 0,
    hp: 0,
    hit: { n: 2, userId: "u1", name: "Alice", damage: 20 },
    result: { won: true, hitters: 1, top: { userId: "u1", name: "Alice", damage: 40 }, pay: 10, paid: ["u1"] },
  });
  step(clock + 730);
  assert.equal(bossDebug().phase, "win");
  client.disconnect();
  clearBoss();
});

test("the next boss that opens during an ending replaces it and plays its whole entrance", () => {
  const top = { userId: "u1", name: "Alice", damage: 10 };
  for (const [i, ending] of (["win", "timeout", "silent"] as const).entries()) {
    resetBossTest();
    const base = 10_000_000 + i * 100_000;
    const golem = OPEN({
      openedAt: base - 6000,
      closesAt: base + 90_000,
      bossId: "golem",
      name: "Golem",
      hp: 10,
      maxHp: 10,
    });
    acceptBoss(golem, base);
    if (ending === "win") {
      const hit = { n: 1, ...top };
      acceptBoss(
        { ...golem, closesAt: 0, hp: 0, hit, result: { won: true, hitters: 1, top, pay: 10, paid: ["u1"] } },
        base,
      );
      step(base + 730);
    } else if (ending === "timeout") {
      acceptBoss({ ...golem, closesAt: 0, result: { won: false, hitters: 1, top, pay: 3, paid: [] } }, base);
    } else acceptBoss(OPEN({ openedAt: 0, closesAt: 0, bossId: "", name: "", hp: 0, maxHp: 0 }), base);
    assert.equal(bossDebug().phase, ending);

    acceptBoss(golem, base + 1000); // a late word on the old fight changes nothing
    assert.equal(bossDebug().phase, ending);
    assert.equal(bossMod.boss?.bossId, "golem");

    const next = base + 1500;
    const dragon = OPEN({
      openedAt: next,
      closesAt: next + 90_000,
      bossId: "frost-dragon",
      name: "Frost Dragon",
      hp: 210,
      maxHp: 210,
    });
    acceptBoss(dragon, next);
    assert.equal(bossDebug().phase, "active", ending);
    assert.equal(bossMod.boss?.bossId, "frost-dragon");
    assert.equal(bossMod.boss?.fresh, true);
    assert.equal(bossMod.boss?.enteredAt, next);
    assert.equal(bossDebug().labels, 0);
    assert.equal(bossDebug().coins, 0);

    acceptBoss({ ...dragon, hp: 190, hit: { n: 1, userId: "u1", name: "Alice", damage: 20 } }, next + 500);
    assert.equal(bossDebug().throws, 1);
    assert.equal(bossDebug().shownHp, 210);
    // Frost Dragon's name lands at 4050, so early tomatoes land from name-50 = 4000.
    step(next + 3990);
    assert.equal(bossDebug().throws, 1, "tomato still in flight before name-50");
    step(next + 4010);
    assert.equal(bossDebug().throws, 0);
    assert.equal(bossDebug().shownHp, 190);
    assert.equal(bossDebug().phase, "active");
    clearBoss();
  }
});

test("a fighter at the left edge of the stage is frozen by the breath when frames come 40 ms apart", () => {
  resetBossTest();
  stage.resize();
  const base = 7_100_000;
  const p = stage.spawn("edge", { userId: "edge", label: "Edge", x: 0 });
  assert.ok(p);
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000, bossId: "frost-dragon", name: "Frost Dragon" }), base);
  for (let t = 3250; t < 3850; t += 40) step(base + t);
  assert.equal(entrance.isFighterFrozen(p, base + 3810), true, "the breath reaches the left edge between frames");
  resetBossTest();
});

test("all five golem boulders carry glow colors at 2550", () => {
  resetBossTest();
  stage.resize();
  const base = 7_200_000;
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000, bossId: "golem", name: "Golem" }), base);
  drawnFills.length = 0;
  drawBossBack(base + 2550);
  const glowColor = bossProps.BOULDER_GLOW_COLORS.Y ?? "";
  const yRunsPerGrid = bossProps.BOULDER_GLOW_ROWS.reduce((sum, row) => {
    let runs = 0;
    for (let i = 0; i < row.length; i++) if (row[i] === "Y" && row[i - 1] !== "Y") runs++;
    return sum + runs;
  }, 0);
  const glowFills = drawnFills.filter((f) => f.color === glowColor && f.alpha === 1);
  assert.equal(glowFills.length, 5 * yRunsPerGrid, "every boulder glows through its cracks at 2550");
  resetBossTest();
});

test("treant cracks reach the treant's place from both sides by 1000 ms", () => {
  resetBossTest();
  stage.resize();
  const base = 7_300_000;
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000, bossId: "ancient-treant", name: "Ancient Treant" }), base);
  drawnFills.length = 0;
  drawBossBack(base + 1000);
  const place = bossPlaceX(88, bossScale(88, 60, 1080), stage.width);
  const crackFills = drawnFills.filter((f) => f.color === "#84cc16" || f.color === "#1c1410");
  assert.ok(crackFills.length > 0, "treant cracks are drawn at 1000 ms");
  const leftNear = crackFills.filter((f) => f.x < place && f.x + f.w >= place - 30);
  const rightNear = crackFills.filter((f) => f.x >= place && f.x <= place + 30);
  assert.ok(leftNear.length > 0, "a left crack cell sits within 30 px of the treant");
  assert.ok(rightNear.length > 0, "a right crack cell sits within 30 px of the treant");
  resetBossTest();
});

test("the oni cut is pointed: twice as tall at its middle as at its second column from either end", () => {
  resetBossTest();
  stage.resize();
  const base = 7_400_000;
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000, bossId: "shuten-oni", name: "Shuten Oni" }), base);
  drawnFills.length = 0;
  drawBossBack(base + 2590);
  const dark = drawnFills.filter((f) => f.color === "#1c0508").sort((a, b) => a.x - b.x);
  assert.ok(dark.length >= 5, "the cut is built from columns");
  const mid = dark[Math.floor(dark.length / 2)];
  const nearEnd = dark[1];
  const nearOtherEnd = dark[dark.length - 2];
  assert.ok(mid && nearEnd && nearOtherEnd, "middle and end columns exist");
  assert.ok(mid.h >= 2 * nearEnd.h, `middle ${mid.h} vs left end ${nearEnd.h}`);
  assert.ok(mid.h >= 2 * nearOtherEnd.h, `middle ${mid.h} vs right end ${nearOtherEnd.h}`);
  resetBossTest();
});

test("serpent water is a dome: the middle columns stand well above the outer ones at 2680 ms", () => {
  resetBossTest();
  stage.resize();
  const base = 7_500_000;
  const c = bossProps.cellPx();
  const bodyH = bossMod.bossScale(46, stage.size, stage.height) * 46;
  const bodyW = 126 * bossMod.bossScale(46, stage.size, stage.height);
  const place = bossPlaceX(126, bossMod.bossScale(46, stage.size, stage.height), stage.width);
  acceptBoss(
    OPEN({ openedAt: base, closesAt: base + 90_000, bossId: "eight-head-serpent", name: "Eight Head Serpent" }),
    base,
  );
  drawnFills.length = 0;
  drawBossBack(base + 2680);
  const columns = drawnFills.filter(
    (f) => (f.color === "#2dd4bf" || f.color === "#0f766e") && f.h > 2 * c + 1 && f.w === 2 * c,
  );
  assert.ok(columns.length >= 4, `water columns drawn at 2680 ms: ${columns.length}`);
  const centered = columns.map((f) => ({ top: f.y, cx: f.x + f.w / 2 }));
  const outerLeft = centered.reduce((a, b) => (b.cx < a.cx ? b : a));
  const outerRight = centered.reduce((a, b) => (b.cx > a.cx ? b : a));
  const outerTop = Math.min(outerLeft.top, outerRight.top);
  const middle = centered.filter((col) => Math.abs(col.cx - place) <= (0.8 * bodyW) / 6);
  assert.ok(middle.length > 0, "middle third columns exist");
  const midTop = Math.min(...middle.map((col) => col.top));
  assert.ok(
    outerTop - midTop >= 0.3 * bodyH,
    `middle water ${midTop} must be at least 0.3 bodyH above outer water ${outerTop}`,
  );
  resetBossTest();
});

test("bronze shock wave has no wide bar on the floor at 3600 ms", () => {
  resetBossTest();
  stage.resize();
  const base = 7_600_000;
  const c = bossProps.cellPx();
  const floorY = stage.height - stage.FLOOR;
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000, bossId: "bronze-giant", name: "Bronze Giant" }), base);
  drawnFills.length = 0;
  drawBossBack(base + 3600);
  bossMod.drawBossThrows(base + 3600);
  const shockColors = new Set(["#fde047", "#fb923c", "#f97316", "#ffffff"]);
  const band = drawnFills.filter(
    (f) => shockColors.has(f.color) && f.y + f.h > floorY - 10 * c && f.y < floorY + 3 * c,
  );
  assert.ok(band.length > 0, "shock crest and trail squares are drawn at 3600 ms");
  const widest = Math.max(...band.map((f) => f.w));
  assert.ok(widest <= 4 * c, `widest shock rectangle ${widest} must not exceed 4c (${4 * c})`);
  resetBossTest();
});

test("bronze shock wave is hopping pixel sparks that pour out clear of the hammer", () => {
  resetBossTest();
  stage.resize();
  const c = bossProps.cellPx();
  const scale = bossMod.bossScale(46, stage.size, stage.height);
  const bodyW = 126 * scale;
  const place = bossPlaceX(126, scale, stage.width);
  const floorY = stage.height - stage.FLOOR;
  const originX = place - 0.7 * bodyW;
  const m = {
    h0: 46,
    rawW: 126,
    cellW: 126,
    cellH: 46,
    centerX: 63,
    bottomY: 46,
    scale,
    bodyW,
    bodyH: 46 * scale,
    top: floorY - 46 * scale,
  };
  for (const elapsed of [3260, 3300, 3400, 3500, 3600, 3700]) {
    drawnFills.length = 0;
    bossPropsExtra.drawBronzeShock(m, place, floorY, elapsed);
    const fills = [...drawnFills];
    assert.ok(fills.length > 0, `shock sparks drawn at ${elapsed} ms`);
    assert.ok(fills.length <= 60, `at most 60 fills at ${elapsed} ms: ${fills.length}`);
    for (const f of fills) {
      assert.ok(f.w <= 3 * c && f.h <= 3 * c, `fill ${f.w}x${f.h} at ${elapsed} ms is at most 3c`);
      assert.ok(f.w > 0 && f.h > 0, "fill has area");
    }
    const p = (elapsed - 3230) / 500;
    const sides = [
      { dir: -1, fills: fills.filter((f) => f.x + f.w / 2 < originX) },
      { dir: 1, fills: fills.filter((f) => f.x + f.w / 2 > originX) },
    ];
    for (const side of sides) {
      for (let i = 0; i < side.fills.length; i++) {
        for (let k = i + 1; k < side.fills.length; k++) {
          const a = side.fills[i];
          const b = side.fills[k];
          if (!a || !b) continue;
          const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
          assert.ok(!overlap, `fills overlap at ${elapsed} ms: ${JSON.stringify([a, b])}`);
        }
      }
      const groundCut = floorY - (18 - 8 * p) * c;
      const ground = side.fills.filter((f) => f.y + f.h > groundCut).sort((a, b) => a.x - b.x);
      for (let i = 1; i < ground.length; i++) {
        const prev = ground[i - 1];
        const cur = ground[i];
        if (!prev || !cur) continue;
        assert.ok(
          cur.x - (prev.x + prev.w) >= c,
          `ground sparks at ${elapsed} ms have at least 1c gap: ${cur.x - (prev.x + prev.w)}`,
        );
      }
      if (ground.length > 0) {
        const frontmost =
          side.dir < 0
            ? ground.reduce((a, b) => (b.x < a.x ? b : a))
            : ground.reduce((a, b) => (b.x + b.w > a.x + a.w ? b : a));
        assert.equal(frontmost.color, "#ffffff", `white is nearest the front at ${elapsed} ms`);
      }
    }
    if (elapsed === 3400) {
      const leftFills = sides[0]?.fills ?? [];
      assert.ok((sides[0]?.fills.length ?? 0) > 0, "left side has sparks at 3400 ms");
      assert.ok((sides[1]?.fills.length ?? 0) > 0, "right side has sparks at 3400 ms");
      assert.ok(leftFills.length >= 20, `left side has at least 20 fills at 3400 ms: ${leftFills.length}`);
      const highestTop = Math.min(...leftFills.map((f) => f.y));
      assert.ok(
        floorY - highestTop >= 28 * c,
        `highest fill top ${floorY - highestTop} is at least 28c (${28 * c}) above floorY`,
      );
      const highBottoms = leftFills.filter((f) => floorY - (f.y + f.h) > 18 * c).map((f) => f.y + f.h);
      const distinctHeights = new Set(highBottoms.map((b) => Math.round(b))).size;
      assert.ok(distinctHeights >= 5, `fills over 18c above floorY sit at 5+ heights at 3400 ms: ${distinctHeights}`);
    }
  }
  drawnFills.length = 0;
  bossPropsExtra.drawBronzeShock(m, place, floorY, 3230);
  assert.equal(drawnFills.length, 0, "nothing draws at 3230 ms");
  stage.switches.overlayFx = false;
  drawnFills.length = 0;
  bossPropsExtra.drawBronzeShock(m, place, floorY, 3400);
  assert.equal(drawnFills.length, 0, "nothing draws with fx off");
  resetBossTest();
});

test("serpent bulge is wide at 1000 ms", () => {
  resetBossTest();
  stage.resize();
  const base = 7_700_000;
  acceptBoss(
    OPEN({ openedAt: base, closesAt: base + 90_000, bossId: "eight-head-serpent", name: "Eight Head Serpent" }),
    base,
  );
  drawnFills.length = 0;
  drawBossBack(base + 1000);
  const c = bossProps.cellPx();
  const green = drawnFills.filter((f) => f.color === "#166534");
  assert.ok(green.length > 0, "the bulge is drawn at 1000 ms");
  const left = Math.min(...green.map((f) => f.x));
  const right = Math.max(...green.map((f) => f.x + f.w));
  assert.ok(right - left >= 20 * c, `bulge green span ${right - left} at least 20c (${20 * c})`);
  resetBossTest();
});

test("bronze footsteps throw big sparks near the right edge at 1000 ms", () => {
  resetBossTest();
  stage.resize();
  const base = 7_800_000;
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000, bossId: "bronze-giant", name: "Bronze Giant" }), base);
  for (let t = 0; t <= 1000; t += 20) step(base + t);
  drawnFills.length = 0;
  drawBossBack(base + 1000);
  bossMod.drawBossThrows(base + 1000);
  const c = bossProps.cellPx();
  const sparks = drawnFills.filter(
    (f) =>
      (f.color === "#fde047" || f.color === "#fb923c" || f.color === "#ffffff") &&
      f.w >= 2 * c &&
      f.h >= 2 * c &&
      f.x > stage.width * 0.7,
  );
  assert.ok(sparks.length >= 8, `bronze: at least 8 big sparks at the right edge, got ${sparks.length}`);
  resetBossTest();
});

test("treant crack is one unbroken dark line across the stage at 1000 ms", () => {
  resetBossTest();
  stage.resize();
  const base = 7_900_000;
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000, bossId: "ancient-treant", name: "Ancient Treant" }), base);
  drawnFills.length = 0;
  drawBossBack(base + 1000);
  const dark = drawnFills.filter((f) => f.color === "#1c1410").sort((a, b) => a.x - b.x);
  assert.ok(dark.length > 0, "treant crack is drawn at 1000 ms");
  let reach = 0;
  for (const f of dark) {
    if (f.x > reach) assert.ok(f.x - reach <= 1, `treant crack gap ${f.x - reach} at x ${reach}`);
    reach = Math.max(reach, f.x + f.w);
  }
  assert.ok(reach >= stage.width - 1, `treant crack reaches the right edge, reach ${reach}`);
  resetBossTest();
});

test("dragon frost creeps in from the right stage edge toward its place at 1200 ms", () => {
  resetBossTest();
  stage.resize();
  const base = 8_000_000;
  const scale = bossMod.bossScale(88, 60, 1080);
  const place = bossPlaceX(88, scale, stage.width);
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000, bossId: "frost-dragon", name: "Frost Dragon" }), base);
  drawnFills.length = 0;
  drawBossBack(base + 1200);
  const ice = drawnFills.filter((f) => f.color === "#7dd3fc");
  const right = ice.filter((f) => f.x >= place);
  assert.ok(right.length > 0, "frost is drawn on the right side at 1200 ms");
  assert.ok(
    right.some((f) => f.x + f.w >= stage.width - 1),
    "a frost column touches the right stage edge",
  );
  const nearPlace = right.filter((f) => f.x < place + 100);
  assert.equal(nearPlace.length, 0, "no frost column lies within 100 px right of place yet");
  resetBossTest();
});

test("dragon floor jet has no gap between its rectangles at 3750 ms", () => {
  resetBossTest();
  stage.resize();
  const base = 8_100_000;
  const scale = bossMod.bossScale(88, 60, 1080);
  const place = bossPlaceX(88, scale, stage.width);
  const bodyW = 88 * scale;
  const floorY = stage.height - stage.FLOOR;
  acceptBoss(OPEN({ openedAt: base, closesAt: base + 90_000, bossId: "frost-dragon", name: "Frost Dragon" }), base);
  drawnFills.length = 0;
  drawBossBack(base + 3750);
  const floorJet = drawnFills
    .filter((f) => f.color === "#bae6fd" && f.y + f.h === floorY && f.x + f.w <= place - 0.85 * bodyW + 1)
    .sort((a, b) => a.x - b.x);
  assert.ok(floorJet.length > 4, `floor jet rectangles drawn at 3750 ms: ${floorJet.length}`);
  let reach = 0;
  for (const f of floorJet) {
    if (f.x > reach) assert.ok(f.x - reach <= 1, `floor jet gap ${f.x - reach} at x ${reach}`);
    reach = Math.max(reach, f.x + f.w);
  }
  resetBossTest();
});

test("golem hush glow is a stepped round light at 2500 ms, and fx off draws none", () => {
  resetBossTest();
  stage.resize();
  const c = bossProps.cellPx();
  const scale = bossMod.bossScale(99, stage.size, stage.height);
  const place = bossPlaceX(126, scale, stage.width);
  const floorY = stage.height - stage.FLOOR;
  const m = {
    h0: 99,
    rawW: 126,
    cellW: 126,
    cellH: 99,
    centerX: 63,
    bottomY: 99,
    scale,
    bodyW: 126 * scale,
    bodyH: 99 * scale,
    top: floorY - 99 * scale,
  };
  const warm = new Set(["#f97316", "#fb923c", "#fde047"]);
  drawnFills.length = 0;
  bossProps.drawGolemProps(m, place, floorY, 2500);
  const glow = drawnFills.filter((f) => warm.has(f.color) && f.alpha < 1);
  assert.ok(glow.length > 0, "golem glow draws at 2500 ms");
  for (const f of glow) {
    assert.ok(f.h <= 2 * c, `glow fill height ${f.h} must be at most 2c (${2 * c})`);
    assert.ok(f.y + f.h <= floorY + 0.01, "glow is cut at floorY");
  }
  const groups = new Map<string, typeof glow>();
  for (const f of glow) {
    const key = `${f.color}@${f.alpha.toFixed(3)}`;
    const list = groups.get(key) ?? [];
    list.push(f);
    groups.set(key, list);
  }
  assert.ok(groups.size >= 4, `heap and floor rings are separate, got ${groups.size}`);
  let overallTop: (typeof glow)[number] | undefined;
  let widestAll = 0;
  for (const rows of groups.values()) {
    const sorted = [...rows].sort((a, b) => a.y - b.y);
    let widestIdx = 0;
    for (let i = 0; i < sorted.length; i++) {
      const r = sorted[i];
      if (r && r.w > (sorted[widestIdx]?.w ?? 0)) widestIdx = i;
    }
    for (let i = widestIdx; i > 0; i--) {
      const lower = sorted[i];
      const upper = sorted[i - 1];
      if (!lower || !upper) continue;
      assert.ok(upper.w <= lower.w + 0.01, "glow rows never widen going up from the widest row");
    }
    const widest = sorted[widestIdx];
    if (widest) widestAll = Math.max(widestAll, widest.w);
    const top = sorted[0];
    if (top && (!overallTop || top.y < overallTop.y)) overallTop = top;
  }
  assert.ok(overallTop, "golem glow has a top row");
  assert.ok(overallTop.w <= 0.5 * widestAll + 0.01, `top row ${overallTop.w} must be at most half widest ${widestAll}`);
  stage.switches.overlayFx = false;
  drawnFills.length = 0;
  bossProps.drawGolemProps(m, place, floorY, 2500);
  assert.equal(drawnFills.filter((f) => warm.has(f.color)).length, 0, "no glow with fx off");
  resetBossTest();
});

test("bronze footsteps are a stepped quarter-round glow cut at the floor at 1000 and 1750 ms", () => {
  resetBossTest();
  stage.resize();
  const c = bossProps.cellPx();
  const floorY = stage.height - stage.FLOOR;
  for (const t of [1000, 1750]) {
    drawnFills.length = 0;
    bossPropsExtra.drawBronzeHeat(floorY, t);
    const rows = [...drawnFills];
    assert.ok(rows.length > 0, `bronze footsteps draw at ${t} ms`);
    const byRing = new Map<string, typeof rows>();
    for (const f of rows) {
      const list = byRing.get(f.color) ?? [];
      list.push(f);
      byRing.set(f.color, list);
    }
    assert.equal(byRing.size, 3, `three rings at ${t} ms`);
    for (const ring of byRing.values()) {
      const up = [...ring].sort((a, b) => b.y - a.y);
      let runX: number | undefined;
      let runLen = 0;
      for (let i = 0; i < up.length; i++) {
        const r = up[i];
        if (!r) continue;
        assert.ok(r.h <= 2 * c + 0.01, "bronze row height is at most 2c");
        assert.ok(r.y + r.h <= floorY + 0.01, "bronze light is cut at floorY");
        const prev = up[i - 1];
        if (prev) assert.ok(r.x >= prev.x - 0.01, "left edge moves right or stays going up");
        if (runX !== undefined && Math.abs(r.x - runX) < 0.01) runLen++;
        else {
          runX = r.x;
          runLen = 1;
        }
        assert.ok(runLen <= 3, `left edge stays in one place for ${runLen} rows at ${t} ms`);
      }
    }
    if (t === 1000) {
      const yellow = rows.filter((f) => f.color === "#fde047").sort((a, b) => a.y - b.y);
      assert.ok(yellow.length >= 6, `yellow footstep ring has at least 6 rows, got ${yellow.length}`);
      const top = yellow[0];
      const bottom = yellow[yellow.length - 1];
      assert.ok(top && bottom, "yellow footstep ring has top and bottom rows");
      assert.ok(top.w <= 0.5 * bottom.w + 0.01, `yellow top row ${top.w} is at most half bottom ${bottom.w}`);
      const lightLeft = Math.min(...rows.map((f) => Math.max(0, f.x)));
      const lightRight = Math.max(...rows.map((f) => Math.min(stage.width, f.x + f.w)));
      const lightTop = Math.min(...rows.map((f) => f.y));
      const lightBottom = Math.max(...rows.map((f) => f.y + f.h));
      assert.ok(lightRight - lightLeft <= 36 * c + 2 * c + 0.01, "footstep light is at most 36c + 2c wide on stage");
      assert.ok(lightBottom - lightTop <= 30 * c + 0.01, "footstep light is at most 30c tall");
      const peakAlpha = (color: string) => Math.max(...rows.filter((f) => f.color === color).map((f) => f.alpha));
      assert.ok(
        peakAlpha("#fde047") > peakAlpha("#fbbf24") && peakAlpha("#fbbf24") > peakAlpha("#f59e0b"),
        "each inner footstep ring is drawn at a higher opacity than the ring outside it",
      );
    }
  }
  stage.switches.overlayFx = false;
  drawnFills.length = 0;
  bossPropsExtra.drawBronzeHeat(floorY, 1000);
  assert.equal(drawnFills.length, 0, "no bronze footsteps with fx off");
  resetBossTest();
});

test("bronze footsteps fade linearly over 400 ms", () => {
  resetBossTest();
  stage.resize();
  const floorY = stage.height - stage.FLOOR;
  const maxAlphaByColor = new Map<string, number>();
  const times = [750, 950, 1050, 1150];
  const recorded: Map<string, number>[] = [];
  for (const t of times) {
    drawnFills.length = 0;
    bossPropsExtra.drawBronzeHeat(floorY, t);
    if (t === 1150) {
      assert.equal(drawnFills.length, 0, "fade is done at age 400 ms");
      break;
    }
    assert.ok(drawnFills.length > 0, `bronze footsteps draw at ${t} ms`);
    const byColor = new Map<string, number>();
    for (const f of drawnFills) {
      const prev = byColor.get(f.color);
      if (prev === undefined || f.alpha > prev) byColor.set(f.color, f.alpha);
    }
    recorded.push(byColor);
    for (const [color, alpha] of byColor) {
      const prev = maxAlphaByColor.get(color);
      if (prev === undefined || alpha > prev) maxAlphaByColor.set(color, alpha);
    }
  }
  const [at0, at200, at300] = recorded;
  assert.ok(at0 && at200 && at300, "three ages recorded");
  let compared = 0;
  for (const [color, alpha0] of at0) {
    const alpha200 = at200.get(color);
    const alpha300 = at300.get(color);
    if (alpha200 === undefined || alpha300 === undefined) continue;
    assert.ok(Math.abs(alpha200 - 0.5 * alpha0) <= 0.02, `alpha at age 200 is half of age 0 for ${color}`);
    assert.ok(Math.abs(alpha300 - 0.25 * alpha0) <= 0.02, `alpha at age 300 is a quarter of age 0 for ${color}`);
    compared++;
  }
  assert.ok(compared > 0, "at least one color compared across ages");
  resetBossTest();
});

test("oni lantern glow is stepped rows growing from 7n at 330 ms to 9n at 400 ms", () => {
  resetBossTest();
  stage.resize();
  const c = bossProps.cellPx();
  const n = Math.round(1.5 * c);
  const glowCell = 2 * n;
  const scale = bossMod.bossScale(83, stage.size, stage.height);
  const place = bossPlaceX(128, scale, stage.width);
  const floorY = stage.height - stage.FLOOR;
  const m = {
    h0: 83,
    rawW: 128,
    cellW: 128,
    cellH: 83,
    centerX: 64,
    bottomY: 83,
    scale,
    bodyW: 128 * scale,
    bodyH: 83 * scale,
    top: floorY - 83 * scale,
  };
  const amberAt = (t: number) => {
    drawnFills.length = 0;
    bossPropsExtra.drawOniProps(m, place, floorY, t);
    return drawnFills.filter((f) => f.color === "#f59e0b");
  };
  const rows330 = amberAt(330);
  const rows400 = amberAt(400);
  assert.ok(rows330.length > 0 && rows400.length > 0, "lantern glow draws at 330 and 400 ms");
  for (const r of [...rows330, ...rows400]) {
    assert.ok(Math.abs(r.h - glowCell) <= 0.01, `lantern glow row height ${r.h} must be 2n=${glowCell}`);
  }
  const maxHalf = (rows: typeof rows330) => Math.max(...rows.map((r) => r.w / 2));
  const h330 = maxHalf(rows330);
  const h400 = maxHalf(rows400);
  assert.ok(h330 >= 7 * n - n - 0.5 && h330 <= 7 * n + n + 0.5, `lantern radius at 330 ms is about 7n=${7 * n}`);
  assert.ok(h400 >= 9 * n - n - 0.5 && h400 <= 9 * n + n + 0.5, `lantern radius at 400 ms is about 9n=${9 * n}`);
  assert.ok(h400 > h330, "lantern glow grows after the first 60 ms");
  assert.ok(rows400.length > rows330.length, "lantern glow adds rows as its radius grows");
  const widths400 = rows400.map((r) => r.w);
  const widest400 = Math.max(...widths400);
  const narrowest400 = Math.min(...widths400);
  assert.ok(
    widest400 >= 2 * narrowest400 - 0.01,
    `lantern widest row ${widest400} at least twice narrowest ${narrowest400}`,
  );
  resetBossTest();
});

test("dragon breath is one continuous jet from mouth to floor with a level joint at the sprite", () => {
  resetBossTest();
  stage.resize();
  const c = bossProps.cellPx();
  const scale = bossMod.bossScale(88, stage.size, stage.height);
  const place = bossPlaceX(88, scale, stage.width);
  const floorY = stage.height - stage.FLOOR;
  const m = {
    h0: 88,
    rawW: 88,
    cellW: 88,
    cellH: 88,
    centerX: 44,
    bottomY: 88,
    scale,
    bodyW: 88 * scale,
    bodyH: 88 * scale,
    top: floorY - 88 * scale,
  };
  const F = Math.round(place - 0.85 * m.bodyW);
  const joinX = place - 0.51 * m.bodyW;
  const endX = Math.round(place - 0.47 * m.bodyW);
  const jointTop = floorY - 0.5 * m.bodyH;
  const jointBottom = floorY - 0.2 * m.bodyH;
  for (const t of [3300, 3500, 3750, 3840]) {
    drawnFills.length = 0;
    bossProps.drawDragonJet(m, place, floorY, t);
    const jet = drawnFills.filter((f) => f.color === "#bae6fd" || f.color === "#ffffff" || f.color === "#38bdf8");
    assert.ok(jet.length > 4, `dragon jet draws at ${t} ms`);
    const pale = drawnFills.filter((f) => f.color === "#bae6fd").sort((a, b) => a.x - b.x);
    assert.ok(pale.length > 4, `pale body columns drawn at ${t} ms`);
    const first = pale[0];
    assert.ok(first, `pale body has a first column at ${t} ms`);
    let reach = first.x;
    for (const f of pale) {
      assert.ok(f.w > 0, `column width is positive at ${t} ms`);
      assert.ok(Math.abs(f.x - reach) < 0.01, `gap or overlap ${f.x - reach} at x ${reach} at ${t} ms`);
      reach = f.x + f.w;
    }
    assert.ok(Math.abs(reach - endX) <= 0.01, `jet reaches the tuck edge at ${t} ms`);
    const slanted = pale.filter((f) => f.x >= F);
    assert.ok(slanted.length > 1, `slanted columns drawn at ${t} ms`);
    for (let i = 1; i < slanted.length; i++) {
      const prev = slanted[i - 1];
      const cur = slanted[i];
      assert.ok(prev && cur, "neighbouring slanted columns exist");
      assert.ok(Math.abs(cur.y - prev.y) <= 2 * c, `slanted top step ${cur.y - prev.y} at ${t} ms`);
      assert.ok(Math.abs(cur.y + cur.h - (prev.y + prev.h)) <= 2 * c, `slanted bottom step at ${t} ms`);
    }
    const edgeX = place - 0.5 * m.bodyW;
    const atEdge = pale.find((f) => f.x <= edgeX && f.x + f.w > edgeX);
    assert.ok(atEdge, `a pale column sits at the sprite's left edge at ${t} ms`);
    assert.ok(Math.abs(atEdge.y - jointTop) <= 2, `joint top ${atEdge.y} vs ${jointTop} at ${t} ms`);
    assert.ok(
      Math.abs(atEdge.y + atEdge.h - jointBottom) <= 2,
      `joint bottom ${atEdge.y + atEdge.h} vs ${jointBottom} at ${t} ms`,
    );
    for (const f of jet) {
      if (f.x + f.w > joinX - 4 * c) {
        assert.ok(f.y >= jointTop - 1, `jet fill at y ${f.y} sticks above the joint at ${t} ms`);
      }
    }
  }
  drawnFills.length = 0;
  bossProps.drawDragonJet(m, place, floorY, 3900);
  const fading = drawnFills.filter((f) => f.color === "#bae6fd");
  assert.ok(fading.length > 0, "floor part still fades at 3900 ms");
  for (const f of fading) {
    assert.ok(Math.abs(f.y + f.h - floorY) < 0.01, "slanted part stops after 3850 ms");
    assert.ok(f.alpha > 0 && f.alpha < 1, "floor part fades after 3850 ms");
  }
  drawnFills.length = 0;
  bossProps.drawDragonJet(m, place, floorY, 4000);
  assert.equal(drawnFills.length, 0, "dragon jet is gone at 4000 ms");
  resetBossTest();
});
