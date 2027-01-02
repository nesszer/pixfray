// The one shared chat boss entrance player: beats, body pose, jolt, knock-back, freeze, particles and clearing.
// Each boss's own description lives in overlay-boss-entrances.ts; a boss id without one plays 'drop'.
import { ctx, duelFor, FLOOR, height, inReplay, players, switches } from "./overlay-stage.ts";
import type { Player } from "./overlay-stage.ts";
import { floatText, playBossSound } from "./overlay-fx.ts";
import { sprites } from "./overlay-sprites.ts";
import type { Sprite } from "./overlay-sprites.ts";
import type { Frame } from "./pixels.ts";
import type { ArenaDuel } from "./parse.ts";
import { LATE_SKIP_MS, NAME_AT, ROAR_END, ROAR_START, clamp01 } from "./overlay-boss-rules.ts";
import { entranceFor } from "./overlay-boss-entrances.ts";
import type { EntranceSpec, StepCtx } from "./overlay-boss-entrances.ts";
import { cellPx, scaleK } from "./overlay-boss-props.ts";
import { clearProps, drawBronzeShock } from "./overlay-boss-props-extra.ts";
import type { BossMetrics, BodyLayout } from "./overlay-boss-props.ts";
import {
  bossParticlesShowing,
  clearBossParticles,
  chunkCount,
  drawBossParticles,
  gritCount,
  spawnParticle,
  stepBossParticles,
} from "./overlay-boss-particles.ts";
import { drawBigName } from "./overlay-boss-name.ts";
import { shockDuelists } from "./overlay-boss-shock.ts";

export { scaleK, cellPx };
export { clearDust, dustCount, spawnDust, stepDust, drawDust } from "./overlay-boss-particles.ts";
export type { BossMetrics, BodyLayout };

export type EntranceBoss = {
  openedAt: number;
  enteredAt: number;
  fresh: boolean;
  phase: string;
  beatenEarly: boolean;
  bossId: string;
  name: string;
};
type Metrics = BossMetrics;

export const FROST_FILTER = "sepia(1) hue-rotate(165deg) saturate(2.2) brightness(1.15)";

type Knockback = { vx: number; place: number; enteredAt: number; holdUntil: number };
type Frozen = { start: number; until: number };
const knockbacks = new Map<Player, Knockback>();
const heldByEntrance = new Map<Player, { set: number; prev: number }>();
const frozenFighters = new Map<Player, Frozen>();
const shots: { openedAt: number | null; fired: Set<string> } = { openedAt: null, fired: new Set() };

function spriteOf(b: EntranceBoss): Sprite | undefined {
  return sprites.get(b.bossId);
}
function frameList(sprite: Sprite | undefined, name: string): Frame[] {
  const list = sprite?.animations[name];
  return list && list.length ? list : (sprite?.frames ?? []);
}

export function movableFighter(p: Player, clock: number) {
  return !duelFor(p) && !inReplay(p) && !(p.koUntil > clock) && !(p.koHoldUntil > clock);
}

export function frozenFighterState(p: Player) {
  if (!switches.overlayFx) return undefined;
  return frozenFighters.get(p);
}
export function isFighterFrozen(p: Player, clock?: number) {
  if (!switches.overlayFx) return false;
  const f = frozenFighters.get(p);
  if (!f) return false;
  return clock === undefined ? true : clock < f.until;
}

export function clearEntrance(releaseHeld = false, clock = Date.now()) {
  clearBossParticles();
  clearProps();
  knockbacks.clear();
  frozenFighters.clear();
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
  return bossParticlesShowing() || knockbacks.size > 0 || frozenFighters.size > 0;
}

export function entranceDebug() {
  return { grit: gritCount(), chunks: chunkCount() };
}

export function bossStageJoltFor(b: EntranceBoss | null, clock: number) {
  if (!b || b.phase !== "active" || !b.fresh || !switches.overlayFx) return 0;
  const spec = entranceFor(b.bossId);
  const elapsed = clock - b.enteredAt;
  const k = scaleK();
  for (const j of spec.jolts) {
    if (j.big) {
      const upMs = j.upMs ?? 80;
      if (elapsed >= j.at && elapsed < j.at + upMs) return -Math.round(j.px * k);
      if (elapsed >= j.at + upMs && elapsed < j.at + upMs + 60) return Math.min(6, Math.round(4 * k));
    } else if (elapsed >= j.at && elapsed < j.at + 50) return -Math.min(6, j.px);
  }
  return 0;
}

