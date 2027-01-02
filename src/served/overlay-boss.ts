// The chat boss on the overlay: a giant from the catalog drops in from above on the right, chat throws tomatoes with
// !hit, and it falls or walks away. The server owns the rules and the money; this file only shows the fight and its ending.
import { floatText, playBossSound, pushFocus } from "./overlay-fx.ts";
import {
  duelFor,
  findPlayer,
  FLOOR,
  height,
  inReplay,
  overlayHidden,
  players,
  size,
  switches,
  wake,
  width,
} from "./overlay-stage.ts";
import type { BossHit, BossResult, BossRound, BossShow } from "./parse.ts";
import { truncateText } from "./text.ts";
import {
  COIN_FLIGHT_MS,
  COIN_MAX,
  EARLY_HIT_GAP_MS,
  FLIGHT_MS,
  FRESH_MS,
  HIT_ANIM_MS,
  LAUNCH_MS,
  NAME_ROW_LIFE_MS,
  NUMBER_LIFE_MS,
  SAME_FIGHT_MS,
  SILENT_MS,
  SPLAT_LIFE_MS,
  TIMEOUT_LAUGH_MS,
  TIMEOUT_MS,
  TIMEOUT_WALK_MS,
  WIN_THUD_MS,
  WIN_TOTAL_MS,
  bossPlaceX,
  clamp01,
  frac,
} from "./overlay-boss-rules.ts";
import {
  bossStageJoltFor,
  clearEntrance,
  drawEntranceBigName,
  clearDust,
  dustCount,
  entranceBodyX,
  entranceShowing,
  isFighterFrozen,
  spawnDust,
  stepDust,
  stepEntrance,
  stepEntranceEffects,
} from "./overlay-boss-entrance.ts";
import { entranceFor } from "./overlay-boss-entrances.ts";
import {
  clearFight,
  fightDebug,
  joinFight,
  queueStrike,
  stepFight,
  strikeJolt,
  swingFrom,
} from "./overlay-boss-strike.ts";
import { drawSign, drawTimeoutText, drawWinText, layoutOf } from "./overlay-boss-paint.ts";
import type { Metrics } from "./overlay-boss-paint.ts";
export { bossResultBox, bossTextBox, bossTextBoxes, drawBossBack, drawBossThrows } from "./overlay-boss-paint.ts";
export { bossPlaceX, bossScale } from "./overlay-boss-rules.ts";

export const FLOOR_Y = () => height - FLOOR;

// ---------- timing and caps ----------
export const MAX_AIR_TOMATOES = 12;
export const NUMBER_BATCH_MS = 250;
export const MAX_FLOAT_LABELS = 6;
export const TINT_GAP_MS = 400;
export const SHIFT_GAP_MS = 250;
export const HIT_SOUND_GAP_MS = 120;
export const MAX_SPLAT_PIXELS = 64;
export const MAX_NAME_ROWS = 6;
export const BOSS_CAPS = Object.freeze({
  MAX_AIR_TOMATOES,
  NUMBER_BATCH_MS,
  MAX_FLOAT_LABELS,
  HIT_SOUND_GAP_MS,
  MAX_SPLAT_PIXELS,
  MAX_NAME_ROWS,
});

// ---------- state ----------
export type RawMetrics = { h0: number; rawW: number; cellW: number; cellH: number; centerX: number; bottomY: number };
type Throw = {
  n: number;
  userId: string;
  name: string;
  damage: number;
  hpDamage: number;
  onStage: boolean;
  launchAt: number;
  landAt: number;
  targetX: number;
  targetY: number;
  startX: number | null;
  startY: number | null;
  swingAt: number;
  swung: boolean;
  early: boolean;
  melee: boolean; // swung up close: lands with no tomato
};
type FloatLabel = { text: string; color: string; start: number; slot: number }; // slot: its row beside the health bar
type NameRow = { slot: number; text: string; start: number };
type Splat = { x: number; y: number; vx: number; vy: number; born: number; life: number; color: string };
type CoinFlight = { userId: string; pay: number; start: number; fromX: number; fromY: number };
type Phase = "active" | "win" | "timeout" | "silent";
export type Boss = {
  openedAt: number;
  closesAt: number;
  bossId: string;
  name: string;
  hp: number;
  maxHp: number;
  enteredAt: number;
  fresh: boolean;
  phase: Phase;
  endAt: number;
  result: BossResult | null;
  beatenEarly: boolean;
  timedOut: boolean;
  turned: boolean;
  thudDone: boolean;
  hitSeen: number;
  trailFrom: number;
  trailAt: number;
  lastTintAt: number;
  tintStart: number;
  lastShiftAt: number;
  shiftStart: number;
  shiftDir: number;
  lastHitSoundAt: number;
  lastCoinSoundAt: number;
  batch: { start: number; count: number; damage: number } | null;
  overflow: { count: number; start: number } | null;
  raw: RawMetrics | null;
};

