// Stage spacing, kept apart from the canvas so Node tests can import it: how many fighters fit the stage, where a new
// one walks on, and where each one strolls, and the gentle push that keeps neighbours from standing inside each other.

// The share of `size` one fighter needs on the floor (the 80x110 Adventurer frame drawn `size` tall is ~0.73 wide).
export const FIGHTER_SPACE = 0.75;
// The share of `size` each fighter gets on a full stage: its body plus room to stroll. At bare FIGHTER_SPACE a full
// stage stood shoulder to shoulder and nobody could move.
export const STAGE_SPACE = 1.1;

// How many fighters a stage `width` px wide holds at this `size`; at least 1.
export const stageFit = (width: number, size: number) => Math.max(1, Math.floor(width / (size * STAGE_SPACE)));

// Where a new fighter walks on: anywhere on an empty stage, else the point in [left, right] farthest from everyone.
// A gap between two fighters is best at its middle (half the gap away); the gap to a wall is best at the wall itself.
// Ties take the leftmost spot.
export function openSpot(xs: number[], left: number, right: number, rand: () => number) {
  if (!xs.length) return left + rand() * (right - left);
  const sorted = xs.map((x) => Math.max(left, Math.min(right, x))).sort((a, b) => a - b);
  const first = sorted[0] ?? left,
    last = sorted[sorted.length - 1] ?? right; // sorted is not empty, so both exist
  let best = left,
    score = first - left;
  for (let i = 1; i < sorted.length; i++) {
    const lo = sorted[i - 1] ?? left,
      hi = sorted[i] ?? right; // i stays inside the array
    if ((hi - lo) / 2 > score) {
      score = (hi - lo) / 2;
      best = (lo + hi) / 2;
    }
  }
  if (right - last > score) best = right;
  return best;
}

// Elbow room, in px between two neighbours' centers. A quiet stage shares its width out, a full one falls back to the
// floor space each body needs. floorGap is what separate() enforces; roomGap is how close a walker chooses to come.
const share = (width: number, size: number, count: number, most: number) =>
  Math.max(size * FIGHTER_SPACE, Math.min(size * most, (width * 0.5) / Math.max(1, count)));
export const floorGap = (width: number, size: number, count: number) => share(width, size, count, 1.2);
export const roomGap = (width: number, size: number, count: number) => share(width, size, count, 3);

export type Walker = {
  x: number;
  direction: number;
  speed: number;
  turnedAt?: number | undefined;
  /** Where this fighter is strolling to; unset until it picks a spot. */
  goal?: number | undefined;
  /** Standing around until then, after reaching its spot. */
  restUntil?: number | undefined;
};
export type Stroll = {
  gap: number; // roomGap()
  left: number;
  right: number;
  rand: () => number;
  /** Ground nobody strolls into: running duels. */
  zones?: readonly { lo: number; hi: number }[];
};
// The least time between two turns, so a dense crowd doesn't jitter.
export const TURN_EVERY = 1500;
const REST_MIN = 700,
  REST_MORE = 2600;

// The stretch of floor a fighter has to itself: up to `gap` short of its nearest neighbour on each side, the
// walls and the duels. lo > hi when it is boxed in closer than that.
export function ownFloor<T extends Walker>(p: T, others: Iterable<T>, { gap, left, right, zones = [] }: Stroll) {
  let lo = left,
    hi = right;
  for (const q of others) {
    if (q === p) continue;
    if (q.x < p.x) lo = Math.max(lo, q.x + gap);
    else if (q.x > p.x) hi = Math.min(hi, q.x - gap);
  }
  for (const z of zones) {
    if (p.x <= z.lo) hi = Math.min(hi, z.lo);
    else if (p.x >= z.hi) lo = Math.max(lo, z.hi);
  }
  return { lo, hi };
}

