// What the browser receives, checked once where it arrives (the /api/live socket, /api/state, /api/looks, the
// overlay's saved chat looks and the demo's postMessage); pages import these too. Each parser answers
// { ok: true, value } or { ok: false, error }, checks only the fields the browser reads, and passes the input itself
// through, narrowed. One bad entry in a list drops only that entry, so an odd old event can't freeze the overlay;
// warnOnce logs each kind of drop once per page load. Served as /parse.js, so no runtime imports from outside src/served/.
import { OVERLAY_SWITCHES } from "./switches.ts";
import type { SwitchFlags } from "./switches.ts";

/** A JSON object, as JSON.parse returns it. */
export type JsonObject = { [field: string]: unknown };
/** A parser's answer. Each side names the other's field as optional, so either one narrows it. */
export type Parsed<T> = { ok: true; value: T; error?: undefined } | { ok: false; error: string; value?: undefined };

export const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
export const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });
export const bad = (error: string): { ok: false; error: string; value?: undefined } => ({ ok: false, error });
export const optString = (v: unknown): v is string | undefined => v === undefined || typeof v === "string";
export const optNumber = (v: unknown): v is number | undefined =>
  v === undefined || (typeof v === "number" && Number.isFinite(v));
export const optBoolean = (v: unknown): v is boolean | undefined => v === undefined || typeof v === "boolean";
/** A list of strings, as the pets behind the lead arrive. */
export const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string");
const optStringList = (v: unknown): v is string[] | undefined => v === undefined || isStringList(v);
const isNumberMap = (v: unknown): v is Record<string, number> =>
  isObject(v) && Object.values(v).every((n) => typeof n === "number" && Number.isFinite(n));

/**
 * The error body for a 403 or 429 that Cloudflare's edge rate limit (20 requests per 10 s per IP, docs/CONTRACTS.md §2)
 * sent before the Worker ran: an HTML or text page, or, when the request asks for JSON, a JSON `body` marked
 * `cloudflare_error`. The Worker's own 403 and 429 are JSON without that mark, so this is null for those. The fetch
 * helpers report it as a 429 with this body, so a page never reads an edge 403 as lost access or shows a bare HTTP code.
 */
export function edgeLimited(status: number, contentType: string | null, retryAfter: string | null, body?: unknown) {
  if (status !== 403 && status !== 429) return null;
  if (/json/i.test(contentType || "") && !(isObject(body) && body.cloudflare_error === true)) return null;
  const wait = Number(retryAfter);
  const seconds = Number.isInteger(wait) && wait > 0 && wait <= 60 ? wait : 10;
  return {
    error: `Too many requests in a few seconds. Wait ${seconds} seconds and try again`,
    reason: "edge_rate_limited",
    retryAfter: seconds,
  };
}

const warned = new Set<string>();
/** Logs a dropped input once per kind per page load: a broken stream would otherwise log on every frame. */
export function warnOnce(kind: string, error: string) {
  if (warned.has(kind)) return;
  warned.add(kind);
  console.warn("PixFray dropped " + kind + ": " + error);
}
/** Tests only: forget which kinds have warned. */
export function resetWarnings() {
  warned.clear();
}

/** The fields of `value` named in `fields` that fail `check`: the first one, or "" when all pass. */
function badField(value: JsonObject, fields: readonly string[], check: (v: unknown) => boolean) {
  return fields.find((field) => !check(value[field])) ?? "";
}
/**
 * Keeps the entries of a list that pass `parse`, warning once for `kind` when one fails. The list itself is returned
 * when every entry passes.
 */
export function keepGood<T>(list: unknown[], kind: string, parse: (item: unknown) => Parsed<T>): T[] {
  const out: T[] = [];
  let dropped = "";
  for (const item of list) {
    const parsed = parse(item);
    if (parsed.ok) out.push(parsed.value);
    else dropped ||= parsed.error;
  }
  if (dropped) warnOnce(kind, dropped);
  return out;
}

// ---------- the arena (the /api/live socket and /api/state; server/model.ts Snapshot) ----------
// These mirror server/model.ts (Snapshot, Player, Duel, GameLogEvent) with only the fields the overlay reads, plus
// the few its demo writes.

export type Rating = { before?: number; after?: number; delta?: number };
const RATING_FIELDS = ["before", "after", "delta"] as const;
const isRating = (v: unknown): v is Rating => isObject(v) && !badField(v, RATING_FIELDS, optNumber);
const isRatings = (v: unknown): v is Record<string, Rating> | null | undefined =>
  v == null || (isObject(v) && Object.values(v).every(isRating));

