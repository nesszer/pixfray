import { cleanStats, knownHat, STATS } from "./upgrades.ts";
import { cleanBoost, petLookOf, petOf } from "./pets.ts";
import {
  MAX_PET_SLOTS,
  PET_ID_MAX,
  cleanPetSpots,
  joinMorePets,
  joinPetSpots,
  stripDeletedPetFromPack,
} from "./pet-ids.ts";
import { packFieldsFromProfile, sumBoosts } from "./pet-pack.ts";
import type { PetPack } from "./pet-pack.ts";
import { cleanCosmetics } from "./cosmetics.ts";
import { hex } from "./digest.ts";
import { platformLoginMax, platformLoginPattern, type PlatformId } from "./platforms.ts";
import type { ChatEvent, Config, Cosmetics, Player, ReduceOutput } from "./model.ts";
import type { ChannelRoom } from "./channel.ts";

export type { JsonObject } from "./parse.ts";
/** A profiles row: the table the constructor makes, with every column its migrations add. */
export type ProfileTable = {
  user_id: string;
  username: string;
  display_name: string;
  avatar: string;
  color: string;
  default_ability: string;
  elo: number;
  wins: number;
  losses: number;
  last_seen: number;
  power: number;
  guard: number;
  luck: number;
  crit: number;
  dodge: number;
  counter: number;
  vitality: number;
  hat: string;
  last_opponent: string;
  bonus_points: number;
  checkins: number;
  streak: number;
  loss_streak: number;
  last_stream_seq: number;
  free_miss_at: number;
  last_stream: string;
  dollars: number;
  style_dollars: number;
  given_in_stream: number;
  give_stream: string;
  pet: string;
  /** The 2nd and 3rd pet ids, comma-separated (server/pet-ids.ts joinMorePets). */
  more_pets: string;
  /** Each brought pet's spot (lead, 2nd, 3rd), comma-separated (server/pet-ids.ts joinPetSpots). */
  pet_spots: string;
  recolor: string;
  pet_color: string;
  accessory: string;
  trail: string;
  win_effect: string;
  taunt: string;
  title: string;
  build: number;
  account_created_at: number;
  account_checked_at: number;
};
/** What a SELECT of PROFILE_COLUMNS returns; getProfile also reads last_opponent. */
export type ProfileRow = Omit<
  ProfileTable,
  | "last_opponent"
  | "last_stream_seq"
  | "free_miss_at"
  | "last_stream"
  | "given_in_stream"
  | "give_stream"
  | "account_created_at"
  | "account_checked_at"
> & {
  pet_custom: string | null;
  pet_roll: string | null;
  /** This row's 2nd and 3rd pet slots resolved the same way ("" id reads as null for both fields). */
  pet2_custom: string | null;
  pet2_roll: string | null;
  pet3_custom: string | null;
  pet3_roll: string | null;
  last_opponent?: string;
};
/** A saved fighter as normalizeProfileRow builds it: the player plus the columns only the profile keeps. */
export type Profile = Player & {
  checkins: number;
  streak: number;
  dollars: number;
  styleDollars: number;
  build: number;
};
// A chat message as /eventsub, /chat and /dev-chat hand it to the room: the EventSub fields read, each unchecked.
export type BotMessage = {
  messageId?: unknown;
  messageType?: unknown;
  subscription?: { id?: unknown; status?: unknown; [field: string]: unknown } | undefined;
  event?: Partial<ChatEvent> | undefined;
  botId?: unknown;
  bot?: unknown;
  timestamp?: unknown;
  quick?: unknown;
  botPlays?: boolean; // set only by runCommand for the BOT_DEBUG bot account
  [field: string]: unknown;
};
/** A pushed look omits empty fields; /api/looks still sends the full savedLook shape. */
export type Look = Partial<ReturnType<typeof savedLook>>;
/** What a chat message did to the game (processChatMessage, advance). */
export type ChatOutcome = Pick<ReduceOutput, "state" | "result" | "changed" | "visible">;
/** A caught value: anything can be thrown, and an Error's message reads best. */
type Thrown = { message?: unknown } | null | undefined;
/** The fields upsertProfile writes: a state player, a saved profile or saveProfile's loadout. */
type ProfileWrite = Pick<
  Player,
  | "userId"
  | "username"
  | "displayName"
  | "avatar"
  | "color"
  | "defaultAbility"
  | "elo"
  | "wins"
  | "losses"
  | "lastSeen"
  | "stats"
  | "hat"
