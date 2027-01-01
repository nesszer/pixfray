// The chat boss drop-in entrance: growing ground beats and shadow, a fast fall, a slam with dust, chunks and
// knock-back, a roar, then the boss's big name sliding into the built sign. Owns its own particles and one-shot
// timeline so overlay-boss.ts stays small. Imports only sibling modules (never overlay-boss.ts).
import { ctx, duelFor, FLOOR, height, inReplay, players, size, switches, width } from "./overlay-stage.ts";
import type { Player } from "./overlay-stage.ts";
import { floatText, playSound } from "./overlay-fx.ts";
import { sprites } from "./overlay-sprites.ts";
import type { Sprite } from "./overlay-sprites.ts";
import { drawGrid } from "./pixels.ts";
import type { Frame } from "./pixels.ts";
import type { ArenaDuel } from "./parse.ts";
import {
  BEAT_GRIT_COUNTS,
  BEAT_GRIT_SPEEDS,
  BEAT_HOP_VY,
  BEAT_SHADOW_A,
  BEAT_SHADOW_RAMP_MS,
  BEAT_SHADOW_W,
  BEAT_TIMES,
  CHUNK_COLORS,
  CHUNK_ROWS,
  DUST_COUNT,
  DUST_LIFE_MS,
  FALL_START,
  FREEZE_END,
  GRIT_COLORS,
  HUSH_START,
  JOLT_END,
  JOLT_SWITCH_AT,
  LATE_SKIP_MS,
  MAX_CHUNKS,
  MAX_ENTRANCE_DUST,
  MAX_GRIT,
  MAX_SHOUT_SQUARES,
  NAME_AT,
  NAME_HOLD_END,
  NAME_SLAM_MS,
  POP_START,
  ROAR_ARCS,
  ROAR_ARC_LIFE_MS,
  ROAR_END,
  ROAR_HOLD_AT,
  ROAR_LUNGE_AT,
  ROAR_START,
  SETTLE_END,
  SIGN_AT,
  SLAM_AT,
  SLAM_TINT_END,
  clamp01,
} from "./overlay-boss-rules.ts";

type EntranceBoss = {
  openedAt: number;
  enteredAt: number;
  fresh: boolean;
  phase: string;
  beatenEarly: boolean;
  bossId: string;
  name: string;
};
type Metrics = {
  h0: number;
  rawW: number;
  cellW: number;
  cellH: number;
  centerX: number;
  bottomY: number;
  scale: number;
  bodyW: number;
  bodyH: number;
  top: number;
};

export const scaleK = () => Math.max(0.8, Math.min(1.3, size / 60));
export const cellPx = () => Math.max(2, Math.round(size / 16));

