import {
  chatStatus,
  defaultConfig,
  hiddenResults,
  parseGameCommand,
  realChatSubscription,
  reduceGame,
  shownProfile,
} from "./game.ts";
import { customUsage, handleRoomAssets } from "./uploads.ts";
import type { CatalogEntry } from "./uploads.ts";
import { rankBefore } from "./ranklog.ts";
import { leaderboard, onStage } from "./room-leaderboard.ts";
import { crownBoard, crownOut, setCrownOut } from "./crown.ts";
export { leaderboard } from "./room-leaderboard.ts";
import { handleRoomDeveloper, logRoomEvent } from "./developer.ts";
import { cleanStats, hatUnlocked, knownHat, upgradeRules, validStats } from "./upgrades.ts";
import { handleRoomPoints, pointsView } from "./points.ts";
import { handleRoomPets, MAX_PET_SLOTS, petCatalog, petSlotPrice } from "./pets.ts";
import { resolvePetPack } from "./pet-pack.ts";
import { handleRoomSprites, removeDevSprites, seedDevSprite, spriteCatalog } from "./sprites.ts";
import type { SpriteHooks } from "./sprites.ts";
import {
  buildOf,
  COSMETIC_FIELDS,
  COSMETIC_KINDS,
  cosmeticCatalog,
  cosmeticItem,
  MAX_BUILDS,
  slotPrice,
} from "./cosmetics.ts";
import { setDevLive, unparkIfLive } from "./room-parking.ts";
import { chatReplyText } from "./replies.ts";
import {
  isObject,
  parseBotSent,
  parseCheckinTest,
  parseDevChat,
  parseDevLive,
  parseProfileInput,
  parseRoomAdminBody,
  parseRoomEventsub,
  parseSentryChat,
  parseSentryForget,
  parseSentrySettings,
} from "./parse.ts";
import type { ActorRole, DevChat, Parsed, ProfileInput } from "./parse.ts";
import { legacyCommandReply } from "./bot-words.ts";
import { channelPlatform, isValidPlatformLogin } from "./platforms.ts";
import { claimMessage, releaseMessage } from "./dedupe.ts";
import { recordSentryChat, sentryForget, sentryList, sentrySettings, setSentrySettings } from "./sentry.ts";
import { feedbackList } from "./feedback.ts";
import type { AdminEvent, Cosmetics, GameEvent, GameState, Player } from "./model.ts";
import {
  getProfile,
  MAX_DOLLARS,
  normalizeProfileRow,
  looksLogins,
  normalizeUsername,
  own,
  packAfterDelete,
  petWorn,
  PROFILE_COLUMNS,
  randomHex,
  safeJsonParse,
  savedLook,
  upsertProfile,
  unstreaked,
  validUserId,
} from "./room-shared.ts";
import { json, refuse } from "./http.ts";
import { overlayProgress, replayWelcome } from "./setup-steps.ts";
import type { BotMessage, JsonObject, Look, ProfileRow, SavedProfile } from "./room-shared.ts";
import {
  botCommand,
  botCommands,
  checkAccountAge,
  editBotCommands,
  noteBotSent,
  processChatMessage,
  QUICK_COMMANDS,
} from "./room-bot.ts";
import {
  builds,
  buildSlots,
  buy,
  checkinTest,
  giftDollars,
  owned,
  ownsItem,
  petSlots,
  reroll,
  resetPair,
  streamNews,
} from "./room-economy.ts";
import type { ChannelRoom } from "./channel.ts";

type ConfigHistoryRow = {
  version: number;
  config: string;
  actorId: string;
  actorName: string;
  at: number;
  note: string;
};
type SaveResult =
  | { ok: false; reason: string | undefined; status?: number }
  | { ok: true; profile: SavedProfile; state: GameState };
/** What every room route gets: the request, its URL, the path without trailing slashes and the checked channel. */
type Ctx = { request: Request; url: URL; path: string; channel: string };
type Handler = (room: ChannelRoom, ctx: Ctx) => Response | Promise<Response>;
type BodyHandler<T> = (room: ChannelRoom, ctx: Ctx, body: T) => Response | Promise<Response>;
type AdminAsk = {
  channel: string;
  action: string;
  actorId: string;
  actorName: string;
  actorRole: ActorRole;
  payload: JsonObject;
};
const USER_HEADER = "X-Mini-User-Id";
const MAX_CONFIG_HISTORY = 50;
const CHECKIN_TEST_MS = 15 * 60_000; // check-in test mode switches itself off after this
const EXPORT_TABLES = [
  "game_state",
  "profiles",
  "config_history",
  "custom_characters",
  "builds",
  "streams",
  "custom_pets",
  "owned_items",
  "viewer_sprites",
  "crown_points",
  "crown_out",
];
const SHOP_STATUS = {
  no_fighter: 404,
  ...Object.fromEntries(
    ["not_enough", "owned", "max_slots", "max_pet_slots", "price_changed", "rerolled", "in_duel"].map((r) => [r, 409]),
  ),
};
const PROFILE_STATUS = { profile_not_found: 404 };
const GIFT_STATUS = { ...PROFILE_STATUS, self_gift: 403, gift_daily_limit: 429 };

