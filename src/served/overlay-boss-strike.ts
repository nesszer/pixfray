// The chat boss fight up close: where joined fighters stand around the boss, and the boss striking back (wind-up, its own
// move, knockouts, rage). The server picks who is struck and for how long (server/room-boss.ts postBossRound); this only
// plays it. A struck duelist keeps duelling: a duel is rolled before it plays, so it only says "OOF!".
import { boss, FLOOR_Y } from "./overlay-boss.ts";
import type { Boss } from "./overlay-boss.ts";
import { layoutOf } from "./overlay-boss-paint.ts";
import { bossPlaceX, clamp01 } from "./overlay-boss-rules.ts";
import { cellPx } from "./overlay-boss-props.ts";
import { spawnDust, spawnParticle } from "./overlay-boss-particles.ts";
import { entranceFor } from "./overlay-boss-entrances.ts";
import type { BossSoundKind } from "./overlay-boss-sounds.ts";
import { floorGap } from "./crowd.ts";
import { floatText, playSound } from "./overlay-fx.ts";
import { ctx, duelFor, findPlayer, inReplay, players, size, switches, width } from "./overlay-stage.ts";
import type { Player } from "./overlay-stage.ts";

// ms after the round's message: its attacks land first, then the boss winds up and strikes
export const STRIKE_WARN_AT = 900;
export const STRIKE_SWING_AT = 1400;
export const STRIKE_HIT_AT = 1750;
export const STRIKE_END_AT = 2250;
export const RAGE_SHARE = 0.3; // server/boss.ts BOSS_RAGE_SHARE
const RUN_SPEED = 560; // px/s: across a 1920 px stage before the next round's attack

type Strike = { start: number; ids: string[]; downUntil: number; landed: boolean };
// "stream": bits fly from the boss to each target; "burst": they come up from the floor under it
type Move = { kind: "stream" | "burst"; colors: readonly [string, string, string]; sound: BossSoundKind };
export const MOVES: Readonly<Record<string, Move>> = {
  golem: { kind: "burst", colors: ["#94a3b8", "#64748b", "#65a30d"], sound: "burst" },
  "frost-dragon": { kind: "stream", colors: ["#e0f2fe", "#7dd3fc", "#ffffff"], sound: "breath" },
  "ancient-treant": { kind: "burst", colors: ["#78350f", "#65a30d", "#a16207"], sound: "crack" },
  "shuten-oni": { kind: "stream", colors: ["#ef4444", "#fecaca", "#991b1b"], sound: "slash" },
  "eight-head-serpent": { kind: "burst", colors: ["#5eead4", "#ccfbf1", "#0d9488"], sound: "erupt" },
  "bronze-giant": { kind: "burst", colors: ["#f59e0b", "#fde68a", "#b45309"], sound: "hammer" },
  "lava-colossus": { kind: "burst", colors: ["#f97316", "#fde047", "#7f1d1d"], sound: "erupt" },
  "thunder-titan": { kind: "stream", colors: ["#fde047", "#ffffff", "#60a5fa"], sound: "hammer" },
  "void-devourer": { kind: "stream", colors: ["#a855f7", "#e9d5ff", "#4c1d95"], sound: "breath" },
  seraph: { kind: "stream", colors: ["#fef3c7", "#fbbf24", "#ffffff"], sound: "slash" },
  "skeleton-lord": { kind: "stream", colors: ["#e7e5e4", "#a8a29e", "#86efac"], sound: "slash" },
  "stone-golem": { kind: "burst", colors: ["#a8a29e", "#78716c", "#d6d3d1"], sound: "burst" },
  gashadokuro: { kind: "burst", colors: ["#f5f5f4", "#d6d3d1", "#dc2626"], sound: "crack" },
  "fallen-immortal": { kind: "stream", colors: ["#c4b5fd", "#f5f3ff", "#6d28d9"], sound: "slash" },
  jiaolong: { kind: "stream", colors: ["#38bdf8", "#e0f2fe", "#0369a1"], sound: "breath" },
  "nine-tail-spirit": { kind: "stream", colors: ["#fb923c", "#fed7aa", "#f472b6"], sound: "breath" },
  "jade-golem": { kind: "burst", colors: ["#34d399", "#a7f3d0", "#047857"], sound: "burst" },
  "jade-treant": { kind: "burst", colors: ["#10b981", "#78350f", "#6ee7b7"], sound: "crack" },
};
const moveOf = (b: Boss): Move =>
  MOVES[b.bossId] ?? { kind: "burst", colors: ["#e2e8f0", "#94a3b8", "#fff"], sound: "smash" };

const joined: string[] = [];
const spots = new Map<string, number>();
const blocked = new Set<string>(); // fighters whose place a duel stands on right now
const downed = new Map<string, number>();
let strike: Strike | null = null;
let raging = false;
let emberAt = 0;

