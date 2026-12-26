import { cleanStats, emptyStats, knownHat, STATS } from "./upgrades.ts";
import { petOf } from "./pets.ts";
import { cleanCosmetics } from "./cosmetics.ts";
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
> & { pet_custom: string | null; pet_roll: string | null; last_opponent?: string };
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
export type Look = ReturnType<typeof savedLook>;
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
  Partial<Cosmetics> & { pet?: string; lastOpponentId?: string | undefined; lossStreak?: number | undefined };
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
// Every query that builds a profile with normalizeProfileRow reads these columns.
export const PROFILE_COLUMNS =
  "user_id, username, display_name, avatar, color, default_ability, elo, wins, losses, last_seen, power, guard, luck, crit, dodge, counter, vitality, hat, bonus_points, checkins, streak, loss_streak, dollars, style_dollars, pet, recolor, pet_color, accessory, trail, win_effect, taunt, title, build, (SELECT tier || ':' || stat || ':' || stat2 FROM custom_pets WHERE custom_pets.id = profiles.pet) AS pet_custom, (SELECT roll FROM owned_items o WHERE o.user_id = profiles.user_id AND o.kind = 'pet' AND o.item_id = profiles.pet) AS pet_roll";

// What was thrown, as text.
export function errorText(error: unknown, max?: number): string {
  return String((error as Thrown)?.message || error).slice(0, max);
}
// A table's own entry for a name a client sent (never an Object.prototype method).
export function own<T>(table: { [name: string]: T }, name: string): T | undefined {
  return Object.hasOwn(table, name) ? table[name] : undefined;
}
export function validUserId(value: unknown): string {
  const id = String(value ?? "").trim();
  return id.length > 0 && id.length <= MAX_PROFILE_ID_LENGTH && /^[a-zA-Z0-9_:-]+$/.test(id) ? id : "";
}

export function normalizeUsername(value: unknown): string {
  return String(value || "")
    .trim()
    .replace(/^@/, "")
    .toLowerCase()
    .slice(0, 25);
}
export const MAX_LOOKS = 20; // logins per /looks call
/** The logins a /looks list asks for (?u=a,b,c), as the room reads them; the Worker's cache key uses the same list. */
export const looksLogins = (list: string): string[] =>
  [
    ...new Set(
      list
        .split(",")
        .map(normalizeUsername)
        .filter((u) => /^[a-z0-9_]+$/.test(u)),
    ),
  ].slice(0, MAX_LOOKS);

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
    ...petFields(petOf(row.pet, row.pet_custom, row.pet_roll)),
    ...cleanCosmetics(
      // each COSMETIC_COLUMNS column is in PROFILE_COLUMNS
      Object.fromEntries(
        Object.entries(COSMETIC_COLUMNS).map(([field, column]) => [field, row[column as keyof ProfileRow]]),
      ),
    ),
    build: Number.isInteger(row.build) ? row.build : 0, // the active build slot (builds table)
    ...(row.last_opponent ? { lastOpponentId: String(row.last_opponent) } : {}), // only getProfile reads it
  };
}

// The active pet (server/pets.ts petOf): id, tier and boost (a legendary's from the owner's roll); none for a deleted upload.
export function petFields(pet: ReturnType<typeof petOf>) {
  return { pet: pet ? pet.id : "", petTier: pet ? pet.tier : "", petBoost: pet ? pet.boost : emptyStats() };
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

export function randomHex(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), (x) => x.toString(16).padStart(2, "0")).join("");
}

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

export function getProfileByUsername(room: ChannelRoom, username: unknown, config: Config): Profile | null {
  const name = normalizeUsername(username);
  if (!name) return null;
  const row = room.ctx.storage.sql
    .exec<ProfileRow>(`SELECT ${PROFILE_COLUMNS} FROM profiles WHERE username = ? COLLATE NOCASE`, name)
    .toArray()[0];
  return normalizeProfileRow(row, config);
}

export function upsertProfile(room: ChannelRoom, profile: ProfileWrite): void {
  const stats = cleanStats(profile.stats);
  // Twitch logins can be renamed and later reused; free the login if a stale row still holds it.
  room.ctx.storage.sql.exec(
    "UPDATE profiles SET username = '~' || user_id WHERE username = ? COLLATE NOCASE AND user_id <> ?",
    profile.username,
    profile.userId,
  );
  room.ctx.storage.sql.exec(
    "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses, last_seen, power, guard, luck, crit, dodge, counter, vitality, hat, last_opponent, pet) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, '')) " +
      "ON CONFLICT(user_id) DO UPDATE SET username = excluded.username, display_name = excluded.display_name, avatar = excluded.avatar, color = excluded.color, default_ability = excluded.default_ability, elo = excluded.elo, wins = excluded.wins, losses = excluded.losses, last_seen = excluded.last_seen, " +
      "power = excluded.power, guard = excluded.guard, luck = excluded.luck, crit = excluded.crit, dodge = excluded.dodge, counter = excluded.counter, vitality = excluded.vitality, hat = excluded.hat, " +
      // A game state player from before pets has no pet field; keep the stored one then.
      "pet = CASE WHEN ? IS NULL THEN profiles.pet ELSE excluded.pet END, " +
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
    typeof profile.pet === "string" ? profile.pet : null,
    typeof profile.pet === "string" ? profile.pet : null,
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
 * other network has more than N, it is refused; anything else falls back to spareSocket. Each close then lowers the sum
 * of squared network sizes, so the closes stop. Rejoining settles while some network has more than 4 sockets; in a full
 * room of only small networks (4 or fewer) each join still replaces someone. */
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
