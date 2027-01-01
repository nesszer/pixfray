// The chat boss overlay (src/served/overlay-boss.ts, parse.ts, arena-client.ts): wire parsing, scale and placement,
// the 20-hits-a-second caps, entrance suppression on reload, silent endings and the bossShowing lifecycle.
import test from "node:test";
import assert from "node:assert/strict";
import { parseArenaSnapshot, parseBossShow, resetWarnings } from "../src/served/parse.ts";
import type { BossShow } from "../src/served/parse.ts";

// The overlay modules read the page when they load. These stubs let them load in Node; nothing is drawn.
const g = globalThis as unknown as Record<string, unknown>;
g.location ??= { search: "" };
g.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
g.document ??= { querySelector: () => null, createElement: () => ({ getContext: () => null }) };
g.window ??= g;

const bossMod = await import("../src/served/overlay-boss.ts");
const stage = await import("../src/served/overlay-stage.ts");
const { acceptBoss, clearBoss, bossShowing, bossDebug, drawBossBack, bossScale, bossPlaceX, BOSS_CAPS } = bossMod;

const OPEN = (over: Partial<BossShow> = {}): BossShow => ({
  openedAt: 1000,
  closesAt: 91_000,
  bossId: "frost-dragon",
  name: "Frost Dragon",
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
  assert.equal(good.value?.boss?.bossId, "frost-dragon");
  const bad = parseArenaSnapshot({ ...base, boss: { bossId: 3 } });
  assert.equal(bad.ok, true, "a bad boss never fails the frame");
  assert.equal(bad.value?.boss, undefined);
  const absent = parseArenaSnapshot(base);
  assert.equal(absent.ok, true);
  assert.equal(absent.value?.boss, undefined);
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

test("entrance plays only for a fresh open; a reload or stale open stands still", () => {
  clearBoss();
  assert.equal(bossShowing(), false);
  const now = Date.now();
  acceptBoss(OPEN({ openedAt: now - 6000, closesAt: now + 90_000 }), now);
  const staleX = bossDebug().x;
  assert.equal(bossDebug().open, true);
  clearBoss();
  acceptBoss(OPEN({ openedAt: now - 100, closesAt: now + 90_000 }), now);
  assert.ok(bossDebug().x > staleX, "a fresh open is still walking in from the right edge");
  clearBoss();
  acceptBoss(OPEN({ openedAt: now - 100, closesAt: now + 90_000 }), now, true);
  assert.equal(bossDebug().x, staleX, "suppressFresh (returning from hidden) skips the entrance");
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