> &
  Partial<Cosmetics> & {
    pet?: string;
    /** The followers (server/pet-pack.ts). Absent keeps the stored more_pets value. */
    morePets?: string[];
    /** Each brought pet's spot, aligned to pet + morePets. Absent keeps the stored pet_spots value. */
    petSpots?: string[];
    lastOpponentId?: string | undefined;
    lossStreak?: number | undefined;
  };
/** A profile saveProfile answers with: the saved loadout plus the columns only the profiles table keeps. */
export type SavedProfile = ProfileWrite & {
  bonus: number;
  checkins: number;
  streak: number;
  dollars: number;
  styleDollars: number;
  build: number;
};
const MAX_PROFILE_ID_LENGTH = 64;
export const BOT_REPLIES_PER_30S = 18; // the bot's chat replies per channel; Twitch allows 20 per 30 s unless it is a mod
export const RESULT_RETRY_MS = 5000; // how often the alarm retries a due result line that couldn't go out
export const MAX_DOLLARS = 1_000_000; // a wallet never holds more
// The 2nd and 3rd pet ids out of profiles.more_pets, read exactly as server/pet-ids.ts splitMorePets does: the first is
// the text before the first comma (all of it when there is none), the second whatever follows that comma.
const MORE_COMMA = "instr(profiles.more_pets || ',', ',')";
const morePetId = (slot: number) =>
  slot === 1 ? `substr(profiles.more_pets, 1, ${MORE_COMMA} - 1)` : `substr(profiles.more_pets, ${MORE_COMMA} + 1)`;
// One follower slot's catalog spec and stored roll, as two more columns of the same row read (`after` is 1 for the
// 2nd pet and 2 for the 3rd). The CASE skips both subqueries for a fighter with no followers, so a profile costs no
// extra query however many pets it brings.
const petSlotColumns = (after: number): string => {
  const at = morePetId(after);
  // CASE short-circuits, so the guard is what keeps these from running: an empty list has no 2nd pet, a list with no
  // comma has no 3rd.
  const has = after === 1 ? "profiles.more_pets <> ''" : "instr(profiles.more_pets, ',') > 0";
  return (
    `, (CASE WHEN ${has} THEN (SELECT tier || ':' || stat || ':' || stat2 FROM custom_pets WHERE custom_pets.id = ${at}) END) AS pet${after + 1}_custom` +
    `, (CASE WHEN ${has} THEN (SELECT roll FROM owned_items o WHERE o.user_id = profiles.user_id AND o.kind = 'pet' AND o.item_id = ${at}) END) AS pet${after + 1}_roll`
  );
};
// Every query that builds a profile with normalizeProfileRow reads these columns.
const PROFILE_BASE_COLUMNS =
  "user_id, username, display_name, avatar, color, default_ability, elo, wins, losses, last_seen, power, guard, luck, crit, dodge, counter, vitality, hat, bonus_points, checkins, streak, loss_streak, dollars, style_dollars, pet, more_pets, pet_spots, recolor, pet_color, accessory, trail, win_effect, taunt, title, build, (SELECT tier || ':' || stat || ':' || stat2 FROM custom_pets WHERE custom_pets.id = profiles.pet) AS pet_custom, (SELECT roll FROM owned_items o WHERE o.user_id = profiles.user_id AND o.kind = 'pet' AND o.item_id = profiles.pet) AS pet_roll";
export const PROFILE_COLUMNS = PROFILE_BASE_COLUMNS + petSlotColumns(1) + petSlotColumns(2);