/** The fight is over or the boss changed: nobody stays down or in formation. */
export function clearFight() {
  for (const [id, until] of downed) {
    const p = findPlayer(id);
    if (p && p.koUntil === until) p.koUntil = p.koHoldUntil = 0;
  }
  downed.clear();
  joined.length = 0;
  spots.clear();
  blocked.clear();
  strike = null;
  raging = false;
}

export function joinFight(userId: string) {
  if (!joined.includes(userId)) joined.push(userId);
}

/** The round's strike, played once its attacks have landed and the entrance is over. */
export function queueStrike(ids: string[], now: number, downMs: number) {
  const b = boss;
  if (!b || !ids.length) return;
  const ready = b.fresh ? b.enteredAt + entranceFor(b.bossId).times.endAt - STRIKE_WARN_AT : now;
  strike = { start: Math.max(now, ready), ids, downUntil: now + downMs, landed: false };
}

const placeOf = (b: Boss) => {
  const m = layoutOf(b);
  return { m, x: bossPlaceX(m.cellW, m.scale, width) };
};

// Hands out places from the boss's left foot to its right one, in the order fighters joined. Whoever doesn't fit stays
// back and throws.
function placeFighters(b: Boss) {
  spots.clear();
  const { m, x } = placeOf(b);
  const reach = m.bodyW / 2 + size * 0.9;
  const right = Math.min(x + reach, width - size / 2);
  const left = Math.max(size / 2, x - reach);
  const roomy = (right - left) / Math.max(1, joined.length - 1);
  const gap = Math.max(floorGap(width, size, players.size), Math.min(size * 1.6, roomy));
  let at = left;
  for (const id of joined) {
    if (at > right) break;
    const p = findPlayer(id);
    if (!p || duelFor(p) || inReplay(p)) continue;
    spots.set(id, at);
    at += gap;
  }
}

/** Where a joined fighter runs to (past any duel on the way), or null: no place, no fight yet, or a duel stands there. */
export function fightSpot(p: Player, clock: number, zones: readonly { lo: number; hi: number }[]): number | null {
  const b = boss;
  if (!b || b.phase !== "active" || (b.fresh && clock < b.enteredAt + entranceFor(b.bossId).times.releaseAt))
    return null;
  const at = spots.get(p.userId);
  const taken = at !== undefined && zones.some((z) => at > z.lo && at < z.hi);
  if (taken) blocked.add(p.userId);
  else blocked.delete(p.userId);
  return at === undefined || taken ? null : at;
}

/** The floor the fight stands on, shaped like a duel's meeting point, so new duels meet beside it. */
export function fightGround(): { x: number; gap: number } | null {
  if (boss?.phase !== "active") return null;
  const { m, x } = placeOf(boss);
  return { x, gap: m.bodyW + size * 1.8 };
}

/** One frame of running to `at`, then facing the boss; true while it runs. */
export function runToFight(p: Player, at: number, dt: number): boolean {
  const away = at - p.x;
  p.goal = undefined;
  if (Math.abs(away) > 3) {
    p.direction = Math.sign(away);
    p.x += Math.sign(away) * Math.min(Math.abs(away), RUN_SPEED * dt);
    return true;
  }
  if (boss) p.direction = p.x <= placeOf(boss).x ? 1 : -1;
  return false;
}

/** Where a fighter swings from instead of throwing: its place, once it is there or (in a round) on its way. */
export function swingFrom(p: Player, round: boolean): number | null {
  const at = spots.get(p.userId);
  return at !== undefined && !blocked.has(p.userId) && (round || Math.abs(p.x - at) < size * 0.8) ? at : null;
}

function land(b: Boss, s: Strike, clock: number) {
  const move = moveOf(b);
  const { m, x } = placeOf(b);
  const c = cellPx();
  playSound(move.sound);
  if (switches.overlayFx) spawnDust(x - m.bodyW * 0.3, m.bodyW, clock, { color: move.colors[0], atFloor: true });
  for (const id of s.ids) {
    const p = findPlayer(id);
    if (!p) continue;
    if (switches.overlayFx) {
      p.shake = { start: clock, until: clock + 450, mag: 9 };
      for (let i = 0; i < 14; i++)
        spawnParticle({
          x: p.x + (i % 7) * c - 3 * c,
          y: FLOOR_Y() - (i % 3) * c,
          vx: (i - 6.5) * 26,
          vy: -(190 + (i % 5) * 70),
          gravity: 850,
          size: c * (i % 4 ? 1 : 2),
          color: move.colors[i % 3] ?? "#fff",
          life: 620,
          born: clock,
        });
    }
    if (duelFor(p) || inReplay(p)) {
      if (!(p.floatText && clock < p.floatText.until)) floatText(p, "OOF!", "#fde047", 900, clock);
      continue;
    }
    if (s.downUntil <= clock || p.koUntil > clock) continue;
    p.koStart = clock;
    p.koUntil = p.koHoldUntil = s.downUntil;
    downed.set(id, s.downUntil);
    p.anim = null;
    if (switches.overlayFx) p.vy = -230;
    floatText(p, "K.O.", "#ffffff", 1400, clock);
  }
}