function withBody(handler: BodyHandler<JsonObject>): Handler {
  return async (room, ctx) => {
    if (Number(ctx.request.headers.get("content-length") || 0) > 16 * 1024)
      return json({ error: "request body too large" }, 400);
    let value: unknown;
    try {
      value = await ctx.request.json();
    } catch {
      return json({ error: "invalid JSON" }, 400);
    }
    return isObject(value) ? handler(room, ctx, value) : json({ error: "JSON object required" }, 400);
  };
}
function parsed<T>(parse: (body: JsonObject) => Parsed<T>, handler: BodyHandler<T>): Handler {
  return withBody((room, ctx, body) => {
    const out = parse(body);
    return out.ok ? handler(room, ctx, out.value) : json({ error: out.error }, 400);
  });
}
const notFound = () => new Response("Not found", { status: 404 });
// Test site only (worker dev token): elsewhere the route doesn't exist, whatever the body.
function devOnly(handler: Handler): Handler {
  return (room, ctx) => (room.env?.DEV_TOOLS_TOKEN ? handler(room, ctx) : notFound());
}
// A failed result also carries its reason as `error`, with the status mapped for that reason (else 400).
function answer(out: { ok: boolean; reason?: string }, status: { [reason: string]: number } = {}): Response {
  return json(out.ok ? out : { ...out, error: out.reason }, out.ok ? 200 : (own(status, out.reason || "") ?? 400));
}

export async function route(room: ChannelRoom, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const channel = room.requestChannel(request);
  if (!channel) return json({ error: "invalid or missing channel" }, 400);
  const stored = room.readStoredState();
  if (stored && stored.channel !== channel) return json({ error: "channel binding mismatch" }, 409);
  // every key holds a space, so no Object.prototype name can match
  const handler = ROUTES[`${request.method} ${path}`] ?? PREFIXES.find(([prefix]) => prefix.test(path))?.[1];
  return handler ? handler(room, { request, url, path, channel }) : notFound();
}