type Grit = { x: number; y0: number; vy: number; born: number; color: string };
type Chunk = {
  x0: number;
  y0: number;
  vx: number;
  vy0: number;
  born: number;
  moveAt: number;
  turn0: number;
};
type Knockback = { vx: number; place: number; enteredAt: number };
const grit: Grit[] = [];
const chunks: Chunk[] = [];
const knockbacks = new Map<Player, Knockback>();
const heldByEntrance = new Map<Player, { set: number; prev: number }>();
type Dust = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  born: number;
  life: number;
  size: number;
  moveAt: number;
  drag: number;
  alpha0: number;
  entrance: boolean;
};
type DustOpts = {
  count?: number;
  minSpeed?: number;
  maxSpeed?: number;
  sizes?: number[];
  spread?: number;
  life?: number;
  moveAt?: number;
  drag?: number;
  riseMax?: number;
  alpha0?: number;
  atFloor?: boolean;
  entrance?: boolean;
};
const dust: Dust[] = [];
export function dustCount() {
  return dust.length;
}
export function clearDust() {
  dust.length = 0;
}
export function spawnDust(bx: number, bodyW: number, clock: number, opts: DustOpts = {}) {
  const count = opts.count ?? DUST_COUNT;
  const minSpeed = opts.minSpeed ?? 70;
  const maxSpeed = opts.maxSpeed ?? 210;
  const sizes = opts.sizes ?? [8];
  const spread = opts.spread ?? 0.25;
  const life = opts.life ?? DUST_LIFE_MS;
  const moveAt = opts.moveAt ?? clock;
  const drag = opts.drag ?? 0;
  const riseMax = opts.riseMax ?? 30;
  const alpha0 = opts.alpha0 ?? 1;
  const atFloor = opts.atFloor ?? false;
  const entrance = opts.entrance ?? false;
  for (let i = 0; i < count; i++) {
    if (entrance && dust.filter((d) => d.entrance).length >= MAX_ENTRANCE_DUST) break;
    const dir = i % 2 ? 1 : -1;
    const size = sizes[i % sizes.length] ?? 8;
    dust.push({
      x: bx + (Math.random() - 0.5) * bodyW * 2 * spread,
      y: atFloor ? height - FLOOR : height - FLOOR - 4,
      vx: dir * (minSpeed + Math.random() * (maxSpeed - minSpeed)),
      vy: -(Math.random() * riseMax),
      born: clock,
      life,
      size,
      moveAt,
      drag,
      alpha0,
      entrance,
    });
  }
}
export function stepDust(clock: number) {
  for (let i = dust.length - 1; i >= 0; i--) {
    const d = dust[i];
    if (!d) continue;
    if (clock - d.born >= d.life) dust.splice(i, 1);
  }
}
export function drawDust(clock: number) {
  for (const d of dust) {
    const age = clock - d.born;
    if (age >= d.life) continue;
    const t = Math.max(0, clock - d.moveAt) / 1000;
    const x = d.drag > 0 ? d.x + (d.vx * (1 - Math.exp(-d.drag * t))) / d.drag : d.x + d.vx * t;
    const y = d.y + d.vy * t;
    const s = d.size;
    ctx.save();
    ctx.globalAlpha *= d.alpha0 * (1 - age / d.life);
    ctx.fillStyle = "#e2e8f0";
    ctx.fillRect(Math.round(x - s / 2), Math.round(y - s / 2), s, s);
    ctx.restore();
  }
}
const shots: { openedAt: number | null; fired: Set<string> } = { openedAt: null, fired: new Set() };

function spriteOf(b: EntranceBoss): Sprite | undefined {
  return sprites.get(b.bossId);
}
function frameList(sprite: Sprite | undefined, name: string): Frame[] {
  const list = sprite?.animations[name];
  return list && list.length ? list : (sprite?.frames ?? []);
}
function firstFrame(sprite: Sprite | undefined, name: string): Frame | null {
  return frameList(sprite, name)[0] ?? null;
}

export function movableFighter(p: Player, clock: number) {
  return !duelFor(p) && !inReplay(p) && !(p.koUntil > clock) && !(p.koHoldUntil > clock);
}

export function clearEntrance(releaseHeld = false, clock = Date.now()) {
  grit.length = 0;
  chunks.length = 0;
  knockbacks.clear();
  shots.openedAt = null;
  shots.fired.clear();
  if (releaseHeld) {
    for (const [p, h] of heldByEntrance) {
      if (p.holdUntil <= h.set && movableFighter(p, clock)) p.holdUntil = h.prev;
    }
  }
  heldByEntrance.clear();
}

export function entranceShowing() {
  return grit.length > 0 || chunks.length > 0 || knockbacks.size > 0;
}

export function entranceDebug() {
  return { grit: grit.length, chunks: chunks.length };
}

export function bossStageJoltFor(b: EntranceBoss | null, clock: number) {
  if (!b || b.phase !== "active" || !b.fresh || !switches.overlayFx) return 0;
  const elapsed = clock - b.enteredAt;
  const k = scaleK();
  if (elapsed >= SLAM_AT && elapsed < JOLT_SWITCH_AT) return Math.round(-12 * k);
  if (elapsed >= JOLT_SWITCH_AT && elapsed < JOLT_END) return Math.round(4 * k);
  return 0;
}