// One free walker's frame, the overlay's (moveFighter) and the tests' alike; true when it walked. Each fighter strolls
// to a spot of its own on its own floor, stands there a moment, then picks the next one, so nobody falls in behind a
// neighbour. (Walkers used to follow one going their way and turn only when met head-on: within minutes the whole
// stage marched one way in a clump.) A neighbour that comes closer than the gap moves the spot, never the fighter
// through it. Boxed in, it makes for the middle of what is left.
export function walkStep<T extends Walker>(p: T, others: Iterable<T>, clock: number, dt: number, stroll: Stroll) {
  const { lo, hi } = ownFloor(p, others, stroll);
  const boxed = lo > hi,
    crowded = boxed || p.x < lo || p.x > hi;
  if (!crowded && (p.restUntil ?? 0) > clock) return false;
  if (boxed) {
    const open = ownFloor(p, [], stroll); // the walls and duels alone: the middle may lie past one
    p.goal = Math.max(open.lo, Math.min(open.hi, (lo + hi) / 2));
  } else p.goal = p.goal === undefined ? lo + stroll.rand() * (hi - lo) : Math.max(lo, Math.min(hi, p.goal));
  const away = p.goal - p.x;
  if (Math.abs(away) < 2) {
    p.goal = undefined;
    p.restUntil = clock + REST_MIN + stroll.rand() * REST_MORE;
    return false;
  }
  const direction = Math.sign(away);
  if (direction !== p.direction) {
    if (clock - (p.turnedAt ?? -TURN_EVERY) < TURN_EVERY) return false; // turned just now: stand until it may again
    p.direction = direction;
    p.turnedAt = clock;
  }
  p.x += direction * Math.min(Math.abs(away), p.speed * dt);
  return true;
}

// Walls: a fighter past one stands at it, facing the stage.
export function keepOnStage(p: { x: number; direction: number }, left: number, right: number) {
  if (p.x < left) {
    p.x = left;
    p.direction = 1;
  }
  if (p.x > right) {
    p.x = right;
    p.direction = -1;
  }
}

export type Pacer = { speed: number; pace?: number };
// After separate(): whether a walker still reads as walking. `step` is how far it really went this frame, push
// included; `pace` keeps that speed (px/s) smoothed over about a quarter second, so a walker the push holds in place,
// or rocks back and forth on the spot, draws standing instead of playing its walk cycle. Walking means at least half
// its own walk speed.
export function stillWalking(p: Pacer, step: number, dt: number) {
  if (dt > 0) p.pace = (p.pace || 0) + (step / dt - (p.pace || 0)) * Math.min(1, dt * 4);
  return Math.abs(p.pace || 0) >= p.speed / 2;
}

export type Spaced = { x: number; fixed: boolean };
export type SpaceOptions = { minGap: number; step: number; left: number; right: number };
// One frame of push-apart, in place: two fighters closer than minGap step apart by `step` (0..1)
// of the overlap. Both share it; a fixed one (knocked out, held) stays and the other takes
// all of it. Fighters at the same x part in list order (the earlier one goes left). Everyone ends inside [left, right].
export function separate(list: Spaced[], opts: SpaceOptions) {
  const { minGap, step, left, right } = opts;
  const order = [...list].sort((a, b) => a.x - b.x); // stable, so equal x keeps list order
  for (let i = 0; i < order.length; i++) {
    const a = order[i];
    if (!a) continue;
    for (let j = i + 1; j < order.length; j++) {
      const b = order[j];
      if (!b) continue;
      if (b.x - a.x >= minGap) break; // sorted by x at the start: later ones are only farther (pushes are small)
      if (a.fixed && b.fixed) continue;
      const dx = b.x - a.x;
      if (Math.abs(dx) >= minGap) continue;
      const push = (minGap - Math.abs(dx)) * step,
        dir = dx < 0 ? -1 : 1; // b sits right of a unless an earlier push swapped them
      if (a.fixed) b.x += dir * push;
      else if (b.fixed) a.x -= dir * push;
      else {
        a.x -= (dir * push) / 2;
        b.x += (dir * push) / 2;
      }
    }
  }
  for (const p of list) p.x = Math.max(left, Math.min(right, p.x));
}
