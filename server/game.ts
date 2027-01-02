import site from "../site.config.js";
import {
  bonusHp,
  cleanStats,
  counterChance,
  effectiveStats,
  emptyStats,
  knownHat,
  scaledDamage,
  statValue,
  syncPair,
  HP_CRIT_BONUS,
} from "./upgrades.ts";
import { cleanBoost } from "./pets.ts";
import { packFieldsFromProfile } from "./pet-pack.ts";
import { cleanCosmetics } from "./cosmetics.ts";
import { isAbility, isObject } from "./parse.ts";
import { dropDead, QUEUE_MAX, QUEUE_PER_FIGHTER, QUEUE_TTL_MS, QUEUEABLE, queueDead } from "./fight-queue.ts";
import type { Stats } from "./upgrades.ts";
import type {
  AbilityName,
  AdminEvent,
  AdminPayload,
  CommandEvent,
  Config,
  Cooldowns,
  Duel,
  GameEvent,
  GameResult,
  GameState,
  Player,
  ProfileInput,
  RankSet,
  ReduceOutput,
  Swing,
  Untrusted,
} from "./model.ts";
import { DEFAULT_CONFIG, duelInactivityMs } from "./model.ts";
import { BOSS_CONFIG_CHECKS, cleanBossSounds } from "./boss.ts";
import { LOOT_CONFIG_CHECKS } from "./loot.ts";
import { countDuel, duelDayFull, normalizeDuelDay } from "./duel-day.ts";
import { duelHasUser, hasOpenDuel, isOpen, openDuels, pairKey, setDuel } from "./duel-day.ts";
import { asPlatformId, channelKeyOf, channelPlatform, platformLoginMax, platformLoginSource } from "./platforms.ts";
import type { PlatformId } from "./platforms.ts";

// Shop prices before the 2026-10-06 cut. A stored config still at one of these moves to the new default once
// (priceSchema 2); a price a mod changed is kept.
const OLD_PRICES = {
  petPriceCommon: 30,
  petPriceUncommon: 75,
  petPriceRare: 180,
  petPriceEpic: 420,
  petPriceLegendary: 900,
  hatPricePerWin: 10,
  recolorPrice: 60,
  petColorPrice: 40,
  accessoryPrice: 80,
  trailPrice: 120,
  effectPrice: 150,
  tauntPrice: 25,
  titlePrice: 50,
  buildSlotPrice: 200,
  buildSlotPriceMore: 400,
};
// The first preset (10/25 damage) made duels drag on for 10+ hits. Channels that never edited it move to the current one.
const LEGACY_CONFIG = {
  ...DEFAULT_CONFIG,
  inactivityMs: 60_000,
  abilities: {
    strike: { damage: 10, cooldownMs: 3_000 },
    heavy: { damage: 25, cooldownMs: 8_000 },
    heal: { amount: 15, cooldownMs: 10_000 },
  },
};

// unknown[] so includes() can test values nobody has checked yet.
const ANNOUNCE: readonly unknown[] = ["off", "top", "bottom"];
const ON_STREAM: [number, number] = [15, 100];
const MAX_ACTIVE_PLAYERS = 100;
const MAX_RECENT_EVENTS = 100;
const MAX_APPLIED_MESSAGE_IDS = 1_000;
const MAX_DUEL_HISTORY = 25;
const ACTIVE_TTL_MS = 10 * 60_000;
// Anti-farming: mods may cap the ranked duels between two fighters per live stream (config.pairRankedPerStream), and a Twitch
// account younger than NEW_ACCOUNT_MS (the room looks it up) can duel but doesn't move Elo, wins or dollars.
export const NEW_ACCOUNT_MS = 7 * 86_400_000;
// A viewer waits this long between fights with the PixFray bot. Bot fights settle at once, so this is their only spacing.
export const BOT_FIGHT_COOLDOWN_MS = 30_000;
const BOT_COLOR = "#4FA3FF";
const MAX_PAIR_PLAYS = 2_000;
const RANK_KEYS = ["elo", "wins", "losses"] as const; // const: each key a Player number field

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const safeString = (value: unknown, maxLength = 64): string =>
  typeof value === "string" ? value.trim().slice(0, maxLength) : "";
// "@" comes off before the cut, so "@" plus a longest login keeps its last letter.
const normalizeUsername = (value: unknown, platform: PlatformId = "twitch"): string =>
  safeString(value).replace(/^@/, "").toLowerCase().slice(0, platformLoginMax(platform));
const normalizeUserId = (value: unknown): string => safeString(String(value ?? ""), 64);

function defaultProfile(userId: string, config: Config, now: number): Player {
  return {
    userId,
    username: "",
    displayName: "",
    avatar: "player",
    color: "#A78BFA",
    defaultAbility: "strike",
    hp: config.maxHp,
    elo: config.initialElo,
    wins: 0,
    losses: 0,
    lastSeen: now,
    registered: false,
    respawnAt: 0,
    stats: emptyStats(),
    hat: "",
    bonus: 0,
    pet: "",
    petTier: "",
    morePets: [],
    petSpots: [],
    morePetTiers: [],
    petBoost: emptyStats(),
    ...cleanCosmetics(null),
  };
}

const boundedInt = (value: unknown, min: number, max: number): number | null =>
  Number.isInteger(value) && value >= min && value <= max ? value : null;

function normalizeConfig(config: { [key: string]: unknown } | null | undefined): Config {
  const merged: { [key: string]: unknown; abilities: { [name: string]: { [key: string]: unknown } } } = {
    ...clone(DEFAULT_CONFIG),
    ...(config && typeof config === "object" ? config : {}),
    abilities: {
      ...clone(DEFAULT_CONFIG.abilities),
      ...(config?.abilities && typeof config.abilities === "object" ? config.abilities : {}),
    },
  };
  for (const [key, value] of Object.entries(DEFAULT_CONFIG)) {
    if (key === "abilities") continue;
    if (typeof value === "boolean") merged[key] = Boolean(merged[key]);
    else if (key === "announce") merged[key] = ANNOUNCE.includes(merged[key]) ? merged[key] : value;
    else if (key === "maxOnStream")
      merged[key] = Number.isInteger(merged[key]) ? Math.max(ON_STREAM[0], Math.min(ON_STREAM[1], merged[key])) : value;
    else if (key === "overlaySize")
      merged[key] = Number.isInteger(merged[key]) ? Math.max(24, Math.min(96, merged[key])) : value;
    else if (!Number.isInteger(merged[key])) merged[key] = key === "bossSounds" ? cleanBossSounds(merged[key]) : value;
  }
  for (const [name, defaults] of Object.entries(DEFAULT_CONFIG.abilities)) {
    const candidate = merged.abilities[name] ?? {};
    merged.abilities[name] = {};
    for (const [key, value] of Object.entries(defaults)) {
      // set to {} just above
      merged.abilities[name]![key] = Number.isInteger(candidate[key]) ? candidate[key] : value;
    }
  }
  delete merged.relayLeaseMs;
  delete merged.lootDropWaitMin; // !drop waited this long after the last drop until 0.41
  delete merged.giveMaxPerStream; // !give's per-stream limit, removed 2026-12-05
  // every field was checked above, or reset to its default
  return merged as Config;
}

// New channels start Lively: a loot drop every 15 min and a !fray reminder every 30 min. Stored channels keep DEFAULT_CONFIG (30 and 0).
const NEW_CHANNEL_CONFIG: Config = { ...DEFAULT_CONFIG, lootEveryMin: 15, reminderMin: 30 };

export function createInitialState(channel: unknown = site.defaultChannel): GameState {
  return {
    channel: channelKeyOf(channel, site.defaultChannel),
    revision: 0,
    chat: {
      connected: false,
      lastSeen: 0,
      subscriptionId: "",
      status: "disconnected",
      createdAt: 0,
      revokedReason: "",
      checkedAt: 0,
      verifiedId: "",
    },
    config: clone(NEW_CHANNEL_CONFIG),
    configVersion: 1,
    round: 0,
    players: [],
    duels: [],
    rematchLocks: [],
    queue: [],
    pairPlays: [],
    events: [],
    appliedMessageIds: [],
    nextDuelId: 1,
  };
}

function addEvent(state: GameState, type: string, now: number, details: { [field: string]: unknown } = {}): void {
  state.revision += 1;
  state.events.push({ id: String(state.revision), type, at: now, ...details });
  if (state.events.length > MAX_RECENT_EVENTS) state.events.splice(0, state.events.length - MAX_RECENT_EVENTS);
}

const player = (state: GameState, userId: unknown): Player | undefined =>
  state.players.find((item) => item.userId === userId);

