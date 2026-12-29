// A fighter's pet pack: the lead pet (`pet`/`petTier`) plus up to two followers (`morePets`/`morePetTiers`), so the
// room's save, the stored rows, the reducer and the summed boost all read one pack the same way. Extra slots are bought
// with duel dollars in server/room-economy.ts (owned_items kind "petslot"); a pack bigger than the slots a fighter has
// is refused as pet_slot_locked. The tiers always come from this channel's catalog, never from what a save sent.
import { PETS, TIERS, cleanBoost, petOf } from "./pets.ts";
import { MAX_MORE_PETS, PET_ID_MAX, splitMorePets } from "./pet-ids.ts";
import { STATS, emptyStats } from "./upgrades.ts";
import type { Stats } from "./upgrades.ts";
// The slot count and the stored-list helpers live in server/pet-ids.ts, which imports nothing so that
// server/cosmetics.ts can copy a build's followers without a module cycle. Named here too, as the pack's own API.
export { MAX_MORE_PETS, MAX_PET_SLOTS, joinMorePets, splitMorePets, stripDeletedPetFromPack } from "./pet-ids.ts";
/** A save's or a row's follower list, cut to the pack size (duplicates are the caller's to refuse). */
export { splitMorePets as cleanMorePets } from "./pet-ids.ts";

const TIER_MAX = 16;
const BUILTIN = new Set(PETS.map((pet) => pet.id));

/** The pet fields one fighter's pack fills on a profile, a saved build or a state player. */
export type PetPack = { pet: string; petTier: string; morePets: string[]; morePetTiers: string[]; petBoost: Stats };

/** resolvePetPack's answer: the pack with its tiers and summed boost, or the refusal the page names. */
export type PetPackResult =
  | ({ ok: true } & PetPack)
  | { ok: false; reason: "duplicate_pet" | "pet_slot_locked" | "unknown_pet" | "pet_locked" };

/** A custom_pets row for one id, in the "tier:stat:stat2" shape petOf reads. */
type PetSpecRow = { id: string; spec: string };
/** An owned_items row for one bought pet, with the roll a legendary got. */
type OwnedRow = { item_id: string; roll: string };

const trimmed = (value: unknown, max: number): string => (typeof value === "string" ? value.trim().slice(0, max) : "");

// A list field as it arrives: an array of words, or one comma-separated string (a stored column value).
const words = (raw: unknown, max: number): string[] =>
  Array.isArray(raw)
    ? raw.map((item) => trimmed(item, max))
    : typeof raw === "string"
      ? raw.split(",").map((item) => trimmed(item, max))
      : [];

// Pet ids as they arrive, with the blanks a hand-typed list or a short stored value leaves out. Longer than a pack:
// resolvePetPack refuses the extra ones instead of dropping them. (The stored list is server/pet-ids.ts.)
const idsOf = (raw: unknown): string[] => words(raw, PET_ID_MAX).filter(Boolean);

/** One tier per follower, aligned to `ids` and only ever a tier the catalog has; "" when it is missing or unknown. */
export const cleanMorePetTiers = (ids: readonly string[], raw: unknown): string[] => {
  const tiers = words(raw, TIER_MAX);
  return ids.map((id, at) => {
    const tier = tiers[at] ?? "";
    return id && TIERS.includes(tier) ? tier : "";
  });
};

/** The boosts added stat by stat; a value that isn't a whole positive number contributes nothing. */
export const sumBoosts = (list: readonly Stats[]): Stats => {
  const out = emptyStats();
  for (const boost of list)
    for (const key of STATS) out[key] += Number.isInteger(boost[key]) && boost[key] > 0 ? boost[key] : 0;
  return out;
};

/** A profile row or save as the reducer merges it: the pack cleaned, and empty to the last field without a lead pet. */
export function packFieldsFromProfile(profile: { [field: string]: unknown } | null | undefined): PetPack {
  const pet = trimmed(profile?.pet, PET_ID_MAX);
  const tier = trimmed(profile?.petTier, TIER_MAX);
  const morePets = pet ? splitMorePets(profile?.morePets) : [];
  return {
    pet,
    petTier: pet && TIERS.includes(tier) ? tier : "",
    morePets,
    morePetTiers: cleanMorePetTiers(morePets, profile?.morePetTiers),
    petBoost: pet ? cleanBoost(profile?.petBoost) : emptyStats(),
  };
}

/**
 * The pack a save asks for, checked against this fighter's buys: duplicates first, then the lead (an empty one promotes
 * the first follower), then the slot count, then each id against the catalog and owned_items. `legacyOmittedMore` says
 * the followers were kept from storage because the request left morePets out; a version from before three pets can send
 * a new lead that is one of them, and it can't drop it either, so it comes off the followers instead of refusing.
 */
export function resolvePetPack(
  sql: SqlStorage,
  userId: string,
  rawLead: unknown,
  rawMore: unknown,
  legacyOmittedMore: boolean,
  slots: number,
): PetPackResult {
  const lead = trimmed(rawLead, PET_ID_MAX);
  let followers = idsOf(rawMore);
  if (legacyOmittedMore && lead) followers = followers.filter((id) => id !== lead);
  if (followers.includes(lead) || followers.some((id, at) => followers.indexOf(id) !== at))
    return { ok: false, reason: "duplicate_pet" };
  const pet = lead || followers[0] || "";
  const morePets = lead ? followers : followers.slice(1);
  if (morePets.length > Math.min(MAX_MORE_PETS, Math.max(0, slots - 1)))
    return { ok: false, reason: "pet_slot_locked" };
  const ids = pet ? [pet, ...morePets] : [];
  if (!ids.length) return { ok: true, pet: "", petTier: "", morePets: [], morePetTiers: [], petBoost: emptyStats() };
  const marks = ids.map(() => "?").join(",");
  // One query for the uploaded pets in the pack and one for their buys, so a save costs no more reads per pet than one
  // did before. A built-in id simply has no custom_pets row, and petOf reads it from the catalog.
  const specs = new Map<string, string>();
  for (const row of sql
    .exec<PetSpecRow>(
      `SELECT id, tier || ':' || stat || ':' || stat2 AS spec FROM custom_pets WHERE id IN (${marks})`,
      ...ids,
    )
    .toArray())
    specs.set(row.id, row.spec);
  const buys = new Map<string, string>();
  for (const row of sql
    .exec<OwnedRow>(
      `SELECT item_id, roll FROM owned_items WHERE user_id = ? AND kind = 'pet' AND item_id IN (${marks})`,
      userId,
      ...ids,
    )
    .toArray())
    buys.set(row.item_id, row.roll);
  const brought: { id: string; tier: string; boost: Stats }[] = [];
  for (const id of ids) {
    if (!BUILTIN.has(id) && !specs.has(id)) return { ok: false, reason: "unknown_pet" };
    if (!buys.has(id)) return { ok: false, reason: "pet_locked" };
    const bought = petOf(id, specs.get(id) ?? "", buys.get(id) ?? "");
    // An upload whose tier is none of TIERS boosts nothing; it reads as deleted rather than as a pet with no boost.
    if (!bought) return { ok: false, reason: "unknown_pet" };
    brought.push(bought);
  }
  return {
    ok: true,
    pet,
    petTier: brought[0]?.tier ?? "",
    morePets,
    morePetTiers: brought.slice(1).map((bought) => bought.tier),
    petBoost: cleanBoost(sumBoosts(brought.map((bought) => bought.boost))),
  };
}