/** The cosmetic ids a profile wears (cosmetics.ts draws them; an unknown id draws nothing). */
export const COSMETIC_FIELDS = ["recolor", "petColor", "accessory", "trail", "winEffect", "taunt", "title"] as const;
export type CosmeticField = (typeof COSMETIC_FIELDS)[number];
/** The string fields of a saved look. */
export const LOOK_STRINGS = ["avatar", "color", "hat", "pet", "petTier", "defaultAbility", ...COSMETIC_FIELDS] as const;
/** The list fields of a saved look: the pets behind the lead, in slot order, with their tiers in the same order, and each pet's chosen spot in the same order. */
export const LOOK_LISTS = ["morePets", "morePetTiers", "petSpots"] as const;
const PROFILE_STRINGS = ["userId", "username", "displayName", ...LOOK_STRINGS] as const;
const PROFILE_NUMBERS = ["elo", "lastSeen", "respawnAt"] as const;
/** A fighter in the snapshot, or a saved look from /api/looks or a looks push. */
export type ArenaProfile = { [K in (typeof PROFILE_STRINGS)[number]]?: string | undefined } & {
  [K in (typeof PROFILE_NUMBERS)[number]]?: number | undefined;
} & { [K in (typeof LOOK_LISTS)[number]]?: string[] | undefined } & {
  registered?: boolean | undefined;
  [field: string]: unknown;
};

const isLook = (v: unknown): v is ArenaProfile =>
  isObject(v) &&
  !badField(v, PROFILE_STRINGS, optString) &&
  !badField(v, PROFILE_NUMBERS, optNumber) &&
  !badField(v, LOOK_LISTS, optStringList) &&
  optBoolean(v.registered);
/** A saved look (/api/looks, a looks push): the look fields typed as the overlay reads them, when present. */
export function parseLook(value: unknown): Parsed<ArenaProfile> {
  return isLook(value) ? ok(value) : bad(isObject(value) ? "a look field has the wrong type" : "look is not an object");
}
const isPlayer = (v: unknown): v is ArenaProfile & { userId: string } =>
  isLook(v) && typeof v.userId === "string" && v.userId !== "";
/** A snapshot player: a look with a userId. */
export function parseArenaPlayer(value: unknown): Parsed<ArenaProfile & { userId: string }> {
  if (isPlayer(value)) return ok(value);
  if (!isObject(value)) return bad("player is not an object");
  return bad(isLook(value) ? "player.userId is missing" : "a player field has the wrong type");
}

export type ArenaDuel = {
  id: string;
  a: string;
  b: string;
  status: string;
  hp: Record<string, number>;
  /** userId -> full health with vitality; older duels have none and use rules.maxHp. */
  maxHp?: Record<string, number> | undefined;
  rules?: { maxHp?: number | undefined; [field: string]: unknown } | undefined;
  ratings?: Record<string, Rating> | null | undefined;
  /** Rolls replayed so far (replays only). */
  rolls?: number;
  round?: number | undefined;
  winnerId?: string | null | undefined;
};
const isDuel = (v: unknown): v is ArenaDuel =>
  isObject(v) &&
  typeof v.id === "string" &&
  typeof v.a === "string" &&
  typeof v.b === "string" &&
  typeof v.status === "string" &&
  isNumberMap(v.hp) &&
  (v.maxHp === undefined || isNumberMap(v.maxHp)) &&
  (v.rules === undefined || (isObject(v.rules) && optNumber(v.rules.maxHp))) &&
  isRatings(v.ratings) &&
  optNumber(v.round) &&
  (v.winnerId === null || optString(v.winnerId));
export function parseArenaDuel(value: unknown): Parsed<ArenaDuel> {
  return isDuel(value) ? ok(value) : bad(isObject(value) ? "a duel field has the wrong type" : "duel is not an object");
}