function recentProfile(
  state: GameState,
  profile: ProfileInput | null | undefined,
  now: number,
): Player | null | undefined {
  if (!profile || !profile.userId) return null;
  const userId = normalizeUserId(profile.userId);
  if (!userId) return null;
  const existing = player(state, userId);
  const base = existing ? { ...existing } : defaultProfile(userId, state.config, now);
  const username = normalizeUsername(profile.username, channelPlatform(state.channel) ?? "twitch");
  const displayName = safeString(profile.displayName || username || base.displayName, 48);
  const merged: Player = {
    ...base,
    username: username || base.username,
    displayName: displayName || username || base.displayName || userId,
    avatar: safeString(profile.avatar || base.avatar || "player", 64),
    color: cleanColor(profile.color, base.color || "#A78BFA"),
    defaultAbility: cleanAbility(profile.defaultAbility, base.defaultAbility || "strike"),
    registered: Boolean(base.registered || profile.registered),
    lastSeen: now,
  };
  // Rank, upgrades, hat, pet and cosmetics come from the saved profile only (the dashboard sets them; chat can't).
  if (profile.registered) {
    for (const key of RANK_KEYS) if (Number.isInteger(profile[key])) merged[key] = profile[key];
    if (Number.isInteger(profile.lossStreak)) merged.lossStreak = Math.max(0, profile.lossStreak as number);
    if (profile.stats) merged.stats = cleanStats(profile.stats);
    if (typeof profile.hat === "string") merged.hat = knownHat(profile.hat) ? profile.hat : "";
    if (Number.isInteger(profile.bonus)) merged.bonus = Math.max(0, profile.bonus);
    if (typeof profile.pet === "string") Object.assign(merged, packFieldsFromProfile(profile));
    if (typeof profile.recolor === "string") Object.assign(merged, cleanCosmetics(profile));
    // !rematch: the last finished duel's opponent. The game's own value is newer than a saved one.
    if (!merged.lastOpponentId && normalizeUserId(profile.lastOpponentId))
      merged.lastOpponentId = normalizeUserId(profile.lastOpponentId);
  }
  // hp/respawnAt only seed a new player, so a later chat message can never undo a KO.
  if (!existing && Number.isInteger(profile.hp) && profile.registered)
    merged.hp = Math.min(state.config.maxHp, Math.max(0, profile.hp));
  if (!existing && Number.isInteger(profile.respawnAt)) merged.respawnAt = profile.respawnAt;
  if (existing) Object.assign(existing, merged);
  else if (!addPlayer(state, merged)) return null;
  return player(state, userId);
}

const cleanColor = (value: unknown, fallback: string): string =>
  typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : fallback;
const cleanAbility = (value: unknown, fallback: string): string => (isAbility(value) ? value : fallback);

// Adds a fighter, dropping the longest-quiet one not in a duel when the stage is full; false when all of them are.
function addPlayer(state: GameState, p: Player): boolean {
  if (state.players.length >= MAX_ACTIVE_PLAYERS) {
    const idle = state.players
      .filter((item) => !hasOpenDuel(state, item.userId))
      .sort((a, b) => a.lastSeen - b.lastSeen)[0];
    if (!idle) return false;
    state.players.splice(state.players.indexOf(idle), 1);
  }
  state.players.push(p);
  return true;
}

// Cancelled duels are unscored (no Elo, wins, losses or KO) and both fighters heal. Every caller passes an open duel.
function cancelDuel(state: GameState, duel: Duel, now: number, reason: string): void {
  const wasActive = duel.status === "active";
  setDuel(duel, { status: "cancelled", endedAt: now, cancelReason: reason, winnerId: null });
  if (wasActive) for (const userId of [duel.a, duel.b]) revive(player(state, userId), state.config.maxHp);
  addEvent(state, "duel_cancelled", now, { duelId: duel.id, a: duel.a, b: duel.b, reason, wasActive });
}

function revive(p: Player | undefined, hp: number): void {
  if (p) Object.assign(p, { hp, respawnAt: 0 });
}

// The PixFray bot is a fixed fighter: every field is rebuilt here on each command that names it, so no saved profile
// can change it. False when the stage is full.
function ensureBotFighter(state: GameState, bot: { userId: string; username: string }, now: number): boolean {
  const fixed: Player = {
    ...defaultProfile(normalizeUserId(bot.userId), state.config, now),
    username: normalizeUsername(bot.username, channelPlatform(state.channel) ?? "twitch"),
    displayName: "PixFray bot",
    avatar: "robot",
    color: BOT_COLOR,
    elo: state.config.initialElo,
    registered: true,
    bot: true,
    lossStreak: 0,
  };
  const existing = player(state, fixed.userId);
  if (!existing) return addPlayer(state, fixed);
  Object.assign(existing, fixed);
  return true;
}

/** True when a plain tick at `now` would change nothing in state or pay/crown anything (no clone or full scan). */
export function tickSettlesNothing(state: GameState, now: number): boolean {
  let terminal = 0;
  const open = new Set<string>();
  for (const duel of state.duels) {
    if (duel.status === "pending" && now >= duel.expiresAt) return false;
    // an active duel has lastActionAt (beginDuel sets it)
    if (duel.status === "active" && now - duel.lastActionAt! >= duelInactivityMs(state.config, duel)) return false;
    // paid is the room's own mark, kept on the duel but not part of the game's Duel type
    if (duel.payout && !(duel as Duel & { paid?: boolean }).paid) return false;
    if (duel.status === "completed" && duel.endedAt === now && duel.winnerId && !duel.unrated && !duel.crown)
      return false;
    if (duel.status === "pending" || duel.status === "active") {
      open.add(duel.a);
      open.add(duel.b);
    } else terminal++;
  }
  if (terminal > MAX_DUEL_HISTORY) return false;
  for (const p of state.players) {
    if (p.respawnAt && now >= p.respawnAt) return false;
    if (!open.has(p.userId) && p.respawnAt <= now && now - p.lastSeen > ACTIVE_TTL_MS) return false;
  }
  for (const lock of state.rematchLocks) if (lock.until <= now) return false;
  for (const entry of state.queue) if (queueDead(state, entry, now)) return false;
  return true;
}

function expireState(state: GameState, now: number): boolean {
  const revision = state.revision;
  const size = (): number => state.rematchLocks.length + state.players.length + state.duels.length + state.queue.length;
  const before = size();
  state.config = normalizeConfig(state.config);
  for (const duel of state.duels) {
    if (duel.status === "pending" && now >= duel.expiresAt) {
      setDuel(duel, { status: "expired", endedAt: now });
      addEvent(state, "challenge_expired", now, { duelId: duel.id, a: duel.a, b: duel.b });
      // an active duel has lastActionAt (beginDuel sets it)
    } else if (duel.status === "active" && now - duel.lastActionAt! >= duelInactivityMs(state.config, duel))
      cancelDuel(state, duel, now, "inactivity");
  }
  for (const p of state.players) {
    if (p.respawnAt && now >= p.respawnAt) {
      revive(p, state.config.maxHp);
      addEvent(state, "player_respawned", now, { userId: p.userId });
    }
  }
  // Dropping a stale lock counts as a change: unsaved, it re-arms the alarm for now in a loop.
  state.rematchLocks = state.rematchLocks.filter((lock) => lock.until > now);
  const inDuel = new Set(openDuels(state).flatMap((duel) => [duel.a, duel.b]));
  state.players = state.players.filter(
    (p) => inDuel.has(p.userId) || p.respawnAt > now || now - p.lastSeen <= ACTIVE_TTL_MS,
  );
  dropDeadQueue(state, now);
  const terminal = state.duels.filter((duel) => !isOpen(duel));
  if (terminal.length > MAX_DUEL_HISTORY) {
    const keep = new Set(terminal.slice(-MAX_DUEL_HISTORY).map((duel) => duel.id));
    state.duels = state.duels.filter((duel) => isOpen(duel) || keep.has(duel.id));
  }
  return state.revision !== revision || size() !== before;
}

// Drops dead queue entries. One that only ran out of time adds a queue_expired event, which the bot says in chat.
function dropDeadQueue(state: GameState, now: number): void {
  for (const { a, b } of dropDead(state, now)) addEvent(state, "queue_expired", now, { a, b });
}

function challengeBlock(state: GameState, actor: Player, target: Player, now: number): GameResult | null {
  if (!state.config.enabled) return { ok: false, reason: "duels_disabled" };
  if (actor.userId === target.userId) return { ok: false, reason: "self_duel" };
  if (duelDayFull(state.duelDay, now)) return { ok: false, reason: "duel_limit" };
  if (hasOpenDuel(state, actor.userId) || hasOpenDuel(state, target.userId))
    return { ok: false, reason: "player_busy" };
  const lock = state.rematchLocks.find(
    (item) => item.pair === pairKey(actor.userId, target.userId) && item.until > now,
  );
  // Until the stream has shown a fight, both fighters get the same answer, so a challenge can't tell who lost.
  const hidden = hiddenResults(state, now);
  const hiddenNow = (p: Player): boolean => !p.bot && hidden.has(p.userId);
  if (!lock && (hiddenNow(actor) || hiddenNow(target))) return { ok: false, reason: "result_hidden" };
  const down = actor.respawnAt > now ? actor : target.respawnAt > now ? target : null;
  if (down) return { ok: false, reason: "respawning", userId: down.userId, retryAt: down.respawnAt }; // name who is knocked out, not who asked
  if (openDuels(state).length >= state.config.maxDuels) return { ok: false, reason: "channel_full" };
  if (lock) return { ok: false, reason: "rematch_cooldown", retryAt: lock.until };
  return null;
}

function createChallenge(state: GameState, actor: Player, target: Player, now: number): GameResult {
  const block = challengeBlock(state, actor, target, now);
  if (block) return block;
  return { ok: true, duelId: openChallenge(state, actor, target, now).id };
}

// Puts a refused quick challenge in line, or returns the refusal unchanged when it doesn't queue.
function joinQueue(state: GameState, a: string, b: string, refused: GameResult, now: number): GameResult {
  if (!QUEUEABLE.has(refused.reason || "")) return refused;
  const pair = pairKey(a, b);
  if (state.rematchLocks.some((lock) => lock.pair === pair && lock.until > now)) return refused;
  if (openDuels(state).some((duel) => (duel.a === a || duel.b === a) && (duel.a === b || duel.b === b))) return refused;
  if (state.queue.some((e) => pairKey(e.a, e.b) === pair)) return { ok: true, reason: "queued", queued: { a, b } };
  if (
    state.queue.filter((e) => e.a === a).length >= QUEUE_PER_FIGHTER ||
    state.queue.filter((e) => e.b === b).length >= QUEUE_PER_FIGHTER ||
    state.queue.length >= QUEUE_MAX
  )
    return refused;
  state.queue.push({ a, b, expiresAt: now + QUEUE_TTL_MS });
  return { ok: true, reason: "queued", queued: { a, b } };
}