const throws: Throw[] = [];
const undrawnHits: Throw[] = [];
const labels: FloatLabel[] = [];
const nameRows: NameRow[] = [];
const splats: Splat[] = [];
const coins: CoinFlight[] = [];
export const bossThrows = throws;
export const bossLabels = labels;
export const bossNameRows = nameRows;
export const bossSplats = splats;
export const bossCoins = coins;
export let boss: Boss | null = null;
let steppedAt = -Infinity;

function clearTransient() {
  clearFight();
  throws.length = 0;
  undrawnHits.length = 0;
  labels.length = 0;
  nameRows.length = 0;
  splats.length = 0;
  clearDust();
  coins.length = 0;
}

/** Drops the boss and everything it draws (hidden overlay, show=0). */
export function clearBoss() {
  boss = null;
  clearTransient();
  clearEntrance(true, Date.now());
  steppedAt = -Infinity;
}

/** A boss, its throws, labels, rows, coins or dust is still on screen (the draw loop keeps running). */
export function bossShowing(now = Date.now()) {
  if (boss) return true;
  if (now - steppedAt < 0) return false;
  return (
    throws.length > 0 ||
    undrawnHits.length > 0 ||
    labels.length > 0 ||
    nameRows.length > 0 ||
    splats.length > 0 ||
    dustCount() > 0 ||
    coins.length > 0 ||
    entranceShowing()
  );
}

function placeXOf(b: Boss) {
  const m = layoutOf(b);
  return bossPlaceX(m.cellW, m.scale, width);
}
function offRightOf(m: Metrics) {
  return width + m.bodyW / 2 + 8;
}
export function bodyX(b: Boss, clock: number) {
  const m = layoutOf(b);
  const place = bossPlaceX(m.cellW, m.scale, width);
  if (b.phase === "active") {
    if (b.fresh) return entranceBodyX(b, m, place, clock);
    return place;
  }
  if (b.phase === "timeout") {
    const age = clock - b.endAt;
    const walkStart = b.timedOut ? TIMEOUT_LAUGH_MS : 0;
    if (age < walkStart) return place;
    const t = clamp01((age - walkStart) / TIMEOUT_WALK_MS);
    return place + (offRightOf(m) - place) * t;
  }
  if (b.phase === "silent") {
    const t = clamp01((clock - b.endAt) / SILENT_MS);
    return place + (offRightOf(m) - place) * t;
  }
  return place;
}
function inAirDamage() {
  let sum = 0;
  for (const t of throws) sum += t.hpDamage;
  for (const t of undrawnHits) sum += t.hpDamage;
  return sum;
}
function shownHpOf(b: Boss) {
  return Math.min(b.maxHp, b.hp + inAirDamage());
}
function trailValue(b: Boss, clock: number, current: number) {
  const age = clock - b.trailAt;
  if (age < 0 || age >= 750) return current;
  if (age < 250) return b.trailFrom;
  return b.trailFrom + (current - b.trailFrom) * ((age - 250) / 500);
}

