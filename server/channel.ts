import { DurableObject } from "cloudflare:workers";
import site from "../site.config.js";
import {
  createInitialState,
  hiddenResults,
  normalizeGameState,
  queueNextAt,
  reduceGame,
  shownProfile,
} from "./game.ts";
import { ensureUploadSchema } from "./uploads.ts";
import { ensureRankLogSchema } from "./ranklog.ts";
import { ensureDeveloperSchema, logRoomError, logRoomEvent } from "./developer.ts";
import { ensureSetupSchema, markStep, welcomeFirstOverlay } from "./setup-steps.ts";
import { count, ensureTrackerSchema, noteAlarm, settleCounts, trace } from "./tracker.ts";
import { botDropText } from "./eventsub.ts";
import { checkChannelSubscription, lookupAccountAge, subscriptionCheckDue } from "./chat-adapter.ts";
import { channelPlatform, parseChannelKey } from "./platforms.ts";
import { admitCommand, isCommand, releaseCommand } from "./chat-budget.ts";
import { EVENTSUB_DEDUPE_MS } from "./dedupe.ts";
import { STATS } from "./upgrades.ts";
import { duringWrite } from "./room-kept.ts";
import { ensurePointsSchema } from "./points.ts";
import { ensurePetSchema } from "./pets.ts";
import { ensureBalanceTriggers } from "./balances.ts";
import { ensureSpriteSchema, SPRITE_COLUMNS } from "./sprites.ts";
import { chatEventText, chatHelpText } from "./replies.ts";
import { duelInactivityMs } from "./model.ts";
import type { BossShow, Duel, GameEvent, GameState, LootShow, ReduceOutput, Snapshot } from "./model.ts";
import type { Env } from "./env.ts";
import {
  BOT_REPLIES_PER_30S,
  normalizeProfileRow,
  normalizeUsername,
  PROFILE_COLUMNS,
  errorText,
  RESULT_RETRY_MS,
  safeJsonParse,
  savedLook,
  joinerSpare,
  seededConfig,
  timingSafeEqual,
  upsertProfile,
} from "./room-shared.ts";
import { json } from "./http.ts";
import { sentSecret } from "./internal-key.ts";
import type { BotMessage, ChatOutcome, Look, ProfileRow, ProfileTable } from "./room-shared.ts";
import { route } from "./room-routes.ts";
import {
  botCommand,
  checkAccountAge,
  noteBotSent,
  postExpired,
  botSender,
  lootShow,
  postLootClose,
  postLootOpen,
  postQueueTurn,
  postResults,
  processChatMessage,
  queueHeld,
  sendAsBot,
} from "./room-bot.ts";
import { botMayPost, currentStream, settleDuels, streamNews, syncPetBoosts } from "./room-economy.ts";
import { champion, createCrownTables, forgetCrown } from "./crown.ts";
import { ensureSentrySchema } from "./sentry.ts";
import { ensureFeedbackSchema } from "./feedback.ts";
import { ensureStraySchema, isResetting, noteWrite, strayBlocked, strayMessage } from "./stray-sockets.ts";
import { parkIfOffline, timersParked, unparkForOverlay, unparkIfLive } from "./room-parking.ts";
import { LOOT_LINE_GAP_MS, LOOT_SUMMARY_RETRY_MS, lootRuns } from "./loot.ts";
import { bossDue, bossShow, cancelBoss, initBossTables, postBossClose } from "./room-boss.ts";
import type { pingLimiter } from "./discord.ts";

type BotStatusRow = {
  id: number;
  heard_at: number;
  heard: string;
  sent_at: number;
  sent_total: number;
  failed_at: number;
  failed_total: number;
  failed_reason: string;
  held_at: number;
  held_reason: string;
};
/** What the overlay sockets get: the state, or the saved looks that changed. */
type LiveMessage =
  | (Snapshot & { build: string })
  | { type: "looks"; looks: { [login: string]: Look | null }; reset?: boolean }
  | ({ type: "loot" } & LootShow)
  | ({ type: "boss" } & BossShow);
/** A duel whose result chat may now hear (dueResults): completed, rated and revealed. */
type DueDuel = Duel & { ratings: NonNullable<Duel["ratings"]>; revealAt: number };
/** Any reducer event; the admin fields advance logs are absent on the others. */
type RoomEvent = GameEvent & { actorId?: unknown; actorName?: unknown; note?: unknown };
/** The game_state document as parsed back: any field may be missing or out of date until readState normalizes it. */
type StoredDocument = { channel?: unknown; [field: string]: unknown };
/** A stored document (or a state about to be stored) as readState hands it out for `channel`. */
const normalizedState = (channel: string, stored: StoredDocument | GameState): GameState =>
  normalizeGameState({ ...stored, channel });
const CHANNEL_HEADER = "X-Mini-Channel";
const MAX_LIVE_SOCKETS = 200;
/** How long a snapshot waits for more changes, so a burst of chat commands goes out to overlays as one (broadcast). */
export const LIVE_FLUSH_MS = 100;
const MAX_SOCKETS_PER_CLIENT = 16; // one network (an IPv4 address or an IPv6 /64) can't fill the room and lock OBS out
const MAX_PROTECTED_OVERLAYS = 8; // role=overlay sockets a room keeps when full (a streamer's several OBS sources); extras are viewers
const RESULT_WINDOW_MS = 120000; // a result line not sent within 2 minutes of its reveal is given up
const MAX_EVENTSUB_IDS = 5_000;
const CHAT_CHECK_MS = 60 * 60_000; // the alarm re-checks the Helix subscription at most hourly
const CHAT_PENDING_CHECK_MS = 3 * 60_000; // a subscription still awaiting webhook verification is re-checked sooner
/** The profiles table as a room first creates it; later columns come from addColumns. Exported for tests/ranklog.test.ts. */
export const PROFILES_TABLE =
  "CREATE TABLE IF NOT EXISTS profiles (user_id TEXT PRIMARY KEY, username TEXT NOT NULL, display_name TEXT NOT NULL, avatar TEXT NOT NULL, color TEXT NOT NULL, default_ability TEXT NOT NULL, elo INTEGER NOT NULL, wins INTEGER NOT NULL, losses INTEGER NOT NULL, last_seen INTEGER NOT NULL DEFAULT 0)";