/** Roar body sway in whole art pixels x scale: lean back right, lunge left past place, hold, ease back. */
export function roarOffsetX(elapsed: number, scale: number, startAt = ROAR_START, nameAt = NAME_AT, endAt = ROAR_END) {
  const lungeAt = startAt + 150;
  const holdAt = startAt + 230;
  let art = 0;
  if (elapsed >= startAt && elapsed < lungeAt) {
    art = Math.round(4 * ((elapsed - startAt) / (lungeAt - startAt)));
  } else if (elapsed >= lungeAt && elapsed < holdAt) {
    art = Math.round(4 - 10 * ((elapsed - lungeAt) / (holdAt - lungeAt)));
  } else if (elapsed >= holdAt && elapsed < nameAt) {
    art = -6;
  } else if (elapsed >= nameAt && elapsed < endAt) {
    const t = clamp01((elapsed - nameAt) / (endAt - nameAt));
    const easeOut = 1 - (1 - t) * (1 - t);
    art = Math.round(-6 * (1 - easeOut));
  }
  return art * scale;
}

const HIDDEN: BodyLayout = {
  draw: false,
  x: 0,
  feetY: 0,
  clipFloor: null,
  clipLens: null,
  frame: null,
  tinted: false,
  alpha: 1,
  ghosts: [],
};

export function entranceBodyLayout(
  b: EntranceBoss,
  m: Metrics,
  place: number,
  floorY: number,
  clock: number,
): BodyLayout {
  const spec = entranceFor(b.bossId);
  const sprite = spriteOf(b);
  const idle = frameList(sprite, "idle");
  const walk = frameList(sprite, "walk");
  const attack = frameList(sprite, "attack");
  const jump = frameList(sprite, "jump");
  const lay = spec.body({
    b,
    m,
    place,
    floorY,
    elapsed: clock - b.enteredAt,
    clock,
    idle,
    walk,
    attack,
    jump,
  });
  return lay ?? HIDDEN;
}

export function entranceBodyX(b: EntranceBoss, m: Metrics, place: number, clock: number) {
  if (b.phase !== "active" || !b.fresh) return place;
  const lay = entranceBodyLayout(b, m, place, height - FLOOR, clock);
  return lay.draw ? lay.x : place;
}

function holdFighters(b: EntranceBoss, spec: EntranceSpec, place: number, clock: number) {
  for (const p of players.values()) {
    if (!movableFighter(p, clock)) continue;
    p.goal = undefined;
    p.direction = p.x < place ? 1 : -1;
    const prev = p.holdUntil || 0;
    p.holdUntil = Math.max(prev, b.enteredAt + spec.times.releaseAt);
    heldByEntrance.set(p, { set: p.holdUntil, prev });
    p.bubbleUntil = clock;
    if (!(p.floatText && clock < p.floatText.until)) floatText(p, "!", "#fde047", 900, clock);
  }
}

function applySlamKnockback(b: EntranceBoss, spec: EntranceSpec, place: number, clock: number) {
  if (!switches.overlayFx) return;
  const k = scaleK();
  for (const p of players.values()) {
    if (!movableFighter(p, clock)) continue;
    const f = Math.max(0, 1 - Math.abs(p.x - place) / (900 * k));
    p.vy = -(150 + 330 * f);
    const vx = (p.x > place ? 1 : -1) * 260 * f;
    p.direction = place >= p.x ? 1 : -1;
    knockbacks.set(p, {
      vx,
      place,
      enteredAt: b.enteredAt,
      holdUntil: b.enteredAt + spec.times.releaseAt,
    });
    if (f >= 0.4) p.anim = { kind: "dodge", start: clock, until: clock + 500 };
    p.holdUntil = Math.max(p.holdUntil || 0, b.enteredAt + spec.times.releaseAt);
  }
}

function applyPush(
  p: Player,
  b: EntranceBoss,
  spec: EntranceSpec,
  place: number,
  clock: number,
  opts: { vy: number; vx: number; anim?: string; animMs?: number },
) {
  if (!switches.overlayFx) return;
  p.vy = opts.vy;
  if (opts.anim) p.anim = { kind: opts.anim, start: clock, until: clock + (opts.animMs ?? 500) };
  knockbacks.set(p, {
    vx: opts.vx,
    place,
    enteredAt: b.enteredAt,
    holdUntil: b.enteredAt + spec.times.releaseAt,
  });
  p.holdUntil = Math.max(p.holdUntil || 0, b.enteredAt + spec.times.releaseAt);
}