function openChallenge(state: GameState, actor: Player, target: Player, now: number, queued = false): Duel {
  const pair = pairKey(actor.userId, target.userId);
  state.queue = state.queue.filter((entry) => pairKey(entry.a, entry.b) !== pair);
  const duel: Duel = {
    id: "duel-" + state.nextDuelId++,
    a: actor.userId,
    b: target.userId,
    status: "pending",
    createdAt: now,
    expiresAt: now + state.config.challengeTimeoutMs,
    hp: {},
    winnerId: null,
  };
  state.duels.push(duel);
  addEvent(state, "challenge_created", now, {
    duelId: duel.id,
    a: duel.a,
    b: duel.b,
    expiresAt: duel.expiresAt,
    ...(queued ? { queued: true } : {}),
  });
  return duel;
}

// Opens the first queue entry whose pair can fight now. Blocked entries keep their place; dead ones are skipped.
function openQueued(state: GameState, now: number): boolean {
  for (const entry of state.queue) {
    if (queueDead(state, entry, now)) continue;
    const a = player(state, entry.a);
    const b = player(state, entry.b);
    if (!a || !b) continue;
    if (challengeBlock(state, a, b, now)) continue;
    openChallenge(state, a, b, now, true);
    return true;
  }
  return false;
}

/** When the fight line next needs the alarm: now if an entry can open or is dead, else the earliest blocker lift
 * (a hidden result's revealAt, a knockout's respawnAt or a rematch lock's until) or expiry, or null for an empty line.
 * While turns are held (server/room-bot.ts queueHeld), one that could open is tried again after `retryMs`. */
export function queueNextAt(state: GameState, now: number, retryMs = 0): number | null {
  let next: number | null = null;
  const sooner = (at: number): void => {
    if (at > now && (next === null || at < next)) next = at;
  };
  for (const entry of state.queue) {
    if (queueDead(state, entry, now)) return now;
    const a = player(state, entry.a);
    const b = player(state, entry.b);
    if (!a || !b) return now;
    sooner(entry.expiresAt);
    if (!challengeBlock(state, a, b, now)) {
      if (!retryMs) return now;
      sooner(now + retryMs);
    }
    const pair = pairKey(entry.a, entry.b);
    const lock = state.rematchLocks.find((item) => item.pair === pair && item.until > now);
    if (lock) sooner(lock.until);
    for (const id of [entry.a, entry.b]) {
      const fighter = id === entry.a ? a : b;
      sooner(fighter.respawnAt);
      for (const duel of state.duels) {
        if (duel.status !== "completed" || !duelHasUser(duel, id)) continue;
        if (typeof duel.revealAt === "number") sooner(duel.revealAt);
      }
    }
  }
  return next;
}

// A fight with the PixFray bot: no accept step, settled at once and unrated. Each viewer waits BOT_FIGHT_COOLDOWN_MS
// between fights with it, and a new fight waits out the bot's last replay.
function botFight(state: GameState, event: CommandEvent, actor: Player, bot: Player, now: number): GameResult {
  if (!state.config.enabled) return { ok: false, reason: "duels_disabled" };
  if (actor.userId === bot.userId) return { ok: false, reason: "self_duel" };
  if (duelDayFull(state.duelDay, now)) return { ok: false, reason: "duel_limit" };
  if (hasOpenDuel(state, actor.userId)) return { ok: false, reason: "player_busy" };
  const lock = state.rematchLocks.find((item) => item.pair === pairKey(actor.userId, bot.userId) && item.until > now);
  if (lock) return { ok: false, reason: "bot_cooldown", retryAt: lock.until };
  // As in createChallenge: until the stream shows the viewer's last fight, don't tell them they're knocked out.
  if (hiddenResults(state, now).has(actor.userId)) return { ok: false, reason: "result_hidden" };
  if (actor.respawnAt > now) return { ok: false, reason: "respawning", userId: actor.userId, retryAt: actor.respawnAt };
  // revealAt is set when a quick duel settles; undefined > now is false
  const replay = state.duels.find(
    (item) => item.status === "completed" && duelHasUser(item, bot.userId) && item.revealAt! > now,
  );
  if (replay) return { ok: false, reason: "bot_busy", retryAt: replay.revealAt! };
  if (openDuels(state).length >= state.config.maxDuels) return { ok: false, reason: "channel_full" };
  return beginDuel(state, openChallenge(state, actor, bot, now), now, event, true);
}

// The room's latest answer to "is the channel live?" (undefined: no answer this time, keep the last one). A new stream
// drops the pair counts of earlier ones.
function noteStream(state: GameState, news: unknown): void {
  if (news === undefined) return;
  const live =
    news && typeof news === "object" && "id" in news && typeof news.id === "string" && news.id
      ? { id: news.id, startedAt: "startedAt" in news && Number.isFinite(news.startedAt) ? Number(news.startedAt) : 0 }
      : null;
  if (live && state.stream?.id !== live.id) state.pairPlays = state.pairPlays.filter((play) => countsFor(play, live));
  state.stream = live;
}

// Pair counts from before streams were tracked carry no stream id; they count for the stream they fall in.
function countsFor(play: GameState["pairPlays"][number], stream: GameState["stream"]): boolean {
  if (!stream) return !play.stream;
  return play.stream === stream.id || (play.stream === undefined && play.at >= stream.startedAt);
}

/** Ranked duels these two fighters have left this stream, or null when the channel sets no limit. */
export function pairRankedLeft(state: GameState, a: string, b: string): number | null {
  const cap = state.config.pairRankedPerStream;
  if (!(cap > 0)) return null;
  const pair = pairKey(a, b);
  const played = state.pairPlays.filter((play) => play.pair === pair && countsFor(play, state.stream)).length;
  return Math.max(0, cap - played);
}

// Starts an accepted challenge; a quick duel is settled at once.
function beginDuel(state: GameState, duel: Duel, now: number, event: CommandEvent, quick: boolean): GameResult {
  const a = player(state, duel.a);
  const b = player(state, duel.b);
  if (!a?.registered || !b?.registered) return { ok: false, reason: "ranked_sign_in_required" };
  countDuel(state, now);
  const young = Array.isArray(event.newAccounts) ? event.newAccounts : [];
  const left = pairRankedLeft(state, duel.a, duel.b);
  if (a.bot || b.bot) duel.unrated = "bot";
  else if (state.stream === null) duel.unrated = "offline";
  else if (young.includes(duel.a) || young.includes(duel.b)) duel.unrated = "new_account";
  else if (left === 0) duel.unrated = "pair_cap";
  else if (left === 1) duel.lastRanked = true;
  state.round += 1;
  setDuel(duel, { status: "active", round: state.round, startedAt: now, lastActionAt: now });
  const { maxHp, inactivityMs, respawnMs, rematchDelayMs, sharedCooldownMs, abilities } = state.config;
  // Each fighter's max HP: the channel's plus their vitality after level sync.
  const stats = duelStats(state, duel);
  duel.maxHp = { [duel.a]: maxHp + bonusHp(stats(duel.a).vitality), [duel.b]: maxHp + bonusHp(stats(duel.b).vitality) };
  duel.hp = clone(duel.maxHp);
  duel.rules = { maxHp, inactivityMs, respawnMs, rematchDelayMs, sharedCooldownMs, abilities: clone(abilities) };
  duel.cooldowns = freshCooldowns(duel);
  revive(a, fullHp(duel, a.userId));
  revive(b, fullHp(duel, b.userId));
  addEvent(state, "duel_started", now, {
    duelId: duel.id,
    a: duel.a,
    b: duel.b,
    round: duel.round,
    hp: clone(duel.hp),
    maxHp: clone(duel.maxHp),
  });
  return quick ? settleQuickDuel(state, duel, event.rolls, now) : { ok: true, duelId: duel.id };
}

// Both fighters' stats in this duel: their effective stats, then level sync (server/upgrades.ts syncPair).
function duelStats(state: GameState, duel: Duel): (userId: string) => Stats {
  const of = (id: string): Stats => {
    const p = player(state, id);
    return effectiveStats(p?.stats, p ?? {}, p?.petBoost, state.config.maxStatLevel);
  };
  const streak = (id: string): number => player(state, id)?.lossStreak || 0;
  const [a, b] = syncPair(of(duel.a), of(duel.b), streak(duel.a), streak(duel.b));
  return (userId) => (userId === duel.a ? a : b);
}

// A fighter's full health in a started duel: their own max HP, or the rules' for a duel started before vitality.
// rules!: only started duels reach here, and beginDuel sets rules
const fullHp = (duel: Duel, userId: string): number => duel.maxHp?.[userId] ?? duel.rules!.maxHp;
const freshCooldowns = (duel: Duel): Record<string, Cooldowns> => ({
  [duel.a]: { sharedUntil: 0, strikeUntil: 0, heavyUntil: 0, healUntil: 0 },
  [duel.b]: { sharedUntil: 0, strikeUntil: 0, heavyUntil: 0, healUntil: 0 },
});