// The look columns a looks push reads: no stats, record, wallet or profile-only columns. The pet catalog columns are
// guarded so a row with no pets runs no subquery; a large flush prefetches custom_pets once and selects the base alone.
export const LOOK_BASE_COLUMNS =
  "user_id, username, display_name, avatar, color, hat, elo, pet, more_pets, pet_spots, recolor, pet_color, accessory, trail, win_effect, taunt, title";
const lookCustomColumn = (id: string, guard: string, alias: string): string =>
  `, (CASE WHEN ${guard} THEN (SELECT tier || ':' || stat || ':' || stat2 FROM custom_pets WHERE custom_pets.id = ${id}) END) AS ${alias}`;
export const LOOK_COLUMNS =
  LOOK_BASE_COLUMNS +
  lookCustomColumn("profiles.pet", "profiles.pet <> ''", "pet_custom") +
  lookCustomColumn(morePetId(1), "profiles.more_pets <> ''", "pet2_custom") +
  lookCustomColumn(morePetId(2), "instr(profiles.more_pets, ',') > 0", "pet3_custom");
/** A row of LOOK_COLUMNS (or LOOK_BASE_COLUMNS when the pet catalog was prefetched into a map). */
export type LookRow = Pick<
  ProfileTable,
  | "user_id"
  | "username"
  | "display_name"
  | "avatar"
  | "color"
  | "hat"
  | "elo"
  | "pet"
  | "more_pets"
  | "pet_spots"
  | "recolor"
  | "pet_color"
  | "accessory"
  | "trail"
  | "win_effect"
  | "taunt"
  | "title"
> & {
  pet_custom?: string | null;
  pet2_custom?: string | null;
  pet3_custom?: string | null;
};

// What was thrown, as text.
export function errorText(error: unknown, max?: number): string {
  return String((error as Thrown)?.message || error).slice(0, max); // as: thrown values may carry a message
}
// A table's own entry for a name a client sent (never an Object.prototype method).
export function own<T>(table: { [name: string]: T }, name: string): T | undefined {
  return Object.hasOwn(table, name) ? table[name] : undefined;
}
export function validUserId(value: unknown): string {
  const id = String(value ?? "").trim();
  return id.length > 0 && id.length <= MAX_PROFILE_ID_LENGTH && /^[a-zA-Z0-9_:-]+$/.test(id) ? id : "";
}

export function normalizeUsername(value: unknown, platform: PlatformId = "twitch"): string {
  return String(value || "")
    .trim()
    .replace(/^@/, "")
    .toLowerCase()
    .slice(0, platformLoginMax(platform));
}
export const MAX_LOOKS = 20; // logins per /looks call
/** The logins a /looks list asks for (?u=a,b,c), as the room reads them; the Worker's cache key uses the same list. */
export const looksLogins = (list: string, platform: PlatformId = "twitch"): string[] => {
  const login = platformLoginPattern(platform);
  return [
    ...new Set(
      list
        .split(",")
        .map((value) => normalizeUsername(value, platform))
        .filter((u) => login.test(u)),
    ),
  ].slice(0, MAX_LOOKS);
};

// Cosmetics: profile field -> profiles column (server/cosmetics.ts).
const COSMETIC_COLUMNS: { [field in keyof Cosmetics]: keyof ProfileTable } = {
  recolor: "recolor",
  petColor: "pet_color",
  accessory: "accessory",
  trail: "trail",
  winEffect: "win_effect",
  taunt: "taunt",
  title: "title",
};

// Leaderboard order, as in the SQL: Elo, then wins, then name.
export function boardOrder(
  a: { username: string; elo: number; wins: number },
  b: { username: string; elo: number; wins: number },
): number {
  const x = a.username.toLowerCase(),
    y = b.username.toLowerCase();
  return b.elo - a.elo || b.wins - a.wins || (x < y ? -1 : x > y ? 1 : 0);
}