/** Roar body sway in whole art pixels x scale: lean back right, lunge left past place, hold, ease back. */
export function roarOffsetX(elapsed: number, scale: number) {
  let art = 0;
  if (elapsed >= ROAR_START && elapsed < ROAR_LUNGE_AT) {
    art = Math.round(4 * ((elapsed - ROAR_START) / (ROAR_LUNGE_AT - ROAR_START)));
  } else if (elapsed >= ROAR_LUNGE_AT && elapsed < ROAR_HOLD_AT) {
    art = Math.round(4 - 10 * ((elapsed - ROAR_LUNGE_AT) / (ROAR_HOLD_AT - ROAR_LUNGE_AT)));
  } else if (elapsed >= ROAR_HOLD_AT && elapsed < NAME_AT) {
    art = -6;
  } else if (elapsed >= NAME_AT && elapsed < ROAR_END) {
    const t = clamp01((elapsed - NAME_AT) / (ROAR_END - NAME_AT));
    const easeOut = 1 - (1 - t) * (1 - t);
    art = Math.round(-6 * (1 - easeOut));
  }
  return art * scale;
}

export type EntranceBodyLayout = {
  draw: boolean;
  x: number;
  feetY: number;
  clipFloor: number | null;
  frame: Frame | null;
  tinted: boolean;
  alpha: number;
  ghosts: { feetY: number; alpha: number }[];
};

const HIDDEN: EntranceBodyLayout = {
  draw: false,
  x: 0,
  feetY: 0,
  clipFloor: null,
  frame: null,
  tinted: false,
  alpha: 1,
  ghosts: [],
};

function fallFeet(elapsed: number, floorY: number) {
  const t = clamp01((elapsed - FALL_START) / (SLAM_AT - FALL_START));
  return Math.round(-8 + (floorY + 8) * t * t);
}

export function entranceBodyLayout(
  b: EntranceBoss,
  m: Metrics,
  place: number,
  floorY: number,
  clock: number,
): EntranceBodyLayout {
  const elapsed = clock - b.enteredAt;
  if (elapsed < FALL_START) return HIDDEN;
  const sprite = spriteOf(b);
  const attack0 = firstFrame(sprite, "attack");
  if (!attack0) return HIDDEN;
  const dArt = Math.round(0.08 * m.h0);
  if (elapsed < SLAM_AT) {
    const ghosts: { feetY: number; alpha: number }[] = [];
    if (switches.overlayFx) {
      const ghostsAt: [number, number][] = [
        [40, 0.35],
        [80, 0.18],
      ];
      for (const [back, alpha] of ghostsAt) {
        const e = elapsed - back;
        if (e >= FALL_START && e < SLAM_AT) ghosts.push({ feetY: fallFeet(e, floorY), alpha });
      }
    }
    return {
      draw: true,
      x: Math.round(place),
      feetY: fallFeet(elapsed, floorY),
      clipFloor: null,
      frame: attack0,
      tinted: false,
      alpha: 1,
      ghosts,
    };
  }
  if (elapsed < FREEZE_END) {
    return {
      draw: true,
      x: Math.round(place),
      feetY: floorY + dArt * m.scale,
      clipFloor: floorY,
      frame: attack0,
      tinted: elapsed >= SLAM_AT && elapsed < SLAM_TINT_END,
      alpha: 1,
      ghosts: [],
    };
  }
  if (elapsed < SETTLE_END) {
    const t = clamp01((elapsed - FREEZE_END) / (SETTLE_END - FREEZE_END));
    const easeOut = 1 - (1 - t) * (1 - t);
    const remaining = Math.round(dArt * (1 - easeOut));
    const idle0 = firstFrame(sprite, "idle") ?? attack0;
    return {
      draw: true,
      x: Math.round(place),
      feetY: floorY + remaining * m.scale,
      clipFloor: remaining > 0 ? floorY : null,
      frame: idle0,
      tinted: false,
      alpha: 1,
      ghosts: [],
    };
  }
  if (elapsed < ROAR_END) {
    const attack = frameList(sprite, "attack");
    const p = clamp01((elapsed - ROAR_START) / (ROAR_END - ROAR_START));
    const idx = Math.min(attack.length - 1, Math.floor(p * attack.length));
    const frame = attack[idx] ?? attack0;
    return {
      draw: true,
      x: Math.round(place + roarOffsetX(elapsed, m.scale)),
      feetY: floorY,
      clipFloor: null,
      frame,
      tinted: false,
      alpha: 1,
      ghosts: [],
    };
  }
  const idle0 = firstFrame(sprite, "idle") ?? attack0;
  return {
    draw: true,
    x: Math.round(place),
    feetY: floorY,
    clipFloor: null,
    frame: idle0,
    tinted: false,
    alpha: 1,
    ghosts: [],
  };
}