const EVENT_IDS = ["id", "duelId", "a", "b", "declinedBy", "userId", "targetId", "winnerId", "loserId"] as const;
const EVENT_WORDS = ["ability", "unrated", "decision", "reason"] as const;
const EVENT_NUMBERS = ["at", "round", "die", "amount", "respawnAt"] as const;
const EVENT_BOOLEANS = ["counter", "miss", "crit", "luckyCrit", "dodged", "finisher", "flawless"] as const;
/** A game log event (server/model.ts GameLogEvent) with the fields the overlay reads. */
export type ArenaEvent = { [K in (typeof EVENT_IDS | typeof EVENT_WORDS)[number]]?: string | undefined } & {
  [K in (typeof EVENT_NUMBERS)[number]]?: number | undefined;
} & { [K in (typeof EVENT_BOOLEANS)[number]]?: boolean | undefined } & {
  type: string;
  hp?: Record<string, number> | undefined;
  maxHp?: Record<string, number> | undefined;
  ratings?: Record<string, Rating> | null | undefined;
  /** How often a player_respawned event has waited for a replay (set by the overlay). */
  tries?: number;
};
const isEvent = (v: unknown): v is ArenaEvent =>
  isObject(v) &&
  typeof v.type === "string" &&
  v.type !== "" &&
  !badField(v, [...EVENT_IDS, ...EVENT_WORDS], optString) &&
  !badField(v, EVENT_NUMBERS, optNumber) &&
  !badField(v, EVENT_BOOLEANS, optBoolean) &&
  (v.hp === undefined || isNumberMap(v.hp)) &&
  (v.maxHp === undefined || isNumberMap(v.maxHp)) &&
  isRatings(v.ratings);
export function parseArenaEvent(value: unknown): Parsed<ArenaEvent> {
  if (isEvent(value)) return ok(value);
  if (!isObject(value)) return bad("event is not an object");
  return bad(
    typeof value.type === "string" && value.type
      ? "event " + value.type + " has a field of the wrong type"
      : "event.type is missing",
  );
}

export type ArenaChat = { connected?: boolean | undefined; lastSeen?: number | undefined; status?: string | undefined };
/** The channel config as the overlay reads it, plus one boolean per overlay switch (switches.ts): it settles
 * against the link's value, and an absent key is that switch's own default (on for the overlay, win
 * taunts and hit effects, off for chat messages and duel sounds). */
export type ArenaConfig = {
  enabled?: boolean | undefined;
  maxHp?: number | undefined;
  announce?: string | undefined;
  maxOnStream?: number | undefined;
  overlaySize?: number | undefined;
  bossSounds?: string | undefined;
} & SwitchFlags;
export type ArenaSnapshot = {
  chat?: ArenaChat | null | undefined;
  config?: ArenaConfig | undefined;
  build?: string | undefined;
  paused?: boolean | undefined;
  revision?: number | undefined;
  serverNow?: number | undefined;
  players?: ArenaProfile[] | undefined;
  duels?: ArenaDuel[] | undefined;
  events?: ArenaEvent[] | undefined;
  /** Delta live frame: players are changed/new entries to merge, removed lists dropped user ids, events are new only. */
  delta?: boolean | undefined;
  removed?: string[] | undefined;
  /** Read with parseLootShow where it arrives (arena-client.ts). */
  loot?: unknown;
  /** The open chat boss, or a closed one with openedAt/closesAt 0 (server/model.ts BossShow); read with parseBossShow. */
  boss?: BossShow;
  // The demo writes this like the server; not read here.
  channel?: string;
  /** The weekly crown: read by parseCrown, never fails the frame. */
  crown?: CrownField | undefined;
};

/** The snapshot's crown field: the champion's user id, or "" for no champion. */
export type CrownField = { championId: string };

/** A bad crown field reads as no champion, with one warning; it never fails the frame. */
export function parseCrown(value: unknown): CrownField {
  if (value === undefined) return { championId: "" };
  if (isObject(value) && typeof value.championId === "string") return { championId: value.championId };
  warnOnce("the crown field", "crown is not { championId: string }");
  return { championId: "" };
}
/** chat as the overlay and the mod page read it; null (or absent) means no chat state yet. */
export const isArenaChat = (v: unknown): v is ArenaChat | null | undefined =>
  v == null || (isObject(v) && optBoolean(v.connected) && optNumber(v.lastSeen) && optString(v.status));
const isConfig = (v: unknown): v is ArenaConfig | undefined =>
  v === undefined ||
  (isObject(v) &&
    optBoolean(v.enabled) &&
    optNumber(v.maxHp) &&
    optString(v.announce) &&
    optNumber(v.maxOnStream) &&
    optNumber(v.overlaySize) &&
    optString(v.bossSounds) &&
    // every switch key of the one list (switches.ts), boolean or absent
    OVERLAY_SWITCHES.every((s) => optBoolean(v[s.key])));
const isSnapshotTop = (
  v: JsonObject,
): v is Omit<ArenaSnapshot, "players" | "duels" | "events"> & {
  players?: unknown[];
  duels?: unknown[];
  events?: unknown[];
} =>
  optNumber(v.revision) &&
  optNumber(v.serverNow) &&
  optBoolean(v.paused) &&
  optString(v.build) &&
  isArenaChat(v.chat) &&
  isConfig(v.config) &&
  (v.players === undefined || Array.isArray(v.players)) &&
  (v.duels === undefined || Array.isArray(v.duels)) &&
  (v.events === undefined || Array.isArray(v.events)) &&
  optBoolean(v.delta) &&
  (v.removed === undefined || (Array.isArray(v.removed) && v.removed.every((id) => typeof id === "string")));