// What an overlay draws for a viewer with a saved fighter: /looks and the "looks" push send the same fields.
export function savedLook(p: Player) {
  return {
    avatar: p.avatar,
    color: p.color,
    hat: p.hat || "",
    pet: p.pet || "",
    petTier: p.petTier || "",
    // The followers, lead first, each with the tier this channel's catalog gives it (src/served/pets.ts draws the line).
    morePets: p.morePets || [],
    morePetTiers: p.morePetTiers || [],
    petSpots: p.petSpots || [],
    ...cleanCosmetics(p),
    displayName: p.displayName,
    elo: p.elo,
  };
}

export function normalizeProfileRow(row: ProfileRow, config: Config): Profile;
export function normalizeProfileRow(row: ProfileRow | null | undefined, config: Config): Profile | null;
export function normalizeProfileRow(row: ProfileRow | null | undefined, config: Config): Profile | null {
  if (!row) return null;
  return {
    userId: String(row.user_id),
    username: String(row.username || ""),
    displayName: String(row.display_name || row.username || ""),
    avatar: String(row.avatar || "player"),
    color: String(row.color || "#A78BFA"),
    defaultAbility: String(row.default_ability || "strike"),
    hp: config.maxHp,
    elo: Number.isInteger(row.elo) ? row.elo : config.initialElo,
    wins: Number.isInteger(row.wins) ? row.wins : 0,
    losses: Number.isInteger(row.losses) ? row.losses : 0,
    lossStreak: Number.isInteger(row.loss_streak) ? row.loss_streak : 0, // comeback sync (server/upgrades.ts)
    lastSeen: Number.isInteger(row.last_seen) ? row.last_seen : 0,
    registered: true,
    respawnAt: 0,
    stats: cleanStats(row),
    hat: knownHat(row.hat) ? row.hat : "",
    bonus: Number.isInteger(row.bonus_points) ? row.bonus_points : 0, // check-in points (room-economy.ts checkin)
    checkins: Number.isInteger(row.checkins) ? row.checkins : 0,
    streak: Number.isInteger(row.streak) ? row.streak : 0,
    dollars: Number.isInteger(row.dollars) ? row.dollars : 0, // PixFray dollars (payDuels, give, giftDollars)
    styleDollars: Number.isInteger(row.style_dollars) ? row.style_dollars : 0, // channel point rewards (server/points.ts)
    ...rowPetPack(row),
    ...cleanCosmetics(
      Object.fromEntries(
        // each COSMETIC_COLUMNS column is in PROFILE_COLUMNS
        Object.entries(COSMETIC_COLUMNS).map(([field, column]) => [field, row[column as keyof ProfileRow]]),
      ),
    ),
    build: Number.isInteger(row.build) ? row.build : 0, // the active build slot (builds table)
    ...(row.last_opponent ? { lastOpponentId: String(row.last_opponent) } : {}), // only getProfile reads it
  };
}

/**
 * The pack a profiles row brings (server/pet-pack.ts): the lead and its two followers, each id resolved against this
 * channel's catalog with the roll its owner bought. An id that no longer exists (a deleted upload) drops out and the
 * pack closes its gap, so a follower leads once its lead went. petBoost is the sum of every pet brought.
 */
function rowPetPack(row: ProfileRow): PetPack {
  // PROFILE_COLUMNS resolves each of the three places this row names a pet.
  const specs: unknown[][] = [
    [row.pet_custom, row.pet_roll],
    [row.pet2_custom, row.pet2_roll],
    [row.pet3_custom, row.pet3_roll],
  ];
  const pack = resolvePetPack(row, (id, at) => petOf(id, specs[at]?.[0], specs[at]?.[1]));
  return {
    pet: pack.pet,
    petTier: pack.petTier,
    morePets: pack.morePets,
    morePetTiers: pack.morePetTiers,
    petSpots: pack.petSpots,
    petBoost: cleanBoost(sumBoosts(pack.brought.map((pet) => pet.boost))),
  };
}