// The key the per-client socket cap counts by: an IPv4 address as it is, an IPv6 address as its /64. One home or server usually holds a whole /64, so counting each IPv6 address apart would let one network take every slot. An IPv4-mapped address (::ffff:a.b.c.d) counts as its IPv4; anything that doesn't parse is kept as sent.
export function clientNetwork(ip: string): string {
  const raw = ip.trim().toLowerCase().slice(0, 64);
  if (!raw.includes(":")) return raw;
  let addr = raw.replace(/%.*$/, ""); // a zone id (fe80::1%eth0) names an interface, not a network
  const v4 = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr);
  if (v4) {
    const b = v4.slice(1).map(Number);
    if (b.some((n) => n > 255)) return raw;
    addr = addr.slice(0, v4.index) + ((b[0]! << 8) | b[1]!).toString(16) + ":" + ((b[2]! << 8) | b[3]!).toString(16);
  }
  const halves = addr.split("::");
  if (halves.length > 2) return raw;
  const groups = (s: string | undefined) => (s ? s.split(":") : []);
  const head = groups(halves[0]),
    tail = groups(halves[1]),
    gap = 8 - head.length - tail.length;
  if (halves.length === 2 ? gap < 1 : gap !== 0) return raw;
  const all = [...head, ...Array<string>(halves.length === 2 ? gap : 0).fill("0"), ...tail];
  if (!all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return raw;
  const n = all.map((g) => parseInt(g, 16));
  if (n.slice(0, 5).every((x) => x === 0) && n[5] === 0xffff)
    return [n[6]! >> 8, n[6]! & 255, n[7]! >> 8, n[7]! & 255].join(".");
  return (
    n
      .slice(0, 4)
      .map((x) => x.toString(16))
      .join(":") + "::/64"
  );
}

function normalizeChannel(value: unknown): string {
  return parseChannelKey(value)?.key || "";
}

