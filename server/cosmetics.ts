// Cosmetics: looks only, bought in the shop (room-economy.ts buy), owned forever (owned_items) and worn per build.
// Taunts and titles are preset lines so no viewer-typed text reaches the stream; ids match src/served/cosmetics.ts.

import { cleanPetSpots, splitMorePets } from "./pet-ids.ts";
import type { Cosmetics } from "./model.ts";

// kind -> the profile field that wears it, and the config key with its price (every item of a kind costs the same).
export const COSMETIC_KINDS = ["recolor", "petcolor", "accessory", "trail", "effect", "taunt", "title"] as const; // const: each kind a literal
export type CosmeticKind = (typeof COSMETIC_KINDS)[number];
/** One item of a kind: its id (stored on the profile) and the label the shop and chat show. loot: only a loot drop
 * gives it (server/loot.ts); boss: only a beaten chat boss (server/boss.ts); the shop never sells either. */
type CosmeticItem = { id: string; label: string; loot?: true; boss?: true };
/** Prices from the channel config (DEFAULT_CONFIG in server/model.ts); a missing key means not for sale. */
type CosmeticPriceConfig = {
  [key in (typeof COSMETIC_PRICE_KEYS)[CosmeticKind] | "buildSlotPrice" | "buildSlotPriceMore"]?: number;
};
export const COSMETIC_FIELDS: { [kind in CosmeticKind]: keyof Cosmetics } = {
  recolor: "recolor",
  petcolor: "petColor",
  accessory: "accessory",
  trail: "trail",
  effect: "winEffect",
  taunt: "taunt",
  title: "title",
};
const COSMETIC_PRICE_KEYS = {
  recolor: "recolorPrice",
  petcolor: "petColorPrice",
  accessory: "accessoryPrice",
  trail: "trailPrice",
  effect: "effectPrice",
  taunt: "tauntPrice",
  title: "titlePrice",
} as const; // const: each key a literal, so CosmeticPriceConfig names them

// A recolor tints the whole character (or pet, for petcolor); the same palette serves both.
const COLORS: CosmeticItem[] = [
  { id: "crimson", label: "Crimson" },
  { id: "ocean", label: "Ocean" },
  { id: "forest", label: "Forest" },
  { id: "violet", label: "Violet" },
  { id: "gold", label: "Gold" },
  { id: "ghost", label: "Ghost" },
  { id: "shadow", label: "Shadow" },
  { id: "negative", label: "Negative" },
  { id: "ice", label: "Ice" },
  { id: "toxic", label: "Toxic" },
  { id: "rose", label: "Rose" },
  { id: "sunset", label: "Sunset" },
  { id: "midnight", label: "Midnight" },
  { id: "aqua", label: "Aqua" },
  { id: "amber", label: "Amber" },
  { id: "sepia", label: "Sepia" },
  { id: "rainbow", label: "Rainbow", loot: true },
];

export const COSMETICS: Record<CosmeticKind, CosmeticItem[]> = {
  recolor: COLORS,
  petcolor: COLORS.filter((x) => !x.loot), // Rainbow is for fighters only
  accessory: [
    { id: "glasses", label: "Glasses" },
    { id: "shades", label: "Shades" },
    { id: "monocle", label: "Monocle" },
    { id: "bowtie", label: "Bow tie" },
    { id: "scarf", label: "Scarf" },
    { id: "cape", label: "Cape" },
    { id: "eyepatch", label: "Eyepatch" },
    { id: "mustache", label: "Mustache" },
    { id: "chain", label: "Gold chain" },
    { id: "wings", label: "Wings", loot: true },
    { id: "headphones", label: "Headphones" },
    { id: "flower", label: "Flower" },
    { id: "mask", label: "Mask" },
    { id: "backpack", label: "Backpack" },
    { id: "earrings", label: "Earrings" },
    { id: "jetpack", label: "Jetpack" },
  ],
  trail: [
    { id: "sparkles", label: "Sparkles" },
    { id: "hearts", label: "Hearts" },
    { id: "flames", label: "Flames" },
    { id: "bubbles", label: "Bubbles" },
    { id: "stars", label: "Stars" },
    { id: "notes", label: "Music notes" },
    { id: "snow", label: "Snowflakes" },
    { id: "leaves", label: "Leaves" },
    { id: "pixels", label: "Pixels" },
    { id: "coins", label: "Gold coins", loot: true },
    { id: "petals", label: "Petals" },
    { id: "fireflies", label: "Fireflies" },
    { id: "rain", label: "Rain" },
    { id: "embers", label: "Embers" },
  ],
  effect: [
    { id: "confetti", label: "Confetti" },
    { id: "fireworks", label: "Fireworks" },
    { id: "banner", label: "Victory banner" },
    { id: "balloons", label: "Balloons" },
    { id: "lightning", label: "Lightning" },
    { id: "coinshower", label: "Coin shower", loot: true },
    { id: "chest", label: "Treasure chest", loot: true },
    { id: "trophy", label: "Trophy" },
    { id: "crowndrop", label: "Crown drop" },
    { id: "starburst", label: "Star burst" },
    { id: "spotlight", label: "Spotlight" },
  ],
  taunt: [
    { id: "gg", label: "GG!" },
    { id: "next", label: "Who's next?" },
    { id: "easy", label: "Too easy." },
    { id: "rematch", label: "Rematch? Any time." },
    { id: "bow", label: "Take a bow." },
    { id: "nap", label: "That was my warm-up." },
    { id: "luck", label: "Better luck next time!" },
    { id: "chat", label: "Chat, did you see that?" },
    { id: "box", label: "Found this in a box.", loot: true },
    { id: "finders", label: "Finders keepers!", loot: true },
    { id: "lootskill", label: "Loot beats skill.", loot: true },
    { id: "wellplayed", label: "Well played!" },
    { id: "another", label: "Another one!" },
    { id: "bringit", label: "Bring it on!" },
  ],
  title: [
    { id: "rookie", label: "Rookie" },
    { id: "brawler", label: "Brawler" },
    { id: "lucky", label: "Lucky Star" },
    { id: "wall", label: "Iron Wall" },
    { id: "cannon", label: "Glass Cannon" },
    { id: "owl", label: "Night Owl" },
    { id: "menace", label: "Chat Menace" },
    { id: "champion", label: "Champion" },
    { id: "legend", label: "Legend" },
    { id: "goblin", label: "Loot Goblin", loot: true },
    { id: "hunter", label: "Treasure Hunter", loot: true },
    { id: "chaser", label: "Drop Chaser", loot: true },
    { id: "grab", label: "Lucky Grab", loot: true },
    { id: "slayer", label: "Boss Slayer", boss: true },
    { id: "challenger", label: "Challenger" },
    { id: "underdog", label: "Underdog" },
    { id: "veteran", label: "Veteran" },
  ],
};
const BY_KIND = Object.fromEntries(COSMETIC_KINDS.map((k) => [k, new Map(COSMETICS[k].map((x) => [x.id, x]))]));

