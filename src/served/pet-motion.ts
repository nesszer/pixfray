// Pet motion: pets stay attached to their fighter. Riding pets are carried through the body's own lean and fall
// (with a small vertical follow-through), floor pets step and jump in the fighter's rhythm and flinch at blows,
// and every change of place is a short eased move instead of a one-frame jump. All state is a function of the
// clocks (clock for tweens, ac for the hit-stop-frozen step/blow rhythm), kept per player in a WeakMap.
import type { PetSpotId, PetSpotLayout } from "./pet-spots.ts";

/** One pet as drawn this frame, in stage pixels. */
export type DrawnPet = {
  slot: number;
  spot: PetSpotId;
  x: number;
  baseY: number;
  height: number;
  facing: number;
  layer: "back" | "front";
  clock: number;
  moving: boolean;
  hop: number | undefined;
  lift: number | undefined;
  grounded: boolean;
};
type AnimLike = { kind: string; start: number; until: number; heavy?: boolean | undefined };
/** Everything one frame of pet motion needs from the fighter's drawing. */
export type PetMotionInput = {
  key: object;
  layout: PetSpotLayout;
  petIds: readonly string[];
  x: number;
  groundY: number;
  jumpY: number;
  feetX: number;
  feetY: number;
  theta: number;
  direction: number;
  size: number;
  width: number;
  topClearY: number;
  clock: number;
  ac: number;
  phase: number;
  moving: boolean;
  stepMs: number;
  anim: AnimLike | null;
  ko: boolean;
  koStart: number;
  still: boolean;
};
/** The pets to draw (back layer before the fighter, front layer after it) and the eased overhead lift. */
export type PetMotionOutput = { back: readonly DrawnPet[]; front: readonly DrawnPet[]; overheadLift: number };

/** Rotate `point` around `feet` by `theta`, rounded to whole pixels: the body's own transform, for the pet's anchor. */
export function carry(
  point: { x: number; y: number },
  feet: { x: number; y: number },
  theta: number,
): { x: number; y: number } {
  const rx = point.x - feet.x,
    ry = point.y - feet.y;
  return {
    x: Math.round(feet.x + rx * Math.cos(theta) - ry * Math.sin(theta)) + 0,
    y: Math.round(feet.y + rx * Math.sin(theta) + ry * Math.cos(theta)) + 0,
  };
}

/** Milliseconds per fighter step: the walk sheet's beat, the drawn walk cycle's half, or the single-frame bob. */
export function stepPeriodMs(opts: { walkSheet: boolean; walkFrames: number; fps: number }): number {
  if (opts.walkSheet) return 240;
  if (opts.walkFrames > 0 && opts.fps > 0) return (opts.walkFrames / opts.fps) * 500;
  return Math.PI * 140;
}

/** One hop per fighter step on the shared (ac + phase) clock; each slot hops on its own offset so pets are not in lockstep. */
export function stepHopPx(
  ac: number,
  phase: number,
  stepMs: number,
  slot: number,
  petHeight: number,
  gait: number,
): number {
  const offset = slot === 1 ? Math.PI / 2 : slot === 2 ? Math.PI / 4 : 0;
  return Math.round(Math.abs(Math.sin((Math.PI * (ac + phase)) / stepMs + offset)) * 0.18 * petHeight * gait) + 0;
}

