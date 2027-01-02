// Where fighters walk: duelists to their meeting point, everyone else to spots of their own, clear of running duels.
import type { ArenaDuel } from "./parse.ts";
import { DUEL_GROW, meetPoints, players, size, width } from "./overlay-stage.ts";
import type { Player } from "./overlay-stage.ts";
import { placeMeet } from "./overlay-duels.ts";
import { keepOnStage, roomGap, walkStep } from "./crowd.ts";
import { isFighterFrozen, stepBossKnockback } from "./overlay-boss-entrance.ts";
import { fightSpot, runToFight } from "./overlay-boss-strike.ts";

type Zone = { x: number; gap: number; label: number };
/** What a whole frame shares: the running duels' ground, everyone on stage, and the duelists by user id. */
type Floor = { zones: Zone[]; everyone: Player[]; byId: Map<string, Player> };
const NONE: { lo: number; hi: number }[] = [];

// Ground taken by running duels: where the two fighters stand, plus room for their nameplates (fixed 20px text, often
// wider than the sprite). labelWidth is measured when the nameplate is drawn (last frame).
export const duelZones = (open: ArenaDuel[], byId: Map<string, Player>): Zone[] =>
  open.flatMap((d) => {
    const meet = meetPoints.get(d.id);
    if (!meet) return [];
    const label = Math.max(byId.get(String(d.a))?.labelWidth || 0, byId.get(String(d.b))?.labelWidth || 0);
    return [{ x: meet.x, gap: meet.gap, label }];
  });

// Moves one fighter for this frame; true while it walks.
export function moveFighter(p: Player, duel: ArenaDuel | null, clock: number, dt: number, floor: Floor) {
  if (isFighterFrozen(p, clock)) return false;
  const { zones, everyone, byId } = floor;
  const opponent = duel ? byId.get(String(String(duel.a) === p.userId ? duel.b : duel.a)) : undefined;
  const ko = p.koUntil > clock;
  let moving = false,
    charging = false;
  const left = Math.min(size / 2, width / 2),
    right = Math.max(left, width - size / 2);
  // A duelist facing its opponent never reads the ground the duels take; one whose opponent is off stage strolls, so it does.
  const taken =
    (duel?.status === "active" && opponent) || !zones.length
      ? NONE
      : zones.map((z) => {
          const half =
            z.gap / 2 + Math.max((size * DUEL_GROW) / 2 + size / 2, (z.label + (p.labelWidth || 0)) / 2 + 12);
          return { lo: z.x - half, hi: z.x + half };
        });
  if (duel?.status === "active" && opponent) {
    // Duels happen where the characters stand: both walk to the midpoint between them and face each other.
    let meet = meetPoints.get(duel.id);
    if (!meet) {
      const a = byId.get(String(duel.a)) || p,
        b = byId.get(String(duel.b)) || opponent;
      meet = { ...placeMeet((a.x + b.x) / 2), aLeft: a.x <= b.x };
      meetPoints.set(duel.id, meet);
    }
    const isA = String(duel.a) === p.userId;
    const diff = meet.x + (isA === meet.aLeft ? -meet.gap / 2 : meet.gap / 2) - p.x;
    if (Math.abs(diff) > 2) {
      p.x += Math.sign(diff) * Math.min(Math.abs(diff), (meet.speed || 110) * dt);
      moving = true;
      p.direction = Math.sign(diff);
    } else p.direction = opponent.x >= p.x ? 1 : -1;
  } else if (duel?.status === "pending" && opponent) {
    p.direction = opponent.x >= p.x ? 1 : -1;
  } else if (!ko && !(p.holdUntil > clock)) {
    // Into the boss fight, else a stroll to a spot of its own, short of the neighbours and the duels (crowd.ts walkStep).
    const spot = duel ? null : fightSpot(p, clock, taken);
    charging = spot !== null;
    const gap = roomGap(width, size, players.size);
    moving =
      spot === null
        ? walkStep(p, everyone, clock, dt, { gap, left, right, rand: Math.random, zones: taken })
        : runToFight(p, spot, dt);
  }
  if (duel?.status !== "active" && !ko && !charging) {
    // A bystander who walks into a duel turns back; one already inside walks out the nearer open side.
    const zone = taken.find((z) => p.x > z.lo && p.x < z.hi);
    if (zone && (zone.lo >= left || zone.hi <= right)) {
      const out = zone.hi > right || (zone.lo >= left && p.x - zone.lo < zone.hi - p.x) ? -1 : 1;
      p.direction = out;
      p.goal = undefined;
      p.x += out * Math.max(p.speed, 90) * dt;
      moving = true;
    }
  }
  keepOnStage(p, left, right);
  p.vy += 750 * dt;
  p.y += p.vy * dt;
  if (p.y >= 0) {
    p.y = 0;
    p.vy = 0;
  }
  stepBossKnockback(p, duel, clock, dt, left, right);
  return moving;
}