export const cosmeticItem = (kind: string, id: string): CosmeticItem | null => BY_KIND[kind]?.get(id) || null;
export const cosmeticPrice = (kind: CosmeticKind, config: CosmeticPriceConfig | null | undefined): number | null =>
  config?.[COSMETIC_PRICE_KEYS[kind]] ?? null;

// The worn cosmetics of a profile, unknown ids as "" (none).
export function cleanCosmetics(input: unknown): Cosmetics {
  // Every field is set by the loop below, one per kind
  const out = {} as Cosmetics;
  for (const kind of COSMETIC_KINDS) {
    const field = COSMETIC_FIELDS[kind];
    // Any value read as a loose record (?. covers null and undefined); the typeof check below keeps only strings
    const id = (input as { [field: string]: unknown } | null | undefined)?.[field];
    out[field] = typeof id === "string" && cosmeticItem(kind, id) ? id : "";
  }
  return out;
}

// Builds: slot 0 is free; the 2nd costs buildSlotPrice and each one after buildSlotPriceMore, up to MAX_BUILDS.
export const MAX_BUILDS = 5;
export const slotPrice = (slots: number, config: CosmeticPriceConfig | null | undefined): number | null =>
  slots >= MAX_BUILDS ? null : slots <= 1 ? (config?.buildSlotPrice ?? null) : (config?.buildSlotPriceMore ?? null);
// What a build keeps (each slot spends the full point pool on its own stats). morePets is the pack's follower list.
const BUILD_FIELDS = [
  "avatar",
  "color",
  "defaultAbility",
  "stats",
  "hat",
  "pet",
  "morePets",
  "petSpots",
  ...Object.values(COSMETIC_FIELDS),
];
// Any profile-shaped value: ?. reads undefined from a missing one. stats is cast for the spread: spreading any
// value copies its own enumerable fields, and undefined, null or a number copy nothing. A build holds strings but
// stats, morePets (the follower list; a value that isn't a list reads as no followers) and petSpots, cleaned to the
// build's pet count (the lead, when it has one, plus the followers, capped by cleanPetSpots at a full pack).
export const buildOf = (profile: { readonly [field: string]: unknown } | null | undefined): Record<string, unknown> => {
  const petCount =
    (typeof profile?.pet === "string" && profile.pet.trim() ? 1 : 0) + splitMorePets(profile?.morePets).length;
  return Object.fromEntries(
    BUILD_FIELDS.map((f) => [
      f,
      f === "stats"
        ? { ...(profile?.stats as object | undefined) }
        : f === "morePets"
          ? splitMorePets(profile?.[f])
          : f === "petSpots"
            ? cleanPetSpots(profile?.[f], petCount)
            : (profile?.[f] ?? ""),
    ]),
  );
};

// The public shop list with this channel's prices (GET /api/shop). A loot-only item is listed with no price.
export function cosmeticCatalog(config: CosmeticPriceConfig | null | undefined) {
  return Object.fromEntries(
    COSMETIC_KINDS.map((kind) => [
      kind,
      COSMETICS[kind].map((x) => ({
        ...x,
        ...(x.boss ? { boss: true } : {}),
        price: x.loot || x.boss ? null : cosmeticPrice(kind, config),
      })),
    ]),
  );
}
