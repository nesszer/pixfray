// Pet spots: where each pet of a fighter stands, as named places around the fighter instead of a line behind it.
// Pure layout shared by the OBS overlay and the dashboard preview, so both draw a pet on the spot its viewer chose.
// Ids and defaults must match server/pet-ids.ts (tests/three-pets-overlay.test.ts checks them).
export const PET_SPOT_IDS = ["behind", "front", "shoulder", "head", "above", "far"] as const;
/** One of the named pet spots. */
export type PetSpotId = (typeof PET_SPOT_IDS)[number];
/** The plain label of each spot, as the fighter page names it. */
export const PET_SPOT_LABELS: Record<PetSpotId, string> = {
  behind: "Behind",
  front: "In front",
  shoulder: "On the shoulder",
  head: "On the head",
  above: "Floating above",
  far: "Trailing far behind",
};
/** The spots a pack stands on when nobody chose: the lead behind, then in front, then on the shoulder. */
export const DEFAULT_PET_SPOTS = ["behind", "front", "shoulder"] as const;

const MAX_SPOTS = 3;
const SPOT_SET = new Set<string>(PET_SPOT_IDS);
const FLOOR_SPOTS = new Set<PetSpotId>(["behind", "front", "far"]);
const DUEL_FREE = ["behind", "shoulder", "above", "head", "far"] as const;
const CROWD_FREE = ["shoulder", "above", "head"] as const;
const EDGE_FREE = ["behind", "front", "shoulder", "head", "above", "far"] as const;
const MIN_FLOOR_GAP = 0.36;
const EDGE_SHARE = 0.25;

const spotCount = (count: number): number =>
  Math.max(0, Math.min(MAX_SPOTS, Number.isFinite(count) ? Math.trunc(count) : 0));

/**
 * The spots for a pack of `count` pets: the viewer's choice cleaned the way stored spots are read (an unknown or
 * repeated spot among the first places falls back to the defaults, a short valid list is filled with the first
 * spots nobody took), or the defaults when nothing was chosen.
 */
export function resolvePetSpots(count: number, requested?: readonly unknown[] | null): PetSpotId[] {
  const n = spotCount(count);
  if (n === 0) return [];
  const defaults: PetSpotId[] = [...DEFAULT_PET_SPOTS].slice(0, n);
  const isPetSpotId = (token: string): token is PetSpotId => SPOT_SET.has(token);
  const tokens = (Array.isArray(requested) ? requested : [])
    .map((token) => (typeof token === "string" ? token.trim() : ""))
    .filter(Boolean);
  if (tokens.length === 0) return defaults;
  const spots: PetSpotId[] = [];
  for (const token of tokens.slice(0, Math.min(tokens.length, n))) {
    if (!isPetSpotId(token) || spots.includes(token)) return defaults;
    spots.push(token);
  }
  for (const spot of PET_SPOT_IDS) {
    if (spots.length >= n) break;
    if (!spots.includes(spot)) spots.push(spot);
  }
  return spots;
}

/** Where the fighter's head is, for the shoulder, head and above spots: its centre x, its width, and the neck line. */
export type PetSpotHead = { cx: number; w: number; neckY?: number | null | undefined };

/** The fighter a pack stands around, in stage pixels: feet at (x, y), facing `direction`, `size` tall when standing. */
export type PetSpotPlace = {
  x: number;
  y: number;
  direction: number;
  size: number;
  width: number;
  /** The viewer's chosen spots per pet place; omitted or empty means nobody chose. */
  spots?: readonly unknown[] | null | undefined;
  /** Alias of `spots`. */
  petSpots?: readonly unknown[] | null | undefined;
  head?: PetSpotHead | null | undefined;
  /** The top pixel of the head (or of the hat or crown on it), so a pet on the head sits on top of it. */
  topClearY?: number | undefined;
  /** How far the nearest fighter behind stands, in pixels; undefined when none does. Crowds move `far` pets. */
  behindGap?: number | undefined;
  /** Whether a duel is active: `front` is blocked so a pet never hides the opponent or the blows. */
  inDuel?: boolean | undefined;
  /** Whether each pet flies, per pet place; drawn by drawPet, kept here so callers can carry it with the layout. */
  flying?: readonly (boolean | undefined)[] | boolean | undefined;
};