function createBoss(show: BossShow, now: number, fresh: boolean): Boss {
  const spec = entranceFor(show.bossId);
  return {
    openedAt: show.openedAt,
    closesAt: show.closesAt,
    bossId: show.bossId,
    name: show.name,
    hp: show.hp,
    maxHp: show.maxHp,
    enteredAt: fresh ? show.openedAt : now - spec.times.endAt,
    fresh,
    phase: "active",
    endAt: 0,
    result: null,
    beatenEarly: false,
    timedOut: false,
    turned: false,
    thudDone: false,
    hitSeen: 0,
    trailFrom: show.hp,
    trailAt: -Infinity,
    lastTintAt: -Infinity,
    tintStart: -Infinity,
    lastShiftAt: -Infinity,
    shiftStart: -Infinity,
    shiftDir: 1,
    lastHitSoundAt: -Infinity,
    lastCoinSoundAt: -Infinity,
    batch: null,
    overflow: null,
    raw: null,
  };
}

function startSilent(now: number, b: Boss) {
  b.phase = "silent";
  b.endAt = now;
  clearTransient();
  b.batch = null;
}

function startTimeout(now: number, b: Boss, result: BossResult) {
  b.phase = "timeout";
  b.endAt = now;
  b.timedOut = result.hitters > 0;
  b.turned = false;
  throws.length = 0;
  labels.length = 0; // the "got away" line takes their place
  nameRows.length = 0;
  b.overflow = null;
  b.batch = null;
  if (result.pay > 0) {
    for (const id of result.paid) {
      const p = findPlayer(id);
      if (p) {
        floatText(p, `+$${result.pay}`, "#fde047", 2600);
        p.bubbleUntil = now;
      }
    }
  }
}

function finishBoss() {
  boss = null;
  clearTransient();
  clearEntrance(true, Date.now());
}

function flushBatch(at: number, b: Boss) {
  const batch = b.batch;
  if (!batch) return;
  b.batch = null;
  const text = batch.count === 1 ? `-${batch.damage}` : `${batch.count} hits -${batch.damage}`;
  const color = batch.damage >= 25 ? "#fde047" : "#ffffff";
  // Hits landed during the entrance wait for the sign, since their place is beside its bar.
  const start = b.fresh ? Math.max(at, b.enteredAt + entranceFor(b.bossId).times.signAt) : at;
  if (labels.length >= MAX_FLOAT_LABELS) labels.shift();
  let slot = 0;
  while (labels.some((l) => l.slot === slot)) slot++; // the lowest free row
  labels.push({ text, color, start, slot });
}

function addBatch(damage: number, clock: number, b: Boss) {
  if (b.batch && clock - b.batch.start < NUMBER_BATCH_MS) {
    b.batch.count++;
    b.batch.damage += damage;
    return;
  }
  if (b.batch) flushBatch(b.batch.start + NUMBER_BATCH_MS, b);
  b.batch = { start: clock, count: 1, damage };
}

function addNameRow(name: string, damage: number, clock: number, b: Boss) {
  const text = `${truncateText(name, 16, "…")} -${damage}`;
  const taken = new Set<number>();
  for (const r of nameRows) if (clock - r.start < NAME_ROW_LIFE_MS) taken.add(r.slot);
  let slot = -1;
  for (let i = 0; i < MAX_NAME_ROWS; i++)
    if (!taken.has(i)) {
      slot = i;
      break;
    }
  if (slot >= 0) {
    nameRows.push({ slot, text, start: clock });
    return;
  }
  if (b.overflow && clock - b.overflow.start < NAME_ROW_LIFE_MS)
    b.overflow = { count: b.overflow.count + 1, start: clock };
  else b.overflow = { count: 1, start: clock };
}

function spawnSplats(x: number, y: number, clock: number, [dark, light]: readonly [string, string]) {
  for (let i = 0; i < 8; i++) {
    if (splats.length >= MAX_SPLAT_PIXELS) splats.shift();
    splats.push({
      x,
      y,
      vx: (Math.random() - 0.5) * 280,
      vy: -60 - Math.random() * 160,
      born: clock,
      life: SPLAT_LIFE_MS,
      color: i % 2 ? dark : light,
    });
  }
}