/** How a floor pet reacts to the fighter's anim: a hop at a strike, a slide and hop when hit, a slide on a dodge, hops at a cheer. */
export function blowReaction(
  anim: { kind: string; start: number; until: number; heavy?: boolean | undefined } | null,
  ac: number,
  slot: number,
  direction: number,
  s: number,
  still?: boolean,
): { dx: number; hop: number } {
  if (still || !anim) return { dx: 0, hop: 0 };
  const start = anim.start + 60 * slot;
  if (ac < start || ac >= anim.until || anim.until <= start) return { dx: 0, hop: 0 };
  const p = (ac - start) / (anim.until - start);
  if (anim.kind === "attack") {
    return {
      dx: 0,
      hop:
        p >= 0.2 && p <= 0.8
          ? Math.round(Math.sin(((p - 0.2) / 0.6) * Math.PI) * (anim.heavy ? 0.11 : 0.08) * s) + 0
          : 0,
    };
  }
  if (anim.kind === "hit") {
    return {
      dx: Math.round(-direction * (anim.heavy ? 0.1 : 0.07) * s * Math.sin(Math.PI * p)) + 0,
      hop: Math.round(0.04 * s * Math.sin(Math.PI * p)) + 0,
    };
  }
  if (anim.kind === "dodge") return { dx: Math.round(-direction * 0.1 * s * Math.sin(Math.PI * p)) + 0, hop: 0 };
  if (anim.kind === "cheer") return { dx: 0, hop: Math.round(Math.abs(Math.sin(2 * Math.PI * p)) * 0.08 * s) + 0 };
  return { dx: 0, hop: 0 };
}

/** Cape/scarf/wings swing in step with the walk and the blows (units of the accessory's own sway; radians for wings). */
export function accessorySwing(
  id: string,
  opts: {
    ac: number;
    clock: number;
    phase: number;
    stepMs: number;
    moving: boolean;
    anim: { kind: string; heavy?: boolean | undefined } | null;
    progress: number;
    ko: boolean;
    still?: boolean | undefined;
  },
): number | undefined {
  if (id !== "cape" && id !== "scarf" && id !== "wings") return undefined;
  if (opts.still) return 0;
  if (opts.ko) return id === "wings" ? -0.4 : 0;
  let value: number;
  if (opts.moving) {
    const amp = id === "cape" ? 0.16 : id === "scarf" ? 0.12 : 0.3;
    value = Math.sin((Math.PI * (opts.ac + opts.phase)) / opts.stepMs) * amp;
  } else if (id === "cape") value = Math.sin((opts.clock + opts.phase) / 200) * 0.05;
  else if (id === "scarf") value = Math.sin((opts.clock + opts.phase) / 180) * 0.04;
  else value = Math.sin((opts.clock + opts.phase) / 220) * 0.1;
  const anim = opts.anim;
  if (anim && opts.progress > 0 && opts.progress < 1) {
    const arc = Math.sin(Math.PI * opts.progress);
    if (anim.kind === "attack") value += (id === "wings" ? 0.4 : anim.heavy ? 0.45 : 0.3) * arc;
    else if (anim.kind === "hit") value += (id === "wings" ? -0.3 : anim.heavy ? -0.35 : -0.25) * arc;
  }
  return value;
}

// Per-slot state, pre-allocated once per player. koState: 0 riding/floor normal, 1 riding KO waiting to hop off,
// 2 hopping off, 3 landed beside the knocked-out fighter, 4 hopping back to the perch.
type SlotState = {
  out: DrawnPet;
  petId: string;
  init: boolean;
  spot: PetSpotId;
  side: number;
  koFlag: boolean;
  prevKo: boolean;
  rideRelY: number;
  lastRelX: number;
  lastRelY: number;
  tweenActive: boolean;
  tweenStart: number;
  tweenFromX: number;
  tweenFromY: number;
  tweenArcPx: number;
  tweenForceBack: boolean;
  koState: number;
  koHopStart: number;
  koFromX: number;
  koFromY: number;
  /** Where this pet waits on the floor while its fighter lies knocked out. */
  restX: number;
};
const NO_BLOW = { dx: 0, hop: 0 };

type PlayerMotionState = {
  epoch: number;
  seen: boolean;
  lastPetIds: string[];
  lastClock: number;
  gait: number;
  jumpLift: number;
  slots: SlotState[];
  back: DrawnPet[];
  front: DrawnPet[];
  ohCur: number;
  ohFrom: number;
  ohPrevTarget: number;
  ohStart: number;
  ohActive: boolean;
};