// Quick duel: a d6 exchange settled at once, the challenger swinging first: 6 crit (50% of max HP), 5 hit (34%), 3-4
// miss, 1-2 the defender counters (34%). After QUICK_MAX_ROLLS more HP wins; equal HP goes to sudden death. A winner
// who took no damage is flawless (+3 Elo). Upgrades then apply luck, crit, dodge and counter in that order, each with
// its own roll (slot k reads rolls[k * SLOT_ROLLS + i]); power and guard scale each blow, and slot 5 spreads it by up to
// BLOW_SPREAD either way, so each upgrade level moves the odds instead of only the levels that cross a rounding step
// (docs/DUELS.md).
const QUICK_MAX_ROLLS = 12;
// The overlay plays a quick duel out over seconds and the stream runs config.streamDelayMs behind chat, so until
// revealAt chat, !ranks and the leaderboard keep pre-fight numbers (hiddenResults). Pacing mirrors
// src/served/overlay-duels.ts: walk-in up to 2.2 s, ~1.8 s per roll, and 0.5 s slack for a long 12-roll fight.
export const replayMs = (rolls: number): number => 2200 + 1800 * Math.max(1, rolls) + 500;
const QUICK_FLAWLESS_BONUS = 3;
const SLOT_ROLLS = 24;
const SLOT = { die: 0, luck: 1, crit: 2, dodge: 3, counter: 4, spread: 5 };
export const QUICK_ROLLS = 6 * SLOT_ROLLS;
const BLOW_SPREAD = 0.2;
function settleQuickDuel(state: GameState, duel: Duel, rolls: unknown, now: number): GameResult {
  const rollAt = (i: number): number => roll(rolls, i, duel.id + ":" + now + ":" + i);
  const check = (slot: number, i: number, chance: number): boolean =>
    chance > 0 && rollAt(slot * SLOT_ROLLS + i) < chance;
  // the duel has started, so beginDuel set its rules
  const maxHp = duel.rules!.maxHp;
  const blow = { hit: Math.round(maxHp * 0.34), crit: Math.round(maxHp * 0.5), counter: Math.round(maxHp * 0.34) };
  const look = (id: string): string => player(state, id)?.defaultAbility || "strike"; // cosmetic: picks the attack effect on the overlay
  const stats = duelStats(state, duel);
  const swings: Swing[] = [];
  // After each swing: both fighters' HP and who took the blow (for duel.play)
  const after: { hp: Record<string, number>; target: string }[] = [];
  let attacker = duel.a,
    defender = duel.b,
    winnerId = "",
    loserId = "",
    decision = "ko";
  for (let i = 0; !winnerId && i < 200; i++) {
    const suddenDeath = i >= QUICK_MAX_ROLLS;
    if (i === QUICK_MAX_ROLLS) {
      if (duel.hp[duel.a] !== duel.hp[duel.b]) {
        decision = "hp";
        // beginDuel gave both fighters an hp entry
        winnerId = duel.hp[duel.a]! > duel.hp[duel.b]! ? duel.a : duel.b;
        loserId = winnerId === duel.a ? duel.b : duel.a;
        break;
      }
      decision = "sudden_death";
    }
    const die = 1 + Math.floor(rollAt(SLOT.die * SLOT_ROLLS + i) * 6);
    let outcome: Swing["outcome"] = die === 6 ? "crit" : die === 5 ? "hit" : die <= 2 ? "counter" : "miss";
    const lucky = outcome === "miss" && check(SLOT.luck, i, statValue("luck", stats(attacker).luck));
    if (lucky) outcome = "hit";
    const luckyCrit = outcome === "hit" && check(SLOT.crit, i, statValue("crit", stats(attacker).crit));
    if (luckyCrit) outcome = "crit";
    const dodged =
      (outcome === "hit" || outcome === "crit") && check(SLOT.dodge, i, statValue("dodge", stats(defender).dodge));
    if (dodged) outcome = "miss";
    const countered = outcome === "miss" && check(SLOT.counter, i, counterChance(stats(defender).counter));
    if (countered) outcome = "counter";
    const hit = outcome !== "miss";
    const dealer = outcome === "counter" ? defender : attacker,
      target = outcome === "counter" ? attacker : defender;
    let amount = 0;
    if (outcome !== "miss") {
      const bonus = outcome === "counter" ? 1 + statValue("counter", stats(dealer).counter) : 1;
      const spread = 1 + BLOW_SPREAD * (2 * rollAt(SLOT.spread * SLOT_ROLLS + i) - 1);
      // beginDuel gave both fighters an hp entry
      const left = duel.hp[target]!;
      amount = suddenDeath
        ? left
        : Math.min(left, scaledDamage(Math.round(blow[outcome] * bonus * spread), stats(dealer), stats(target)));
      duel.hp[target] = left - amount;
    }
    after.push({ hp: { ...duel.hp }, target: amount > 0 ? target : "" });
    // beginDuel gave both fighters an hp entry
    const finisher = duel.hp[target]! <= 0;
    swings.push({
      attackerId: attacker,
      defenderId: defender,
      die,
      outcome,
      damage: amount,
      ...(lucky ? { lucky: true } : {}),
      ...(luckyCrit ? { luckyCrit: true } : {}),
      ...(dodged ? { dodged: true } : {}),
    });
    // A miss names only a dodge: luck that a dodge undid stays off the overlay.
    addEvent(state, "duel_action", now, {
      duelId: duel.id,
      userId: dealer,
      targetId: target,
      ability: look(dealer),
      amount,
      hp: clone(duel.hp),
      ...(hit ? {} : { miss: true }),
      die,
      ...(outcome === "counter" ? { counter: true } : {}),
      ...(outcome === "crit" ? { crit: true } : {}),
      ...(hit && lucky ? { lucky: true } : {}),
      ...(hit && luckyCrit ? { luckyCrit: true } : {}),
      ...(dodged ? { dodged: true } : {}),
      ...(finisher ? { finisher: true } : {}),
    });
    if (finisher) {
      winnerId = dealer;
      loserId = target;
    }
    [attacker, defender] = [defender, attacker];
  }
  const flawless = duel.hp[winnerId] === fullHp(duel, winnerId);
  finishDuel(state, duel, winnerId, now, { decision, bonus: flawless ? QUICK_FLAWLESS_BONUS : 0 });
  // The winner's worst moment: their HP when they trailed the loser by the most, if by half a health bar or more.
  let gap = 0.5,
    behindHp: number | undefined;
  for (const s of after) {
    const behind = s.hp[loserId]! / fullHp(duel, loserId) - s.hp[winnerId]! / fullHp(duel, winnerId);
    if (behind >= gap) [gap, behindHp] = [behind, s.hp[winnerId]];
  }
  duel.play = {
    swings: swings.length,
    finish: swings.at(-1)!.outcome, // the loop rolls at least one swing
    ...(after.filter((s) => s.target === loserId).length === 1 ? { oneBlow: true as const } : {}),
    ...(behindHp === undefined ? {} : { behindHp }),
  };
  duel.revealAt = now + replayMs(swings.length) + state.config.streamDelayMs;
  return {
    ok: true,
    reason: "quick_duel",
    duelId: duel.id,
    winnerId,
    loserId,
    swings,
    winnerHp: duel.hp[winnerId],
    flawless,
    decision,
  };
}

// rolls[i] when the room sent a number in [0, 1) there, else a hash of seed, so the reducer stays pure.
function roll(rolls: unknown, i: number, seed: string): number {
  const value: unknown = Array.isArray(rolls) ? rolls[i] : undefined;
  if (typeof value === "number" && value >= 0 && value < 1) return value;
  let h = 2166136261;
  for (let c = 0; c < seed.length; c++) h = Math.imul(h ^ seed.charCodeAt(c), 16777619);
  return (h >>> 0) / 4294967296;
}

function finishDuel(
  state: GameState,
  duel: Duel,
  winnerId: string,
  now: number,
  { decision = "ko", bonus = 0 }: { decision?: string; bonus?: number } = {},
): void {
  const a = player(state, duel.a);
  const b = player(state, duel.b);
  if (!a || !b) return;
  const winner = winnerId === duel.a ? a : b;
  const loser = winner === a ? b : a;
  const ratingA = a.elo,
    ratingB = b.elo;
  // An unrated duel (offline, new account, or past the pair's limit) is played out but changes no Elo, wins or losses.
  const rated = !duel.unrated;
  if (!rated) bonus = 0;
  else {
    // Round the winner's gain once and take the same from the loser: rounding each side alone made a point on .5,
    // and rounding from the challenger's side would hand the .5 to whoever typed !fight.
    const expectedWinner = 1 / (1 + Math.pow(10, (loser.elo - winner.elo) / 400));
    const gain = Math.round(state.config.eloK * (1 - expectedWinner));
    winner.elo += gain + bonus;
    loser.elo -= gain;
    winner.wins += 1;
    loser.losses += 1;
    winner.lossStreak = 0;
    loser.lossStreak = Math.min((loser.lossStreak || 0) + 1, 1_000);
    if (state.config.pairRankedPerStream > 0)
      state.pairPlays = [
        ...state.pairPlays,
        { pair: pairKey(duel.a, duel.b), at: now, stream: state.stream?.id || "" },
      ].slice(-MAX_PAIR_PLAYS);
  }
  // The loser is knocked out (hp 0) and respawns at full health after respawnMs; the winner is healed at once.
  // rules!: finishDuel runs on a started duel, which has rules
  const rules = duel.rules!;
  // The bot is never knocked out: it is back at full health for the next viewer.
  const vsBot = Boolean(a.bot || b.bot);
  revive(winner, state.config.maxHp);
  if (loser.bot) revive(loser, state.config.maxHp);
  else Object.assign(loser, { hp: 0, respawnAt: now + rules.respawnMs });
  a.lastOpponentId = b.userId;
  b.lastOpponentId = a.userId;
  setDuel(duel, { status: "completed", winnerId, endedAt: now });
  duel.ratings = {
    [duel.a]: { before: ratingA, after: a.elo, delta: a.elo - ratingA },
    [duel.b]: { before: ratingB, after: b.elo, delta: b.elo - ratingB },
  };
  if (bonus) {
    // ratings has an entry for both fighters, and winnerId is one of them
    duel.ratings[winnerId]!.bonus = bonus;
    duel.flawless = true;
  }
  // Dollars for saved fighters; the room adds them to the profiles once (server/room-economy.ts payDuels). Past the pair's
  // limit a duel pays half; offline and new-account duels pay nothing.
  const pay = (amount: number): number => (rated ? amount : duel.unrated === "pair_cap" ? Math.floor(amount / 2) : 0);
  const payout: Record<string, number> = {};
  if (winner.registered && pay(state.config.winDollars) > 0) payout[winner.userId] = pay(state.config.winDollars);
  if (loser.registered && pay(state.config.lossDollars) > 0) payout[loser.userId] = pay(state.config.lossDollars);
  if (Object.keys(payout).length) duel.payout = payout;
  if (decision !== "ko") duel.decision = decision;
  const lockMs = vsBot ? Math.max(rules.rematchDelayMs, BOT_FIGHT_COOLDOWN_MS) : rules.rematchDelayMs;
  state.rematchLocks.push({ pair: pairKey(duel.a, duel.b), until: now + lockMs });
  addEvent(state, "duel_completed", now, {
    duelId: duel.id,
    winnerId,
    loserId: loser.userId,
    round: duel.round,
    respawnAt: loser.respawnAt,
    hp: clone(duel.hp),
    ratings: clone(duel.ratings),
    ...(bonus ? { flawless: true } : {}),
    ...(decision !== "ko" ? { decision } : {}),
    ...(rated ? {} : { unrated: duel.unrated }),
  });
}