function startThud(clock: number, b: Boss) {
  labels.length = 0;
  playBossSound("ko");
  const m = layoutOf(b);
  const bx = bodyX(b, clock);
  if (switches.overlayFx) {
    spawnDust(bx, m.bodyW, clock);
    for (const p of players.values()) {
      if (duelFor(p) || p.koUntil > clock) continue;
      p.vy = -220;
      p.anim = { kind: "cheer", start: clock, until: clock + 1400 };
    }
  }
  const result = b.result;
  if (!result) return;
  let count = 0;
  for (const id of result.paid) {
    if (count >= COIN_MAX) break;
    const p = findPlayer(id);
    if (!p) continue;
    count++;
    coins.push({ userId: id, pay: result.pay, start: clock, fromX: bx, fromY: m.top + m.bodyH * 0.5 });
  }
  if (result.top) {
    const topP = findPlayer(result.top.userId);
    if (topP) {
      topP.bigUntil = clock + 3500;
      if (switches.overlayFx) topP.winFx = { id: topP.winEffect || "confetti", start: clock, seed: (clock % 997) + 1 };
    }
  }
}

function landHit(t: Throw, clock: number, b: Boss, before: number) {
  const after = shownHpOf(b);
  if (after < before) {
    b.trailFrom = before;
    b.trailAt = clock;
  }
  if (clock - b.lastHitSoundAt >= HIT_SOUND_GAP_MS) {
    b.lastHitSoundAt = clock;
    playBossSound("hit");
  }
  if (clock - b.lastTintAt >= TINT_GAP_MS) {
    b.lastTintAt = clock;
    b.tintStart = clock;
  }
  if (switches.overlayFx) {
    if (clock - b.lastShiftAt >= SHIFT_GAP_MS) {
      b.lastShiftAt = clock;
      b.shiftStart = clock;
      const p = findPlayer(t.userId);
      const ox = t.onStage && p ? p.x : bodyX(b, clock) - 300;
      b.shiftDir = ox <= bodyX(b, clock) ? 1 : -1;
    }
    spawnSplats(t.targetX, t.targetY, clock, t.melee ? ["#fde047", "#ffffff"] : ["#b91c1c", "#ef4444"]);
  }
  if (t.onStage) addBatch(t.damage, clock, b);
  else addNameRow(t.name, t.damage, clock, b);
}

// One round: its attacks land spread over most of a second, then the strike.
function applyRound(show: BossShow, round: BossRound, now: number) {
  const b = boss;
  if (!b) return;
  let hp = b.hp;
  const gap = Math.min(110, 800 / Math.max(1, round.hits.length));
  for (const [i, hit] of round.hits.entries()) {
    if (hit.n <= b.hitSeen) continue;
    hp = Math.max(0, hp - hit.damage);
    applyHit({ ...show, hp, hit }, now, i * gap);
  }
  b.hp = show.hp;
  if (!show.result) queueStrike(round.struck, now, round.downMs);
}

