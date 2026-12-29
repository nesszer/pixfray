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
 * follower leads once its lead is gone. `changed` says whether the caller must rewrite the row and its boost.
 */
export const stripDeletedPetFromPack = (
  pet: unknown,
  morePets: unknown,
  id: string,
): { pet: string; morePets: string[]; changed: boolean } => {
  const lead = typeof pet === "string" ? pet.trim().slice(0, PET_ID_MAX) : "";
  const kept = splitMorePets(morePets);
  const rest = kept.filter((other) => other !== id);
  const next = lead && lead !== id ? lead : (rest.shift() ?? "");
  return { pet: next, morePets: rest, changed: next !== lead || rest.length !== kept.length };
};