// An HP-fight strike or heavy crits (+HP_CRIT_BONUS damage) with the actor's crit chance, from the command's first
// roll (or a hash, so the reducer stays pure).
function applyAbility(
  state: GameState,
  duel: Duel,
  actor: Player,
  abilityName: string,
  now: number,
  rolls: unknown,
): GameResult {
  if (!isAbility(abilityName)) return { ok: false, reason: "invalid_ability" };
  // rules!, cooldowns! and hp! in this function: applyCommand only picks an active duel, and beginDuel set them all
  const rules = duel.rules!;
  const ability = rules.abilities[abilityName];
  if (!ability) return { ok: false, reason: "invalid_ability" };
  const cooldown = duel.cooldowns![actor.userId];
  if (!cooldown) return { ok: false, reason: "not_in_duel" };
  const untilKey: `${AbilityName}Until` = `${abilityName}Until`;
  const availableAt = Math.max(cooldown.sharedUntil, cooldown[untilKey] || 0);
  if (now < availableAt) return { ok: false, reason: "cooldown", retryAt: availableAt };
  if (duel.hp[actor.userId]! <= 0) return { ok: false, reason: "respawning" };

  const targetId = actor.userId === duel.a ? duel.b : duel.a;
  let amount = 0,
    crit = false;
  if (abilityName === "heal") {
    const before = duel.hp[actor.userId]!;
    duel.hp[actor.userId] = Math.min(fullHp(duel, actor.userId), before + rules.abilities.heal.amount);
    amount = duel.hp[actor.userId]! - before;
  } else {
    const before = duel.hp[targetId]!;
    const stats = duelStats(state, duel);
    crit =
      roll(rolls, 0, duel.id + ":" + now + ":" + actor.userId + ":crit") < statValue("crit", stats(actor.userId).crit);
    const base = Math.round(rules.abilities[abilityName].damage * (crit ? 1 + HP_CRIT_BONUS : 1));
    duel.hp[targetId] = Math.max(0, before - scaledDamage(base, stats(actor.userId), stats(targetId)));
    amount = before - duel.hp[targetId];
  }
  cooldown.sharedUntil = now + rules.sharedCooldownMs;
  cooldown[untilKey] = now + ability.cooldownMs;
  duel.lastActionAt = now;
  actor.lastSeen = now;
  actor.hp = duel.hp[actor.userId]!;
  const target = player(state, targetId);
  if (target) target.hp = duel.hp[targetId]!;

  addEvent(state, "duel_action", now, {
    duelId: duel.id,
    userId: actor.userId,
    targetId: abilityName === "heal" ? actor.userId : targetId,
    ability: abilityName,
    amount,
    hp: clone(duel.hp),
    ...(crit ? { crit: true } : {}),
  });
  if (duel.hp[targetId]! <= 0) {
    finishDuel(state, duel, actor.userId, now);
    return {
      ok: true,
      reason: "duel_completed",
      duelId: duel.id,
      ability: abilityName,
      amount,
      winnerId: actor.userId,
    };
  }
  return { ok: true, reason: "action_applied", duelId: duel.id, ability: abilityName, amount };
}

function applyCommand(
  state: GameState,
  event: CommandEvent,
  actor: Player,
  parsed: ReturnType<typeof parseGameCommand>,
  now: number,
): GameResult {
  if (!parsed) return { ok: false, reason: "not_game_command" };
  if (!actor.registered) return { ok: false, reason: "ranked_sign_in_required" };
  const quick = state.config.quickDuel || event.quick === true;

  if (parsed.action === "duel" || parsed.action === "rematch") {
    // The bot joins the stage only when a command aims at it, so other fights never make room for it.
    const bot = event.botFighter;
    const botId = normalizeUserId(bot?.userId),
      botName = normalizeUsername(bot?.username, asPlatformId(event.platform));
    // A waiting challenge is what !rematch answers, so it doesn't aim at the bot even when the bot was the last opponent.
    const incoming = openDuels(state).find((item) => item.status === "pending" && item.b === actor.userId);
    const aimsAtBot =
      parsed.action === "duel" ? parsed.target === botName : !incoming && actor.lastOpponentId === botId;
    // Refused before ensureBotFighter writes the bot's profile row; botFight checks the limit again on every path.
    if (bot && botId && botName && aimsAtBot && duelDayFull(state.duelDay, now))
      return { ok: false, reason: "duel_limit" };
    if (bot && botId && botName && aimsAtBot && !ensureBotFighter(state, bot, now))
      return { ok: false, reason: "active_player_cap" };
    let target;
    if (parsed.action === "rematch") {
      // Answer a waiting challenge, or challenge the last opponent of a finished duel (the room passes their saved
      // profile as targetProfile). A player has at most one open duel, so there is at most one waiting challenge.
      const lastId = incoming ? incoming.a : actor.lastOpponentId;
      target =
        lastId &&
        (player(state, lastId) ||
          (normalizeUserId(event.targetProfile?.userId) === lastId
            ? recentProfile(state, event.targetProfile, now)
            : null));
      if (!target) return { ok: false, reason: "no_previous_opponent" };
    } else {
      target =
        state.players.find((item) => item.username === parsed.target) ||
        (normalizeUsername(event.targetProfile?.username, asPlatformId(event.platform)) === parsed.target
          ? recentProfile(state, event.targetProfile, now)
          : null);
      if (!target) return { ok: false, reason: "target_not_found" };
    }
    if (!target.registered) return { ok: false, reason: "ranked_sign_in_required" };
    if (target.bot) return botFight(state, event, actor, target, now);
    // Challenging someone who already challenged you accepts their challenge.
    const mutual = openDuels(state).find(
      (item) => item.status === "pending" && item.a === target.userId && item.b === actor.userId,
    );
    if (mutual) {
      const started = beginDuel(state, mutual, now, event, quick);
      return started.reason ? started : { ...started, reason: "duel_started" };
    }
    const made = createChallenge(state, actor, target, now);
    return quick && !made.ok ? joinQueue(state, actor.userId, target.userId, made, now) : made;
  }

  if (parsed.action === "accept" || parsed.action === "decline") {
    const duel = openDuels(state).find(
      (item) =>
        item.status === "pending" &&
        item.b === actor.userId &&
        (!parsed.target || player(state, item.a)?.username === parsed.target),
    );
    if (!duel) {
      if (parsed.action === "accept") {
        const entry = state.queue.find(
          (e) => e.b === actor.userId && (!parsed.target || player(state, e.a)?.username === parsed.target),
        );
        if (entry) return { ok: true, reason: "queued", queued: { a: entry.a, b: entry.b } };
      } else {
        const before = state.queue.length;
        state.queue = state.queue.filter((e) => {
          if (e.a !== actor.userId && e.b !== actor.userId) return true;
          if (!parsed.target) return false;
          const other = e.a === actor.userId ? e.b : e.a;
          return player(state, other)?.username !== parsed.target;
        });
        if (state.queue.length < before) return { ok: true, reason: "queue_left" };
      }
      return { ok: false, reason: "challenge_not_found" };
    }
    if (parsed.action === "accept") return beginDuel(state, duel, now, event, quick);
    setDuel(duel, { status: "declined", endedAt: now });
    addEvent(state, "challenge_declined", now, { duelId: duel.id, declinedBy: actor.userId });
    return { ok: true, reason: "challenge_declined", duelId: duel.id };
  }

  const abilityName = parsed.action === "attack" ? actor.defaultAbility : parsed.action;
  const duel = openDuels(state).find((item) => item.status === "active" && duelHasUser(item, actor.userId));
  if (!duel) return { ok: false, reason: "not_in_active_duel" };
  const opponentId = duel.a === actor.userId ? duel.b : duel.a;
  if (parsed.target && player(state, opponentId)?.username !== parsed.target)
    return { ok: false, reason: "wrong_opponent" };
  return applyAbility(state, duel, actor, abilityName, now, event.rolls);
}

