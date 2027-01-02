// What a landing boss does to the fighters who are mid-duel near it: a hop, a shake, sparks and "OOF!". A duel is rolled
// before it plays, so this never touches health, moves, timing or the winner; it only shifts where the body is drawn.
import { floatText } from "./overlay-fx.ts";
import { duelFor, FLOOR, height, inReplay, players, size } from "./overlay-stage.ts";
import type { Player } from "./overlay-stage.ts";
import { cellPx, scaleK } from "./overlay-boss-props.ts";
import { spawnParticle } from "./overlay-boss-particles.ts";

export const SHOCK_MS = 420;
const SHOCK_RANGE = 900; // px at the normal stage scale, the same reach as the knock-back bystanders get
const shocks = new WeakMap<Player, { start: number; force: number }>();

/** Everyone mid-duel in reach of the landing takes the shock, harder the closer they stand. */
export function shockDuelists(place: number, accent: string, clock: number) {
  for (const p of players.values()) {
    if (!duelFor(p) && !inReplay(p)) continue;
    if (p.koUntil > clock || p.koHoldUntil > clock) continue;
    const force = 1 - Math.abs(p.x - place) / (SHOCK_RANGE * scaleK());
    if (force <= 0) continue;
    shocks.set(p, { start: clock, force });
    p.shake = { start: clock, until: clock + SHOCK_MS, mag: 4 + 6 * force };
    if (!(p.floatText && clock < p.floatText.until)) floatText(p, "OOF!", "#fde047", 900, clock);
    const c = cellPx();
    for (let i = 0; i < 6; i++) {
      const side = i % 2 ? 1 : -1;
      spawnParticle({
        x: p.x + side * (1 + i) * c,
        y: height - FLOOR - c,
        vx: side * (80 + 40 * i),
        vy: -(140 + 40 * i),
        gravity: 700,
        size: c,
        color: i % 3 ? accent : "#ffffff",
        life: 450,
        born: clock,
      });
    }
  }
}

const hopPeak = (force: number) => size * (0.25 + 0.55 * force);
/** How far up a shocked duelist is drawn right now, in px. */
export function shockHop(p: Player, clock: number) {
  const k = shocks.get(p);
  const t = k ? (clock - k.start) / SHOCK_MS : 1;
  if (!k || t < 0 || t >= 1) return 0;
  return Math.round(hopPeak(k.force) * Math.sin(Math.PI * t));
}
/** How much higher the hop still goes, in px, so the duelist's text picks its side once, before it rises. */
export function shockRise(p: Player, clock: number) {
  const k = shocks.get(p);
  if (!k || clock < k.start || clock >= k.start + SHOCK_MS / 2) return 0;
  return Math.ceil(hopPeak(k.force)) - shockHop(p, clock);
}