function spawnGrit(beat: number, clock: number, floorY: number) {
  const count = BEAT_GRIT_COUNTS[beat] ?? 0;
  const speedMul = BEAT_GRIT_SPEEDS[beat] ?? 1;
  for (let j = 0; j < count; j++) {
    if (grit.length >= MAX_GRIT) grit.shift();
    const spread = width / Math.max(1, count);
    const x = Math.max(0, Math.min(width, ((j + 0.5) / count) * width + (Math.random() - 0.5) * spread * 0.5));
    const vy = -(90 + Math.random() * 60) * speedMul;
    const color = GRIT_COLORS[j % GRIT_COLORS.length] ?? "#e2e8f0";
    grit.push({ x, y0: floorY, vy, born: clock, color });
  }
}

function chunkFlight(c: Chunk, clock: number) {
  const tau = Math.max(0, clock - c.moveAt) / 1000;
  const g = 1100;
  const t1 = (-2 * c.vy0) / g;
  const tLand = t1 * 1.35;
  let y: number;
  let x: number;
  if (tau <= t1) {
    y = c.y0 + c.vy0 * tau + 0.5 * g * tau * tau;
    x = c.x0 + c.vx * tau;
  } else if (tau <= tLand) {
    const dt = tau - t1;
    const vb = 0.35 * c.vy0;
    y = c.y0 + vb * dt + 0.5 * g * dt * dt;
    x = c.x0 + c.vx * t1 + 0.35 * c.vx * dt;
  } else {
    y = c.y0;
    x = c.x0 + c.vx * t1 + 0.35 * c.vx * (tLand - t1);
  }
  const turn = (c.turn0 + Math.floor((Math.min(tau, tLand) * 1000) / 90)) % 4;
  return { x, y, turn, tLand, tau };
}

function spawnChunks(place: number, floorY: number, bodyW: number, clock: number, moveAt: number) {
  for (let i = 0; i < MAX_CHUNKS; i++) {
    if (chunks.length >= MAX_CHUNKS) chunks.shift();
    const dir = i % 2 === 0 ? -1 : 1;
    chunks.push({
      x0: place + (Math.random() - 0.5) * bodyW * 0.3,
      y0: floorY,
      vx: dir * (180 + Math.random() * 440),
      vy0: -(260 + Math.random() * 300),
      born: clock,
      moveAt,
      turn0: 0,
    });
  }
}

export type SlamDust = (place: number, m: Metrics, moveAt: number, clock: number) => void;

