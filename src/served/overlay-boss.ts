// The chat boss on the overlay: a giant from the catalog walks in on the right, chat throws tomatoes with !hit, and it
// falls or walks away. The server owns the rules and the money; this file only shows the fight and its ending.
import { coin } from "./cosmetics.ts";
import { floatText, outlined, playSound, pushFocus } from "./overlay-fx.ts";
import { sprites } from "./overlay-sprites.ts";
import type { Sprite } from "./overlay-sprites.ts";
import {
  ctx,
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
import type { BossHit, BossResult, BossShow } from "./parse.ts";
import { opaqueBox } from "./pixels.ts";
import type { Frame } from "./pixels.ts";
import { truncateText } from "./text.ts";
import {
  COIN_FLIGHT_MS,
  COIN_MAX,
  DUST_COUNT,
  DUST_LIFE_MS,
  ENTRANCE_MS,
  FLIGHT_MS,
  FRESH_MS,
  HIT_ANIM_MS,
  LABEL_OFFSETS,
  LAUNCH_MS,
  NAME_ROW_H,
  NAME_ROW_LIFE_MS,
  NUMBER_LIFE_MS,
  SILENT_MS,
  SPLAT_LIFE_MS,
  TIMEOUT_LAUGH_MS,
  TIMEOUT_MS,
  TIMEOUT_WALK_MS,
  WALK_MS,
  WIN_THUD_MS,
  WIN_TOTAL_MS,
  bossPlaceX,
  bossScale,
  clamp01,
  frac,
} from "./overlay-boss-rules.ts";
import { drawSign, drawTimeoutText, drawTomato, drawWinText } from "./overlay-boss-paint.ts";
export { drawBossBack } from "./overlay-boss-paint.ts";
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
type RawMetrics = { h0: number; rawW: number; cellW: number; cellH: number; centerX: number; bottomY: number };
type Metrics = RawMetrics & { scale: number; bodyW: number; bodyH: number; top: number };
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
};
type FloatLabel = { text: string; color: string; start: number; x: number; y: number };
type NameRow = { slot: number; text: string; start: number };
type Splat = { x: number; y: number; vx: number; vy: number; born: number; life: number; color: string };
type Dust = { x: number; y: number; vx: number; vy: number; born: number; life: number };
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
  roared: boolean;
  phase: Phase;
  endAt: number;
  result: BossResult | null;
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
  nextSlot: number;
  overflow: { count: number; start: number } | null;
  raw: RawMetrics | null;
};

export let boss: Boss | null = null;
const throws: Throw[] = [];
const labels: FloatLabel[] = [];
const nameRows: NameRow[] = [];
const splats: Splat[] = [];
const dust: Dust[] = [];
const coins: CoinFlight[] = [];
let steppedAt = -Infinity;

function clearTransient() {
  throws.length = 0;
  labels.length = 0;
  nameRows.length = 0;
  splats.length = 0;
  dust.length = 0;
  coins.length = 0;
}

/** Drops the boss and everything it draws (hidden overlay, show=0). */
export function clearBoss() {
  boss = null;
  clearTransient();
  steppedAt = -Infinity;
}

/** A boss, its throws, labels, rows, coins or dust is still on screen (the draw loop keeps running). */
export function bossShowing(now = Date.now()) {
  if (boss) return true;
  if (now - steppedAt < 0) return false;
  return (
    throws.length > 0 ||
    labels.length > 0 ||
    nameRows.length > 0 ||
    splats.length > 0 ||
    dust.length > 0 ||
    coins.length > 0
  );
}