/** One pet's placed spot: where its feet (or seat) go, how big it is drawn, and when it is drawn. */
export type PetSpotPlacement = {
  /** The pet's place in the pack (0 is the lead), so the caller can pair it with its pet and tier. */
  slot: number;
  spot: PetSpotId;
  x: number;
  baseY: number;
  height: number;
  layer: "back" | "front";
  drawOrder: number;
  clock: number;
  moving: boolean;
  flying: boolean;
};
/** The placed pack: every pet in draw order, its back and front layers, and the overhead lift for UI above the pets. */
export type PetSpotLayout = {
  pets: PetSpotPlacement[];
  back: PetSpotPlacement[];
  front: PetSpotPlacement[];
  /** Pixels the health bar, chat bubble and win taunt move up; 0 unless a pet is on the head or above. */
  overheadLift: number;
  /** The highest top edge of a pet on the head or above, or null when no pet is up there. */
  highestPetTopY: number | null;
};

type Geom = {
  spot: PetSpotId;
  x: number;
  baseY: number;
  height: number;
  layer: "back" | "front";
  drawOrder: number;
  clock: number;
  moving: boolean;
};

const geomFor = (
  spot: PetSpotId,
  { x, y, direction: dir, size: s, head, topClearY }: PetSpotPlace & { direction: number; size: number },
): Geom => {
  const headCx = head?.cx ?? x;
  const headW = head?.w ?? 0.4 * s;
  const top = topClearY ?? y - s;
  switch (spot) {
    case "behind":
      return {
        spot,
        x: x - dir * 0.55 * s,
        baseY: y,
        height: 0.42 * s,
        layer: "back",
        drawOrder: 1,
        clock: 0,
        moving: true,
      };
    case "far":
      return {
        spot,
        x: x - dir * 1.12 * s,
        baseY: y,
        height: 0.38 * s,
        layer: "back",
        drawOrder: 0,
        clock: 220,
        moving: true,
      };
    case "front":
      return {
        spot,
        x: x + dir * 0.58 * s,
        baseY: y,
        height: 0.38 * s,
        layer: "front",
        drawOrder: 5,
        clock: 140,
        moving: true,
      };
    case "shoulder":
      return {
        spot,
        x: headCx - dir * Math.max(0.28 * s, 0.52 * headW),
        baseY: (head?.neckY ?? y - 0.58 * s) + 0.04 * s,
        height: 0.3 * s,
        layer: "front",
        drawOrder: 2,
        clock: 90,
        moving: false,
      };
    case "head":
      return { spot, x: headCx, baseY: top, height: 0.3 * s, layer: "front", drawOrder: 3, clock: 170, moving: false };
    case "above":
      return {
        spot,
        x: headCx,
        baseY: top - 0.22 * s,
        height: 0.34 * s,
        layer: "front",
        drawOrder: 4,
        clock: 260,
        moving: false,
      };
  }
};

/**
 * Where the pets of a fighter standing at `place` go, in draw order (far, behind, shoulder, head, above, front).
 * Pure: no canvas, no clock. A single pet walking behind stands exactly where it always has, at the stage edges
 * too; any other placement keeps its pets inside the stage at an edge, a duel blocks `front`, a close neighbour behind brings
 * `far` inward or moves it, and a pet on the head or above lifts the overhead UI clear of the pets.
 */