/** A config change as validateConfigPatch passes it on: known keys only, each in range. */
type ConfigPatch = { [key: string]: unknown; abilities?: { [name: string]: { [field: string]: number } } };
type Check = (value: unknown) => boolean;
function int(min: number, max: number): Check {
  return (value) => boundedInt(value, min, max) !== null;
}
const flag: Check = (value) => typeof value === "boolean";
const price = int(1, 100_000);
// The values a mod may set for each config key but abilities; anything else is refused as invalid_config_<key>.
const CONFIG_CHECKS: { [key in Exclude<keyof Config, "abilities">]: Check } = {
  enabled: flag,
  quickDuel: flag,
  announce: (value) => ANNOUNCE.includes(value),
  maxOnStream: int(...ON_STREAM),
  maxHp: int(1, 1_000),
  maxDuels: int(1, 5),
  challengeTimeoutMs: int(5_000, 300_000),
  inactivityMs: int(10_000, 600_000),
  respawnMs: int(0, 60_000),
  rematchDelayMs: int(0, 600_000),
  streamDelayMs: int(0, 60_000),
  sharedCooldownMs: int(250, 60_000),
  initialElo: int(0, 10_000),
  eloK: int(1, 100),
  checkinPoints: int(0, 3),
  streakBonus: flag,
  maxStatLevel: int(1, 200),
  winDollars: int(0, 100),
  lossDollars: int(0, 100),
  pairRankedPerStream: int(0, 50),
  giveEnabled: flag,
  giveMinDuels: int(0, 1_000),
  reminderMin: (value) => value === 0 || int(10, 240)(value),
  botEnabled: flag,
  botCompact: flag,
  lootOverlay: flag,
  overlayShown: flag,
  overlayChatText: flag,
  overlayBubbles: flag,
  overlayFx: flag,
  overlaySound: flag,
  overlaySize: int(24, 96),
  lootEveryMin: (value) => value === 0 || int(10, 240)(value),
  petPriceCommon: price,
  petPriceUncommon: price,
  petPriceRare: price,
  petPriceEpic: price,
  petPriceLegendary: price,
  hatPricePerWin: int(0, 1_000),
  recolorPrice: price,
  petColorPrice: price,
  accessoryPrice: price,
  trailPrice: price,
  effectPrice: price,
  tauntPrice: price,
  titlePrice: price,
  buildSlotPrice: price,
  buildSlotPriceMore: price,
  petSlotPrice: price,
  petSlotPriceMore: price,
  ...LOOT_CONFIG_CHECKS,
  ...BOSS_CONFIG_CHECKS,
};
function validateConfigPatch(patch: Untrusted): { ok: true; patch: ConfigPatch } | { ok: false; reason: string } {
  if (!isObject(patch)) return { ok: false, reason: "invalid_config" };
  const out: ConfigPatch = {};
  for (const [key, value] of Object.entries(patch)) {
    if (key === "relayLeaseMs" || key === "lootDropWaitMin") continue; // retired: old versions may carry them
    if (key === "abilities") {
      if (!isObject(value)) return { ok: false, reason: "invalid_config_abilities" };
      const abilities: { [name: string]: { [field: string]: number } } = {};
      for (const [name, spec] of Object.entries(value)) {
        if (!isAbility(name) || !isObject(spec)) return { ok: false, reason: "invalid_config_ability" };
        const allowed = name === "heal" ? ["amount", "cooldownMs"] : ["damage", "cooldownMs"];
        const fields: { [field: string]: number } = {};
        for (const [field, amount] of Object.entries(spec)) {
          if (!allowed.includes(field)) return { ok: false, reason: "invalid_config_ability_field" };
          const valid = field === "cooldownMs" ? boundedInt(amount, 250, 600_000) : boundedInt(amount, 1, 1_000);
          if (valid === null) return { ok: false, reason: "invalid_config_ability_value" };
          fields[field] = valid;
        }
        abilities[name] = fields;
      }
      out.abilities = abilities;
    } else if (Object.hasOwn(CONFIG_CHECKS, key)) {
      // hasOwn: key is one of CONFIG_CHECKS' own keys
      if (!CONFIG_CHECKS[key as keyof typeof CONFIG_CHECKS](value))
        return { ok: false, reason: "invalid_config_" + key };
      out[key] = value;
    } else return { ok: false, reason: "unknown_config_field" };
  }
  return { ok: true, patch: out };
}

/** What every admin action gets: the acting mod, the payload and the profile id lists its result carries. */
type AdminCtx = {
  state: GameState;
  event: AdminEvent;
  payload: AdminPayload;
  actorId: string;
  now: number;
  ids: { dirtyProfileIds: string[]; deletedProfileIds: string[] };
};
// The fighter an action names, when they are on stage or have a saved profile (the room passes it as targetProfile).
function adminTarget({ state, event, payload }: AdminCtx): { userId: string; p: Player | undefined } | null {
  const userId = normalizeUserId(payload.userId);
  const p = player(state, userId);
  const stored = event.targetProfile?.userId === userId && event.targetProfile?.registered;
  return userId && (p?.registered || stored) ? { userId, p } : null;
}
const fits = (value: unknown, max: number): boolean => Number.isInteger(value) && value >= 0 && value <= max;
const ADMIN_ACTIONS: { [action: string]: (ctx: AdminCtx) => GameResult } = {
  config({ state, payload, actorId, now, ids }) {
    if (payload.baseVersion !== undefined && payload.baseVersion !== state.configVersion) {
      return { ok: false, reason: "config_version_conflict", configVersion: state.configVersion };
    }
    const patchResult = validateConfigPatch(payload.patch || payload.config);
    if (!patchResult.ok) return patchResult;
    const config: { [key: string]: unknown; abilities: { [name: string]: { [field: string]: number } } } = {
      ...state.config,
    };
    const { abilities, ...rest } = patchResult.patch;
    Object.assign(config, rest);
    if (abilities) {
      config.abilities = { ...config.abilities };
      for (const [name, spec] of Object.entries(abilities))
        config.abilities[name] = { ...config.abilities[name], ...spec };
    }
    state.config = normalizeConfig(config);
    state.configVersion += 1;
    if (!state.config.enabled) for (const duel of openDuels(state)) cancelDuel(state, duel, now, "duels_disabled");
    const { configVersion } = state;
    addEvent(state, "config_updated", now, { actorId, configVersion, config: clone(state.config) });
    return { ok: true, reason: "config_updated", config: clone(state.config), configVersion, ...ids };
  },
  cancelDuel({ state, payload, now, ids }) {
    const duelId = safeString(payload.duelId, 64);
    const duel = openDuels(state).find((item) => item.id === duelId);
    if (!duel) return { ok: false, reason: "duel_not_found" };
    cancelDuel(state, duel, now, "moderator_cancelled");
    return { ok: true, reason: "duel_cancelled", duelId, ...ids };
  },
  resetHealth({ state, actorId, now, ids }) {
    for (const duel of state.duels) {
      if (duel.status !== "active") continue;
      for (const userId of [duel.a, duel.b]) {
        duel.hp[userId] = fullHp(duel, userId);
        revive(player(state, userId), fullHp(duel, userId));
      }
      duel.lastActionAt = now;
      duel.cooldowns = freshCooldowns(duel);
    }
    for (const p of state.players) if (!hasOpenDuel(state, p.userId)) revive(p, state.config.maxHp);
    addEvent(state, "health_reset", now, { actorId });
    return { ok: true, reason: "health_reset", ...ids };
  },
  resetRank(ctx) {
    const target = adminTarget(ctx);
    if (!target) return { ok: false, reason: "profile_not_found" };
    if (target.p) Object.assign(target.p, { elo: ctx.state.config.initialElo, wins: 0, losses: 0, lossStreak: 0 });
    addEvent(ctx.state, "rank_reset", ctx.now, { actorId: ctx.actorId, userId: target.userId });
    return { ok: true, reason: "rank_reset", ...ctx.ids, rankResetIds: [target.userId] };
  },
  restoreRank(ctx) {
    const target = adminTarget(ctx);
    if (!target) return { ok: false, reason: "profile_not_found" };
    const { elo, wins, losses } = ctx.payload;
    if (!fits(elo, 10_000) || !fits(wins, 1_000_000) || !fits(losses, 1_000_000))
      return { ok: false, reason: "invalid_rank" };
    // as: fits() checked elo, wins and losses above
    const rank = { elo, wins, losses } as Omit<RankSet, "userId">;
    if (target.p) Object.assign(target.p, rank, { lossStreak: 0 });
    addEvent(ctx.state, "rank_restored", ctx.now, { actorId: ctx.actorId, userId: target.userId, ...rank });
    return { ok: true, reason: "rank_restored", ...ctx.ids, rankSet: { userId: target.userId, ...rank } };
  },
  resetAllRanks({ state, actorId, now, ids }) {
    for (const p of state.players) {
      if (!p.registered) continue;
      Object.assign(p, { elo: state.config.initialElo, wins: 0, losses: 0, lossStreak: 0 });
      ids.dirtyProfileIds.push(p.userId);
    }
    state.pairPlays = []; // a fresh start for everyone, so the pair counts start over too
    addEvent(state, "all_ranks_reset", now, { actorId });
    return { ok: true, reason: "all_ranks_reset", ...ids, resetAllRanks: true };
  },
  // Mods start one pair's ranked count for this stream over (the room resolves the two names to user ids).
  resetPair({ state, payload, actorId, now }) {
    const a = normalizeUserId(payload.a),
      b = normalizeUserId(payload.b);
    if (!a || !b || a === b) return { ok: false, reason: "invalid_pair" };
    const pair = pairKey(a, b),
      before = state.pairPlays.length;
    state.pairPlays = state.pairPlays.filter((play) => play.pair !== pair);
    addEvent(state, "pair_reset", now, { actorId, a, b });
    return { ok: true, reason: "pair_reset", amount: before - state.pairPlays.length };
  },
  // Clears players, duels and rematch locks; stored profiles and ranks stay.
  resetAll({ state, actorId, now, ids }) {
    for (const duel of openDuels(state)) cancelDuel(state, duel, now, "moderator_reset");
    state.players = [];
    state.rematchLocks = [];
    addEvent(state, "game_reset", now, { actorId });
    return { ok: true, reason: "game_reset", ...ids, resetAllRanks: false };
  },
  resetRound({ state, actorId, now, ids }) {
    state.round = 0;
    addEvent(state, "round_reset", now, { actorId });
    return { ok: true, reason: "round_reset", round: 0, ...ids };
  },
  removePlayer({ state, payload, actorId, now, ids }) {
    const userId = normalizeUserId(payload.userId);
    if (!userId) return { ok: false, reason: "profile_not_found" };
    for (const duel of openDuels(state).filter((item) => duelHasUser(item, userId)))
      cancelDuel(state, duel, now, "player_removed");
    state.players = state.players.filter((p) => p.userId !== userId);
    ids.deletedProfileIds.push(userId);
    addEvent(state, "player_removed", now, { actorId, userId });
    return { ok: true, reason: "player_removed", ...ids };
  },
};