/**
 * A snapshot frame or /api/state answer, already unwrapped from { snapshot } or { state }. The frame fails on a
 * wrong top-level field; a bad player, duel or event is dropped from its list with one warning per kind.
 */
export function parseArenaSnapshot(value: unknown): Parsed<ArenaSnapshot> {
  if (!isObject(value)) return bad("snapshot is not an object");
  if (!isSnapshotTop(value)) return bad("a snapshot field has the wrong type");
  const { players, duels, events, crown, boss, ...top } = value;
  // a snapshot without a crown field stays without one; the overlay reads an absent field as no champion
  const crownPart = crown === undefined ? {} : { crown: parseCrown(crown) };
  // A bad boss field is dropped with one warning; it never fails the snapshot or its frame.
  let bossPart: { boss?: BossShow } = {};
  if (boss !== undefined) {
    const parsedBoss = parseBossShow(boss);
    if (parsedBoss) bossPart = { boss: parsedBoss };
    else warnOnce("the boss field", "boss has a field of the wrong type");
  }
  if ((!players || players.every(isPlayer)) && (!duels || duels.every(isDuel)) && (!events || events.every(isEvent))) {
    // Drop a bad boss field from the pass-through object before applying the parsed parts.
    const withoutBoss = boss === undefined ? value : (({ boss: _boss, ...rest }) => rest)(value);
    const parsed = crown === undefined && boss === undefined ? value : { ...withoutBoss, ...crownPart, ...bossPart };
    // as: every list entry passed the checks just above, and crownPart/bossPart are the parsed fields
    return ok(parsed as ArenaSnapshot);
  }
  return ok({
    ...top,
    ...crownPart,
    ...bossPart,
    ...(players && { players: keepGood(players, "an arena player", parseArenaPlayer) }),
    ...(duels && { duels: keepGood(duels, "an arena duel", parseArenaDuel) }),
    ...(events && { events: keepGood(events, "an arena event", parseArenaEvent) }),
  });
}

/** A {type:"looks"} push: login -> the saved look, or null when the fighter was deleted. */
export type LooksMessage = { type?: unknown; reset?: boolean | undefined; looks: Record<string, ArenaProfile | null> };
export function parseLooksMessage(value: unknown): Parsed<LooksMessage> {
  if (!isObject(value)) return bad("looks push is not an object");
  const { looks, reset } = value;
  if (!isObject(looks)) return bad("looks push has no looks");
  if (!optBoolean(reset)) return bad("looks push reset is not a boolean");
  const entries = Object.entries(looks);
  const good = entries.filter(([, look]) => look === null || isLook(look));
  // every entry passed the filter, or the filtered map replaces looks: either way each one is null or a look
  if (good.length === entries.length) return ok(value as LooksMessage);
  warnOnce("a pushed look", "a look field has the wrong type");
  // the filter above kept only null or looks that pass isLook
  return ok({ ...value, looks: Object.fromEntries(good) as Record<string, ArenaProfile | null> });
}

/** A loot drop as the overlay shows it (the live { type: "loot" } message and the snapshot's loot; server/model.ts LootShow). */
export type LootShow = {
  openedAt: number;
  closesAt: number;
  grabs: { userId: string; login: string; prize: string }[];
};
const isGrab = (v: unknown): v is LootShow["grabs"][number] =>
  isObject(v) && typeof v.userId === "string" && typeof v.login === "string" && typeof v.prize === "string";
export function parseLootShow(value: unknown): Parsed<LootShow> {
  if (!isObject(value)) return bad("loot is not an object");
  const { openedAt, closesAt, grabs } = value;
  if (typeof openedAt !== "number" || typeof closesAt !== "number" || !Array.isArray(grabs))
    return bad("a loot field has the wrong type");
  return ok({ openedAt, closesAt, grabs: grabs.filter(isGrab) });
}