let motionEpoch = 0;
/** Forget every player's smoothed motion, so the next frame snaps each pet to its place (used when drawing stops). */
export function resetPetMotion(): void {
  motionEpoch++;
}
const motionByPlayer = new WeakMap<object, PlayerMotionState>();

const newSlot = (): SlotState => ({
  out: {
    slot: 0,
    spot: "behind",
    x: 0,
    baseY: 0,
    height: 0,
    facing: 1,
    layer: "back",
    clock: 0,
    moving: false,
    hop: undefined,
    lift: undefined,
    grounded: false,
  },
  petId: "",
  init: false,
  spot: "behind",
  side: 0,
  koFlag: false,
  prevKo: false,
  rideRelY: 0,
  lastRelX: 0,
  lastRelY: 0,
  tweenActive: false,
  tweenStart: 0,
  tweenFromX: 0,
  tweenFromY: 0,
  tweenArcPx: 0,
  tweenForceBack: false,
  koState: 0,
  koHopStart: 0,
  koFromX: 0,
  koFromY: 0,
  restX: 0,
});
const newPlayerState = (): PlayerMotionState => ({
  epoch: motionEpoch,
  seen: false,
  lastPetIds: [],
  lastClock: 0,
  gait: 0,
  jumpLift: 0,
  slots: [newSlot(), newSlot(), newSlot()],
  back: [],
  front: [],
  ohCur: 0,
  ohFrom: 0,
  ohPrevTarget: 0,
  ohStart: 0,
  ohActive: false,
});
const slotAt = (state: PlayerMotionState, index: number): SlotState => {
  const found = state.slots[index];
  if (found) return found;
  const created = newSlot();
  state.slots[index] = created;
  return created;
};

const easeInOutSine = (p: number): number => 0.5 - 0.5 * Math.cos(Math.PI * p);
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const clampRange = (v: number, lo: number, hi: number): number => (hi < lo ? v : v < lo ? lo : v > hi ? hi : v);
const isRiding = (spot: PetSpotId): boolean => spot === "shoulder" || spot === "head" || spot === "above";
const PLACE_MS = 260,
  KO_HOP_MS = 300,
  KO_WAIT_MS = 80;

const REST_GAP = 0.28; // pets waiting beside a fallen fighter stand at least this share of its size apart
// Whether `x` is inside the stage and clear of the pets already given a place (`taken`, one bit a slot).
const restFits = (
  state: PlayerMotionState,
  taken: number,
  x: number,
  size: number,
  lo: number,
  hi: number,
): boolean => {
  if (x < lo || x > hi) return false;
  for (let i = 0; i < 3; i++)
    if (taken & (1 << i) && Math.abs(slotAt(state, i).restX - x) < REST_GAP * size - 1e-6) return false;
  return true;
};
/**
 * Gives every pet its place beside a knocked-out fighter: a pet in front stays, one behind steps clear of the body and
 * riders land in front, each a step further out until it is free, then on the other side.
 */
function placeRests(
  state: PlayerMotionState,
  layout: PetSpotLayout,
  x: number,
  dir: number,
  size: number,
  lo: number,
  hi: number,
): void {
  let taken = 0;
  for (const p of layout.pets) {
    if (p.spot !== "front") continue;
    slotAt(state, p.slot).restX = p.x;
    taken |= 1 << p.slot;
  }
  for (const riders of [false, true]) {
    for (let index = 0; index < 3; index++) {
      for (const p of layout.pets) {
        if (p.slot !== index || p.spot === "front" || isRiding(p.spot) !== riders) continue;
        const side = riders ? dir : -dir,
          near = riders ? 0.62 : p.spot === "far" ? 1.45 : 1.1,
          across = riders ? 1.1 : 0.62;
        let at = x + side * size * near;
        for (let step = 0; step < 12 && !restFits(state, taken, at, size, lo, hi); step++)
          at = step < 5 ? x + side * size * (near + 0.3 * (step + 1)) : x - side * size * (across + 0.3 * (step - 5));
        slotAt(state, index).restX = clampRange(at, lo, hi);
        taken |= 1 << index;
      }
    }
  }
}