function applyHit(show: BossShow, now: number, delay = 0) {
  const b = boss;
  const hit: BossHit | undefined = show.hit;
  if (!b || !hit) return;
  if (hit.n <= b.hitSeen) return;
  b.hitSeen = hit.n;
  const before = shownHpOf(b);
  const remaining = Math.max(0, b.hp);
  b.hp = show.hp;
  b.maxHp = show.maxHp;
  const p = findPlayer(hit.userId);
  const onStage = Boolean(p);
  joinFight(hit.userId);
  const times = entranceFor(b.bossId).times;
  const early = b.fresh && b.phase === "active" && now < b.enteredAt + times.earlyLandAt;
  const m = layoutOf(b);
  const place = placeXOf(b);
  const baseX = early ? place : bodyX(b, now);
  const free = p && !early && !duelFor(p) && !inReplay(p) && !(p.koUntil > now);
  const from = free ? swingFrom(p, Boolean(show.round)) : null;
  const melee = from !== null;
  const facing = (from ?? p?.x ?? 0) > place ? -1 : 1;
  // a swing from beside the boss sparks on its flank, one from under it just ahead of the fighter
  const swingX = Math.max(place - m.bodyW * 0.4, Math.min(place + m.bodyW * 0.4, (from ?? 0) + facing * size * 0.55));
  const targetX = melee ? swingX : baseX + (frac(hit.n, 1) * 2 - 1) * 0.25 * m.bodyW;
  const targetY = melee ? FLOOR_Y() - size * 0.7 : m.top + (0.35 + frac(hit.n, 2) * 0.4) * m.bodyH;
  let launchAt = now + delay + LAUNCH_MS;
  let swingAt = now + delay;
  if (early) {
    const i = throws.filter((t) => t.early).length;
    launchAt = Math.max(now + LAUNCH_MS, b.enteredAt + times.earlyLaunchAt + EARLY_HIT_GAP_MS * i);
    swingAt = launchAt - LAUNCH_MS;
  } else if (!delay && p && !duelFor(p) && !inReplay(p) && !(p.koUntil > now) && !isFighterFrozen(p, now)) {
    p.direction = facing;
    p.anim = { kind: "attack", start: now, until: now + HIT_ANIM_MS };
    p.holdUntil = Math.max(p.holdUntil || 0, now + HIT_ANIM_MS);
  }
  const throwHit: Throw = {
    n: hit.n,
    userId: hit.userId,
    name: hit.name,
    damage: hit.damage,
    hpDamage: Math.min(hit.damage, remaining),
    onStage,
    launchAt,
    landAt: launchAt + (melee ? 60 : FLIGHT_MS),
    targetX,
    targetY,
    startX: null,
    startY: null,
    swingAt,
    swung: !early && !delay,
    early,
    melee,
  };
  if (early) {
    if (throws.length >= MAX_AIR_TOMATOES) {
      undrawnHits.push({
        ...throwHit,
        launchAt: b.enteredAt + times.earlyLandAt,
        landAt: b.enteredAt + times.earlyLandAt,
        swingAt: 0,
        swung: true,
      });
    } else throws.push(throwHit);
  } else if (throws.length >= MAX_AIR_TOMATOES && show.round) undrawnHits.push(throwHit);
  else if (throws.length >= MAX_AIR_TOMATOES) landHit(throwHit, now, b, before);
  else throws.push(throwHit);
}

// The server never picks the same boss twice in a row, so the id plus a close opening time names one fight.
const sameFight = (b: Boss, show: BossShow) =>
  b.bossId === show.bossId && Math.abs(b.openedAt - show.openedAt) < SAME_FIGHT_MS;

/** The server's word on the boss (local times): snapshot, open, hit or ending. */
export function acceptBoss(show: BossShow, now = Date.now(), suppressFresh = false) {
  if (overlayHidden()) {
    clearBoss();
    return;
  }
  wake();
  if (show.result) {
    const b = boss;
    if (!b || b.phase !== "active" || b.result) return;
    if (show.openedAt > 0 && !sameFight(b, show)) return;
    if (show.bossId && b.bossId !== show.bossId) return;
    if (show.hit) applyHit(show, now);
    if (show.round) applyRound(show, show.round, now);
    b.hp = show.hp;
    b.result = show.result;
    const times = entranceFor(b.bossId).times;
    b.beatenEarly = show.result.won && b.fresh && now < b.enteredAt + times.nameAt;
    if (!show.result.won) {
      if (now < b.enteredAt + times.standsAt) {
        clearEntrance(true, now);
        clearBoss();
        return;
      }
      clearEntrance(true, now);
      startTimeout(now, b, show.result);
    }
    return;
  }
  if (show.closesAt > 0) {
    if (!boss || !sameFight(boss, show) || boss.phase !== "active") {
      if (boss && boss.phase !== "active" && sameFight(boss, show)) return; // a late word on the fight whose ending is playing
      const fresh = !suppressFresh && now - show.openedAt < FRESH_MS;
      clearEntrance(true, now);
      boss = createBoss(show, now, fresh);
      clearTransient();
    } else {
      const b = boss;
      b.closesAt = show.closesAt;
      b.name = show.name;
      b.bossId = show.bossId;
      if (show.round) {
        b.maxHp = show.maxHp;
        applyRound(show, show.round, now);
      } else if (show.hit) applyHit(show, now);
      else {
        b.hp = show.hp;
        b.maxHp = show.maxHp;
      }
    }
    return;
  }
  if (show.openedAt === 0 && show.closesAt === 0) {
    const b = boss;
    if (!b || b.phase !== "active" || b.result) return;
    if (show.bossId && b.bossId !== show.bossId) return;
    if (now < b.enteredAt + entranceFor(b.bossId).times.standsAt) {
      clearEntrance(true, now);
      clearBoss();
      return;
    }
    clearEntrance(true, now);
    startSilent(now, b);
  }
}

