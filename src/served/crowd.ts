// Stage spacing, kept apart from the canvas so Node tests can import it: how many fighters fit the stage, where a new
// one walks on, and the gentle push that keeps neighbours in the same lane band from standing inside each other.

// The share of `size` one fighter needs on the floor (the 80x110 Adventurer frame drawn `size` tall is ~0.73 wide).
export const FIGHTER_SPACE = 0.75;

// How many fighters fit side by side on a stage `width` px wide at this `size`; at least 1.
export const stageFit = (width: number, size: number) => Math.max(1, Math.floor(width / (size * FIGHTER_SPACE)));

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

export type Walker = { x: number; lane: number; direction: number; labelWidth?: number | undefined };
// True when a walker is about to run into a same-band neighbour and should turn around: the neighbour is ahead, closer
// than their two nameplates need or than the floor space separate() keeps between them, plus 12 px, and not walking
// away (`walks` says whether it walks at all: knocked-out, held and duelling fighters stand). Turning before separate()
// pushes keeps a walker from standing pinned against the push, walking in place. A neighbour walking away the same way
// doesn't block: on a full stage everyone is in reach both ways, and turning for it made a walker boxed in by two
// head-on neighbours flip between them in step with them, held for seconds; following it moves the pair as one.
export function blocked<T extends Walker>(
  p: T,
  others: Iterable<T>,
  size: number,
  band: number,
  walks: (q: T) => boolean,
) {
  for (const q of others) {
    if (q === p || Math.abs(q.lane - p.lane) >= band) continue;
    const dx = q.x - p.x;
    const reach = Math.max(((p.labelWidth || size) + (q.labelWidth || size)) / 2, size * FIGHTER_SPACE) + 12;
    if (Math.sign(dx) !== p.direction || Math.abs(dx) >= reach) continue;
    if (q.direction !== p.direction || !walks(q)) return true;
  }
  return false;
}

// The 1.5 s between turns, so a dense crowd doesn't jitter.
export const TURN_EVERY = 1500;
export type Stepper = Walker & { speed: number; turnedAt?: number | undefined };
// One free walker's frame, the overlay's (moveFighter) and the tests' alike: turn when blocked(), at most every
// TURN_EVERY ms, then walk at its speed.
export function walkStep<T extends Stepper>(
  p: T,
  others: Iterable<T>,
  clock: number,
  dt: number,
  size: number,
  band: number,
  walks: (q: T) => boolean,
) {
  if (clock - (p.turnedAt || 0) > TURN_EVERY && blocked(p, others, size, band, walks)) {
    p.direction = -p.direction;
    p.turnedAt = clock;
  }
  p.x += p.speed * p.direction * dt;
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

export type Spaced = { x: number; lane: number; fixed: boolean };
export type SpaceOptions = { minGap: number; band: number; step: number; left: number; right: number };
// One frame of push-apart, in place: two fighters closer than minGap whose lanes differ by less than band step apart
// by `step` (0..1) of the overlap. Both share it; a fixed one (knocked out, held) stays and the other takes
// all of it. Fighters at the same x part in list order (the earlier one goes left). Everyone ends inside [left, right].
export function separate(list: Spaced[], opts: SpaceOptions) {
  const { minGap, band, step, left, right } = opts;
  const order = [...list].sort((a, b) => a.x - b.x); // stable, so equal x keeps list order
  for (let i = 0; i < order.length; i++) {
    const a = order[i];
    if (!a) continue;
    for (let j = i + 1; j < order.length; j++) {
      const b = order[j];
      if (!b) continue;
      if (b.x - a.x >= minGap) break; // sorted by x at the start: later ones are only farther (pushes are small)
      if (Math.abs(a.lane - b.lane) >= band || (a.fixed && b.fixed)) continue;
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