// Adds each "name TYPE ..." column the table doesn't have yet.
function addColumns(sql: SqlStorage, table: string, columns: string[]): void {
  const have = sql
    .exec<{ name: string }>(`PRAGMA table_info(${table})`)
    .toArray()
    .map((c) => c.name);
  for (const column of columns)
    if (!have.includes(column.slice(0, column.indexOf(" ")))) sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column}`);
}

function chatCheckDue(state: GameState): number | null {
  return subscriptionCheckDue(state.channel, state.chat, CHAT_CHECK_MS, CHAT_PENDING_CHECK_MS);
}

export class ChannelRoom extends DurableObject<Env> {
  // public, so the room helpers in pets, sprites, uploads and developer can take the room
  declare ctx: DurableObjectState<{}>; // DurableObject's own Props default
  declare env: Env;
  /** Last time each held-duel reason was logged (the duel-limit line's time is in bot_status.duel_limit_at). */
  declare heldLogged: Record<string, number> | undefined;
  declare commandCooldowns: Map<string, number> | undefined;
  /** EventSub Message-Id -> the message's Twitch timestamp (server/dedupe.ts). */
  declare seenMessages: Map<string, number>;
  /** Sentry mode: the chat line ids counted lately, so a redelivered line counts once (server/sentry.ts). */
  declare sentrySeen: Map<string, number> | undefined;
  declare sentryLiveFailedAt?: number;
  /** Sentry rules (server/sentry.ts): recent line hashes per chatter, account-age lookup times, and the Discord ping limiter. */
  declare sentryRepeats: Map<string, { hash: string; at: number }[]> | undefined;
  declare sentryLookups: number[] | undefined;
  declare sentryLimiter: ReturnType<typeof pingLimiter> | undefined;
  declare feedbackLimiter: ReturnType<typeof pingLimiter> | undefined;
  /** Users whose saved look changed and logins whose look went away since the last "looks" push. */
  declare dirtyLooks: Set<string> | undefined;
  declare goneLooks: Set<string> | undefined;
  /** Every saved look changed (a restore): overlays drop what they cached. */
  declare looksReset: boolean;
  /** The pending setTimeout handle (a number in Workers, a Timeout under Node types), 0 once flushed. */
  declare lookFlush: unknown;
  /** The latest state broadcast() was given that hasn't gone to the live sockets yet. */
  declare liveState: GameState | undefined;
  /** The pending snapshot setTimeout handle, 0 once flushed (like lookFlush). */
  declare liveFlush: unknown;
  /** The last snapshot sent to the live sockets, as JSON without serverNow: the same one again is not resent. */
  declare liveSent: string | undefined;
  declare botReplies: number[] | undefined;
  declare liveCache: { at: number; stream: { id: string; startedAt: number } | null } | undefined;
  /** Duel ids whose expired-challenge line went out. */
  declare expiredSaid: Set<string> | undefined;
  declare unsaidSince: number | undefined; // the revision before the first event whose bot line still has to go out
  declare postingResults: Promise<void> | null | undefined;
  /** The alarm this instance last set (null: none), undefined until it sets or clears one. */
  declare alarmAt: number | null | undefined;
  /**
   * The game_state row as this instance last read or wrote it (document null: no row), its parsed form, and readState's
   * normalized state for one channel. Only this object writes game_state, so the cache stays right for its lifetime;
   * undefined until the first read and after a rolled-back transaction.
   */
  declare stateCache:
    | { document: string | null; stored?: StoredDocument | null; state?: { channel: string; value: GameState } }
    | undefined;
  /** True while an alarm that ran only an idle loot timer sets the next one: neither is traced (alarm()). */
  declare quietAlarm: boolean | undefined;

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env);
    // The runtime answers overlays' 20 s "ping" itself, without waking this object (src/served/arena-client.ts).
    if (typeof WebSocketRequestResponsePair === "function")
      ctx.setWebSocketAutoResponse?.(new WebSocketRequestResponsePair("ping", "pong"));
    const sql = this.ctx.storage.sql;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS game_state (id INTEGER PRIMARY KEY CHECK (id = 1), channel TEXT NOT NULL, document TEXT NOT NULL)",
    );
    sql.exec(PROFILES_TABLE);
    const int = (column: string) => column + " INTEGER NOT NULL DEFAULT 0";
    const str = (column: string) => column + " TEXT NOT NULL DEFAULT ''";
    // bonus_points live apart from wins so a rank reset keeps them; upsertProfile never writes them or dollars. style_dollars (channel point rewards) buy looks and build slots, never pets, and !give never moves them.
    addColumns(sql, "profiles", [
      ...STATS.map(int),
      str("hat"),
      str("last_opponent"), // !rematch
      ...["bonus_points", "checkins", "streak", "last_stream_seq", "free_miss_at", "loss_streak"].map(int),
      str("last_stream"),
      int("dollars"),
      int("given_in_stream"),
      str("give_stream"),
      int("style_dollars"),
      ...["pet", "more_pets", "pet_spots"].map(str), // more_pets: the 2nd and 3rd pet ids; pet_spots: each pet's spot, both comma-separated (server/pet-ids.ts)
    ]);
    ensureBalanceTriggers(sql);
    const rolled = ensurePetSchema(sql);
    ensureSpriteSchema(sql);
    for (const [table, columns] of SPRITE_COLUMNS) addColumns(sql, table, columns);
    // Each build slot's loadout is a builds row; the profile columns hold the active one. 0 = account age unknown.
    addColumns(sql, "profiles", [
      ...["recolor", "pet_color", "accessory", "trail", "win_effect", "taunt", "title"].map(str),
      int("build"),
      int("account_created_at"),
      int("account_checked_at"),
    ]);
    sql.exec(
      "CREATE TABLE IF NOT EXISTS builds (user_id TEXT NOT NULL, slot INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (user_id, slot))",
    );
    // Streams with at least one check-in, numbered in order: a streak counts these, so a gap of one seq is one missed stream.
    sql.exec(
      "CREATE TABLE IF NOT EXISTS streams (seq INTEGER PRIMARY KEY, stream_id TEXT NOT NULL UNIQUE, started_at INTEGER NOT NULL)",
    );
    // Sentry mode: who chatted on how many live streams (server/sentry.ts). Its own table, never part of the game state.
    ensureSentrySchema(sql);
    ensureFeedbackSchema(sql);
    ensureStraySchema(sql);
    // Test site only (DEV_TOOLS_TOKEN): a pretend live stream for !checkin. stream_id '' = pretend offline.
    sql.exec(
      "CREATE TABLE IF NOT EXISTS dev_live (id INTEGER PRIMARY KEY CHECK (id = 1), stream_id TEXT NOT NULL, started_at INTEGER NOT NULL)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS checkin_test (id INTEGER PRIMARY KEY CHECK (id = 1), until INTEGER NOT NULL, by_name TEXT NOT NULL)",
    );
    // Test site only (fake chat, devChat): used = 1 once a fake line ran since the last real chat connect; skip_through is that connect's time, and the bot never announces a duel that ended by then (dueResults), so a fake duel's result never reaches real chat. Production never writes it (DEV_TOOLS_TOKEN), so its results are untouched.
    sql.exec(
      "CREATE TABLE IF NOT EXISTS dev_chat (id INTEGER PRIMARY KEY CHECK (id = 1), used INTEGER NOT NULL DEFAULT 0, skip_through INTEGER NOT NULL DEFAULT 0)",
    );
    // The bot's !fray reminder (config.reminderMin): who to post as and where, learned from the bot's last command, and when it's next due.
    sql.exec(
      "CREATE TABLE IF NOT EXISTS bot_reminder (id INTEGER PRIMARY KEY CHECK (id = 1), broadcaster_id TEXT NOT NULL, bot_id TEXT NOT NULL, origin TEXT NOT NULL, next_at INTEGER NOT NULL DEFAULT 0)",
    );
    // results_through: the latest duel revealAt the bot has announced, so a result line goes out once.
    addColumns(sql, "bot_reminder", [int("results_through")]);
    // Loot drops (server/loot.ts): the open window (closes_at, 0 = none), the next automatic drop (next_at, 0 = not set), the
    // open line in flight (opening_at, 0 = none) and a summary chat is still owed (summary, NULL = none; summary_since is when
    // it was owed and summary_next its next try). opened_at is when the last window opened.
    // fake = 1: the window was opened from the test site's fake chat, so its summary is logged, never posted.
    sql.exec(
      "CREATE TABLE IF NOT EXISTS loot_drop (id INTEGER PRIMARY KEY CHECK (id = 1), closes_at INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0)",
    );
    sql.exec("INSERT OR IGNORE INTO loot_drop (id) VALUES (1)");
    addColumns(sql, "loot_drop", [
      "opening_at INTEGER NOT NULL DEFAULT 0",
      "opened_at INTEGER NOT NULL DEFAULT 0",
      "summary TEXT",
      "summary_since INTEGER NOT NULL DEFAULT 0",
      "summary_next INTEGER NOT NULL DEFAULT 0",
      "fake INTEGER NOT NULL DEFAULT 0",
      "parked INTEGER NOT NULL DEFAULT 0", // 1: the channel is offline (room-parking.ts)
    ]);
    // One row per fighter per drop (user_id is the key); emptied when a drop opens.
    sql.exec(
      "CREATE TABLE IF NOT EXISTS loot_roll (user_id TEXT PRIMARY KEY, login TEXT NOT NULL, outcome TEXT NOT NULL, kind TEXT NOT NULL, item_id TEXT NOT NULL, dollars INTEGER NOT NULL, rolled_at INTEGER NOT NULL)",
    );
    // The viewers told no drop is open since the last one opened (one reply each); emptied when a drop opens.
    sql.exec("CREATE TABLE IF NOT EXISTS loot_closed (user_id TEXT PRIMARY KEY)");
    initBossTables(sql);
    sql.exec(
      "CREATE TABLE IF NOT EXISTS bot_commands (name TEXT PRIMARY KEY, reply TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '')",
    );
    sql.exec("CREATE TABLE IF NOT EXISTS bot_counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL DEFAULT 0)");
    // Dollars each mod added with giftDollars today (UTC); older days are cleared on the next gift.
    sql.exec(
      "CREATE TABLE IF NOT EXISTS mod_gifts (actor_id TEXT NOT NULL, day TEXT NOT NULL, amount INTEGER NOT NULL, PRIMARY KEY (actor_id, day))",
    );
    // The bot's health for the admin page and "!fray debug".
    sql.exec(
      "CREATE TABLE IF NOT EXISTS bot_status (id INTEGER PRIMARY KEY CHECK (id = 1), heard_at INTEGER NOT NULL DEFAULT 0, heard TEXT NOT NULL DEFAULT '', sent_at INTEGER NOT NULL DEFAULT 0, sent_total INTEGER NOT NULL DEFAULT 0, failed_at INTEGER NOT NULL DEFAULT 0, failed_total INTEGER NOT NULL DEFAULT 0, failed_reason TEXT NOT NULL DEFAULT '', held_at INTEGER NOT NULL DEFAULT 0, held_reason TEXT NOT NULL DEFAULT '')",
    );
    addColumns(sql, "bot_status", [int("duel_limit_at")]);
    sql.exec("INSERT OR IGNORE INTO bot_status (id) VALUES (1)");
    sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_ci ON profiles(username COLLATE NOCASE)");
    ensureRankLogSchema(sql, Date.now());
    sql.exec(
      "CREATE TABLE IF NOT EXISTS config_history (version INTEGER PRIMARY KEY, config TEXT NOT NULL, actor_id TEXT NOT NULL, at INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '')",
    );
    addColumns(sql, "config_history", [str("actor_name")]);
    ensureUploadSchema(sql);
    createCrownTables(sql);
    ensureDeveloperSchema(sql);
    ensureTrackerSchema(sql);
    ensureSetupSchema(sql);
    ensurePointsSchema(sql);
    // The StreamElements table is retired (chat comes from the PixFray bot only); existing rooms lose it here.
    sql.exec("DROP TABLE IF EXISTS se_settings");
    this.seenMessages = new Map();
    // Legendary pets ensurePetSchema just rolled: fighters on stage take their rolled boost.
    const stored = rolled.length ? this.readStoredState() : null;
    if (typeof stored?.channel === "string") {
      const state = this.readState(stored.channel);
      if (syncPetBoosts(this, state, rolled)) {
        state.revision += 1;
        this.writeState(state);
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    if (!this.authorized(request)) return json({ error: "internal authorization required" }, 403);
    if (request.method !== "GET" && isResetting(this)) return json({ error: "room restarting, try again" }, 503);
    count(this, "requests");
    try {
      return await noteWrite(this, request.method, route(this, request));
    } catch (error) {
      logRoomError(this, error, { path: new URL(request.url).pathname, method: request.method });
      return json({ error: "room error" }, 500);
    } finally {
      settleCounts(this);
    }
  }

  authorized(request: Request): boolean {
    const expected = this.env.INTERNAL_SECRET;
    const received = sentSecret(request);
    if (typeof expected !== "string" || expected.length < 16) return false;
    return timingSafeEqual(received, expected);
  }

  requestChannel(request: Request): string {
    return normalizeChannel(request.headers.get(CHANNEL_HEADER) || this.env.CHANNEL_NAME || site.defaultChannel);
  }

  /** The parsed game_state document (null: no row). Served from stateCache after the first read; a shallow copy. */
  readStoredState(): StoredDocument | null {
    let cache = this.stateCache;
    if (!cache) {
      const row = this.ctx.storage.sql
        .exec<{ channel: string; document: string }>("SELECT channel, document FROM game_state WHERE id = 1")
        .toArray()[0];
      cache = this.stateCache = { document: row ? row.document : null };
    }
    if (cache.document === null) return null;
    if (cache.stored === undefined) cache.stored = safeJsonParse<StoredDocument, null>(cache.document, null);
    return cache.stored && { ...cache.stored };
  }

  /** A fresh copy of the normalized state: the caller may change it freely; only writeState saves it. */
  readState(channel: string): GameState {
    const cached = this.stateCache?.state;
    if (cached && cached.channel === channel) return structuredClone(cached.value);
    const stored = this.readStoredState() ?? seededConfig(this.ctx.storage.sql),
      value = stored ? normalizedState(channel, stored) : createInitialState(channel);
    if (this.stateCache) this.stateCache.state = { channel, value }; // readStoredState just filled it
    return structuredClone(value);
  }

  // The cache takes the saved text only once the SQL write returned; inside room.transaction a throw clears it. It also keeps the state as readState would rebuild it from that text (normalizeGameState copies it through JSON, so undefined and NaN read back as they would from SQLite), so the read after a write skips parsing the text again.
  writeState(state: GameState): void {
    const document = JSON.stringify(state);
    this.ctx.storage.sql.exec(
      "INSERT INTO game_state (id, channel, document) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET channel = excluded.channel, document = excluded.document",
      state.channel,
      document,
    );
    this.stateCache = { document, state: { channel: state.channel, value: normalizedState(state.channel, state) } };
  }

  /** ctx.storage.transactionSync for any work that may call writeState: a throw rolls back and drops the state cache. */
  transaction<T>(fn: () => T): T {
    try {
      return duringWrite(this.ctx, () => this.ctx.storage.transactionSync(fn));
    } catch (error) {
      this.stateCache = undefined;
      throw error;
    }
  }

  advance(channel: string, event: RoomEvent, now: number): ReduceOutput {
    let since = 0;
    const out = this.transaction(() => {
      const state = this.readState(channel);
      since = state.revision;
      if (event.type === "admin" && event.action === "config") this.seedConfigHistory(state);
      const result = reduceGame(state, event, now);
      for (const userId of result.dirtyProfileIds) {
        const profile = result.state.players.find((item) => item.userId === userId);
        if (profile?.registered && !profile.bot) upsertProfile(this, profile);
      }
      if (settleDuels(this, result.state, now) || result.changed) this.writeState(result.state);
      // A rank reset or restore also clears the saved loss run (comeback sync, server/upgrades.ts); otherwise the next chat line reloads it onto the fighter. Only rows that change are written: each costs index and rank log rows too.
      if (result.resetAllRanks) {
        this.ctx.storage.sql.exec(
          "UPDATE profiles SET elo = ?1, wins = 0, losses = 0, loss_streak = 0 WHERE elo IS NOT ?1 OR wins IS NOT 0 OR losses IS NOT 0 OR loss_streak IS NOT 0",
          result.state.config.initialElo,
        );
        this.looksReset = true;
        this.flushLooksSoon();
      }
      for (const userId of result.rankResetIds || []) {
        this.ctx.storage.sql.exec(
          "UPDATE profiles SET elo = ?, wins = 0, losses = 0, loss_streak = 0 WHERE user_id = ?",
          result.state.config.initialElo,
          userId,
        );
        this.lookChanged(userId);
      }
      const set = result.result?.rankSet;
      if (set) {
        this.ctx.storage.sql.exec(
          "UPDATE profiles SET elo = ?, wins = ?, losses = ?, loss_streak = 0 WHERE user_id = ?",
          set.elo,
          set.wins,
          set.losses,
          set.userId,
        );
        this.lookChanged(set.userId);
        logRoomEvent(
          this,
          "command",
          // the /admin route sets both as strings
          `${(event.actorName || event.actorId) as string} restored rank ${set.elo}/${set.wins}/${set.losses} -> ${set.userId}`,
          {
            channel,
            action: "restoreRank",
            ...set,
          },
        );
      }
      for (const userId of result.deletedProfileIds || []) this.deleteProfile(userId);
      if (result.result?.reason === "config_updated")
        this.recordConfigVersion(result.state, event.actorId, event.note || "", now, event.actorName);
      return result;
    });
    // after the commit, so a rolled-back reduce logs nothing it didn't do
    this.traceEvents(channel, out.state, since);
    return out;
  }

  // Each new game event: counted, printed to Workers Logs, and duel and chat events kept in the room log (server/tracker.ts).
  traceEvents(channel: string, state: GameState, since: number): void {
    for (const e of state.events) {
      if (Number(e.id) <= since) continue;
      if (chatEventText(e, String, 0)) this.unsaidSince ??= since;
      count(this, "event_" + e.type);
      if (e.type === "duel_completed") markStep(this, "duel");
      const source = /^(challenge|duel|rank|pair)_/.test(e.type)
        ? "duel"
        : e.type.startsWith("chat_")
          ? "chat"
          : "event";
      trace(this, source, e.type, { channel, ...e }, source !== "event");
    }
  }

  seedConfigHistory(state: GameState): void {
    const n = this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM config_history").toArray()[0]?.n;
    if (!n) this.recordConfigVersion(state, "system", "initial", Date.now());
  }

  recordConfigVersion(state: GameState, actorId: unknown, note: unknown, now: number, actorName: unknown = ""): void {
    const sql = this.ctx.storage.sql,
      version = state.configVersion;
    sql.exec(
      "INSERT OR REPLACE INTO config_history (version, config, actor_id, actor_name, at, note) VALUES (?, ?, ?, ?, ?, ?)",
      version,
      JSON.stringify(state.config),
      String(actorId || "system"),
      String(actorName || ""),
      now,
      note,
    );
    sql.exec("DELETE FROM config_history WHERE version <= ?", version - 200);
  }

  deleteProfile(userId: string): void {
    const { sql } = this.ctx.storage;
    const named = sql.exec<{ username: string }>("SELECT username FROM profiles WHERE user_id = ?", userId).toArray();
    if (named[0]) (this.goneLooks ||= new Set()).add(named[0].username.toLowerCase());
    this.flushLooksSoon();
    for (const t of ["profiles", "owned_items", "builds"]) sql.exec(`DELETE FROM ${t} WHERE user_id = ?`, userId);
    forgetCrown(this, userId);
  }

  lookChanged(userId: unknown): void {
    (this.dirtyLooks ||= new Set()).add(String(userId));
    this.flushLooksSoon();
  }
  flushLooksSoon(): void {
    if (!this.lookFlush)
      this.lookFlush = setTimeout(() => {
        this.lookFlush = 0;
        this.flushLooks();
      }, 0);
  }
  flushLooks(): void {
    const ids = [...(this.dirtyLooks || [])],
      gone = [...(this.goneLooks || [])],
      reset = this.looksReset === true;
    this.dirtyLooks = new Set();
    this.goneLooks = new Set();
    this.looksReset = false;
    if (!ids.length && !gone.length && !reset) return;
    const sockets = this.ctx.getWebSockets("live");
    const channel = sockets
      .map((ws) => {
        try {
          // upgrade() attaches {kind, channel, overlay} to every socket
          return (ws.deserializeAttachment() as { channel?: string } | null)?.channel;
        } catch {
          return "";
        }
      })
      .find(Boolean);
    if (!channel) return;
    const state = this.readState(channel),
      hidden = hiddenResults(state, Date.now()),
      looks: { [login: string]: Look | null } = {};
    // Players on stage are skipped: snapshots carry them, and a masked look must not overwrite them.
    const listed = new Set(state.players.map((p) => p.userId)),
      wanted = ids.filter((id) => !listed.has(id));
    for (const login of gone) looks[login] = null;
    for (let i = 0; i < wanted.length; i += 50) {
      const part = wanted.slice(i, i + 50);
      const rows = this.ctx.storage.sql
        .exec<ProfileRow>(
          `SELECT ${PROFILE_COLUMNS} FROM profiles WHERE user_id IN (${part.map(() => "?").join(",")})`,
          ...part,
        )
        .toArray();
      for (const row of rows) {
        const p = shownProfile(normalizeProfileRow(row, state.config), hidden);
        if (p) looks[p.username.toLowerCase()] = savedLook(p);
      }
    }
    if (!reset && !Object.keys(looks).length) return;
    this.sendLive({ type: "looks", looks, ...(reset ? { reset: true } : {}) }, sockets);
  }

  publicState(state: GameState): Snapshot & { build: string } {
    return {
      type: "snapshot",
      channel: state.channel,
      revision: state.revision,
      paused: !state.chat.connected || !state.config.enabled,
      chat: {
        connected: Boolean(state.chat.connected),
        lastSeen: Number(state.chat.lastSeen) || 0,
        status: String(state.chat.status || "disconnected"),
        bot: this.botSource(state),
        local: String(state.chat.subscriptionId || "").startsWith("local-"),
      },
      config: state.config,
      configVersion: state.configVersion,
      round: state.round,
      players: state.players.map(({ lossStreak: _hidden, ...profile }) => profile), // comeback sync stays hidden
      duels: state.duels.map((duel) => ({ ...duel })),
      events: state.events.slice(-50).map((event) => ({ ...event })),
      build: String(this.env?.CF_VERSION_METADATA?.id || ""), // overlays reload themselves when a new deploy lands
      serverNow: Date.now(), // lets overlays on a PC with a wrong clock convert event times (arena-client.js)
      loot: lootShow(this, state.config),
      boss: bossShow(this),
      crown: { championId: champion(this, Date.now())?.userId ?? "" },
    };
  }

  async upgrade(request: Request, kind: string, channel: string, overlay = false): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return json({ error: "websocket upgrade required" }, 426);
    const ip = request.headers.get("X-Mini-Client-Ip"),
      clientTag = ip ? "ip:" + clientNetwork(ip) : null;
    const refused = clientTag && strayBlocked(this, clientTag, Date.now());
    if (refused || (clientTag && this.ctx.getWebSockets(clientTag).length >= MAX_SOCKETS_PER_CLIENT)) {
      return json({ error: "too many overlay connections from this network" }, 429);
    }
    const live = this.ctx.getWebSockets("live").filter((ws) => ws.readyState === WebSocket.OPEN);
    // Only the first MAX_PROTECTED_OVERLAYS role=overlay sockets are protected; any others connect as viewer sockets.
    const protectedOverlay = overlay && this.ctx.getWebSockets("overlay").length < MAX_PROTECTED_OVERLAYS;
    if (live.length >= MAX_LIVE_SOCKETS) {
      // Full: joinerSpare picks the socket to drop, or refuses. Protected overlays (OBS sources) are never dropped.
      const overlays = new Set(this.ctx.getWebSockets("overlay"));
      const spare = joinerSpare(this.ctx, live, overlays, { tag: clientTag, overlay, protectedSlot: protectedOverlay });
      if (!spare) return json({ error: "room full" }, 503);
      try {
        spare.close(1013, "room full");
      } catch {}
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [
      kind,
      ...(clientTag ? [clientTag] : []),
      ...(protectedOverlay ? ["overlay"] : []),
    ]); // "overlay": a protected OBS browser source, counted for /admin
    server.serializeAttachment({ kind, channel, overlay });
    const result = this.advance(channel, { type: "tick" }, Date.now());
    server.send(JSON.stringify(this.publicState(result.state))); // a new socket never waits for the coalesced send
    if (overlay) welcomeFirstOverlay(this, server, result.state);
    // A snapshot still waiting would be older than the one this socket just got: the others get this one instead.
    if (result.changed || this.liveState) this.broadcast(result.state);
    if (protectedOverlay) await unparkForOverlay(this, channel, Date.now());
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket): Promise<void> {
    // Overlay sockets are read-only snapshots. "ping" never reaches here: the auto-response in the constructor answers it.
    count(this, "ws_messages");
    await strayMessage(this, ws, Date.now());
  }

  async eventsub(channel: string, msg: BotMessage, origin = ""): Promise<Response> {
    const now = Date.now();
    const id = String(msg.messageId || "").slice(0, 100);
    if (!id) return json({ error: "messageId required" }, 400);
    // Both dedupe layers age from the message's own Twitch timestamp, the number the Worker's acceptance check read (server/dedupe.ts). server/eventsub.ts always forwards it; a call that carries none (a test or a hand-made internal one) ages from arrival.
    const stamp = Number(msg.timestamp);
    const at = Number.isFinite(stamp) && stamp > 0 ? stamp : now;
    for (const [key, seen] of this.seenMessages) {
      // insertion order is arrival order; a stamp up to the skew limit in the future only delays its turn
      if (now - seen <= EVENTSUB_DEDUPE_MS && this.seenMessages.size <= MAX_EVENTSUB_IDS) break;
      this.seenMessages.delete(key);
    }
    const kind = String(msg.messageType || "");
    // Commands are limited (server/chat-budget.ts) and deduped durably in SQLite, so a redelivery after a restart or to
    // another isolate is ignored too; other lines only in memory (server/dedupe.ts).
    const durable = kind === "notification" && isCommand(this, channel, msg, now);
    if (kind !== "webhook_callback_verification") {
      const no = durable ? admitCommand(this, msg, id, at, now) : this.seenMessages.has(id) ? "duplicate" : "";
      if (no) return json(no === "duplicate" ? { ok: true, duplicate: true } : { ok: true, reason: no, reply: "" });
      this.seenMessages.set(id, at);
    }
    try {
      const out = await this.handleEventsub(channel, msg, origin, kind, now);
      if (kind === "notification") this.ctx.waitUntil(unparkIfLive(this, channel, now, "wake:chat")); // never throws
      return out;
    } catch (error) {
      if (durable) releaseCommand(this, msg, id, now);
      throw error;
    } // a failed message may be redelivered
  }

  async handleEventsub(channel: string, msg: BotMessage, origin: string, kind: string, now: number): Promise<Response> {
    const subscriptionId = String(msg.subscription?.id || "");
    count(this, msg.bot === true ? "eventsub_bot" : "eventsub_" + (kind || "unknown"));
    if (kind !== "notification")
      trace(this, "chat", "eventsub " + (kind || "unknown"), {
        channel,
        subscriptionId: subscriptionId.slice(0, 64),
        status: String(msg.subscription?.status || ""),
      });
    else {
      // every chat line, to Workers Logs only: the first word (a command name) and who, never the whole line
      const text = String(msg.event?.message?.text || "");
      trace(
        this,
        "chat",
        "heard",
        {
          channel,
          via: msg.bot === true ? "bot" : origin || "eventsub",
          user: normalizeUsername(msg.event?.chatter_user_login, channelPlatform(channel) ?? "twitch") || "?",
          first: text.trim().startsWith("!") ? text.trim().split(/\s+/)[0]!.slice(0, 32) : "", // split always has one item
          length: text.length,
        },
        false,
      );
    }
    let result: ChatOutcome;
    if (kind === "webhook_callback_verification")
      result = this.advance(channel, { type: "chat_verified", subscriptionId }, now);
    else if (kind === "revocation") {
      if (!subscriptionId || subscriptionId !== this.readState(channel).chat.subscriptionId)
        return json({ ok: true, ignored: true });
      result = this.advance(
        channel,
        { type: "chat_disconnected", reason: String(msg.subscription?.status || "revoked") },
        now,
      );
      cancelBoss(this, channel);
    } else if (kind === "notification" && msg.bot === true) return botCommand(this, channel, msg, origin);
    else if (kind === "notification") {
      await checkAccountAge(this, msg.event?.chatter_user_id);
      result = processChatMessage(
        this,
        channel,
        msg,
        now,
        await streamNews(this, channel, msg.event?.message?.text, now),
      );
    } else return json({ ok: true, ignored: true });
    if (result.visible) this.broadcast(result.state);
    if (result.changed) await this.scheduleAlarm(result.state);
    return json({ ok: Boolean(result.result?.ok), reason: String(result.result?.reason || "") });
  }

  // A connected PixFray chat bot (test site, CHAT_BOT=1): an EventSub subscription that reads chat as the bot account.
  botSource(state: GameState): boolean {
    const id = state.chat.subscriptionId;
    return this.env?.CHAT_BOT === "1" && state.chat.connected && Boolean(id) && !id.startsWith("local-");
  }

  botStatus() {
    const r: Partial<BotStatusRow> =
      this.ctx.storage.sql.exec<BotStatusRow>("SELECT * FROM bot_status WHERE id = 1").toArray()[0] || {};
    return {
      heardAt: r.heard_at || 0,
      heard: r.heard || "",
      sentAt: r.sent_at || 0,
      sent: r.sent_total || 0,
      failedAt: r.failed_at || 0,
      failed: r.failed_total || 0,
      failedReason: r.failed_reason || "",
      failedText: r.failed_reason ? botDropText(r.failed_reason) : "",
      heldAt: r.held_at || 0,
      heldReason: r.held_reason || "",
      recent: (this.botReplies || []).filter((at) => Date.now() - at < 30000).length,
      cap: BOT_REPLIES_PER_30S,
    };
  }

  lookupAccount(userId: string): Promise<number> {
    return lookupAccountAge(this.env, userId);
  }

  // After a finished duel the stored profiles must match the game state, or the next command undoes the result.
  checkSavedProfiles(state: GameState, duelId: string | undefined): void {
    const duel = state.duels.find((d) => d.id === duelId);
    for (const id of duel ? [duel.a, duel.b] : []) {
      const p = state.players.find((x) => x.userId === id);
      if (!p?.registered || p.bot) continue; // the PixFray bot has no saved profile
      const row = this.ctx.storage.sql
        .exec<Pick<ProfileTable, "elo" | "wins" | "losses">>(
          "SELECT elo, wins, losses FROM profiles WHERE user_id = ?",
          id,
        )
        .toArray()[0];
      if (!row || row.elo !== p.elo || row.wins !== p.wins || row.losses !== p.losses) {
        logRoomEvent(this, "warn", `profile for ${p.username} not saved after ${duelId}`, {
          channel: state.channel,
          userId: id,
          game: { elo: p.elo, wins: p.wins, losses: p.losses },
          saved: row || null,
        });
      }
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, "Socket error");
    } catch {}
  }

  // Snapshots are coalesced: the first change starts a LIVE_FLUSH_MS wait, later ones only replace the state, and the
  // flush sends the latest once. A burst of chat commands costs one send per socket instead of one per command.
  broadcast(state: GameState): void {
    this.liveState = state;
    if (!this.liveFlush)
      this.liveFlush = setTimeout(() => {
        this.liveFlush = 0;
        this.flushLive();
      }, LIVE_FLUSH_MS);
  }

  // Sends the waiting snapshot now, unless it is the same as the last one sent (serverNow aside).
  flushLive(): void {
    if (this.liveFlush) {
      clearTimeout(this.liveFlush as number); // the handle broadcast() got from setTimeout
      this.liveFlush = 0;
    }
    const state = this.liveState;
    if (!state) return;
    this.liveState = undefined;
    const { serverNow, ...rest } = this.publicState(state),
      same = JSON.stringify(rest);
    if (same === this.liveSent) return;
    this.liveSent = same;
    // serverNow goes last, so the text without it is the comparison key and the whole frame costs one stringify
    this.sendText(same.slice(0, -1) + ',"serverNow":' + serverNow + "}", this.ctx.getWebSockets("live"));
  }

  // Looks and loot pushes go out at once, after any snapshot still waiting: a push never overtakes the state it follows.
  sendLive(message: LiveMessage, sockets = this.ctx.getWebSockets("live")): void {
    if (message.type !== "snapshot") this.flushLive();
    this.sendText(JSON.stringify(message), sockets);
  }

  sendText(text: string, sockets: WebSocket[]): void {
    for (const ws of sockets) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      try {
        ws.send(text);
      } catch {}
    }
  }

  // Every time the room has work to do, with why. scheduleAlarm sets the earliest; alarm() names the ones it ran for.
  alarmDue(state: GameState, now: number): { at: number; why: string }[] {
    const due: { at: number; why: string }[] = [];
    const chatDue = chatCheckDue(state);
    if (chatDue !== null) due.push({ at: chatDue, why: "chat_check" });
    for (const duel of state.duels) {
      if (duel.status === "pending") due.push({ at: duel.expiresAt + 1, why: "challenge_expiry" });
      else if (duel.status === "active" && duel.lastActionAt !== undefined)
        due.push({
          at: duel.lastActionAt + duelInactivityMs(state.config, duel) + 1,
          why: "duel_inactivity",
        });
    }
    for (const profile of state.players) if (profile.respawnAt > 0) due.push({ at: profile.respawnAt, why: "respawn" });
    for (const lock of state.rematchLocks) due.push({ at: lock.until, why: "rematch_lock" });
    if (this.botSource(state) && state.config.botEnabled !== false)
      for (const { status, revealAt } of state.duels)
        if (status === "completed" && revealAt !== undefined && revealAt > now)
          due.push({ at: revealAt + 1, why: "result_reveal" });
    if (this.dueResults(state, now).length) due.push({ at: now + RESULT_RETRY_MS, why: "result_retry" }); // one that couldn't go out yet
    const retry = state.queue.length && queueHeld(this, state, now) ? RESULT_RETRY_MS : 0;
    const turn = queueNextAt(state, now, retry);
    if (turn !== null) due.push({ at: turn, why: "queue" });
    if (this.unsaidSince !== undefined) due.push({ at: now, why: "unsaid" });
    const reminder = this.reminderDue(state);
    if (reminder && !timersParked(this)) due.push({ at: reminder, why: "reminder" });
    for (const at of this.lootDue(state, now)) due.push({ at, why: "loot" });
    for (const at of bossDue(this)) due.push({ at, why: "boss" });
    return due;
  }

  async scheduleAlarm(state: GameState): Promise<void> {
    const now = Date.now(),
      due = this.alarmDue(state, now);
    if (!due.length) {
      if (this.alarmAt === null) return; // already cleared: deleteAlarm again would only cost a storage call
      trace(this, "alarm", "cleared", { channel: state.channel });
      this.alarmAt = null;
      try {
        await this.ctx.storage.deleteAlarm();
      } catch (error) {
        this.alarmAt = undefined;
        throw error;
      }
      return;
    }
    const next = due.reduce((a, b) => (b.at < a.at ? b : a)),
      at = Math.max(now + 1, next.at);
    // Same target as this instance last set: setAlarm again would write a row for nothing (alarm() resets alarmAt).
    if (at === this.alarmAt) return;
    // traced only when the target moves; the same alarm set again by every command would flood the log
    if (!(this.quietAlarm && (next.why === "loot" || timersParked(this))))
      trace(this, "alarm", "set " + next.why, { channel: state.channel, inMs: at - now, due: due.length });
    this.alarmAt = at; // before the await, so a schedule while this one is in flight sees it
    try {
      await this.ctx.storage.setAlarm(at);
    } catch (error) {
      this.alarmAt = undefined; // not set after all: the next schedule must write
      throw error;
    }
  }

  // What escapes the per-step guards is logged too, then thrown on so the runtime retries the alarm.
  async alarm(): Promise<void> {
    try {
      await this.runAlarm();
    } catch (error) {
      logRoomError(this, error, { path: "alarm:uncaught", method: "ALARM" });
      throw error;
    }
  }

  // Errors are logged (owner diagnostics) and the next alarm is always set, so one failure can't stall result lines.
  async runAlarm(): Promise<void> {
    this.alarmAt = undefined; // the runtime cleared the alarm that just fired
    const row = this.readStoredState();
    if (!row) return;
    const channel = normalizeChannel(row.channel);
    if (!channel) return;
    // why it ran, from the state itself: a woken room has none of the reasons scheduleAlarm saw
    const now = Date.now(),
      ran = this.alarmDue(this.readState(channel), now).filter((d) => d.at <= now);
    const reasons = [...new Set(ran.map((d) => d.why))],
      lateMs = ran.length ? now - Math.min(...ran.map((d) => d.at)) : null;
    // An offline channel's loot timer wakes the room every few minutes for nothing; that run is traced only if it acted,
    // so it can't crowd the alarm log's daily store cap.
    const lootOnly = reasons.length === 1 && reasons[0] === "loot";
    noteAlarm(this, reasons, lateMs, channel, lootOnly);
    // Each step is guarded on its own, so a failing tick or chat check can't stop the result lines after it.
    const since = this.readState(channel).revision;
    try {
      let result = this.advance(channel, { type: "tick" }, Date.now());
      if (result.changed) this.broadcast(result.state);
      const state = result.state;
      const chatDue = chatCheckDue(state);
      if (chatDue !== null && Date.now() >= chatDue) {
        // Only a definite answer disconnects (missing, failed or revoked); a failed Helix call just waits for the next check.
        // A subscription still pending verification stays pending; one that failed verification is recorded as such.
        const status = await checkChannelSubscription(this.env, channel, state.chat.subscriptionId);
        const subscriptionId = state.chat.subscriptionId;
        if (this.readState(channel).chat.subscriptionId === subscriptionId) {
          const event: GameEvent =
            status === "enabled" && !state.chat.connected
              ? { type: "chat_verified", subscriptionId }
              : !status || status === "enabled" || status === "webhook_callback_verification_pending"
                ? { type: "chat_checked" }
                : { type: "chat_disconnected", reason: status === "missing" ? "subscription_missing" : status };
          result = this.advance(channel, event, Date.now());
          if (event.type === "chat_disconnected") cancelBoss(this, channel);
          let visible = result.visible;
          if (event.type === "chat_verified") {
            result = this.advance(channel, { type: "chat_checked" }, Date.now());
            visible ||= result.visible;
          }
          if (visible) this.broadcast(result.state);
        }
      }
    } catch (error) {
      logRoomError(this, error, { path: "alarm:advance", method: "ALARM" });
    }
    try {
      await postExpired(this, channel, since);
    } catch (error) {
      logRoomError(this, error, { path: "alarm:expired", method: "ALARM" });
    }
    try {
      await postResults(this, channel, Date.now());
    } catch (error) {
      logRoomError(this, error, { path: "alarm:results", method: "ALARM" });
    }
    try {
      await postQueueTurn(this, channel, Date.now());
    } catch (error) {
      logRoomError(this, error, { path: "alarm:queue", method: "ALARM" });
    }
    await unparkIfLive(this, channel, Date.now(), "alarm:unpark");
    try {
      await this.postReminder(channel, Date.now());
    } catch (error) {
      logRoomError(this, error, { path: "alarm:reminder", method: "ALARM" });
    }
    try {
      await postBossClose(this, channel, Date.now(), botSender(this)?.origin || "");
    } catch (error) {
      logRoomError(this, error, { path: "alarm:boss", method: "ALARM" });
    }
    const acted = await this.postLoot(channel, Date.now());
    await parkIfOffline(this, channel, reasons, Date.now());
    if (lootOnly && acted) trace(this, "alarm", "ran loot", { channel, reasons, lateMs });
    this.quietAlarm = lootOnly && !acted;
    try {
      await this.scheduleAlarm(this.readState(channel));
    } finally {
      this.quietAlarm = false;
    }
    settleCounts(this, true);
  }

  dueResults(state: GameState, now: number): DueDuel[] {
    if (!this.botSource(state)) return [];
    const sql = this.ctx.storage.sql,
      row = sql.exec<{ results_through: number }>("SELECT results_through FROM bot_reminder WHERE id = 1").toArray()[0];
    if (!row) return [];
    // With the bot off, results are skipped for good, so turning it back on doesn't post a backlog.
    if (state.config.botEnabled === false) {
      if (row.results_through < now) sql.exec("UPDATE bot_reminder SET results_through = ? WHERE id = 1", now);
      return [];
    }
    // Fake chat's duels, ended by the real chat connect that followed them (dev_chat), are never announced.
    const fakeThrough =
      sql.exec<{ skip_through: number }>("SELECT skip_through FROM dev_chat WHERE id = 1").toArray()[0]?.skip_through ||
      0;
    // read as due: the filter drops a duel without ratings, and one without revealAt compares false
    return (state.duels as DueDuel[])
      .filter(
        (d) =>
          d.status === "completed" &&
          d.ratings &&
          !(fakeThrough && (Number(d.endedAt) || 0) <= fakeThrough) &&
          d.revealAt > row.results_through &&
          d.revealAt <= now &&
          now - d.revealAt < RESULT_WINDOW_MS,
      )
      .sort((x, y) => x.revealAt - y.revealAt);
  }

  // When the next !fray reminder is due, or 0: only with the bot connected, a known bot account, the bot on and config.reminderMin > 0.
  // The first one comes a full interval after the reminder is turned on (or the room first sees the bot).
  reminderDue(state: GameState, now = Date.now()): number {
    const every = Number(state.config.reminderMin) || 0,
      sql = this.ctx.storage.sql;
    const row = sql.exec<{ next_at: number }>("SELECT next_at FROM bot_reminder WHERE id = 1").toArray()[0];
    if (!row) return 0;
    if (!every || !this.botSource(state) || state.config.botEnabled === false) {
      if (row.next_at) sql.exec("UPDATE bot_reminder SET next_at = 0 WHERE id = 1");
      return 0;
    }
    const latest = now + every * 60000;
    if (!row.next_at || row.next_at > latest) {
      sql.exec("UPDATE bot_reminder SET next_at = ? WHERE id = 1", latest);
      return latest;
    }
    return row.next_at;
  }

  // Posts the reminder as the bot when it's due and Twitch says the channel is live. Offline, it just waits another interval.
  async postReminder(channel: string, now: number): Promise<void> {
    const state = this.readState(channel),
      due = this.reminderDue(state, now);
    if (!due || now < due || timersParked(this)) return;
    const sql = this.ctx.storage.sql,
      row = sql
        .exec<{ broadcaster_id: string; bot_id: string; origin: string }>(
          "SELECT broadcaster_id, bot_id, origin FROM bot_reminder WHERE id = 1",
        )
        .toArray()[0]!; // reminderDue answers 0 without the row
    sql.exec("UPDATE bot_reminder SET next_at = ? WHERE id = 1", now + state.config.reminderMin * 60000);
    try {
      if (!(await currentStream(this, channel, now)) || !(await botMayPost(this, channel))) return;
      // The bot's timed reminder (config.reminderMin): the !fray line, which already lists the other commands.
      const text = chatHelpText({ origin: row.origin, channel, compact: state.config.botCompact });
      const { out } = await sendAsBot(this, row, text, channel);
      if (out.sent) logRoomEvent(this, "command", "bot reminder sent", { channel, via: "reminder" });
      noteBotSent(this, channel, [out], "reminder");
    } catch (error) {
      noteBotSent(this, channel, [{ sent: false, reason: errorText(error) }], "reminder");
    }
  }

  // When the loot timers are next due: the open window's close (closes_at), the next try at a summary chat is owed (summary_next)
  // and the next automatic drop (next_at). next_at is set one interval out the first time, and only while the channel runs
  // drops, the bot is connected and on, and lootEveryMin > 0.
  lootDue(state: GameState, now: number): number[] {
    const sql = this.ctx.storage.sql;
    const row = sql
      .exec<{ closes_at: number; next_at: number; summary: string | null; summary_next: number }>(
        "SELECT closes_at, next_at, summary, summary_next FROM loot_drop WHERE id = 1",
      )
      .toArray()[0];
    if (!row) return [];
    const due = row.closes_at ? [row.closes_at] : [];
    if (row.summary !== null) due.push(row.summary_next);
    const every = Number(state.config.lootEveryMin) || 0;
    if (!every || !lootRuns(this.env, state.channel) || !this.botSource(state) || state.config.botEnabled === false) {
      if (row.next_at) sql.exec("UPDATE loot_drop SET next_at = 0 WHERE id = 1");
      return due;
    }
    if (timersParked(this)) return due;
    const at = now + every * 60000;
    // A shorter interval applies now: a drop already set further out than one interval moves in.
    if (row.next_at && row.next_at <= at) return [...due, row.next_at];
    sql.exec("UPDATE loot_drop SET next_at = ? WHERE id = 1", at);
    return [...due, at];
  }

  // Closes an open loot window (posts its summary, or keeps it owed until Twitch takes it) and runs the automatic drop when
  // it's due. Each timer is moved before its await, so an alarm can't run the same step twice. True when it did anything.
  async postLoot(channel: string, now: number): Promise<boolean> {
    let summarySent = false;
    try {
      summarySent = await postLootClose(this, channel, now);
    } catch (error) {
      logRoomError(this, error, { path: "alarm", method: "ALARM" });
      // An owed summary whose send threw waits for its next try, so the alarm isn't set in the past again.
      this.ctx.storage.sql.exec(
        "UPDATE loot_drop SET summary_next = ? WHERE id = 1 AND summary IS NOT NULL AND summary_next <= ?",
        now + LOOT_SUMMARY_RETRY_MS,
        now,
      );
    }
    const every = Number(this.readState(channel).config.lootEveryMin) || 0;
    const row = this.ctx.storage.sql
      .exec<{ next_at: number }>("SELECT next_at FROM loot_drop WHERE id = 1")
      .toArray()[0];
    if (!every || !row?.next_at || now < row.next_at || timersParked(this)) return summarySent;
    this.ctx.storage.sql.exec("UPDATE loot_drop SET next_at = ? WHERE id = 1", now + every * 60000);
    // A summary and an open line in one alarm go out about a second apart, as the room's other lines do.
    if (summarySent) await new Promise((resolve) => setTimeout(resolve, LOOT_LINE_GAP_MS));
    try {
      return (await postLootOpen(this, channel, now)) || summarySent;
    } catch (error) {
      logRoomError(this, error, { path: "alarm", method: "ALARM" });
      return true;
    }
  }
}