export function updatePetMotion(input: PetMotionInput): PetMotionOutput {
  let state = motionByPlayer.get(input.key);
  if (!state) {
    state = newPlayerState();
    motionByPlayer.set(input.key, state);
  }
  const {
    layout,
    x,
    groundY,
    jumpY,
    feetX,
    feetY,
    theta,
    direction,
    size,
    width,
    topClearY,
    clock,
    ac,
    phase,
    moving,
    stepMs,
    anim,
    ko,
    koStart,
    still,
  } = input;
  const dir = direction < 0 ? -1 : 1;
  const s = size > 0 ? size : 1;
  const lo = 0.25 * size,
    hi = width - 0.25 * size;

  const dtMs = clock - state.lastClock;
  const snapAll = !state.seen || state.epoch !== motionEpoch || dtMs > 500 || clock < state.lastClock || still;
  state.epoch = motionEpoch;
  state.seen = true;
  state.lastClock = clock;

  // Gait: eases to 1 while walking and settles to exactly 0 when stopped, so a resting pet rests where it always has.
  if (snapAll) {
    state.gait = moving && !ko && !still ? 1 : 0;
    state.jumpLift = ko || still ? 0 : -jumpY * 0.6;
  } else {
    const gaitTarget = moving && !ko && !still ? 1 : 0;
    state.gait += (gaitTarget - state.gait) * (1 - Math.exp(-dtMs / 100));
    if (gaitTarget === 0 && state.gait < 0.02) state.gait = 0;
    const jumpTarget = ko || still ? 0 : -jumpY * 0.6;
    state.jumpLift += (jumpTarget - state.jumpLift) * (1 - Math.exp(-dtMs / 60));
  }
  const gait = state.gait;

  // Pet ids are tracked in place (no per-frame allocation); a changed set snaps the overhead lift with the rest.
  let petIdsChanged = state.lastPetIds.length !== input.petIds.length;
  for (let i = 0; !petIdsChanged && i < input.petIds.length; i++) {
    petIdsChanged = state.lastPetIds[i] !== input.petIds[i];
  }
  state.lastPetIds.length = input.petIds.length;
  for (let i = 0; i < input.petIds.length; i++) state.lastPetIds[i] = input.petIds[i] ?? "";

  // Overhead lift: eased over the same 260 ms place change, snapping with everything else.
  const ohTarget = ko ? 0 : layout.overheadLift;
  if (snapAll || petIdsChanged) {
    state.ohCur = ohTarget;
    state.ohActive = false;
  } else if (state.ohActive) {
    const switchingZero = (state.ohPrevTarget === 0) !== (ohTarget === 0);
    if (switchingZero) {
      state.ohFrom = state.ohCur;
      state.ohStart = clock;
    }
    const p = clamp01((clock - state.ohStart) / PLACE_MS);
    state.ohCur = state.ohFrom + (ohTarget - state.ohFrom) * easeInOutSine(p);
    if (p >= 1) {
      state.ohCur = ohTarget;
      state.ohActive = false;
    }
  } else if (!state.ohActive && Math.abs(ohTarget - state.ohCur) <= 2) {
    state.ohCur = ohTarget;
  } else if (Math.abs(ohTarget - state.ohCur) > 2) {
    state.ohFrom = state.ohCur;
    state.ohStart = clock;
    state.ohActive = true;
  }
  state.ohPrevTarget = ohTarget;

  state.back.length = 0;
  state.front.length = 0;
  if (ko) placeRests(state, layout, x, dir, size, lo, hi);
  // One pet walking behind is drawn where it always was, past the stage edge too; every other floor pet stays inside.
  const lonePet = layout.pets.length === 1 && layout.pets[0]?.spot === "behind";

  for (const placement of layout.pets) {
    const slotIndex = placement.slot;
    const slot = slotAt(state, slotIndex);
    const petId = input.petIds[slotIndex] ?? "";
    const slotSnap = snapAll || !slot.init || slot.petId !== petId;
    if (slotSnap) slot.tweenActive = false;
    const riding = isRiding(placement.spot);
    const blow = riding || ko ? NO_BLOW : blowReaction(anim, ac, slotIndex, dir, size, still);

    // The live target this frame, before any place-change tween.
    let targetX = placement.x;
    let targetY = placement.baseY;
    if (riding) {
      const desiredRelY = placement.baseY - feetY;
      if (slotSnap) {
        slot.rideRelY = desiredRelY;
      } else {
        const maxLag = Math.max(1, Math.round(size / 30));
        let lag = (slot.rideRelY - desiredRelY) * Math.exp(-dtMs / 60);
        lag = lag < -maxLag ? -maxLag : lag > maxLag ? maxLag : lag;
        slot.rideRelY = desiredRelY + lag;
      }
      const carried = carry({ x: placement.x, y: feetY + slot.rideRelY }, { x: feetX, y: feetY }, theta);
      targetX = carried.x;
      targetY = carried.y;
    } else if (ko) {
      targetX = slot.restX;
      targetY = groundY;
    } else {
      targetX = placement.x + Math.round(-dir * 0.08 * size * gait) + blow.dx;
      if (!lonePet) targetX = clampRange(targetX, lo, hi);
      targetY = groundY - Math.round(state.jumpLift) - blow.hop;
    }

    // Knockout state for riding pets: carried for a breath, a hop down to the floor, landed facing the fighter,
    // then a hop back to the perch when the fighter stands.
    if (riding) {
      if (slotSnap) {
        slot.koState = ko ? 3 : 0;
        slot.tweenActive = false;
      } else if (ko && !slot.prevKo) {
        slot.koState = 1;
        slot.tweenActive = false;
      } else if (!ko && slot.prevKo && (slot.koState === 2 || slot.koState === 3)) {
        slot.koState = 4;
        slot.tweenActive = false;
        slot.koHopStart = clock;
        slot.koFromX = slot.lastRelX;
        slot.koFromY = slot.lastRelY;
      } else if (!ko && slot.prevKo && slot.koState === 1) {
        slot.koState = 0;
      }
    } else {
      slot.koState = 0;
    }

    const landX = slot.restX; // where a riding pet lands

    const side =
      placement.spot === "head" || placement.spot === "above"
        ? 0
        : placement.spot === "shoulder"
          ? -dir
          : placement.x >= x
            ? 1
            : -1;
    const keyChanged =
      slot.init && !slotSnap && (slot.spot !== placement.spot || slot.side !== side || slot.koFlag !== ko);

    let drawnX = targetX;
    let drawnY = targetY;
    let layer: "back" | "front" = placement.layer;
    let facing = dir;
    let hop: number | undefined;
    let lift: number | undefined;
    let grounded = false;

    if (riding && slot.koState === 3) {
      drawnX = landX;
      drawnY = groundY;
      layer = "front";
      facing = landX >= x ? -1 : 1;
      hop = 0;
      lift = 0;
      grounded = true;
    } else if (riding && slot.koState === 1) {
      if (clock >= koStart + KO_WAIT_MS) {
        slot.koState = 2;
        slot.tweenActive = false;
        slot.koHopStart = koStart + KO_WAIT_MS;
        slot.koFromX = slot.lastRelX;
        slot.koFromY = slot.lastRelY;
      }
    }
    if (riding && slot.koState === 2) {
      const p = clamp01((clock - slot.koHopStart) / KO_HOP_MS);
      const e = easeInOutSine(p);
      const fromX = x + slot.koFromX * s,
        fromY = groundY + slot.koFromY * s;
      drawnX = Math.round(fromX + (landX - fromX) * e);
      drawnY = Math.round(fromY + (groundY - fromY) * e - Math.sin(Math.PI * p) * 0.12 * size);
      layer = "front";
      facing = landX >= x ? -1 : 1;
      hop = 0;
      lift = 0;
      if (p >= 1) {
        slot.koState = 3;
        slot.tweenActive = false;
      }
    } else if (riding && slot.koState === 4) {
      const p = clamp01((clock - slot.koHopStart) / KO_HOP_MS);
      const e = easeInOutSine(p);
      const fromX = x + slot.koFromX * s,
        fromY = groundY + slot.koFromY * s;
      drawnX = Math.round(fromX + (targetX - fromX) * e);
      drawnY = Math.round(fromY + (targetY - fromY) * e - Math.sin(Math.PI * p) * 0.12 * size);
      layer = "front";
      facing = dir;
      hop = 0;
      lift = 0;
      if (p >= 1) slot.koState = 0;
    } else if (!(riding && (slot.koState === 1 || slot.koState === 3))) {
      // The 260 ms place change (turn, spot change, edge, duel, floor pets stepping clear in a knockout).
      // A pet that stays put (same spot, under 1 px away) flips in place without a tween.
      const fromX = x + slot.lastRelX * s;
      const fromY = groundY + slot.lastRelY * s;
      const movedEnough = slot.spot !== placement.spot || Math.hypot(targetX - fromX, targetY - fromY) > 1;
      if (keyChanged && movedEnough && !(riding && slot.koState !== 0)) {
        const fromFloor = !isRiding(slot.spot);
        const toFloor = !riding;
        slot.tweenActive = Math.hypot(targetX - (x + slot.lastRelX * s), targetY - (groundY + slot.lastRelY * s)) >= 1;
        slot.tweenStart = clock;
        slot.tweenFromX = slot.lastRelX;
        slot.tweenFromY = slot.lastRelY;
        slot.tweenForceBack = fromFloor && toFloor;
        if (fromFloor && toFloor) {
          slot.tweenArcPx = 0.12 * size;
        } else {
          const midLinY = (groundY + slot.tweenFromY * s + targetY) / 2;
          slot.tweenArcPx = Math.max(0, midLinY - (topClearY - 2));
        }
      }
      if (slot.tweenActive && !slotSnap) {
        const p = clamp01((clock - slot.tweenStart) / PLACE_MS);
        const e = easeInOutSine(p);
        const targetRelX = (targetX - x) / s,
          targetRelY = (targetY - groundY) / s;
        const relX = slot.tweenFromX + (targetRelX - slot.tweenFromX) * e,
          relY = slot.tweenFromY + (targetRelY - slot.tweenFromY) * e;
        drawnX = Math.round(x + relX * s);
        drawnY = Math.round(groundY + relY * s - Math.sin(Math.PI * p) * slot.tweenArcPx);
        if (slot.tweenForceBack) layer = "back";
        if (p >= 1) {
          slot.tweenActive = false;
          drawnX = targetX;
          drawnY = targetY;
          layer = placement.layer;
        }
      }
    }

    if (!riding) {
      if (ko) {
        facing = targetX >= x ? -1 : 1;
        hop = 0;
        lift = 0;
        grounded = true;
      } else {
        facing = dir;
        hop = placement.flying ? undefined : stepHopPx(ac, phase, stepMs, slotIndex, placement.height, gait);
        lift = undefined;
      }
    } else if (slot.koState === 0) {
      facing = dir;
    }

    slot.lastRelX = (drawnX - x) / s;
    slot.lastRelY = (drawnY - groundY) / s;
    slot.spot = placement.spot;
    slot.side = side;
    slot.koFlag = ko;
    slot.prevKo = ko;
    slot.petId = petId;
    slot.init = true;

    const out = slot.out;
    out.slot = slotIndex;
    out.spot = placement.spot;
    out.x = Math.round(drawnX) + 0;
    out.baseY = Math.round(drawnY) + 0;
    out.height = placement.height;
    out.facing = facing;
    out.layer = layer;
    out.clock = placement.clock;
    out.moving = placement.moving;
    out.hop = hop;
    out.lift = lift;
    out.grounded = grounded;
    if (layer === "back") state.back.push(out);
    else state.front.push(out);
  }

  return { back: state.back, front: state.front, overheadLift: Math.round(state.ohCur) + 0 };
}