// The pets a profiles row brings, resolved place by place with the same raw id and spot rules rowPetPack uses.
function resolvePetPack<P extends { id: string; tier: string }>(
  row: Pick<ProfileRow, "pet" | "more_pets" | "pet_spots">,
  petAt: (id: string, at: number) => P | null,
) {
  const brought: P[] = [];
  const seen = new Set<string>();
  const rawIds = [String(row.pet || ""), ...String(row.more_pets || "").split(",")];
  // The stored spots align to the raw pack places first, so a pet whose upload is gone takes its own spot with it
  // and every survivor keeps the spot it stood on (cleanPetSpots falls back to the defaults for a stored bad list).
  const rawSpots = cleanPetSpots(row.pet_spots, rawIds.filter((raw) => raw.trim()).length);
  const broughtSpots: string[] = [];
  let spotAt = -1;
  for (const [at, raw] of rawIds.entries()) {
    const id = raw.trim().slice(0, PET_ID_MAX);
    if (!id) continue;
    spotAt += 1;
    if (seen.has(id) || seen.size >= MAX_PET_SLOTS) continue;
    const pet = petAt(id, at);
    if (!pet) continue; // a deleted upload boosts nothing
    seen.add(id);
    brought.push(pet);
    const spot = rawSpots[spotAt];
    if (spot) broughtSpots.push(spot);
  }
  const followers = brought.slice(1);
  return {
    pet: brought[0]?.id ?? "",
    petTier: brought[0]?.tier ?? "",
    morePets: followers.map((pet) => pet.id),
    morePetTiers: followers.map((pet) => pet.tier),
    petSpots: brought.length ? cleanPetSpots(broughtSpots, brought.length) : [],
    brought,
  };
}

// The custom_pets specs for a base row, keyed exactly as the SQL subqueries compare ids (no trim).
function prefetchedSpecs(row: LookRow, specs: ReadonlyMap<string, string>): unknown[] {
  const more = String(row.more_pets || "");
  const comma = (more + ",").indexOf(",");
  return [
    specs.get(String(row.pet ?? "")),
    specs.get(more === "" ? "" : more.slice(0, comma)),
    specs.get(more.indexOf(",") > 0 ? more.slice(comma + 1) : ""),
  ];
}

/**
 * A looks-push entry built straight from a look row: the same values savedLook emits, with empty strings and empty
 * lists left out, hidden duel Elo masked, and no stats or pet boosts worked out. `specs` is the prefetched
 * custom_pets map for a large flush (then the row has no pet catalog columns).
 */
export function compactLook(
  row: LookRow,
  config: Config,
  hidden: ReadonlyMap<string, { elo?: number | undefined }>,
  specs?: ReadonlyMap<string, string>,
): { login: string; look: Look } {
  const custom = specs ? prefetchedSpecs(row, specs) : [row.pet_custom, row.pet2_custom, row.pet3_custom];
  const pack = resolvePetPack(row, (id, at) => petLookOf(id, custom[at]));
  const cosmetics = cleanCosmetics({
    recolor: row.recolor,
    petColor: row.pet_color,
    accessory: row.accessory,
    trail: row.trail,
    winEffect: row.win_effect,
    taunt: row.taunt,
    title: row.title,
  });
  const look: Look = { avatar: String(row.avatar || "player"), color: String(row.color || "#A78BFA") };
  const displayName = String(row.display_name || row.username || "");
  if (displayName) look.displayName = displayName;
  const hat = knownHat(row.hat) ? row.hat : "";
  if (hat) look.hat = hat;
  if (pack.pet) look.pet = pack.pet;
  if (pack.petTier) look.petTier = pack.petTier;
  if (pack.morePets.length) look.morePets = pack.morePets;
  if (pack.morePetTiers.length) look.morePetTiers = pack.morePetTiers;
  if (pack.petSpots.length) look.petSpots = pack.petSpots;
  for (const field of Object.keys(cosmetics) as (keyof Cosmetics)[]) {
    // as: cleanCosmetics only sets Cosmetics keys
    const value = cosmetics[field];
    if (value) look[field] = value;
  }
  let elo = Number.isInteger(row.elo) ? row.elo : config.initialElo;
  const h = hidden.get(String(row.user_id));
  if (h && typeof h.elo === "number" && Number.isInteger(h.elo)) elo = h.elo;
  look.elo = elo;
  return { login: String(row.username || "").toLowerCase(), look };
}