export function stepFight(b: Boss, clock: number) {
  if (b.phase !== "active") {
    if (joined.length || strike || downed.size) clearFight();
    return;
  }
  placeFighters(b);
  for (const [id, until] of downed) {
    const p = findPlayer(id);
    // a duel that starts while down takes over: it has its own knockouts
    if (p && p.koUntil === until && duelFor(p)) p.koUntil = p.koHoldUntil = 0;
    if (!p || until <= clock || duelFor(p)) downed.delete(id);
  }
  const s = strike;
  if (s) {
    const age = clock - s.start;
    const move = moveOf(b);
    if (!s.landed && move.kind === "stream" && age >= STRIKE_SWING_AT && age < STRIKE_HIT_AT && switches.overlayFx) {
      const { m, x } = placeOf(b);
      const c = cellPx();
      for (const id of s.ids) {
        const p = findPlayer(id);
        if (!p) continue;
        const fromX = x - m.bodyW * 0.35,
          fromY = m.top + m.bodyH * 0.35;
        spawnParticle({
          x: fromX,
          y: fromY,
          vx: ((p.x - fromX) / 300) * 1000,
          vy: ((FLOOR_Y() - size * 0.5 - fromY) / 300) * 1000,
          size: c * 2,
          color: move.colors[Math.floor(clock / 16) % 3] ?? "#fff",
          life: 300,
          born: clock,
        });
      }
    }
    if (!s.landed && age >= STRIKE_HIT_AT) {
      s.landed = true;
      land(b, s, clock);
    }
    if (age >= STRIKE_END_AT) strike = null;
  }
  if (!raging && b.hp > 0 && isRaging(b)) {
    raging = true;
    playSound("roar");
  }
  if (raging && switches.overlayFx && clock - emberAt > 110) {
    emberAt = clock;
    const { m, x } = placeOf(b);
    spawnParticle({
      x: x + (Math.random() - 0.5) * m.bodyW * 0.8,
      y: m.top + m.bodyH * (0.3 + Math.random() * 0.6),
      vy: -90,
      size: cellPx(),
      color: Math.random() < 0.5 ? "#ef4444" : "#fb923c",
      life: 700,
      born: clock,
    });
  }
}

/** Under 30% health it strikes every round, and looks it until it falls. */
export const isRaging = (b: Boss): boolean => b.phase === "active" && b.hp < b.maxHp * RAGE_SHARE;

/** The strike as the boss's body shows it: how far through its attack animation (null: none) and its sideways lean. */
export function strikePose(clock: number): { attack: number | null; lean: number } {
  const age = strike ? clock - strike.start : -1;
  if (age < STRIKE_WARN_AT || age >= STRIKE_END_AT) return { attack: null, lean: 0 };
  if (age < STRIKE_SWING_AT) return { attack: 0, lean: 14 * clamp01((age - STRIKE_WARN_AT) / 300) };
  const k = clamp01((age - STRIKE_SWING_AT) / (STRIKE_HIT_AT - STRIKE_SWING_AT));
  const back = clamp01((age - STRIKE_HIT_AT) / (STRIKE_END_AT - STRIKE_HIT_AT));
  return {
    attack: clamp01((age - STRIKE_SWING_AT) / (STRIKE_END_AT - STRIKE_SWING_AT)),
    lean: (14 - 48 * k) * (1 - back),
  };
}

/** The stage's short shake as a strike lands (fx on only). */
export function strikeJolt(clock: number): number {
  const age = strike && switches.overlayFx ? clock - strike.start - STRIKE_HIT_AT : -1;
  if (age < 0 || age >= 240) return 0;
  return age < 80 ? -8 : age < 160 ? 5 : -2;
}

/** The warning on the floor under everyone about to be struck, drawn behind the fighters. */
export function drawStrikeWarning(clock: number) {
  const s = strike;
  const age = s ? clock - s.start : -1;
  if (!s || s.landed || age < STRIKE_WARN_AT) return;
  const c = cellPx();
  const grow = clamp01((age - STRIKE_WARN_AT) / 300);
  ctx.save();
  ctx.fillStyle = Math.floor(clock / 110) % 2 ? "#ef4444" : "#fecaca";
  for (const id of s.ids) {
    const p = findPlayer(id);
    if (!p) continue;
    const w = Math.round((size * 1.1 * grow) / c) * c;
    ctx.fillRect(Math.round(p.x - w / 2), Math.round(FLOOR_Y()), w, c);
    ctx.fillRect(Math.round(p.x - w / 2 + c), Math.round(FLOOR_Y() + c), Math.max(0, w - 2 * c), c);
  }
  ctx.restore();
}

export const fightDebug = () => ({
  joined: joined.length,
  spots: spots.size,
  downed: downed.size,
  striking: Boolean(strike),
  raging,
});