export function stepEntrance(
  b: EntranceBoss,
  m: Metrics,
  place: number,
  floorY: number,
  clock: number,
  onSlamDust: SlamDust,
) {
  const elapsed = clock - b.enteredAt;
  if (shots.openedAt !== b.openedAt) {
    shots.openedAt = b.openedAt;
    shots.fired.clear();
  }
  const once = (name: string, at: number, run: () => void) => {
    if (shots.fired.has(name)) return;
    if (elapsed < at) return;
    if (elapsed - at > LATE_SKIP_MS) {
      shots.fired.add(name);
      return;
    }
    shots.fired.add(name);
    run();
  };

  // prune
  for (let i = grit.length - 1; i >= 0; i--) {
    const g = grit[i];
    if (!g) continue;
    const tau = (clock - g.born) / 1000;
    if (tau > 0 && g.vy * tau + 450 * tau * tau >= 0) grit.splice(i, 1);
  }
  for (let i = chunks.length - 1; i >= 0; i--) {
    const c = chunks[i];
    if (!c) continue;
    const f = chunkFlight(c, clock);
    if (f.tau > f.tLand + 0.25) chunks.splice(i, 1);
  }

  once("rumble", 0, () => playSound("rumble"));

  for (let beat = 0; beat < BEAT_TIMES.length; beat++) {
    const at = BEAT_TIMES[beat] ?? 0;
    const name = "beat" + beat;
    if (shots.fired.has(name)) continue;
    if (elapsed < at) continue;
    if (elapsed >= HUSH_START || elapsed - at > LATE_SKIP_MS) {
      shots.fired.add(name);
      continue;
    }
    shots.fired.add(name);
    if (switches.overlayFx) {
      spawnGrit(beat, clock, floorY);
      const hop = BEAT_HOP_VY[beat] ?? 0;
      for (const p of players.values()) if (movableFighter(p, clock)) p.vy = hop;
    }
    if (beat === 1) {
      for (const p of players.values()) {
        if (!movableFighter(p, clock)) continue;
        p.goal = undefined;
        p.direction = p.x < place ? 1 : -1;
        const prev = p.holdUntil || 0;
        p.holdUntil = Math.max(prev, b.enteredAt + ROAR_END);
        heldByEntrance.set(p, { set: p.holdUntil, prev });
        p.bubbleUntil = clock;
        if (!(p.floatText && clock < p.floatText.until)) floatText(p, "!", "#fde047", 900, clock);
      }
    }
  }

  once("slam", SLAM_AT, () => {
    playSound("slam");
    if (switches.overlayFx) {
      const moveAt = b.enteredAt + FREEZE_END;
      onSlamDust(place, m, moveAt, clock);
      spawnChunks(place, floorY, m.bodyW, clock, moveAt);
    }
  });

  once("knockback", FREEZE_END, () => {
    if (!switches.overlayFx) return;
    const k = scaleK();
    for (const p of players.values()) {
      if (!movableFighter(p, clock)) continue;
      const f = Math.max(0, 1 - Math.abs(p.x - place) / (900 * k));
      p.vy = -(150 + 330 * f);
      const vx = (p.x > place ? 1 : -1) * 260 * f;
      p.direction = place >= p.x ? 1 : -1;
      knockbacks.set(p, { vx, place, enteredAt: b.enteredAt });
      if (f >= 0.4) p.anim = { kind: "dodge", start: clock, until: clock + 500 };
      p.holdUntil = Math.max(p.holdUntil || 0, b.enteredAt + ROAR_END);
    }
  });

  once("roar", ROAR_LUNGE_AT, () => playSound("roar"));
  once("name", NAME_AT, () => {
    if (!b.beatenEarly) playSound("hit");
  });
  once("pop", POP_START, () => {
    if (!b.beatenEarly) playSound("chime");
  });
}

export function stepBossKnockback(
  p: Player,
  duel: ArenaDuel | null,
  clock: number,
  dt: number,
  left: number,
  right: number,
) {
  const kb = knockbacks.get(p);
  if (!kb) return;
  if (duel || inReplay(p) || p.koUntil > clock || p.koHoldUntil > clock) {
    knockbacks.delete(p);
    return;
  }
  p.x = Math.max(left, Math.min(right, p.x + kb.vx * dt));
  p.direction = kb.place >= p.x ? 1 : -1;
  if (p.y >= 0) {
    knockbacks.delete(p);
    p.holdUntil = Math.max(p.holdUntil || 0, clock + 200, kb.enteredAt + ROAR_END);
  }
}

