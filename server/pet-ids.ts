// A fighter's pet pack, as ids: how many pets it may bring and how the follower list is stored. Kept apart from
// server/pet-pack.ts because this one imports nothing: server/cosmetics.ts needs these to copy a build's followers, and
// importing them from pets.ts would close a module cycle (pets.ts -> uploads.ts -> parse.ts -> cosmetics.ts) that fails
// at import time. A boost or a tier needs this channel's catalog, so it is worked out in pet-pack.ts, not here.

/** A fighter brings the free slot plus the two bought ones (owned_items kind "petslot", server/room-economy.ts buy). */
export const MAX_PET_SLOTS = 3;
/** The followers alongside the lead pet. */
export const MAX_MORE_PETS = MAX_PET_SLOTS - 1;
/** A pet id's length, as game.ts petFields cuts it. */
export const PET_ID_MAX = 48;
/** Every named spot a viewer may choose for a pet, in the order unused spots fill a short list. */
export const PET_SPOT_IDS = ["behind", "front", "shoulder", "head", "above", "far"] as const;
/** One of the named pet spots. */
export type PetSpotId = (typeof PET_SPOT_IDS)[number];
/** The spots a pack stands on when nobody chose: the lead behind, then in front, then on the shoulder. */
export const DEFAULT_PET_SPOTS = ["behind", "front", "shoulder"] as const;

const PET_SPOT_SET = new Set<string>(PET_SPOT_IDS);

export const isPetSpot = (value: unknown): value is PetSpotId => typeof value === "string" && PET_SPOT_SET.has(value);

const petSpotCount = (count: number): number =>
  Math.max(0, Math.min(MAX_PET_SLOTS, Number.isFinite(count) ? Math.trunc(count) : 0));

/** The default spots for a pack of `count` pets (never more than a pack holds). */
export const defaultPetSpots = (count: number): PetSpotId[] => [...DEFAULT_PET_SPOTS].slice(0, petSpotCount(count));

/**
 * The spots a pack stands on, cleaned from a save (an array of ids) or a stored column (one comma-separated text):
 * blanks and non-strings drop out, an unknown or repeated spot among the first `count` places falls back to the
 * defaults, and a short valid list is filled with the first spots nobody took, so no two pets ever share a spot.
 */
export const cleanPetSpots = (raw: unknown, count: number): PetSpotId[] => {
  const n = petSpotCount(count);
  if (n === 0) return [];
  const tokens = (Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [])
    .map((token) => (typeof token === "string" ? token.trim() : ""))
    .filter(Boolean);
  if (tokens.length === 0) return defaultPetSpots(n);
  const taken = tokens.slice(0, Math.min(tokens.length, n));
  const spots: PetSpotId[] = [];
  for (const token of taken) {
    if (!isPetSpot(token) || spots.includes(token)) return defaultPetSpots(n);
    spots.push(token);
  }
  for (const spot of PET_SPOT_IDS) {
    if (spots.length >= n) break;
    if (!spots.includes(spot)) spots.push(spot);
  }
  return spots;
};

/** The spots as the pet_spots column stores them ("" for no pack), so a row never holds more than a pack. */
export const joinPetSpots = (spots: unknown, count: number): string => cleanPetSpots(spots, count).join(",");

// The followers as a save sends them (an array of ids) or as profiles.more_pets stores them (one comma-separated text).
// Non-strings, blanks and over-long ids drop out, and a list longer than a pack holds is cut.
export const splitMorePets = (raw: unknown): string[] =>
  (Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [])
    .map((id) => (typeof id === "string" ? id.trim().slice(0, PET_ID_MAX) : ""))
    .filter(Boolean)
    .slice(0, MAX_MORE_PETS);

/** The followers as the more_pets column stores them ("" for none), so a row never holds more than a pack. */
export const joinMorePets = (ids: readonly string[]): string => splitMorePets(ids).join(",");

/**
 * A deleted upload out of a pack, from whichever place it held: the followers shift forward to close the gap, and a
 * follower leads once its lead is gone. Each pet keeps the spot it stood on (the deleted pet's spot goes with it), so
 * a follower promoted to lead still stands where it stood. `changed` says whether the caller must rewrite the row.
 */
export const stripDeletedPetFromPack = (
  pet: unknown,
  morePets: unknown,
  id: string,
  petSpots?: unknown,
): { pet: string; morePets: string[]; petSpots: PetSpotId[]; changed: boolean } => {
  const lead = typeof pet === "string" ? pet.trim().slice(0, PET_ID_MAX) : "";
  const kept = splitMorePets(morePets);
  const oldIds = lead ? [lead, ...kept] : [...kept];
  const oldSpots = cleanPetSpots(petSpots, oldIds.length);
  const remaining = oldIds
    .map((petId, place) => ({ petId, spot: oldSpots[place] ?? DEFAULT_PET_SPOTS[place] ?? PET_SPOT_IDS[0] }))
    .filter((entry) => entry.petId !== id);
  const next = remaining[0]?.petId ?? "";
  return {
    pet: next,
    morePets: remaining.slice(1).map((entry) => entry.petId),
    petSpots: remaining.map((entry) => entry.spot),
    changed: next !== lead || remaining.length !== oldIds.length,
  };
};