const ROUTES: { [route: string]: Handler } = {
  // Owner dev token only (server/worker.ts /api/devtools/:channel/export): every row of the tables a copy needs. BLOBs as {$b64}.
  "GET /export": (room) => {
    const bytes = (v: ArrayBuffer | ArrayBufferView) =>
      v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    const b64 = (v: unknown) =>
      v instanceof ArrayBuffer || ArrayBuffer.isView(v)
        ? { $b64: btoa(Array.from(bytes(v), (c) => String.fromCharCode(c)).join("")) }
        : v;
    const out: { [table: string]: unknown } = {};
    for (const table of EXPORT_TABLES)
      out[table] = room.ctx.storage.sql
        .exec(`SELECT * FROM ${table}`)
        .toArray()
        .map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, b64(v)])));
    return json(out);
  },
  "GET /state": async (room, { channel }) => {
    const changed = room.advance(channel, { type: "tick" }, Date.now());
    if (changed.changed) {
      room.broadcast(changed.state);
      await room.scheduleAlarm(changed.state);
    }
    return json(room.publicState(changed.state));
  },
  // The catalog is the mods' uploads plus approved viewer sprites (each with the `owner` who alone may wear it).
  "GET /catalog": async (room, { request, path, channel }) => {
    const custom = await (await handleRoomAssets(room, request, { path, channel })).json<CatalogEntry[]>(); // the /catalog list
    return json([...custom, ...spriteCatalog(room.ctx, channel)]);
  },
  // The shop list with this channel's prices (public): pets, hat price per win, cosmetics and build slot prices.
  "GET /shop": (room, { channel }) => {
    const config = room.readState(channel).config;
    return json({
      pets: petCatalog(room.ctx.storage.sql, channel, config),
      hatPricePerWin: config.hatPricePerWin,
      items: cosmeticCatalog(config),
      slots: { max: MAX_BUILDS, prices: Array.from({ length: MAX_BUILDS - 1 }, (_, i) => slotPrice(i + 1, config)) },
      petSlots: { max: MAX_PET_SLOTS, prices: [petSlotPrice(1, config), petSlotPrice(2, config)] },
    });
  },
  // Buy a pet, a hat, a cosmetic or a build slot with PixFray dollars (signed-in viewer; the Worker sets the user header).
  "POST /shop": withBody((room, { request, channel }, body) => {
    const userId = validUserId(request.headers.get(USER_HEADER));
    if (!userId || userId !== validUserId(body.userId)) return json({ error: "profile identity mismatch" }, 403);
    // the Worker's parseShopBuy passed only a string id; a reroll looks it up and finds nothing else
    const bought =
      body.kind === "reroll" ? reroll(room, channel, userId, String(body.id)) : buy(room, channel, userId, body);
    if (bought.ok && "state" in bought && bought.state) room.broadcast(bought.state);
    return answer(bought, SHOP_STATUS);
  }),
  "GET /admin": (room, { channel }) => {
    const state = room.readState(channel);
    room.seedConfigHistory(state);
    const history = room.ctx.storage.sql
      .exec<ConfigHistoryRow>(
        "SELECT version, config, actor_id AS actorId, actor_name AS actorName, at, note FROM config_history ORDER BY version DESC LIMIT ?",
        MAX_CONFIG_HISTORY,
      )
      .toArray()
      .map((row) => ({ ...row, config: safeJsonParse(row.config, {}) }));
    return json({
      ...room.publicState(state),
      chatStatus: chatStatus(state),
      history,
      customUsage: customUsage(room),
      ...overlayProgress(room),
      checkinTest: checkinTest(room),
      botCommands: botCommands(room),
      crownOut: crownOut(room),
      botStatus: room.botStatus(),
      points: pointsView(room),
    });
  },
  // The weekly crown race: this week's board and the champion (last week's first place). Public, like /leaderboard.
  "GET /crown": (room) => json(crownBoard(room)),
  // Dollars and style dollars are private: the Worker asks for them (?private=1) only for mods and the owner.
  "GET /leaderboard": (room, { url, channel }) => {
    // ?top=N: the first N rows, ranked fighters only (the /play/ picker asks for 3); anything but 1-100 is absent
    const topParam = url.searchParams.get("top");
    const top = topParam && /^(?:[1-9]|[1-9]\d|100)$/.test(topParam) ? Number(topParam) : undefined;
    const board = leaderboard(room, channel, Date.now(), top === undefined ? {} : { top, ranked: true });
    return json(url.searchParams.get("private") === "1" ? board : board.map(({ dollars, styleDollars, ...p }) => p));
  },
  // Saved looks by login for the overlay (?u=a,b,c, at most 20): only viewers with a saved fighter are listed.
  "GET /looks": (room, { url, channel }) => {
    const logins = looksLogins(url.searchParams.get("u") || "", channelPlatform(channel) ?? "twitch");
    if (!logins.length) return json({});
    const state = room.readState(channel),
      hidden = hiddenResults(state, Date.now()),
      out: { [login: string]: Look } = {};
    const rows = room.ctx.storage.sql
      .exec<ProfileRow>(
        `SELECT ${PROFILE_COLUMNS} FROM profiles WHERE username COLLATE NOCASE IN (${logins.map(() => "?").join(",")})`,
        ...logins,
      )
      .toArray();
    for (const row of rows) {
      const p = shownProfile(normalizeProfileRow(row, state.config), hidden);
      out[p.username.toLowerCase()] = savedLook(p);
    }
    return json(out);
  },
  "GET /profile": (room, { url, channel }) => {
    const userId = validUserId(url.searchParams.get("userId"));
    if (!userId) return json({ error: "valid userId required" }, 400);
    const state = room.readState(channel);
    const hidden = hiddenResults(state, Date.now());
    const saved = getProfile(room, userId, state.config);
    return json(saved && fighterView(room, state, onStage(state, hidden, shownProfile(saved, hidden))));
  },
  "POST /profile": withBody(async (room, { request, channel }, body) => {
    const actorId = validUserId(request.headers.get(USER_HEADER));
    const requestedId = validUserId(body.userId);
    const login = normalizeUsername(body.username, channelPlatform(channel) ?? "twitch") || actorId || "?";
    const logCtx = { channel, action: "save", userId: actorId, user: login };
    const input = parseProfileInput(body);
    const result: SaveResult =
      !actorId || !requestedId || actorId !== requestedId
        ? { ok: false, reason: "identity_mismatch", status: 403 }
        : input.ok
          ? saveProfile(room, channel, actorId, input.value)
          : { ok: false, reason: input.error };
    if (!result.ok) {
      logRoomEvent(room, "warn", `${login} profile not saved: ${result.reason}`, { ...logCtx, reason: result.reason });
      const error = result.reason === "identity_mismatch" ? "profile identity mismatch" : result.reason;
      return json({ error }, result.status || 400);
    }
    logRoomEvent(room, "command", `${login} saved profile`, { ...logCtx, reason: "saved" });
    room.broadcast(result.state);
    await room.scheduleAlarm(result.state);
    return json({
      profile: fighterView(room, result.state, shownProfile(result.profile, hiddenResults(result.state, Date.now()))),
      revision: result.state.revision,
    });
  }),
  "POST /admin": withBody(async (room, { channel }, body) => {
    const actorId = validUserId(body.actorId);
    if (!actorId) return json({ error: "authorized actor required" }, 403);
    const admin = parseRoomAdminBody(body);
    if (!admin.ok) return refuse(400, admin.error, admin.error);
    const { action } = admin.value,
      ask = {
        channel,
        action,
        actorId,
        actorName: admin.value.actorName.slice(0, 48),
        actorRole: admin.value.actorRole,
        payload: admin.value.payload,
      };
    const special = own(ADMIN_ACTIONS, action);
    if (special) return special(room, ask);
    const rewritten = own(ADMIN_PAYLOADS, action)?.(room, ask.payload) ?? { payload: ask.payload };
    if (rewritten instanceof Response) return rewritten;
    const { payload, note } = rewritten;
    const targetId = validUserId(payload.userId);
    const event: AdminEvent = {
      type: "admin",
      actorId,
      actorName: ask.actorName,
      action: action === "rollbackConfig" ? "config" : action,
      payload,
      targetProfile: targetId ? getProfile(room, targetId, room.readState(channel).config) : null,
      // parseAdminBody checked the note is a string when sent; a rolled-back version's patch has none
      note: note || (typeof payload.note === "string" ? payload.note : "").slice(0, 200),
    };
    const result = room.advance(channel, event, Date.now());
    if (!result.result.ok) return answer(result.result, { unauthorized: 403, config_version_conflict: 409 });
    room.broadcast(result.state);
    await room.scheduleAlarm(result.state);
    return json({ ...result.result, revision: result.state.revision });
  }),
  "GET /live": (room, { request, url, channel }) =>
    room.upgrade(request, "live", channel, url.searchParams.get("role") === "overlay"),
  // Worker-only routes (never reachable from /api/admin): verified EventSub messages and subscription bookkeeping.
  // A chat line on a sentry channel, counted while it is live (server/sentry.ts). The Worker sends ids, the login and the rule features, never text.
  "POST /sentry/chat": parsed(parseSentryChat, async (room, { channel }, line) =>
    json({ ok: true, recorded: await recordSentryChat(room, channel, line) }),
  ),
  // The owner's sentry record (GET and POST /api/sentry/<channel>, server/worker.ts): the chatters, and one login forgotten.
  "GET /sentry": (room) => json(sentryList(room)),
  // The owner's viewer feedback (GET /api/feedback/<channel>, server/worker.ts): the newest rows, newest first.
  "GET /feedback": (room) => json(feedbackList(room)),
  "POST /sentry/forget": parsed(parseSentryForget, (room, _ctx, { login }) => json(sentryForget(room, login))),
  // The owner's or broadcaster's sentry settings (server/sentry.ts); an empty patch only reads them. A !sentry command names
  // its chat message in the query (?message=<id>&at=<Twitch ms>): a redelivery changes nothing and answers duplicate.
  "POST /sentry/settings": parsed(parseSentrySettings, (room, { url }, { by, ...patch }) => {
    const now = Date.now(),
      message = url.searchParams.get("message"),
      at = Number(url.searchParams.get("at")) || now;
    // "sentry:" keeps the id apart from the EventSub ids the room's own commands claim
    if (message && !claimMessage(room.ctx.storage.sql, "sentry:" + message, at, now))
      return json({ ok: true, duplicate: true, ...sentrySettings(room) });
    try {
      return json({ ok: true, ...setSentrySettings(room, patch, by, now) });
    } catch (error) {
      if (message) releaseMessage(room.ctx.storage.sql, "sentry:" + message); // nothing changed, so a retry may run
      throw error;
    }
  }),
  // What Twitch said about the bot's replies to one command, posted by the Worker after sending them.
  "POST /bot-sent": parsed(parseBotSent, (room, { channel }, sent) => {
    noteBotSent(room, channel, sent.results.slice(0, 10));
    return json({ ok: true });
  }),
  // the Worker forwards a verified EventSub body, its event cut down by slimEvent
  "POST /eventsub": parsed(parseRoomEventsub, (room, { url, channel }, msg) =>
    room.eventsub(channel, msg, url.searchParams.get("origin") || ""),
  ),
  // Check-in test mode (mods, via /api/admin action checkinTest): {on:true} for CHECKIN_TEST_MS, {on:false} ends it.
  "POST /checkin-test": parsed(parseCheckinTest, (room, _ctx, body) => {
    if (body.on)
      room.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO checkin_test (id, until, by_name) VALUES (1, ?, ?)",
        Date.now() + CHECKIN_TEST_MS,
        body.by.slice(0, 48),
      );
    else room.ctx.storage.sql.exec("DELETE FROM checkin_test");
    return json({ ok: true, checkinTest: checkinTest(room) });
  }),
  // One fake chat line, answered in the JSON and never posted (devChat).
  "POST /dev-chat": devOnly(parsed(parseDevChat, devChat)),
  // Add style dollars to a saved fighter (or take them back), as a channel point redemption would.
  "POST /dev-style": devOnly(
    withBody((room, _ctx, { userId, amount }) => {
      const sql = room.ctx.storage.sql;
      if (typeof userId !== "string" || typeof amount !== "number" || !Number.isInteger(amount))
        return json({ error: "userId and amount required" }, 400);
      const row = sql
        .exec<{ style_dollars: number }>("SELECT style_dollars FROM profiles WHERE user_id = ?", userId)
        .toArray()[0];
      if (!row) return json({ error: "no_fighter" }, 404);
      const styleDollars = Math.max(0, Math.min(MAX_DOLLARS, row.style_dollars + amount));
      sql.exec("UPDATE profiles SET style_dollars = ? WHERE user_id = ?", styleDollars, userId);
      return json({ ok: true, userId, styleDollars });
    }),
  ),
  // A devtools bot's viewer sprite, checked and approved as a viewer's send and a mod's approval are (seedDevSprite).
  "POST /dev-sprite": devOnly(
    withBody((room, { channel }, body) =>
      withSpriteHooks(room, channel, (hooks) => seedDevSprite(room, hooks, { body, channel, now: Date.now() })),
    ),
  ),
  // Every sprite a devtools bot owns, removed as a mod's remove is (removeDevSprites).
  "DELETE /dev-sprite": devOnly((room, { url, channel }) =>
    withSpriteHooks(room, channel, (hooks) => removeDevSprites(room, hooks, url.searchParams.get("userId") || "")),
  ),
  "POST /dev-welcome": devOnly((room) => {
    replayWelcome(room);
    return json({ ok: true });
  }),
  // Pretend the channel is live ({live:true}, a new stream id unless streamId is given), offline ({live:false}), or
  // ask Twitch again ({live:null}).
  "POST /dev-live": devOnly(
    parsed(parseDevLive, async (room, { channel }, { live, streamId }) => {
      const now = Date.now(),
        shown = setDevLive(room, live, streamId, now);
      await unparkIfLive(room, channel, now, "wake:dev-live");
      return json({ ok: true, ...shown });
    }),
  ),
  "GET /chat": (room, { channel }) => json(chatStatus(room.readState(channel))),
  "POST /chat": withBody(async (room, { channel }, body) => {
    const event: GameEvent | null =
      body.action === "connected"
        ? {
            type: "chat_subscription",
            subscriptionId: body.subscriptionId,
            status: body.status,
            createdAt: body.createdAt,
          }
        : body.action === "disconnected"
          ? { type: "chat_disconnected", reason: body.reason }
          : null;
    if (!event) return json({ error: "unknown chat action" }, 400);
    const before = room.readState(channel).chat,
      now = Date.now();
    const result = room.advance(channel, event, now);
    // To a real subscription after fake chat ran (dev_chat.used, test site only): the bot never announces a duel that
    // ended by now (dueResults reads skip_through), even one whose reveal is still ahead, while a real duel settled
    // after the connect is announced as usual. The reducer cancelled fake chat's open duels. Without fake chat (always
    // in production) a reconnect leaves results alone.
    if (!realChatSubscription(before) && realChatSubscription(result.state.chat))
      room.ctx.storage.sql.exec("UPDATE dev_chat SET used = 0, skip_through = ? WHERE id = 1 AND used = 1", now);
    if (result.visible) room.broadcast(result.state);
    await room.scheduleAlarm(result.state);
    return json({ ...result.result, revision: result.state.revision, chatStatus: chatStatus(result.state) });
  }),
};