export function petSpotLayout(count: number, place: PetSpotPlace): PetSpotLayout {
  const n = spotCount(count);
  const { x, y, size: s, width } = place;
  const dir = place.direction < 0 ? -1 : 1;
  const norm = { ...place, direction: dir };
  if (n === 0) return { pets: [], back: [], front: [], overheadLift: 0, highestPetTopY: null };

  const requested = place.spots ?? place.petSpots;
  const spots = resolvePetSpots(n, requested);
  const flyingOf = (slot: number): boolean =>
    Array.isArray(place.flying) ? place.flying[slot] === true : place.flying === true;
  const entries: (Geom & { slot: number })[] = spots.map((spot, slot) => ({ slot, ...geomFor(spot, norm) }));

  const usedBy = (spot: PetSpotId, exceptSlot: number) => entries.some((e) => e.slot !== exceptSlot && e.spot === spot);
  const placeOn = (entry: Geom & { slot: number }, spot: PetSpotId) => {
    Object.assign(entry, geomFor(spot, norm));
  };

  if (place.inDuel) {
    for (const entry of entries) {
      if (entry.spot !== "front") continue;
      const free = DUEL_FREE.find((spot) => !usedBy(spot, entry.slot));
      if (free) placeOn(entry, free);
    }
  }

  // How far behind a trailing pet may stand: half a body short of the fighter there.
  const farRoom = place.behindGap === undefined ? Infinity : place.behindGap - 0.5 * s;
  if (farRoom < 1.12 * s) {
    for (const entry of entries) {
      if (entry.spot !== "far") continue;
      if (farRoom >= 0.91 * s) {
        entry.x = x - dir * farRoom;
      } else {
        const free = CROWD_FREE.find((spot) => !usedBy(spot, entry.slot));
        if (free) placeOn(entry, free);
      }
    }
  }

  const lo = EDGE_SHARE * s;
  const hi = width - EDGE_SHARE * s;
  // one pet walking behind is every fighter from before packs: it is drawn where it always was, at an edge too
  const lonePet = n === 1 && entries[0]?.spot === "behind";
  if (hi >= lo && s > 0 && !lonePet) {
    const gap = MIN_FLOOR_GAP * s;
    const farPulled = farRoom >= 0.91 * s && farRoom < 1.12 * s ? x - dir * farRoom : null;
    const candidateX = (spot: PetSpotId): number =>
      spot === "far" && farPulled !== null ? farPulled : geomFor(spot, norm).x;
    const fits = (spot: PetSpotId, cx: number, exceptSlot: number): boolean => {
      if (cx < lo || cx > hi) return false;
      if (spot === "front" && place.inDuel) return false;
      if (FLOOR_SPOTS.has(spot)) {
        for (const other of entries) {
          if (other.slot === exceptSlot || !FLOOR_SPOTS.has(other.spot)) continue;
          if (Math.abs(cx - other.x) < gap - 1e-9) return false;
        }
      }
      return true;
    };
    for (const entry of entries) {
      if (!FLOOR_SPOTS.has(entry.spot) || (entry.x >= lo && entry.x <= hi)) continue;
      const mirrored = 2 * x - entry.x;
      const duelBehind = place.inDuel && (entry.spot === "behind" || entry.spot === "far");
      if (!duelBehind && fits(entry.spot, mirrored, entry.slot)) {
        entry.x = mirrored;
        continue;
      }
      let moved = false;
      for (const spot of EDGE_FREE) {
        if (place.inDuel && spot === "front") continue;
        if (usedBy(spot, entry.slot) || !fits(spot, candidateX(spot), entry.slot)) continue;
        placeOn(entry, spot);
        entry.x = candidateX(spot);
        moved = true;
        break;
      }
      if (!moved) entry.x = Math.min(hi, Math.max(lo, entry.x));
    }
    for (const entry of entries) {
      if (!FLOOR_SPOTS.has(entry.spot)) entry.x = Math.min(hi, Math.max(lo, entry.x));
    }
  }

  const headEntry = entries.find((e) => e.spot === "head");
  const headPetTopY = headEntry ? headEntry.baseY - headEntry.height : null;
  for (const entry of entries) {
    if (entry.spot === "above") entry.baseY = headPetTopY !== null ? headPetTopY - 0.1 * s : entry.baseY;
  }

  let highestPetTopY: number | null = null;
  for (const entry of entries) {
    if (entry.spot !== "head" && entry.spot !== "above") continue;
    const topY = entry.spot === "above" ? entry.baseY - entry.height - 0.05 * s : entry.baseY - entry.height;
    highestPetTopY = highestPetTopY === null ? topY : Math.min(highestPetTopY, topY);
  }
  const overheadLift = highestPetTopY === null ? 0 : Math.max(0, y - s - highestPetTopY + 6);

  const pets: PetSpotPlacement[] = entries
    .map((e) => ({ ...e, flying: flyingOf(e.slot) }))
    .sort((a, b) => a.drawOrder - b.drawOrder);
  return {
    pets,
    back: pets.filter((p) => p.layer === "back"),
    front: pets.filter((p) => p.layer === "front"),
    overheadLift,
    highestPetTopY,
  };
}