function spriteOf(b: Boss): Sprite | undefined {
  return sprites.get(b.bossId);
}
function frameList(sprite: Sprite | undefined, name: string): Frame[] {
  const list = sprite?.animations[name];
  return list && list.length ? list : (sprite?.frames ?? []);
}
function rawMetricsOf(b: Boss): RawMetrics {
  const sprite = spriteOf(b);
  sprite?.load();
  const idle = frameList(sprite, "idle");
  const f0 = idle[0];
  if (sprite?.loaded && f0) {
    if (!b.raw) {
      const box = opaqueBox(sprite.image, f0);
      const left = box?.left ?? 0,
        right = box?.right ?? f0.w - 1,
        top = box?.top ?? 0,
        bottom = box?.bottom ?? f0.h - 1;
      b.raw = {
        h0: bottom - top + 1,
        rawW: right - left + 1,
        cellW: f0.w,
        cellH: f0.h,
        centerX: (left + right + 1) / 2,
        bottomY: bottom + 1,
      };
    }
    return b.raw;
  }
  const w = f0?.w ?? 126,
    h = f0?.h ?? 90;
  return { h0: h, rawW: w, cellW: w, cellH: h, centerX: w / 2, bottomY: h };
}
export function layoutOf(b: Boss): Metrics {
  const raw = rawMetricsOf(b);
  const scale = bossScale(raw.h0, size, height);
  const bodyH = raw.h0 * scale;
  return { ...raw, scale, bodyW: raw.rawW * scale, bodyH, top: FLOOR_Y() - bodyH };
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
  if (b.phase === "active" && b.fresh && clock < b.enteredAt + WALK_MS) {
    const t = clamp01((clock - b.enteredAt) / WALK_MS);
    const off = offRightOf(m);
    return off + (place - off) * t;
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
  return {
    openedAt: show.openedAt,
    closesAt: show.closesAt,
    bossId: show.bossId,
    name: show.name,
    hp: show.hp,
    maxHp: show.maxHp,
    enteredAt: fresh ? show.openedAt : now - ENTRANCE_MS,
    fresh,
    roared: !fresh,
    phase: "active",
    endAt: 0,
    result: null,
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
    nextSlot: 0,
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
}

function flushBatch(at: number, b: Boss) {
  const batch = b.batch;
  if (!batch) return;
  b.batch = null;
  const text = batch.count === 1 ? `-${batch.damage}` : `${batch.count} hits -${batch.damage}`;
  const color = batch.damage >= 25 ? "#fde047" : "#ffffff";
  const slot = b.nextSlot % MAX_FLOAT_LABELS;
  b.nextSlot++;
  const m = layoutOf(b);
  const bx = bodyX(b, at);
  const x = bx + (LABEL_OFFSETS[slot] ?? 0) * m.bodyW;
  // 55 % and 75 % of the body height, up from the floor
  const y = m.top + (slot % 2 === 1 ? 0.45 : 0.25) * m.bodyH;
  if (labels.length >= MAX_FLOAT_LABELS) labels.shift();
  labels.push({ text, color, start: at, x, y });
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

function spawnSplats(x: number, y: number, clock: number) {
  for (let i = 0; i < 8; i++) {
    if (splats.length >= MAX_SPLAT_PIXELS) splats.shift();
    splats.push({
      x,
      y,
      vx: (Math.random() - 0.5) * 280,
      vy: -60 - Math.random() * 160,
      born: clock,
      life: SPLAT_LIFE_MS,
      color: i % 2 ? "#b91c1c" : "#ef4444",
    });
  }
}

function spawnDust(bx: number, bodyW: number, clock: number) {
  for (let i = 0; i < DUST_COUNT; i++) {
    const dir = i % 2 ? 1 : -1;
    dust.push({
      x: bx + (Math.random() - 0.5) * bodyW * 0.5,
      y: FLOOR_Y() - 4,
      vx: dir * (70 + Math.random() * 140),
      vy: -(Math.random() * 30),
      born: clock,
      life: DUST_LIFE_MS,
    });
  }
}

function startThud(clock: number, b: Boss) {
  labels.length = 0;
  playSound("ko");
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
    playSound("hit");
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
    spawnSplats(t.targetX, t.targetY, clock);
  }
  if (t.onStage) addBatch(t.damage, clock, b);
  else addNameRow(t.name, t.damage, clock, b);
}

function applyHit(show: BossShow, now: number) {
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
  if (p && !duelFor(p) && !inReplay(p) && !(p.koUntil > now)) {
    p.direction = 1;
    p.anim = { kind: "attack", start: now, until: now + HIT_ANIM_MS };
    p.holdUntil = Math.max(p.holdUntil || 0, now + HIT_ANIM_MS);
  }
  const m = layoutOf(b);
  const bx = bodyX(b, now);
  const targetX = bx + (frac(hit.n, 1) * 2 - 1) * 0.25 * m.bodyW;
  const targetY = m.top + (0.35 + frac(hit.n, 2) * 0.4) * m.bodyH;
  const throwHit: Throw = {
    n: hit.n,
    userId: hit.userId,
    name: hit.name,
    damage: hit.damage,
    hpDamage: Math.min(hit.damage, remaining),
    onStage,
    launchAt: now + LAUNCH_MS,
    landAt: now + LAUNCH_MS + FLIGHT_MS,
    targetX,
    targetY,
    startX: null,
    startY: null,
  };
  if (throws.length >= MAX_AIR_TOMATOES) landHit(throwHit, now, b, before);
  else throws.push(throwHit);
}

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
    if (show.openedAt > 0 && b.openedAt !== show.openedAt) return;
    if (show.bossId && b.bossId !== show.bossId) return;
    if (show.hit) applyHit(show, now);
    b.hp = show.hp;
    b.result = show.result;
    if (!show.result.won) startTimeout(now, b, show.result);
    return;
  }
  if (show.closesAt > 0) {
    if (!boss || boss.openedAt !== show.openedAt || boss.phase !== "active") {
      if (boss && boss.phase !== "active") return; // an ending is still playing
      const fresh = !suppressFresh && now - show.openedAt < FRESH_MS;
      boss = createBoss(show, now, fresh);
      clearTransient();
      if (fresh) playSound("chime");
    } else {
      const b = boss;
      b.closesAt = show.closesAt;
      b.name = show.name;
      b.bossId = show.bossId;
      if (show.hit) applyHit(show, now);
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
      playSound("coin");
    }
  }
}