/** Whether a fighter brings this pet in any of its three places (the lead or a follower). */
export const petWorn = (p: { pet: string; morePets?: string[] }, id: string): boolean =>
  p.pet === id || Boolean(p.morePets?.includes(id));

/**
 * A fighter's pack after one of its pets was deleted: what their saved row holds now (server/pets.ts takes the id out
 * of the row and the builds in the same transaction). A name with no saved row has the id pulled out of the pack given.
 */
export function packAfterDelete(
  room: ChannelRoom,
  config: Config,
  // A state player carries spots as plain strings; the pack's own spots are the checked ids it settles to.
  p: { userId: string } & Omit<PetPack, "petSpots"> & { petSpots?: readonly string[] | undefined },
  id: string,
): PetPack {
  const saved = getProfile(room, p.userId, config);
  if (saved) return packFieldsFromProfile(saved);
  const fell = stripDeletedPetFromPack(p.pet, p.morePets, id, p.petSpots);
  return { ...p, pet: fell.pet, morePets: fell.morePets, petSpots: fell.petSpots };
}

// T is the object the caller stored; F is what a missing, broken or non-object value reads as.
export function safeJsonParse<T extends object, F = T>(value: string | null | undefined, fallback: F): T | F {
  try {
    const parsed: unknown = JSON.parse(value as string); // null and undefined parse or throw into the fallback
    return parsed && typeof parsed === "object" ? (parsed as T) : fallback; // the caller names what it stored
  } catch {
    return fallback;
  }
}

export const randomHex = (): string => hex(crypto.getRandomValues(new Uint8Array(24)));