export function drawEntranceShadow(b: EntranceBoss, m: Metrics, place: number, floorY: number, clock: number) {
  if (b.phase !== "active" || !b.fresh) return;
  const elapsed = clock - b.enteredAt;
  if (elapsed < (BEAT_TIMES[0] ?? 0) || elapsed >= SETTLE_END) return;
  let frac = 0;
  let alpha = 0;
  for (let i = 0; i < BEAT_TIMES.length; i++) {
    const at = BEAT_TIMES[i] ?? 0;
    const prevW = i === 0 ? 0 : (BEAT_SHADOW_W[i - 1] ?? 0);
    const prevA = i === 0 ? 0 : (BEAT_SHADOW_A[i - 1] ?? 0);
    const targetW = BEAT_SHADOW_W[i] ?? 0;
    const targetA = BEAT_SHADOW_A[i] ?? 0;
    if (elapsed < at) break;
    const t = clamp01((elapsed - at) / BEAT_SHADOW_RAMP_MS);
    frac = prevW + (targetW - prevW) * t;
    alpha = prevA + (targetA - prevA) * t;
    if (t >= 1) {
      frac = targetW;
      alpha = targetA;
    }
  }
  if (elapsed >= FREEZE_END) {
    alpha *= 1 - clamp01((elapsed - FREEZE_END) / (SETTLE_END - FREEZE_END));
  }
  if (alpha <= 0 || frac <= 0) return;
  const c = cellPx();
  const snap2 = (v: number) => Math.round(v / (2 * c)) * (2 * c);
  const fullW = snap2(frac * m.bodyW);
  const sideW = snap2(fullW * 0.7);
  const top = Math.round(floorY - 2 * c);
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.fillStyle = "rgb(9,12,18)";
  const rows: [number, number][] = [
    [top, sideW],
    [top + c, fullW],
    [top + 2 * c, sideW],
  ];
  for (const [y, w] of rows) ctx.fillRect(Math.round(place - w / 2), y, w, c);
  ctx.restore();
}

function drawGritAndChunks(clock: number) {
  const c = cellPx();
  for (const g of grit) {
    const age = clock - g.born;
    const tau = age / 1000;
    if (tau < 0) continue;
    const y = g.y0 + g.vy * tau + 0.5 * 900 * tau * tau;
    if (tau > 0 && y >= g.y0) continue;
    ctx.save();
    ctx.fillStyle = g.color;
    ctx.fillRect(Math.round(g.x - c / 2), Math.round(y - c / 2), c, c);
    ctx.restore();
  }
  for (const ch of chunks) {
    const f = chunkFlight(ch, clock);
    if (f.tau > f.tLand + 0.25) continue;
    const fade = f.tau > f.tLand ? 1 - (f.tau - f.tLand) / 0.25 : 1;
    if (fade <= 0) continue;
    ctx.save();
    ctx.globalAlpha *= fade;
    ctx.translate(Math.round(f.x), Math.round(f.y - 2 * c));
    ctx.rotate(f.turn * (Math.PI / 2));
    drawGrid(ctx, CHUNK_ROWS, CHUNK_COLORS, Math.round(-2.5 * c), Math.round(-2 * c), c);
    ctx.restore();
  }
}

function drawShoutArcs(b: EntranceBoss, m: Metrics, place: number, clock: number) {
  if (b.phase !== "active" || !b.fresh) return;
  const elapsed = clock - b.enteredAt;
  const k = scaleK();
  const c = cellPx();
  const cx = place - 0.35 * m.bodyW;
  const cy = m.top + 0.3 * m.bodyH;
  let drawn = 0;
  for (const start of ROAR_ARCS) {
    const age = elapsed - start;
    if (age < 0 || age >= ROAR_ARC_LIFE_MS) continue;
    const p = age / ROAR_ARC_LIFE_MS;
    const radius = (40 + 220 * p) * k;
    const alpha = 0.9 * (1 - p);
    for (let i = 0; i < 7; i++) {
      if (drawn >= MAX_SHOUT_SQUARES) break;
      const deg = 150 + (60 * i) / 6;
      const rad = (deg * Math.PI) / 180;
      const x = Math.round((cx + Math.cos(rad) * radius) / c) * c;
      const y = Math.round((cy + Math.sin(rad) * radius) / c) * c;
      ctx.save();
      ctx.globalAlpha *= alpha;
      ctx.fillStyle = "#f8fafc";
      ctx.fillRect(x - c, y - c, 2 * c, 2 * c);
      ctx.restore();
      drawn++;
    }
  }
}