export function step(clock: number) {
  if (clock === steppedAt) return;
  steppedAt = clock;
  const b = boss;
  if (b) {
    if (b.phase === "active" && b.fresh && !b.roared && clock >= b.enteredAt + WALK_MS) {
      b.roared = true;
      playSound("ko");
      if (switches.overlayFx) {
        for (const p of players.values()) {
          if (duelFor(p) || p.koUntil > clock) continue;
          p.vy = -180;
        }
      }
    }
    for (let i = throws.length - 1; i >= 0; i--) {
      const t = throws[i]!; // i counts down over the list
      if (clock < t.landAt) continue;
      const before = shownHpOf(b);
      throws.splice(i, 1);
      landHit(t, clock, b, before);
    }
    if (b.batch && clock >= b.batch.start + NUMBER_BATCH_MS) flushBatch(b.batch.start + NUMBER_BATCH_MS, b);
    if (b.phase === "active" && b.result?.won && b.hp <= 0 && throws.length === 0) {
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
        playSound("miss");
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
  for (let i = dust.length - 1; i >= 0; i--) {
    const d = dust[i]!; // !: i counts down over dust
    if (clock - d.born >= d.life) dust.splice(i, 1);
  }
  if (boss?.overflow && clock - boss.overflow.start >= NAME_ROW_LIFE_MS) boss.overflow = null;
}

// ---------- drawing ----------
/** Tomatoes in flight, splats, damage numbers, off-stage name rows and win coins: over the fighters, under nameplates. */
export function drawBossThrows(clock: number) {
  step(clock);
  const b = boss;
  if (!b) return;
  const m = layoutOf(b);
  const bx = bodyX(b, clock);
  const cell = Math.max(2, Math.round(size / 16));
  for (const t of throws) {
    if (clock < t.launchAt) continue;
    const progress = (clock - t.launchAt) / FLIGHT_MS;
    if (progress >= 1) continue;
    if (t.startX === null || t.startY === null) {
      const p = t.onStage ? findPlayer(t.userId) : null;
      if (p) {
        t.startX = p.x;
        t.startY = FLOOR_Y() + p.y - size * (p.grow || 1);
      } else {
        t.startX = bx - (220 + frac(t.n, 3) * 200);
        t.startY = height + 40;
      }
    }
    const x = t.startX + (t.targetX - t.startX) * progress;
    const y = t.startY + (t.targetY - t.startY) * progress - Math.sin(Math.PI * progress) * size * 1.4;
    const turn = Math.floor((clock - t.launchAt) / 90) % 4;
    drawTomato(x, y, turn, cell);
  }
  if (switches.overlayFx) {
    for (const s of splats) {
      const age = clock - s.born,
        t = age / 1000;
      if (age >= s.life) continue;
      ctx.save();
      ctx.globalAlpha *= 1 - age / s.life;
      ctx.fillStyle = s.color;
      ctx.fillRect(Math.round(s.x + s.vx * t) - 3, Math.round(s.y + s.vy * t + 0.5 * 900 * t * t) - 3, 6, 6);
      ctx.restore();
    }
    for (const d of dust) {
      const age = clock - d.born;
      if (age >= d.life) continue;
      const t = age / 1000;
      ctx.save();
      ctx.globalAlpha *= 1 - age / d.life;
      ctx.fillStyle = "#e2e8f0";
      ctx.fillRect(Math.round(d.x + d.vx * t) - 4, Math.round(d.y + d.vy * t) - 4, 8, 8);
      ctx.restore();
    }
  }
  ctx.save();
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(0,0,0,.85)";
  for (const l of labels) {
    const age = clock - l.start;
    if (age >= NUMBER_LIFE_MS) continue;
    const rise = 40 * (age / NUMBER_LIFE_MS);
    const alpha = age > NUMBER_LIFE_MS - 300 ? (NUMBER_LIFE_MS - age) / 300 : 1;
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.font = "800 30px system-ui, sans-serif";
    ctx.lineWidth = 5;
    ctx.textAlign = "center";
    ctx.fillStyle = l.color;
    outlined(l.text, Math.round(l.x), Math.round(l.y - rise));
    ctx.restore();
  }
  const rightX = Math.round(bx - m.bodyW / 2 - 16);
  const baseY = Math.round(FLOOR_Y() - size - 60);
  ctx.font = "800 20px system-ui, sans-serif";
  ctx.lineWidth = 4;
  ctx.textAlign = "right";
  ctx.fillStyle = "#ffffff";
  for (const r of nameRows) {
    if (clock - r.start >= NAME_ROW_LIFE_MS) continue;
    outlined(r.text, rightX, baseY - r.slot * NAME_ROW_H);
  }
  if (b.overflow && clock - b.overflow.start < NAME_ROW_LIFE_MS) {
    outlined(`+${b.overflow.count} more`, rightX, baseY - MAX_NAME_ROWS * NAME_ROW_H);
  }
  ctx.restore();
  for (const c of coins) {
    const p = findPlayer(c.userId);
    if (!p) continue;
    const t = clamp01((clock - c.start) / COIN_FLIGHT_MS);
    const toX = p.x,
      toY = FLOOR_Y() + p.y - size * (p.grow || 1);
    const x = c.fromX + (toX - c.fromX) * t;
    const y = c.fromY + (toY - c.fromY) * t - Math.sin(Math.PI * t) * size * 1.4;
    ctx.save();
    ctx.translate(Math.round(x), Math.round(y));
    coin(ctx, size * 0.16, Math.cos(clock / 60));
    ctx.restore();
  }
}

/** The boss's sign (active) or its ending text (win, timeout): over the fighters and loot. */
export function drawBossFront(clock: number) {
  step(clock);
  const b = boss;
  if (!b) return;
  if (b.phase === "active") {
    const m = layoutOf(b);
    const hp = Math.max(0, shownHpOf(b));
    const trailHp = trailValue(b, clock, hp);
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
  if (b.phase === "win") {
    const m = layoutOf(b);
    const top = b.result?.top;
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
    const m = layoutOf(b);
    const top = b.result?.top;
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
    coins: coins.length,
  };
}