function updateCoins(clock: number, b: Boss) {
  for (let i = coins.length - 1; i >= 0; i--) {
    const c = coins[i]!; // i counts down over the list
    if (clock - c.start < COIN_FLIGHT_MS) continue;
    coins.splice(i, 1);
    const p = findPlayer(c.userId);
    if (!p) continue;
    floatText(p, `+$${c.pay}`, "#fde047", 2600);
    p.bubbleUntil = clock;
    if (clock - b.lastCoinSoundAt >= HIT_SOUND_GAP_MS) {
      b.lastCoinSoundAt = clock;
      playBossSound("coin");
    }
  }
}

export function step(clock: number) {
  if (clock === steppedAt) return;
  steppedAt = clock;
  const b = boss;
  if (b) {
    if (b.phase === "active" && b.fresh) {
      const m = layoutOf(b);
      const place = placeXOf(b);
      stepEntrance(b, m, place, FLOOR_Y(), clock);
    }
    stepFight(b, clock);
    for (const t of [...throws, ...undrawnHits]) {
      if (t.swung || clock < t.swingAt) continue;
      t.swung = true;
      if (!t.onStage) continue;
      const p = findPlayer(t.userId);
      if (!p || duelFor(p) || inReplay(p) || p.koUntil > clock) continue;
      if (isFighterFrozen(p, clock)) continue;
      p.direction = p.x > placeXOf(b) ? -1 : 1;
      p.anim = { kind: "attack", start: clock, until: clock + HIT_ANIM_MS };
      p.holdUntil = Math.max(p.holdUntil || 0, clock + HIT_ANIM_MS);
    }
    for (let i = throws.length - 1; i >= 0; i--) {
      const t = throws[i]!; // i counts down over the list
      if (clock < t.landAt) continue;
      const before = shownHpOf(b);
      throws.splice(i, 1);
      landHit(t, clock, b, before);
    }
    for (let i = undrawnHits.length - 1; i >= 0; i--) {
      const t = undrawnHits[i]!; // i counts down over the list
      if (clock < t.landAt) continue;
      const before = shownHpOf(b);
      undrawnHits.splice(i, 1);
      landHit(t, clock, b, before);
    }
    if (b.batch && clock >= b.batch.start + NUMBER_BATCH_MS) flushBatch(b.batch.start + NUMBER_BATCH_MS, b);
    if (
      b.phase === "active" &&
      b.result?.won &&
      b.hp <= 0 &&
      throws.length === 0 &&
      undrawnHits.length === 0 &&
      (!b.fresh || clock >= b.enteredAt + entranceFor(b.bossId).times.releaseAt)
    ) {
      b.phase = "win";
      b.endAt = clock;
      b.thudDone = false;
      pushFocus(placeXOf(b), clock);
    }
    if (b.phase === "win") {
      const age = clock - b.endAt;
      if (!b.thudDone && age >= WIN_THUD_MS) {
        b.thudDone = true;
        startThud(clock, b);
      }
      updateCoins(clock, b);
      if (age >= WIN_TOTAL_MS) finishBoss();
    } else if (b.phase === "timeout") {
      const age = clock - b.endAt;
      const walkStart = b.timedOut ? TIMEOUT_LAUGH_MS : 0;
      if (b.timedOut && !b.turned && age >= walkStart) {
        b.turned = true;
        playBossSound("miss");
      }
      if (age >= TIMEOUT_MS) finishBoss();
    } else if (b.phase === "silent") {
      if (clock - b.endAt >= SILENT_MS) finishBoss();
    }
  }
  for (let i = labels.length - 1; i >= 0; i--) {
    const l = labels[i]!; // !: i counts down over labels
    if (clock - l.start >= NUMBER_LIFE_MS) labels.splice(i, 1);
  }
  for (let i = nameRows.length - 1; i >= 0; i--) {
    const r = nameRows[i]!; // !: i counts down over nameRows
    if (clock - r.start >= NAME_ROW_LIFE_MS) nameRows.splice(i, 1);
  }
  for (let i = splats.length - 1; i >= 0; i--) {
    const sp = splats[i]!; // !: i counts down over splats
    if (clock - sp.born >= sp.life) splats.splice(i, 1);
  }
  stepDust(clock);
  stepEntranceEffects(clock);
  if (boss?.overflow && clock - boss.overflow.start >= NAME_ROW_LIFE_MS) boss.overflow = null;
}
/** The whole-overlay slam jolt (fx on only): up first, then a small rebound, then zero. */
export function bossStageJolt(clock: number) {
  return bossStageJoltFor(boss, clock) || strikeJolt(clock);
}