// What a sprite review does to fighters (the mod page and !charac): changed() is the stage state to broadcast, if any.
export function spriteHooks(
  room: ChannelRoom,
  channel: string,
): { hooks: SpriteHooks; changed: () => GameState | null } {
  let changed: GameState | null = null;
  const hooks: SpriteHooks = {
    // An approved viewer sprite goes on its uploader's saved fighter and replaces their previous one in every build.
    approved: (row, previous) => {
      if (previous)
        room.ctx.storage.sql.exec(
          "UPDATE builds SET data = json_set(data, '$.avatar', ?) WHERE user_id = ? AND json_extract(data, '$.avatar') = ?",
          row.id,
          row.userId,
          previous,
        );
      const existing = getProfile(room, row.userId, room.readState(channel).config);
      const saved =
        existing &&
        saveProfile(room, channel, row.userId, {
          username: existing.username,
          displayName: existing.displayName,
          color: existing.color,
          defaultAbility: existing.defaultAbility,
          avatar: row.id,
        });
      if (saved?.ok) changed = saved.state;
      return Boolean(saved?.ok);
    },
    // A removed viewer sprite: fighters wearing it, saved or on stage, go back to the default character.
    removed: (id) => {
      const sql = room.ctx.storage.sql;
      for (const { user_id } of sql
        .exec<{ user_id: string }>("SELECT user_id FROM profiles WHERE avatar = ?", id)
        .toArray())
        room.lookChanged(user_id);
      sql.exec("UPDATE profiles SET avatar = 'player' WHERE avatar = ?", id);
      sql.exec(
        "UPDATE builds SET data = json_set(data, '$.avatar', 'player') WHERE json_extract(data, '$.avatar') = ?",
        id,
      );
      const unworn = () => ({ avatar: "player" });
      changed = clearOnStage(room, channel, (p) => p.avatar === id, unworn) || changed;
    },
  };
  return { hooks, changed: () => changed };
}