/** What the stream hasn't shown yet for one fighter. */
export type HiddenResult = { elo: number | undefined; wins: number; losses: number; dollars: number };
export function hiddenResults(state: GameState, now: number): Map<string, HiddenResult> {
  const out = new Map<string, HiddenResult>();
  for (const duel of state.duels) {
    // revealAt! : an HP duel has none, and undefined > now is false, so its result counts as shown
    if (duel.status !== "completed" || !(duel.revealAt! > now) || !duel.ratings) continue;
    for (const id of [duel.a, duel.b]) {
      const h = out.get(id) || { elo: duel.ratings[id]?.before, wins: 0, losses: 0, dollars: 0 }; // duels are in order, so the first is the pre-fight Elo
      if (!duel.unrated) h[duel.winnerId === id ? "wins" : "losses"] += 1;
      h.dollars += duel.payout?.[id] || 0;
      out.set(id, h);
    }
  }
  return out;
}

// A profile as the stream has shown it so far.
export function shownProfile<P extends { userId: string; wins: number; losses: number; dollars?: unknown }>(
  profile: P,
  hidden: Map<string, HiddenResult>,
): P {
  const h = profile && hidden.get(profile.userId);
  if (!h || !Number.isInteger(h.elo)) return profile;
  const shown = {
    ...profile,
    elo: h.elo,
    wins: Math.max(0, profile.wins - h.wins),
    losses: Math.max(0, profile.losses - h.losses),
  };
  if (Number.isInteger(profile.dollars)) shown.dollars = Math.max(0, profile.dollars - h.dollars);
  return shown;
}

// Chat clients append invisible characters (U+E0000 tag chars, U+034F, zero-width spaces) to repeated messages.
export const stripInvisible = (text: string): string =>
  text.replace(/[\u{E0000}-\u{E007F}\u034F\u180E\u200B-\u200D\u2060\uFEFF]/gu, "");

export function parseGameCommand(
  text: unknown,
  platform: PlatformId = "twitch",
): { action: string; target: string } | null {
  if (typeof text !== "string") return null;
  const login = platformLoginSource(platform);
  const commands = "duel|challenge|rematch|accept|fight|decline|attack|strike|heavy|heal";
  const match = new RegExp(`^!(${commands})(?:\\s+(@?${login}))?\\s*$`, "i").exec(stripInvisible(text).trim());
  if (!match) return null;
  // group 1 is not optional in the regex
  let action = match[1]!.toLowerCase();
  if (action === "challenge" || action === "fight") action = "duel"; // a bare !fight has no target, so it is null below
  const target = match[2] && action !== "rematch" ? normalizeUsername(match[2], platform) : ""; // !rematch always means the last opponent
  if (action === "duel" && !target) return null;
  return { action, target };
}

// A dashboard save: the fighter's looks and build, and for one off the stage their saved rank and record.
function applyProfile(
  state: GameState,
  profile: ProfileInput,
  now: number,
): { ok: true; profile: Player } | { ok: false; reason: string } {
  const userId = normalizeUserId(profile?.userId);
  const fields = {
    username: normalizeUsername(profile?.username, channelPlatform(state.channel) ?? "twitch"),
    displayName: safeString(profile?.displayName || profile?.username, 48),
    avatar: safeString(profile?.avatar || "player", 64),
    color: cleanColor(profile?.color, "#A78BFA"),
    defaultAbility: cleanAbility(profile?.defaultAbility, "strike"),
    stats: cleanStats(profile?.stats),
    hat: knownHat(profile?.hat) ? profile.hat : "",
    ...packFieldsFromProfile(profile),
    ...cleanCosmetics(profile),
  };
  if (!userId || !fields.username) return { ok: false, reason: "invalid_profile" };
  const existing = player(state, userId);
  const p = existing || defaultProfile(userId, state.config, now);
  if (!existing) {
    for (const key of RANK_KEYS) if (Number.isInteger(profile?.[key])) p[key] = profile[key];
    if (Number.isInteger(profile?.lossStreak)) p.lossStreak = Math.max(0, profile.lossStreak as number);
    if (normalizeUserId(profile?.lastOpponentId)) p.lastOpponentId = normalizeUserId(profile.lastOpponentId);
  }
  // No respec while a challenge or duel is open: the build counts from when the duel starts to its end.
  const build = (x: { stats?: unknown; petBoost?: unknown }): string =>
    JSON.stringify([cleanStats(x.stats), cleanBoost(x.petBoost)]);
  if (existing && hasOpenDuel(state, p.userId) && build(p) !== build(fields)) return { ok: false, reason: "in_duel" };
  const bonus = Number.isInteger(profile?.bonus) ? { bonus: Math.max(0, profile.bonus) } : {};
  Object.assign(p, fields, bonus, { registered: true, lastSeen: now });
  if (!existing && !addPlayer(state, p)) return { ok: false, reason: "active_player_cap" };
  return { ok: true, profile: p };
}