// ---------- drawing ----------
/** The boss's sign (active) or its ending text (win, timeout): over the fighters and loot. */
export function drawBossFront(clock: number, includeEnding = true) {
  step(clock);
  const b = boss;
  if (!b) return;
  if (b.phase === "active") {
    const m = layoutOf(b);
    const place = placeXOf(b);
    const hp = Math.max(0, shownHpOf(b));
    const trailHp = trailValue(b, clock, hp);
    if (b.fresh) {
      const elapsed = clock - b.enteredAt;
      const times = entranceFor(b.bossId).times;
      if (b.beatenEarly) return;
      if (elapsed < times.signAt) {
        if (elapsed >= times.nameAt) drawEntranceBigName(b, m, place, clock);
        return;
      }
      if (elapsed < times.endAt) {
        const fillProgress =
          elapsed < times.barFillEnd ? clamp01((elapsed - times.signAt) / (times.barFillEnd - times.signAt)) : 1;
        const showTrail = elapsed >= times.barFillEnd;
        const hitPopAge = elapsed >= times.popStart ? elapsed - times.popStart : null;
        drawSign({
          clock,
          bx: bodyX(b, clock),
          bossTop: FLOOR_Y() - m.bodyH,
          hp,
          trailHp,
          maxHp: b.maxHp,
          name: b.name,
          closesAt: b.closesAt,
          fillProgress,
          showTrail,
          hitPopAge,
        });
        return;
      }
    }
    drawSign({
      clock,
      bx: bodyX(b, clock),
      bossTop: FLOOR_Y() - m.bodyH,
      hp,
      trailHp,
      maxHp: b.maxHp,
      name: b.name,
      closesAt: b.closesAt,
    });
    return;
  }
  if (includeEnding) drawBossEndText(clock);
}
/** The boss's win or timeout lines, drawn outside the knockout push-in zoom so the text never leaves the screen. */
export function drawBossEndText(clock: number) {
  const b = boss;
  if (!b) return;
  const m = layoutOf(b);
  const top = b.result?.top;
  if (b.phase === "win") {
    if (top && clock - b.endAt >= WIN_THUD_MS)
      drawWinText({
        clock,
        age: clock - b.endAt,
        bossTop: FLOOR_Y() - m.bodyH,
        centerX: placeXOf(b),
        name: b.name,
        topName: top.name,
        topDamage: top.damage,
      });
  } else if (b.phase === "timeout") {
    drawTimeoutText({
      clock,
      age: clock - b.endAt,
      bossTop: FLOOR_Y() - m.bodyH,
      centerX: placeXOf(b),
      name: b.name,
      timedOut: b.timedOut,
      topName: top?.name ?? "",
      topDamage: top?.damage ?? 0,
    });
  }
}

/** For tests (__arenaDebug): what the chat boss is showing and its capped lists. */
export function bossDebug() {
  const b = boss;
  const clock = Date.now();
  const m = b ? layoutOf(b) : null;
  return {
    shown: bossShowing(clock),
    open: Boolean(b && b.phase === "active"),
    phase: b?.phase ?? "",
    beatenEarly: b?.beatenEarly ?? false,
    bossId: b?.bossId ?? "",
    hp: b?.hp ?? 0,
    shownHp: b ? shownHpOf(b) : 0,
    maxHp: b?.maxHp ?? 0,
    x: b && m ? Math.round(bodyX(b, clock)) : 0,
    throws: throws.length,
    labels: labels.length,
    labelTexts: labels.map((l) => l.text),
    nameRows: nameRows.length,
    overflow: b?.overflow?.count ?? 0,
    splats: splats.length,
    dust: dustCount(),
    coins: coins.length,
    ...fightDebug(),
  };
}