export function drawEntranceThrows(b: EntranceBoss, m: Metrics, place: number, clock: number) {
  if (!switches.overlayFx) return;
  drawGritAndChunks(clock);
  drawShoutArcs(b, m, place, clock);
}

export function drawEntranceBigName(b: EntranceBoss, m: Metrics, place: number, clock: number) {
  if (b.phase !== "active" || !b.fresh || b.beatenEarly) return;
  const elapsed = clock - b.enteredAt;
  if (elapsed < NAME_AT || elapsed >= SIGN_AT) return;
  const k = scaleK();
  const pk = (n: number) => Math.round(n * k);
  const stageW = width;
  const barW = pk(320);
  const half = barW / 2;
  const barCx = Math.max(16 + half, Math.min(stageW - 16 - half, place));
  const signLeft = Math.round(barCx - half);
  const signBaseline = Math.round(m.top - pk(48));
  const signFont = pk(22);
  let bigFont = pk(96);
  const fontOf = (weight: number, px: number) => `${weight} ${px}px system-ui, sans-serif`;
  ctx.save();
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(0,0,0,.85)";
  ctx.font = fontOf(900, bigFont);
  while (bigFont > 8 && ctx.measureText(b.name).width > stageW * 0.5) {
    bigFont--;
    ctx.font = fontOf(900, bigFont);
  }
  const textW = ctx.measureText(b.name).width;
  if (elapsed < NAME_HOLD_END) {
    const popT = clamp01((elapsed - NAME_AT) / NAME_SLAM_MS);
    const scale = 1.6 - 0.6 * popT;
    const drawW = textW * scale;
    const centerX = Math.max(16 + drawW / 2, Math.min(stageW - 16 - drawW / 2, place));
    const baseline = Math.round(m.top - pk(40));
    ctx.save();
    ctx.textAlign = "center";
    ctx.translate(Math.round(centerX), baseline);
    ctx.scale(scale, scale);
    ctx.font = fontOf(900, bigFont);
    ctx.lineWidth = Math.max(1, pk(12));
    ctx.strokeText(b.name, 0, 0);
    ctx.fillStyle = "#fb7185";
    ctx.fillText(b.name, 0, pk(5));
    ctx.fillStyle = "#ffffff";
    ctx.fillText(b.name, 0, 0);
    ctx.restore();
  } else {
    const t = clamp01((elapsed - NAME_HOLD_END) / (SIGN_AT - NAME_HOLD_END));
    const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    const curFont = Math.max(8, Math.round(bigFont + (signFont - bigFont) * ease));
    const bigCenter = Math.max(16 + textW / 2, Math.min(stageW - 16 - textW / 2, place));
    const startLeft = bigCenter - textW / 2;
    const x = Math.round(startLeft + (signLeft - startLeft) * ease);
    const baseline = Math.round(m.top - pk(40) + (signBaseline - (m.top - pk(40))) * ease);
    const weight = ease < 0.5 ? 900 : 800;
    const lineW = Math.max(1, Math.round(pk(12) + (pk(5) - pk(12)) * ease));
    ctx.textAlign = "left";
    ctx.font = fontOf(weight, curFont);
    ctx.lineWidth = lineW;
    ctx.strokeText(b.name, x, baseline);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(b.name, x, baseline);
  }
  ctx.restore();
}