/** What an event handler may note beyond its result: state to persist without a new snapshot, and saved profiles. */
type Step = { now: number; didExpire: boolean; touched: boolean; dirty: string[] };
// A chat message's sender as the reducer seeds them: their saved profile under the name chat shows now.
function chatter(
  event: { username?: string | undefined; displayName?: string | undefined; profile?: ProfileInput | null | undefined },
  userId: string,
): ProfileInput {
  const { username, displayName, profile } = event;
  if (!profile) return { userId, username, displayName };
  return {
    ...profile,
    userId,
    username: username || profile.username,
    displayName: displayName || profile.displayName,
  };
}
// One handler per GameEvent type; a type without one fails tsc here.
const EVENTS: {
  [type in GameEvent["type"]]: (state: GameState, event: Extract<GameEvent, { type: type }>, step: Step) => GameResult;
} = {
  // A subscription was created or found. Chat counts as connected once Twitch reports it enabled (or once its webhook
  // verification has already arrived; the two can race).
  chat_subscription(state, event, step) {
    const subscriptionId = safeString(event.subscriptionId, 100);
    const wasConnected = state.chat.connected;
    // From the test site's local subscription to a real one: fake chat's open duels are cancelled (as on a disconnect),
    // so none expires or finishes into real chat as the bot. Completed ones are skipped by POST /chat (dev_chat).
    if (String(state.chat.subscriptionId || "").startsWith("local-") && realChatSubscription({ subscriptionId })) {
      for (const duel of openDuels(state)) cancelDuel(state, duel, step.now, "chat_disconnected");
      state.queue = [];
    }
    let status = safeString(event.status, 64) || "pending";
    if (subscriptionId && subscriptionId === state.chat.verifiedId) status = "enabled";
    state.chat = {
      ...state.chat,
      subscriptionId,
      status,
      connected: status === "enabled",
      createdAt: Number.isFinite(event.createdAt) ? event.createdAt : step.now,
      revokedReason: "",
      checkedAt: step.now,
      verifiedId: "",
    };
    if (state.chat.connected && !wasConnected) addEvent(state, "chat_connected", step.now);
    else step.touched = true;
    return { ok: true, reason: state.chat.connected ? "chat_connected" : "chat_pending", status };
  },
  chat_verified(state, event, step) {
    const subscriptionId = safeString(event.subscriptionId, 100);
    if (!subscriptionId) return { ok: false, reason: "invalid_event" };
    if (subscriptionId !== state.chat.subscriptionId) {
      state.chat.verifiedId = subscriptionId; // verification beat the create response
      step.touched = true;
      return { ok: true, reason: "chat_verified_early" };
    }
    if (state.chat.connected) return { ok: true, reason: "no_change" };
    state.chat = { ...state.chat, status: "enabled", connected: true, revokedReason: "" };
    addEvent(state, "chat_connected", step.now);
    return { ok: true, reason: "chat_connected" };
  },
  chat_checked(state, _event, step) {
    state.chat.checkedAt = step.now;
    step.touched = true;
    return { ok: true, reason: "chat_checked" };
  },
  chat_disconnected(state, event, { now }) {
    const reason = safeString(event.reason, 64) || "disconnected";
    for (const duel of openDuels(state)) cancelDuel(state, duel, now, "chat_disconnected");
    state.chat = {
      ...state.chat,
      connected: false,
      status: reason,
      subscriptionId: "",
      revokedReason: reason === "disconnected" ? "" : reason,
      checkedAt: now,
      verifiedId: "",
    };
    addEvent(state, "chat_disconnected", now, { reason });
    return { ok: true, reason: "chat_disconnected" };
  },
  command_rejected(state, event, { now }) {
    addEvent(state, "command_rejected", now, {
      userId: normalizeUserId(event.userId),
      command: safeString(event.command, 16) || "other",
      reason: safeString(event.reason, 64),
      ...(Number(event.retryAt) > 0 ? { retryAt: Number(event.retryAt) } : {}),
    });
    return { ok: true, reason: "logged" };
  },
  presence(state, event, { now }) {
    const userId = normalizeUserId(event.userId);
    if (!recentProfile(state, chatter(event, userId), now)) return { ok: false, reason: "active_player_cap" };
    addEvent(state, "player_seen", now, { userId });
    return { ok: true, reason: "presence_updated", userId };
  },
  command(state, event, { now }) {
    const messageId = normalizeUserId(event.messageId || event.id);
    if (!messageId) return { ok: false, reason: "missing_message_id" };
    if (state.appliedMessageIds.includes(messageId)) return { ok: false, reason: "duplicate" };
    state.appliedMessageIds = [...state.appliedMessageIds, messageId].slice(-MAX_APPLIED_MESSAGE_IDS);
    if (!state.chat.connected) return { ok: false, reason: "chat_offline" };
    if (!Number.isFinite(event.timestamp) || now - event.timestamp > 60_000 || event.timestamp - now > 10_000)
      return { ok: false, reason: "stale_command" };
    noteStream(state, event.stream);
    const userId = normalizeUserId(event.userId);
    const parsed = parseGameCommand(event.text, asPlatformId(event.platform));
    const actor = recentProfile(state, chatter(event, userId), now);
    if (!actor) return { ok: false, reason: "active_player_cap" };
    const result = applyCommand(state, event, actor, parsed, now);
    actor.lastSeen = now;
    addEvent(state, "command_seen", now, { userId, command: parsed?.action || "other" });
    return result;
  },
  profile_saved(state, event, step) {
    const applied = applyProfile(state, event.profile || {}, step.now);
    if (applied.ok) {
      step.dirty.push(applied.profile.userId);
      addEvent(state, "profile_saved", step.now, { userId: applied.profile.userId });
    }
    return applied;
  },
  admin(state, event, { now }) {
    const actorId = normalizeUserId(event.actorId);
    if (!actorId) return { ok: false, reason: "unauthorized" };
    // Matched exactly: safeString would trim a padded name into a real action.
    const action = typeof event.action === "string" ? event.action : "";
    if (!Object.hasOwn(ADMIN_ACTIONS, action)) return { ok: false, reason: "unknown_admin_action" };
    const payload = event.payload && typeof event.payload === "object" ? event.payload : event;
    // hasOwn: action is one of the table's own keys
    return ADMIN_ACTIONS[action]!({
      state,
      event,
      payload,
      actorId,
      now,
      ids: { dirtyProfileIds: [], deletedProfileIds: [] },
    });
  },
  tick: (state, event, { now, didExpire }) => {
    if (event.openQueue && openQueued(state, now)) return { ok: true, reason: "queue_turn" };
    return { ok: true, reason: didExpire ? "state_advanced" : "no_change" };
  },
};

export function reduceGame(inputState: StoredState, event: GameEvent, now: number = Date.now()): ReduceOutput {
  const state = normalizeGameState(inputState);
  const beforeRevision = state.revision;
  const step: Step = { now, didExpire: expireState(state, now), touched: false, dirty: [] };
  // Untyped callers (tests, old stored events) can name a type without a handler.
  const handler = Object.hasOwn(EVENTS, String(event?.type))
    ? // each handler takes the event its type names, and event.type picked it
      (EVENTS[event.type] as (state: GameState, event: GameEvent, step: Step) => GameResult)
    : null;
  const result: GameResult = handler ? handler(state, event, step) : { ok: false, reason: "unknown_event" };
  dropDeadQueue(state, now);
  const visible = state.revision !== beforeRevision || step.didExpire;
  return {
    state,
    result,
    changed: visible || step.touched,
    visible,
    // only admin results carry profile id lists
    dirtyProfileIds: [...new Set([...step.dirty, ...(result.dirtyProfileIds || [])])],
    deletedProfileIds: [...new Set(result.deletedProfileIds)],
    rankResetIds: [...new Set(result.rankResetIds)],
    resetAllRanks: Boolean(result.resetAllRanks),
  };
}

/** A stored game state as read back from storage: any field may be missing or out of date. */
type StoredState = { [key: string]: unknown } | null | undefined;
// Stored state as the reducer sees it: defaults filled in, old presets migrated, never the caller's object.
export function normalizeGameState(input: StoredState): GameState {
  const initial = createInitialState(input?.channel || site.defaultChannel);
  const state = { ...initial, ...(input && typeof input === "object" ? clone(input) : {}) };
  state.channel = channelKeyOf(state.channel, site.defaultChannel);
  state.revision = Number.isInteger(state.revision) && state.revision >= 0 ? state.revision : 0;
  state.chat = { ...initial.chat, ...(state.chat && typeof state.chat === "object" ? state.chat : {}) };
  delete state.relay;
  normalizeDuelDay(state);
  // A stored state without its own config gets DEFAULT_CONFIG, not the new-channel values that createInitialState filled in
  state.config = normalizeConfig(input?.config ? state.config : null);
  // The challenge timeout's default rose from 30 s to 60 s on 2026-12-23: a channel still at 30 s moves once
  // (challengeTimeoutSchema 2). It runs before the LEGACY_CONFIG check, which compares against today's default.
  if (state.challengeTimeoutSchema !== 2) {
    if (state.config.challengeTimeoutMs === 30_000) state.config.challengeTimeoutMs = DEFAULT_CONFIG.challengeTimeoutMs;
    state.challengeTimeoutSchema = 2;
  }
  if (state.configVersion === 1 && JSON.stringify(state.config) === JSON.stringify(normalizeConfig(LEGACY_CONFIG)))
    state.config = clone(DEFAULT_CONFIG);
  if (state.priceSchema !== 2) {
    // OLD_PRICES only has Config price keys
    for (const [key, old] of Object.entries(OLD_PRICES) as [keyof typeof OLD_PRICES, number][])
      if (state.config[key] === old) state.config[key] = DEFAULT_CONFIG[key];
    state.priceSchema = 2;
  }
  // Streamer luck's default rose from 25 to 100 on 2026-12-06: a channel still at 25 moves once (lootLuckSchema 2).
  if (state.lootLuckSchema !== 2) {
    if (state.config.lootStreamerLuck === 25) state.config.lootStreamerLuck = DEFAULT_CONFIG.lootStreamerLuck;
    state.lootLuckSchema = 2;
  }
  const list = <T>(value: T[]): T[] => (Array.isArray(value) ? value : []);
  state.players = list(state.players)
    .filter((p) => p && typeof p.userId === "string")
    .slice(-MAX_ACTIVE_PLAYERS);
  state.duels = list(state.duels);
  state.rematchLocks = list(state.rematchLocks);
  state.queue = list(state.queue);
  state.pairPlays = list(state.pairPlays);
  if (state.stream && typeof state.stream.id !== "string") delete state.stream;
  state.events = list(state.events).slice(-MAX_RECENT_EVENTS);
  state.appliedMessageIds = list(state.appliedMessageIds).slice(-MAX_APPLIED_MESSAGE_IDS);
  state.nextDuelId = Number.isInteger(state.nextDuelId) && state.nextDuelId > 0 ? state.nextDuelId : 1;
  state.configVersion = Number.isInteger(state.configVersion) && state.configVersion > 0 ? state.configVersion : 1;
  state.round = Number.isInteger(state.round) && state.round >= 0 ? state.round : 0;
  return state;
}

export function defaultConfig(): Config {
  return clone(DEFAULT_CONFIG);
}

/** The admin and diagnostics view of the chat source. */
export type ChatStatus = {
  connected: boolean;
  source: "twitch" | "";
  status: string;
  subscriptionId: string;
  createdAt: number;
  lastNotificationAt: number;
  lastRevocationReason: string;
  checkedAt: number;
};
/** A Twitch chat subscription, not the test site's local one (local-…). A dead one is cleared (chat_disconnected), so a
 * real id means chat is connected or about to be, and the room may post results, expired challenges and reminders. */
export function realChatSubscription(chat: { subscriptionId?: string | null | undefined }): boolean {
  const id = String(chat.subscriptionId || "");
  return Boolean(id) && !id.startsWith("local-");
}

export function chatStatus(state: { chat?: Partial<GameState["chat"]> | null | undefined }): ChatStatus {
  const chat = state.chat || {};
  const subscriptionId = String(chat.subscriptionId || "");
  return {
    connected: Boolean(chat.connected),
    source: subscriptionId ? "twitch" : "",
    status: String(chat.status || "disconnected"),
    subscriptionId,
    createdAt: Number(chat.createdAt) || 0,
    lastNotificationAt: Number(chat.lastSeen) || 0,
    lastRevocationReason: String(chat.revokedReason || ""),
    checkedAt: Number(chat.checkedAt) || 0,
  };
}