export function stepEntrance(b: EntranceBoss, m: Metrics, place: number, floorY: number, clock: number) {
  const spec = entranceFor(b.bossId);
  if (shots.openedAt !== b.openedAt) {
    shots.openedAt = b.openedAt;
    shots.fired.clear();
  }
  const elapsed = clock - b.enteredAt;
  const once = (name: string, at: number, run: () => void) => {
    if (shots.fired.has(name)) return;
    if (elapsed < at) return;
    shots.fired.add(name);
    if (elapsed - at > LATE_SKIP_MS) return;
    if (at < spec.hush[0] && elapsed >= spec.hush[0] && elapsed < spec.hush[1]) return;
    run();
  };
  once("hold", spec.times.holdAt, () => holdFighters(b, spec, place, clock));
  const ctxObj: StepCtx = {
    b,
    m,
    place,
    floorY,
    elapsed,
    clock,
    times: spec.times,
    once,
    hold: () => holdFighters(b, spec, place, clock),
    slamKnockback: () => applySlamKnockback(b, spec, place, clock),
    pushFighter: (p, opts) => applyPush(p, b, spec, place, clock, opts),
    freeze: (p, until) => frozenFighters.set(p, { start: clock, until }),
    isFrozen: (p) => frozenFighters.has(p),
    movable: (p) => movableFighter(p, clock),
  };
  spec.step(ctxObj);
  once("duel-shock", spec.times.freezeEnd ?? spec.times.mainAt, () => {
    if (switches.overlayFx) shockDuelists(place, spec.accent, clock);
  });
  once("name", spec.times.nameAt, () => {
    if (!b.beatenEarly) playBossSound("hit");
  });
  once("pop", spec.times.popStart, () => {
    if (!b.beatenEarly) playBossSound("chime");
  });
}

export function stepEntranceEffects(clock: number) {
  if (!switches.overlayFx) {
    frozenFighters.clear();
    knockbacks.clear();
  }
  stepBossParticles(clock);
  for (const [p, f] of frozenFighters) {
    if (!players.has(p.key) || !movableFighter(p, clock)) {
      frozenFighters.delete(p);
      continue;
    }
    if (clock >= f.until) {
      frozenFighters.delete(p);
      if (switches.overlayFx) {
        p.shake = { start: clock, until: clock + 250, mag: 4 };
        const c = cellPx();
        for (let i = 0; i < 3; i++) {
          spawnParticle({
            x: p.x + (i - 1) * 2 * c,
            y: height - FLOOR - c,
            vx: (i - 1) * 120,
            vy: -120,
            gravity: 700,
            size: c,
            color: "#e0f2fe",
            life: 400,
            born: clock,
          });
        }
      }
    }
  }
}

export function stepBossKnockback(
  p: Player,
  duel: ArenaDuel | null,
  clock: number,
  dt: number,
  left: number,
  right: number,
) {
  if (!switches.overlayFx) {
    knockbacks.delete(p);
    return;
  }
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
    p.holdUntil = Math.max(p.holdUntil || 0, clock + 200, kb.holdUntil);
  }
}

export function drawEntranceBack(b: EntranceBoss, m: Metrics, place: number, floorY: number, clock: number) {
  if (b.phase !== "active" || !b.fresh) return;
  const spec = entranceFor(b.bossId);
  const elapsed = clock - b.enteredAt;
  if (elapsed >= spec.times.endAt) return;
  spec.drawProps(m, place, floorY, elapsed);
}

export function drawEntranceMid(b: EntranceBoss, m: Metrics, place: number, floorY: number, clock: number) {
  if (b.phase !== "active" || !b.fresh) return;
  const spec = entranceFor(b.bossId);
  const elapsed = clock - b.enteredAt;
  if (elapsed >= spec.times.endAt) return;
  spec.drawFrontProps?.(m, place, floorY, elapsed);
}

export function drawEntranceThrows(b: EntranceBoss, m: Metrics, place: number, clock: number) {
  drawBossParticles(clock);
  if (!switches.overlayFx) return;
  if (b.phase === "active" && b.fresh) {
    const spec = entranceFor(b.bossId);
    const elapsed = clock - b.enteredAt;
    if (elapsed < spec.times.endAt) spec.drawOver?.(m, place, height - FLOOR, elapsed);
    if (spec.id === "bronze-giant" && elapsed < spec.times.endAt) drawBronzeShock(m, place, height - FLOOR, elapsed);
  }
  const c = cellPx();
  const floorY = height - FLOOR;
  for (const p of frozenFighters.keys()) {
    ctx.save();
    ctx.fillStyle = "#e0f2fe";
    for (let i = -1; i <= 1; i++) {
      ctx.fillRect(Math.round(p.x + i * 2 * c - c / 2), Math.round(floorY - c), c, c);
    }
    ctx.restore();
  }
}

export function drawEntranceBigName(b: EntranceBoss, m: Metrics, place: number, clock: number) {
  if (b.phase !== "active" || !b.fresh || b.beatenEarly) return;
  const spec = entranceFor(b.bossId);
  const elapsed = clock - b.enteredAt;
  if (elapsed < spec.times.nameAt || elapsed >= spec.times.signAt) return;
  drawBigName({
    name: b.name,
    bossId: spec.id,
    accent: spec.accent,
    accentOffset: spec.accentOffset,
    m,
    place,
    elapsed,
    nameAt: spec.times.nameAt,
    nameHoldEnd: spec.times.nameHoldEnd,
    signAt: spec.times.signAt,
  });
}