export function timingSafeEqual(a: unknown, b: unknown): boolean {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

export function getProfile(room: ChannelRoom, userId: string, config: Config): Profile | null {
  const row = room.ctx.storage.sql
    .exec<ProfileRow>(`SELECT ${PROFILE_COLUMNS}, last_opponent FROM profiles WHERE user_id = ?`, userId)
    .toArray()[0];
  return normalizeProfileRow(row, config);
}

export function getProfileByUsername(
  room: ChannelRoom,
  username: unknown,
  config: Config,
  platform: PlatformId = "twitch",
): Profile | null {
  const name = normalizeUsername(username, platform);
  if (!name) return null;
  const row = room.ctx.storage.sql
    .exec<ProfileRow>(`SELECT ${PROFILE_COLUMNS} FROM profiles WHERE username = ? COLLATE NOCASE`, name)
    .toArray()[0];
  return normalizeProfileRow(row, config);
}

export function upsertProfile(room: ChannelRoom, profile: ProfileWrite): void {
  const stats = cleanStats(profile.stats);
  // null (no follower list on this value) keeps the stored more_pets; a list, even an empty one, replaces it.
  const more = Array.isArray(profile.morePets) ? joinMorePets(profile.morePets) : null;
  // The same for the spots: no list keeps the stored pet_spots, a list (cleaned to the pack) replaces it.
  const spots = Array.isArray(profile.petSpots)
    ? joinPetSpots(
        profile.petSpots,
        (typeof profile.pet === "string" && profile.pet ? 1 : 0) + (profile.morePets?.length || 0) ||
          profile.petSpots.length,
      )
    : null;
  // Twitch logins can be renamed and later reused; free the login if a stale row still holds it.
  room.ctx.storage.sql.exec(
    "UPDATE profiles SET username = '~' || user_id WHERE username = ? COLLATE NOCASE AND user_id <> ?",
    profile.username,
    profile.userId,
  );
  room.ctx.storage.sql.exec(
    "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses, last_seen, power, guard, luck, crit, dodge, counter, vitality, hat, last_opponent, pet, more_pets, pet_spots) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, ''), COALESCE(?, ''), COALESCE(?, '')) " +
      "ON CONFLICT(user_id) DO UPDATE SET username = excluded.username, display_name = excluded.display_name, avatar = excluded.avatar, color = excluded.color, default_ability = excluded.default_ability, elo = excluded.elo, wins = excluded.wins, losses = excluded.losses, last_seen = excluded.last_seen, " +
      "power = excluded.power, guard = excluded.guard, luck = excluded.luck, crit = excluded.crit, dodge = excluded.dodge, counter = excluded.counter, vitality = excluded.vitality, hat = excluded.hat, " +
      // A game state player from before pets has no pet field; keep the stored one then.
      "pet = CASE WHEN ? IS NULL THEN profiles.pet ELSE excluded.pet END, " +
      // A save from before three pets carries no follower list; keep the stored followers then.
      "more_pets = CASE WHEN ? IS NULL THEN profiles.more_pets ELSE excluded.more_pets END, " +
      // A save from before spots carries no spot list; keep the stored spots then.
      "pet_spots = CASE WHEN ? IS NULL THEN profiles.pet_spots ELSE excluded.pet_spots END, " +
      // A website save carries no opponent; keep the stored one.
      "last_opponent = CASE WHEN excluded.last_opponent <> '' THEN excluded.last_opponent ELSE profiles.last_opponent END, " +
      // Only the game knows the losing run; a website save carries none, so keep the stored one.
      "loss_streak = CASE WHEN ? IS NULL THEN profiles.loss_streak ELSE ? END",
    profile.userId,
    profile.username,
    profile.displayName,
    profile.avatar,
    profile.color,
    profile.defaultAbility,
    profile.elo,
    profile.wins,
    profile.losses,
    Number.isInteger(profile.lastSeen) ? profile.lastSeen : 0,
    ...STATS.map((stat) => stats[stat]), // the column order above
    knownHat(profile.hat) ? profile.hat : "",
    String(profile.lastOpponentId || "").slice(0, 32),
    // the VALUES pair, then the two CASE guards in the statement's order
    typeof profile.pet === "string" ? profile.pet : null,
    more,
    spots,
    typeof profile.pet === "string" ? profile.pet : null,
    more,
    spots,
    Number.isInteger(profile.lossStreak) ? profile.lossStreak : null,
    Number.isInteger(profile.lossStreak) ? profile.lossStreak : null,
  );
  // A game state player from before cosmetics has none of the fields; keep the stored ones then.
  if (typeof profile.recolor === "string") {
    const worn = cleanCosmetics(profile);
    room.ctx.storage.sql.exec(
      `UPDATE profiles SET ${Object.values(COSMETIC_COLUMNS)
        .map((c) => c + " = ?")
        .join(", ")} WHERE user_id = ?`,
      ...Object.keys(COSMETIC_COLUMNS).map((f) => worn[f as keyof Cosmetics]), // COSMETIC_COLUMNS's keys
      profile.userId,
    );
  }
  room.lookChanged(profile.userId);
}

// Comeback sync is hidden from players: no route sends a fighter's losing run (server/upgrades.ts syncMargin).
export function unstreaked<P extends { lossStreak?: number | undefined }>(profile: P): Omit<P, "lossStreak"> {
  const copy = { ...profile };
  delete copy.lossStreak;
  return copy;
}

/**
 * For a room with no saved state: the values new channels start with, as config_history got them on the first visit, so a
 * later change of those defaults doesn't move it.
 */
export function seededConfig(sql: SqlStorage) {
  const row = sql
    .exec<{ config: string }>("SELECT config FROM config_history ORDER BY version DESC LIMIT 1")
    .toArray()[0];
  const kept = safeJsonParse<{ lootEveryMin?: unknown; reminderMin?: unknown }, null>(row?.config, null);
  return kept && { config: { lootEveryMin: kept.lootEveryMin, reminderMin: kept.reminderMin } };
}

// Networks with this many ordinary sockets or fewer count alike: two tabs at home never go before a single viewer.
const SMALL_NETWORK = 4;

const networkOf = (ctx: DurableObjectState, ws: WebSocket): string | WebSocket =>
  ctx.getTags(ws).find((tag) => tag.startsWith("ip:")) ?? ws;

const askedOverlay = (ws: WebSocket): boolean => {
  try {
    // upgrade() attaches {kind, channel, overlay}; sockets from before the overlay field have none
    return (ws.deserializeAttachment() as { overlay?: boolean } | null)?.overlay === true;
  } catch {
    return false; // an unreadable attachment must not keep new viewers out
  }
};

function ordinarySizes(ctx: DurableObjectState, ordinary: WebSocket[]): Map<string | WebSocket, number> {
  const sizes = new Map<string | WebSocket, number>();
  for (const ws of ordinary) sizes.set(networkOf(ctx, ws), (sizes.get(networkOf(ctx, ws)) ?? 0) + 1);
  return sizes;
}

/** The socket a full room drops for a new one: the oldest unprotected socket of the network holding the most of them.
 * Among small networks, and on a tie, a socket that did not ask for role=overlay goes first. */
export function spareSocket(
  ctx: DurableObjectState,
  live: WebSocket[],
  overlays: Set<WebSocket>,
): WebSocket | undefined {
  const ordinary = live.filter((ws) => !overlays.has(ws));
  const sizes = ordinarySizes(ctx, ordinary);
  let best: { ws: WebSocket; size: number; asked: boolean } | undefined;
  for (const ws of ordinary) {
    const size = Math.max(SMALL_NETWORK, sizes.get(networkOf(ctx, ws)) ?? 0);
    const asked = askedOverlay(ws);
    // live is oldest first, so a tie keeps the earlier socket
    if (!best || size > best.size || (size === best.size && best.asked && !asked)) best = { ws, size, asked };
  }
  return best?.ws;
}

/** The socket a full room drops for a joiner, or undefined to refuse it. A protected overlay always gets in.
 * It closes the oldest ordinary tab of its own network, then its own network's unprotected overlay sockets, and only
 * when neither exists, the spareSocket pick. Otherwise a joiner with role=overlay first replaces an ordinary sibling in
 * its own network. Then, with N = the joiner's network's unprotected sockets + 1: when N is over SMALL_NETWORK and no
 * other network has more than N, it is refused; anything else falls back to spareSocket. A close in a network of more
 * than SMALL_NETWORK lowers the sum of squared network sizes, so those closes stop; in a full room of only small
 * networks each join still replaces someone. */
export function joinerSpare(
  ctx: DurableObjectState,
  live: WebSocket[],
  overlays: Set<WebSocket>,
  joiner: { tag: string | null; overlay: boolean; protectedSlot: boolean },
): WebSocket | undefined {
  const ordinary = live.filter((ws) => !overlays.has(ws));
  if (joiner.protectedSlot) {
    // live is oldest first; the joiner's own network gives up its oldest tab before any other network is touched
    const own = joiner.tag ? ordinary.filter((ws) => networkOf(ctx, ws) === joiner.tag) : [];
    return (
      own.find((ws) => !askedOverlay(ws)) ?? own.find((ws) => askedOverlay(ws)) ?? spareSocket(ctx, live, overlays)
    );
  }
  if (joiner.overlay && joiner.tag) {
    const sibling = ordinary.find((ws) => networkOf(ctx, ws) === joiner.tag && !askedOverlay(ws));
    if (sibling) return sibling;
  }
  const sizes = ordinarySizes(ctx, ordinary);
  const mine = (joiner.tag ? (sizes.get(joiner.tag) ?? 0) : 0) + 1;
  let otherMax = 0;
  for (const [network, size] of sizes) if (network !== joiner.tag) otherMax = Math.max(otherMax, size);
  if (mine > SMALL_NETWORK && otherMax <= mine) return undefined;
  return spareSocket(ctx, live, overlays);
}