/** One combat round (server/model.ts BossRound): the attacks, then who was knocked out and for how long. */
export type BossRound = { n: number; hits: BossHit[]; struck: string[]; downMs: number };
/** One counted hit in a { type: "boss" } push (server/model.ts BossHit). */
export type BossHit = { n: number; userId: string; name: string; damage: number };
/** The top hitter of a finished boss fight (server/model.ts BossTop). */
export type BossTop = { userId: string; name: string; damage: number };
/** How a boss fight ended and who was paid (server/model.ts BossResult). */
export type BossResult = {
  won: boolean;
  hitters: number;
  top: BossTop | null;
  pay: number;
  paid: string[];
};
/** A chat boss as the overlay shows it: the snapshot's boss field and each { type: "boss" } push share this shape. */
export type BossShow = {
  openedAt: number;
  closesAt: number;
  bossId: string;
  name: string;
  hp: number;
  maxHp: number;
  hit?: BossHit | undefined;
  round?: BossRound | undefined;
  result?: BossResult | undefined;
};
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isBossHit = (v: unknown): v is BossHit =>
  isObject(v) &&
  isFiniteNumber(v.n) &&
  typeof v.userId === "string" &&
  typeof v.name === "string" &&
  isFiniteNumber(v.damage);
const isBossRound = (v: unknown): v is BossRound =>
  isObject(v) &&
  isFiniteNumber(v.n) &&
  Array.isArray(v.hits) &&
  v.hits.every(isBossHit) &&
  isStringList(v.struck) &&
  isFiniteNumber(v.downMs);
const isBossTop = (v: unknown): v is BossTop =>
  isObject(v) && typeof v.userId === "string" && typeof v.name === "string" && isFiniteNumber(v.damage);
const isBossResult = (v: unknown): v is BossResult =>
  isObject(v) &&
  typeof v.won === "boolean" &&
  isFiniteNumber(v.hitters) &&
  (v.top === null || isBossTop(v.top)) &&
  isFiniteNumber(v.pay) &&
  isStringList(v.paid);
/**
 * The chat boss from the snapshot or a live boss push; null when it has a wrong field. A push carries an optional
 * hit, round and/or result; a snapshot carries neither.
 */
export function parseBossShow(value: unknown): BossShow | null {
  if (!isObject(value)) return null;
  const { openedAt, closesAt, bossId, name, hp, maxHp, hit, round, result } = value;
  if (
    !isFiniteNumber(openedAt) ||
    !isFiniteNumber(closesAt) ||
    typeof bossId !== "string" ||
    typeof name !== "string" ||
    !isFiniteNumber(hp) ||
    !isFiniteNumber(maxHp)
  )
    return null;
  if (hit !== undefined && !isBossHit(hit)) return null;
  if (round !== undefined && !isBossRound(round)) return null;
  if (result !== undefined && !isBossResult(result)) return null;
  return {
    openedAt,
    closesAt,
    bossId,
    name,
    hp,
    maxHp,
    ...(hit === undefined ? {} : { hit }),
    ...(round === undefined ? {} : { round }),
    ...(result === undefined ? {} : { result }),
  };
}

// ---------- the overlay's own inputs ----------

/** The chat looks the overlay remembers per channel in localStorage: login -> { avatar, color }. */
export type CosmeticSettings = Record<string, { avatar?: string | undefined; color?: string | undefined }>;
/** The stored JSON text (or null when there is none); entries that aren't { avatar?, color? } strings are dropped. */
export function parseCosmeticSettings(text: string | null): Parsed<CosmeticSettings> {
  let value: unknown;
  try {
    value = JSON.parse(text || "{}");
  } catch {
    return bad("saved chat looks are not JSON");
  }
  if (!isObject(value)) return bad("saved chat looks are not an object");
  // as: Object.create(null) has no prototype, so a login like "__proto__" or "constructor" is a plain key
  const out = Object.create(null) as CosmeticSettings;
  for (const [login, entry] of Object.entries(value))
    if (isObject(entry) && optString(entry.avatar) && optString(entry.color))
      out[login] = { avatar: entry.avatar, color: entry.color };
  return ok(out);
}
export type DemoMessage = { demoPaused: boolean } | { demoDuel: true };
/**
 * The site page that embeds the demo overlay posts { demoPaused } while it scrolls the demo out of view, and
 * { demoDuel: true } when a viewer types a duel command in its test chat. Answers null for a message with neither
 * field: browser extensions post their own messages to the page.
 */
export function parseDemoMessage(value: unknown): Parsed<DemoMessage> | null {
  if (!isObject(value)) return null;
  if ("demoDuel" in value)
    return value.demoDuel === true ? ok({ demoDuel: true }) : bad("demo message has no demoDuel switch");
  if (!("demoPaused" in value)) return null;
  if (typeof value.demoPaused !== "boolean") return bad("demo message has no demoPaused switch");
  return ok({ demoPaused: value.demoPaused });
}