// Runs one sprite call with spriteHooks, then broadcasts the stage if a fighter's look changed.
async function withSpriteHooks(
  room: ChannelRoom,
  channel: string,
  run: (hooks: SpriteHooks) => Response | Promise<Response>,
): Promise<Response> {
  const sprites = spriteHooks(room, channel);
  const response = await run(sprites.hooks);
  const changed = sprites.changed();
  if (changed) room.broadcast(changed);
  return response;
}

// Path families that own their methods and subpaths, tried in this order after the exact routes.
const PREFIXES: [RegExp, Handler][] = [
  [
    /^\/(sprites(\/|$)|asset\/v-)/,
    (room, { request, url, path, channel }) =>
      withSpriteHooks(room, channel, (hooks) => handleRoomSprites(room, request, { path, url, channel, hooks })),
  ],
  [
    /^\/(catalog$|asset(\/|$))/,
    (room, { request, path, channel }) => handleRoomAssets(room, request, { path, channel }),
  ],
  [/^\/dev\//, (room, { request, url, path, channel }) => handleRoomDeveloper(room, request, { path, channel, url })],
  [
    /^\/points(\/|$)/,
    (room, { request, path, channel }) => handleRoomPoints(room, request, { path, channel, maxDollars: MAX_DOLLARS }),
  ],
  [
    /^\/pets(\/|$)/,
    async (room, { request, path, channel }) => {
      // A deleted upload leaves the fighters wearing it without that pet; the stored profiles go through handleRoomPets.
      let cleared: GameState | null = null;
      const config = room.readState(channel).config;
      const response = await handleRoomPets(room, request, {
        path,
        channel,
        config,
        onDelete: (id, wore) => {
          // overlays drop the saved looks that wore it, as with a reset
          if (wore) {
            room.looksReset = true;
            room.flushLooksSoon();
          }
          // the pack rebuilds around the gap rather than wiping it: a follower can move up to lead
          const repack = (p: Player) => packAfterDelete(room, config, p, id);
          cleared = clearOnStage(room, channel, (p) => petWorn(p, id), repack) || cleared;
        },
      });
      if (cleared) room.broadcast(cleared);
      return response;
    },
  ],
];

// Admin actions the room answers itself instead of the game reducer.
const ADMIN_ACTIONS: { [action: string]: (room: ChannelRoom, ask: AdminAsk) => Response } = {
  giftDollars: (room, { channel, payload, actorId, actorName, actorRole }) => {
    const out = giftDollars(room, channel, payload, actorId, actorName, actorRole);
    // A mod's limits say why in a sentence (the admin page shows it); other refusals carry their reason as the error.
    return out.ok || !out.error
      ? answer(out, GIFT_STATUS)
      : json(out, GIFT_STATUS[out.reason as keyof typeof GIFT_STATUS]);
  },
  resetPair: (room, { channel, payload, actorId, actorName }) =>
    answer(resetPair(room, channel, payload.a, payload.b, actorId, actorName), PROFILE_STATUS),
  crownOut: (room, { channel, payload, actorId, actorName }) =>
    answer(setCrownOut(room, channel, payload, actorId, actorName), PROFILE_STATUS),
  saveCommand: editCommands,
  deleteCommand: editCommands,
  setCounter: editCommands,
};
function editCommands(room: ChannelRoom, { channel, action, payload, actorId, actorName }: AdminAsk): Response {
  const out = editBotCommands(room, channel, action, payload, actorName || actorId);
  return out.ok ? json({ ...out, botCommands: botCommands(room) }) : answer(out);
}
// Admin actions whose payload is rewritten before the reducer sees it; a Response ends the request there.
const ADMIN_PAYLOADS: {
  [action: string]: (room: ChannelRoom, payload: JsonObject) => { payload: JsonObject; note?: string } | Response;
} = {
  rollbackConfig(room, payload) {
    const version = Number(payload.version);
    const row = Number.isInteger(version)
      ? room.ctx.storage.sql
          .exec<Pick<ConfigHistoryRow, "config">>("SELECT config FROM config_history WHERE version = ?", version)
          .toArray()[0]
      : null;
    if (!row) return refuse(404, "config_version_not_found", "config_version_not_found");
    // A version saved before a setting existed has no value for it; it goes back to its default, not the current value.
    return {
      payload: { patch: { ...defaultConfig(), ...safeJsonParse(row.config, {}) } },
      note: "rollback to v" + version,
    };
  },
  // restoreRank {userId, before}: the fighter's last recorded rank before that time (server/ranklog.ts).
  restoreRank(room, payload) {
    if (!Number.isInteger(payload.before)) return { payload };
    const rank = rankBefore(room.ctx.storage.sql, validUserId(payload.userId) || "", payload.before);
    if (!rank) return refuse(404, "no_rank_history", "no_rank_history");
    return { payload: { userId: payload.userId, ...rank } };
  },
};

// Test site: one fake chat line, read as the PixFray bot reads chat. The bot's reply comes back in the JSON (reply, and
// replies when there are several); nothing is posted to Twitch. A room on a real Twitch subscription (connected or still
// pending; a dead one is cleared by chat_disconnected) refuses with 409 real_chat_connected and changes nothing: its
// alarm would post the fake duels' results and expired challenges as the bot in real chat. A room with no chat
// subscription first gets a local one (local-dev-…): the room never treats local- ids as Twitch (botSource, the Helix
// check and disconnectChat skip them), so fake chat needs no real chat and the bot posts nothing on its own for it. A
// real subscription connected later skips the fake duels' results (POST /chat). Each line takes one path: !wallet, !give,
// !pay, !daily, !checkin and game commands as below; any other ! line through botCommand (fake), as the bot would read it;
// plain lines (and ! lines that aren't commands) as presence. mod: the chatter wears a mod badge (!drop, !fray on/off).
// The bot account the room saved from real chat (bot_reminder, read only) is the bot here too (!fray debug, spar, e2e).
async function devChat(room: ChannelRoom, { channel }: Ctx, body: DevChat): Promise<Response> {
  const chat = room.readState(channel).chat;
  if (realChatSubscription(chat)) return refuse(409, "real_chat_connected", "real_chat_connected");
  // A later real chat connect skips the results of every duel ended by then (POST /chat, dueResults).
  room.ctx.storage.sql.exec(
    "INSERT INTO dev_chat (id, used) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET used = 1 WHERE used = 0",
  );
  const { userId, username, displayName, text: line, mod } = body;
  const now = Date.now(),
    messageId = "dev:" + randomHex().slice(0, 24);
  let subscriptionId = chat.subscriptionId || "";
  if (!subscriptionId) {
    subscriptionId = "local-dev-" + randomHex().slice(0, 16);
    const event: GameEvent = { type: "chat_subscription", subscriptionId, status: "enabled", createdAt: now };
    const connected = room.advance(channel, event, now);
    if (connected.visible) room.broadcast(connected.state);
    await room.scheduleAlarm(connected.state);
  }
  const botId =
    room.ctx.storage.sql.exec<{ bot_id: string }>("SELECT bot_id FROM bot_reminder WHERE id = 1").toArray()[0]
      ?.bot_id || "";
  const msg: BotMessage = {
    messageId,
    timestamp: now,
    ...(botId ? { botId } : {}),
    subscription: { id: subscriptionId },
    event: {
      chatter_user_id: userId,
      chatter_user_login: username,
      chatter_user_name: displayName,
      message_id: messageId,
      message: { text: line },
      ...(mod ? { mod: true } : {}),
    },
  };
  const quick =
    /^!(wallet|give|pay)(?:\s+(\S+))?(?:\s+(\S+))?\s*$/i.exec(line.trim()) ??
    /^!(checkin|daily)(?:\s|$)/i.exec(line.trim());
  const parsed = parseGameCommand(line, channelPlatform(channel) ?? "twitch");
  const customCheckin =
    quick?.[1]?.toLowerCase() === "checkin" &&
    room.ctx.storage.sql.exec("SELECT 1 FROM bot_commands WHERE name = ?", "!checkin").toArray().length > 0;
  if ((!quick || customCheckin) && !parsed && line.trim().startsWith("!")) {
    const bot = await botCommand(room, channel, msg, "", true);
    // not_command: botCommand did nothing, so the line is plain chat below
    if ((await bot.clone().json<{ reason?: string }>()).reason !== "not_command") return bot;
  }
  await checkAccountAge(room, userId);
  const result = processChatMessage(room, channel, msg, now, await streamNews(room, channel, line, now));
  if (result.visible) room.broadcast(result.state);
  if (result.changed) await room.scheduleAlarm(result.state);
  const r = result.result;
  if (r.reason === "quick_duel" || r.reason === "duel_completed") room.checkSavedProfiles(result.state, r.duelId);
  if (quick) {
    const word = String(quick[1]).toLowerCase();
    const action = word === "daily" ? "checkin" : word === "pay" ? "give" : word;
    const out = await QUICK_COMMANDS[action]?.(room, {
      channel,
      userId: validUserId(userId),
      username: normalizeUsername(username, channelPlatform(channel) ?? "twitch"),
      who: displayName || username,
      target: normalizeUsername(quick[2], channelPlatform(channel) ?? "twitch"),
      amount: quick[3],
      origin: "",
      now,
    });
    if (out) return json({ ...out.data, reply: legacyCommandReply("!" + word, action, out.reply) });
  }
  return json({
    ...r,
    revision: result.state.revision,
    reply: parsed
      ? chatReplyText({
          result: r,
          state: result.state,
          actorId: userId,
          action: parsed.action === "duel" ? "challenge" : parsed.action,
          target: parsed.target,
          origin: "",
          now,
        })
      : "",
  });
}

function saveProfile(room: ChannelRoom, channel: string, userId: string, input: ProfileInput): SaveResult {
  const platform = channelPlatform(channel) ?? "twitch";
  const username = normalizeUsername(input.username, platform);
  const displayName = (input.displayName || username).trim().slice(0, 48);
  const avatar = (input.avatar || "player").trim().slice(0, 64);
  const color = /^#[0-9a-f]{6}$/i.test(input.color) ? input.color.toUpperCase() : "";
  const defaultAbility = ["strike", "heavy", "heal"].includes(input.defaultAbility) ? input.defaultAbility : "";
  if (!username || !isValidPlatformLogin(username, platform) || !displayName || !avatar || !color || !defaultAbility)
    return { ok: false, reason: "invalid_profile" };

  const now = Date.now();
  let since = 0;
  const out = room.transaction((): SaveResult => {
    const state = room.readState(channel);
    since = state.revision;
    const existing = getProfile(room, userId, state.config);
    // Upgrades and hat: optional in the request (left out = keep the saved ones), checked against the wins the stream
    // has shown, so a save can't reveal a duel result the overlay hasn't played yet.
    const hidden = hiddenResults(state, now).get(userId);
    const wins = Math.max(0, (existing?.wins || 0) - (hidden?.wins || 0)),
      losses = Math.max(0, (existing?.losses || 0) - (hidden?.losses || 0));
    const stats =
      input.stats === undefined ? existing?.stats : validStats(input.stats, { wins, bonus: existing?.bonus, losses });
    if (stats === null) return { ok: false, reason: "invalid_upgrades" };
    const hat = input.hat === undefined ? existing?.hat || "" : input.hat;
    if (
      hat !== (existing?.hat || "") &&
      !hatUnlocked(hat, wins) &&
      !(knownHat(hat) && ownsItem(room, userId, "hat", hat))
    )
      return { ok: false, reason: knownHat(hat) ? "hat_locked" : "invalid_profile" };
    // Pet pack: "" (none) or pets this fighter bought that still exist, up to the slots they own (server/pet-pack.ts).
    const pack = resolvePetPack(
      room.ctx.storage.sql,
      userId,
      input.pet === undefined ? existing?.pet || "" : input.pet,
      input.morePets === undefined ? existing?.morePets || [] : input.morePets,
      // A request from before three pets leaves morePets out; its lead may name one of the saved followers.
      input.morePets === undefined,
      petSlots(room, userId),
      input.petSpots,
      existing,
    );
    if (!pack.ok) return { ok: false, reason: pack.reason };
    // The ok tag names the result, not the profile: only the pack fields are copied in.
    const { ok: _kept, ...pet } = pack;
    // Cosmetics: "" (none) or one the fighter bought. Left out = keep the saved one.
    const cosmetics: Partial<Cosmetics> = {};
    for (const kind of COSMETIC_KINDS) {
      const field = COSMETIC_FIELDS[kind],
        id = input[field] === undefined ? existing?.[field] || "" : input[field];
      if (typeof id !== "string" || (id && !cosmeticItem(kind, id))) return { ok: false, reason: "invalid_profile" };
      if (id && id !== (existing?.[field] || "") && !ownsItem(room, userId, kind, id))
        return { ok: false, reason: "item_locked" };
      cosmetics[field] = id;
    }
    // Build slot: the one this loadout is saved to, which becomes the active one. Left out = the active slot.
    const build = input.build === undefined ? existing?.build || 0 : input.build;
    if (!Number.isInteger(build) || build < 0 || build >= buildSlots(room, userId))
      return { ok: false, reason: "invalid_build" };
    const profile = {
      ...(existing || {
        hp: state.config.maxHp,
        elo: state.config.initialElo,
        wins: 0,
        losses: 0,
        lastSeen: 0,
        respawnAt: 0,
      }),
      userId,
      username,
      displayName,
      avatar,
      color,
      defaultAbility,
      stats: stats || cleanStats(),
      hat,
      ...pet,
      ...cosmetics,
      build,
      registered: true,
    };
    const result = reduceGame(state, { type: "profile_saved", profile }, now);
    if (!result.result.ok) return { ok: false, reason: result.result.reason, status: 400 };
    room.writeState(result.state);
    const active = result.state.players.find((item) => item.userId === userId);
    upsertProfile(room, active || profile);
    room.ctx.storage.sql.exec("UPDATE profiles SET build = ? WHERE user_id = ?", build, userId);
    room.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO builds (user_id, slot, data) VALUES (?, ?, ?)",
      userId,
      build,
      JSON.stringify(buildOf(profile)),
    );
    // The state player has no streak, check-in count or dollars; they live only in the profiles table.
    const saved = {
      ...(active || profile),
      build,
      bonus: existing?.bonus || 0,
      checkins: existing?.checkins || 0,
      streak: existing?.streak || 0,
      dollars: existing?.dollars || 0,
      styleDollars: existing?.styleDollars || 0,
    };
    return { ok: true, profile: saved, state: result.state };
  });
  if (out.ok) room.traceEvents(channel, out.state, since);
  return out;
}

// Fighters on stage that match take the patch, built from that player; returns the written state when any did, else null.
function clearOnStage(
  room: ChannelRoom,
  channel: string,
  match: (p: Player) => boolean,
  patch: (p: Player) => Partial<Player>,
): GameState | null {
  const state = room.readState(channel);
  const hit = state.players.filter(match);
  if (!hit.length) return null;
  for (const p of hit) Object.assign(p, patch(p));
  state.revision += 1;
  room.writeState(state);
  return state;
}

// A fighter as the viewer page reads it: the profile plus its upgrade rules, purchases and build slots.
function fighterView<P extends { userId: string; wins: number; build: number; lossStreak?: number | undefined }>(
  room: ChannelRoom,
  state: GameState,
  profile: P,
) {
  return {
    ...unstreaked(profile),
    upgrades: upgradeRules(profile, state.config.maxStatLevel),
    owned: owned(room, profile.userId),
    builds: builds(room, profile),
  };
}
