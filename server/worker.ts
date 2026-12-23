import { ChannelRoom } from "./channel.ts";
import site from "../site.config.js";
import {
  AuthStore,
  record,
  session,
  isOwner,
  isFresh,
  configured,
  handleAuth,
  migrateSessionCookie,
  access,
  CHANNELS,
  touchBroadcaster,
  markModsConnected,
  unseal,
  POINTS_SCOPE,
} from "./auth.ts";
import { devTokenAllowed, devTokenRefused, handleDeveloper, logWorkerError } from "./developer.ts";
import { backupChannels } from "./backups.ts";
import { BackupWorkflow, startBackupFlow } from "./backup-workflow.ts";
import { buildInfo } from "./build.ts";
import { handleUploads } from "./uploads.ts";
import { handlePets } from "./pets.ts";
import { STILL_BODY_LIMIT as SPRITE_BODY_LIMIT, DEV_SPRITE_BOT, handleSprites, validateSprite } from "./sprites.ts";
import {
  createReward,
  deleteReward,
  markRedemption,
  pointsLoginUrl,
  rewardProblem,
  MAX_POINT_REWARDS,
} from "./points.ts";
import type { PointReward } from "./points.ts";
import {
  EVENTSUB_PATH,
  BOT_LOGIN_URL,
  handleEventsub,
  connectChat,
  disconnectChat,
  sendChatMessages,
  twitchUserId,
} from "./eventsub.ts";
import {
  channelState,
  isOn,
  offError,
  ownerTurnedOff,
  setPaused,
  publicChannels,
  listRecords,
  isFull,
} from "./channels.ts";
import {
  parseAdminBody,
  parseDevAccount,
  parseDevLive,
  parseProfileSave,
  parseSentrySettingsAction,
  parseShopBuy,
  parseSpriteSubmit,
} from "./parse.ts";
import { siteOrigin, channelPageRedirect, isPage } from "./hosts.ts";
import { sentryChannels } from "./sentry.ts";
import { sendSentryNotice, sentryStatusEmbed, sentryUsageEmbed } from "./discord.ts";
import type { SentryCommand } from "./eventsub.ts";
import { secure, PAGE_CSP, START_CSP, API_CSP } from "./security.ts";
import { writeLimit } from "./ratelimit.ts";
import { countStep, opensStart } from "./setup-steps.ts";
import { EDGE_TTL, edgeCached, restampState } from "./edge-cache.ts";
import { bodyJson, bodyOr, httpError, json, postJson, refuse } from "./http.ts";
import type { Env } from "./env.ts";
import type { Access, TwitchUser } from "./auth.ts";
import type { ChatStatus } from "./game.ts";
import { lootChannels } from "./loot.ts";
export { ChannelRoom, AuthStore, BackupWorkflow };
import type { JsonObject } from "./parse.ts";
import type { HttpError } from "./http.ts";

// The fields read here of: a catalog entry, a leaderboard row, a saved profile, and the room's admin reply.
type CatalogEntry = { id: string; owner?: string; [field: string]: unknown };
type BoardRow = { displayName: string; username: string; elo: number; avatar: string; wins: number; losses: number };
type SavedLook = { avatar?: unknown; color?: unknown; defaultAbility?: unknown; lastSeen?: unknown } | null;
type Fighter = { channel: string; avatar: string; color: unknown; defaultAbility: unknown; lastSeen: number };
type PickerData = {
  channels: {
    login: string;
    top: Pick<BoardRow, "displayName" | "username" | "elo" | "avatar">[];
    catalog?: CatalogEntry[];
  }[];
  catalog: CatalogEntry[];
  full: boolean;
};
// A turned-off channel keeps its admin page (to turn it back on) and its public lists; the overlay feed, the viewer
// page's state and profile saves are refused.
const OPEN_WHEN_PAUSED = ["access", "admin", "leaderboard", "catalog", "assets", "pets", "sprites"];
const WRITE_ROUTES = ["profile", "shop", "assets", "pets", "admin", "sprite", "sprites"];
// Raw call into a ChannelRoom. Adds the internal secret and channel binding; the caller owns method/body.
function roomFetch(request: Request | null, env: Env, channel: string, path: string, init: RequestInit = {}) {
  const h = new Headers(init.headers || {});
  h.set("X-Mini-Internal", env.INTERNAL_SECRET);
  h.set("X-Mini-Channel", channel);
  if (request?.headers.get("Upgrade")) {
    h.set("Upgrade", "websocket");
    const ip = request.headers.get("CF-Connecting-IP");
    if (ip) h.set("X-Mini-Client-Ip", ip);
  }
  return env.ROOMS.get(env.ROOMS.idFromName(channel)).fetch("https://room" + path, { ...init, headers: h });
}
// Fighters are saved per channel. AuthStore `fighters:<userId>` lists the channels a viewer saved one on, newest first,
// so a channel where they have none yet can offer the look they use elsewhere (GET /api/profile/:channel/others).
// The index is rewritten on every save, so its expiry (AuthStore keeps keys like this at most 100 days) moves with it.
const FIGHTER_INDEX_MAX = 8,
  FIGHTER_INDEX_MS = 90 * 86400000,
  OTHERS_MAX = 5;
const fighterIndex = async (env: Env, userId: string) =>
  (await record<{ channels?: string[] } | null>(env, "fighters:" + userId))?.channels || [];
// The viewer's base look (character, color, ability) on their other channels, newest save first. The built-in channels
// are always checked, since fighters saved before the index existed aren't in it. Gear stays per channel.
async function fightersElsewhere(request: Request, env: Env, user: TwitchUser, channel: string) {
  const indexed = await fighterIndex(env, user.id);
  const candidates = [...new Set([...indexed, ...CHANNELS])]
    .filter((c) => c !== channel && /^[a-z0-9_]{1,25}$/.test(c))
    .slice(0, OTHERS_MAX);
  const found = await Promise.all(
    candidates.map(async (c) => {
      try {
        const st = await channelState(env, c);
        if (!isOn(st) && st !== "paused") return null;
        const r = await internal(request, env, c, "/profile?userId=" + encodeURIComponent(user.id));
        if (!r.ok) return null;
        const p = await r.json<SavedLook>();
        if (!p || typeof p.avatar !== "string") return null;
        return {
          channel: c,
          avatar: p.avatar,
          color: p.color,
          defaultAbility: p.defaultAbility,
          lastSeen: Number(p.lastSeen) || 0,
        };
      } catch {
        return null;
      }
    }),
  );
  // filter(Boolean) drops the nulls
  return (found.filter(Boolean) as Fighter[]).sort((a, b) => b.lastSeen - a.lastSeen);
}
// userId: the signed-in user's Twitch id (or the dev tools' checked account), sent as X-Mini-User-Id; never read
// from the body, which can hold whatever the page sent.
function internal(
  request: Request | null,
  env: Env,
  channel: string,
  path: string,
  body?: JsonObject,
  userId?: string,
) {
  const h: { [name: string]: string } = {};
  if (userId) h["X-Mini-User-Id"] = userId;
  if (body !== undefined) h["Content-Type"] = "application/json";
  return roomFetch(request, env, channel, path, {
    method: body === undefined ? "GET" : "POST",
    headers: h,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}
// Channel point rewards (server/points.ts): Twitch first, then the room. A reward the room refuses is removed again.
async function pointsAction(
  env: Env,
  url: URL,
  channel: string,
  action: "createPointReward" | "deletePointReward",
  data: JsonObject,
  actor: string,
): Promise<Response> {
  const room = (path: string, body?: JsonObject) => internal(null, env, channel, path, body);
  const { rewards } = await (await room("/points")).json<{ rewards: PointReward[] }>();
  if (action === "deletePointReward") {
    const reward = rewards.find((r) => r.rewardId === data.rewardId);
    if (!reward) return json({ ok: false, reason: "reward_not_found", error: "reward_not_found" }, 404);
    await deleteReward(env, { channel, rewardId: reward.rewardId, subscriptionId: reward.subscriptionId, url });
    return room("/points/rewards", { op: "remove", rewardId: reward.rewardId, actor });
  }
  const { cost, dollars } = data,
    title = typeof data.title === "string" ? data.title.trim() : data.title;
  const problem = rewardProblem(title, cost, dollars) || (rewards.length >= MAX_POINT_REWARDS && "points_max_rewards");
  if (problem)
    return json({ ok: false, reason: problem, error: problem }, problem === "points_max_rewards" ? 409 : 400);
  const reward = await createReward(env, {
    channel,
    title: title as string, // rewardProblem checked these three
    cost: cost as number,
    dollars: dollars as number,
    origin: siteOrigin(env, url, channel),
    url,
  });
  const r = await room("/points/rewards", { op: "add", reward, actor });
  if (!r.ok)
    await deleteReward(env, { channel, rewardId: reward.rewardId, subscriptionId: reward.subscriptionId, url }).catch(
      (e) => console.warn("point reward undo failed", e?.message),
    );
  return r;
}

// Chat source lifecycle (owner or mod via /api/admin, owner via /api/dev). The room only records the outcome.
async function chatAction(
  env: Env,
  url: URL,
  channel: string,
  action: string,
  { takeover = false }: { takeover?: boolean } = {},
): Promise<Response> {
  const room = (path: string, body?: JsonObject) => internal(null, env, channel, path, body);
  const current = await (await room("/chat")).json<ChatStatus>();
  if (action === "disconnectChat") {
    await disconnectChat(env, { subscriptionId: current.subscriptionId, url });
    return room("/chat", { action: "disconnected", reason: "disconnected" });
  }
  const origin = env.PUBLIC_ORIGIN || url.origin;
  // CHAT_BOT (test site): chat is read and answered by the PixFray bot account (bot:twitch, signed in at /auth/login?bot=1).
  if (env.CHAT_BOT === "1") {
    const bot = await record<{ id?: string } | null>(env, "bot:twitch");
    if (!bot?.id)
      throw httpError(`Sign in the PixFray bot account first at ${BOT_LOGIN_URL}`, 409, { reconnect: BOT_LOGIN_URL });
    const broadcasterId =
      (channel === site.defaultChannel && env.OWNER_TWITCH_ID) || (await twitchUserId(env, channel));
    if (!broadcasterId) throw httpError(`Twitch has no channel named ${channel}`, 404);
    const sub = await connectChat(env, { broadcasterId, userId: bot.id, channel, origin, url, takeover });
    return room("/chat", { action: "connected", ...sub });
  }
  const broadcasterId =
    env.OWNER_TWITCH_ID || (await record<{ id?: string } | null>(env, "owner:" + channel))?.id || "";
  const sub = await connectChat(env, { broadcasterId, origin, url, takeover });
  return room("/chat", { action: "connected", ...sub });
}
// Pages pass through the Worker (run_worker_first), and public/_headers doesn't reach responses a Worker returns,
// so the page headers are set here: no framing by other sites (clickjacking), and the staging and test sites stay out of search.
// The home page (/) is the intro; with ?channel= it is that channel's fighter page. /play/ is the channel picker (the
// viewer page without a channel), and /intro/ was the intro's old address.
async function page(request: Request, env: Env, url: URL, ctx: ExecutionContext | undefined): Promise<Response> {
  const path = url.pathname,
    channel = url.searchParams.get("channel");
  if (/^\/intro(\/(index\.html)?)?$/.test(path)) return Response.redirect(url.origin + "/" + url.search, 301);
  if (path === "/play") return Response.redirect(url.origin + "/play/" + url.search, 301);
  if (path === "/changelog") return Response.redirect(url.origin + "/changelog/", 301);
  if (path === "/privacy") return Response.redirect(url.origin + "/privacy/", 301);
  if (path === "/play/" && channel) return Response.redirect(url.origin + "/" + url.search, 302);
  if (path === "/admin/" && !channel) {
    const own = await ownAdmin(request, env, url);
    if (own) return Response.redirect(own, 302);
  }
  const doc = path === "/" && !channel ? "/intro/" : path === "/play/" ? "/" : "";
  const r = await env.ASSETS.fetch(doc ? new Request(url.origin + doc, request) : request);
  if (!isPage(path)) return r;
  // 304: the browser already had the page
  if ((r.ok || r.status === 304) && opensStart(request, url)) countStep(env, "start", (p) => ctx?.waitUntil?.(p));
  const out = new Response(r.body, r);
  for (const [name, value] of Object.entries(PAGE_HEADERS)) out.headers.set(name, value);
  // /start also loads the optional Turnstile check (server/security.ts START_CSP)
  if (path === "/start" || path.startsWith("/start/")) out.headers.set("Content-Security-Policy", START_CSP);
  if (/^(staging|test)\./.test(url.hostname)) out.headers.set("X-Robots-Tag", "noindex, nofollow");
  return out;
}
const PAGE_HEADERS = {
  "Content-Security-Policy": PAGE_CSP,
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};
// The bare mod page (/admin/ without ?channel=) for a signed-in streamer: their own channel's controls. Decided here,
// so the page doesn't load once to find out and then jump. Anyone else gets the page's sign-in or set-up message.
async function ownAdmin(request: Request, env: Env, url: URL): Promise<string | null> {
  if (!env.AUTH_SECRET || !env.INTERNAL_SECRET) return null;
  try {
    const user = (await session(request, env))?.user;
    if (!user?.login) return null;
    const st = await channelState(env, user.login);
    if (!isOn(st) && st !== "paused") return null;
    if (!(await access(env, user, user.login)).canManage) return null;
    const to = new URL(url);
    to.searchParams.set("channel", user.login);
    return to.href;
  } catch {
    return null;
  }
}
// robots.txt and sitemap.xml follow the host: the production site lists its public pages, and the test site stays out of search.
const PUBLIC_PAGES = ["/", "/play/", "/start/", "/changelog/", "/privacy/"];
function seoFile(url: URL, path: string): Response {
  const text = (body: string, type: string) =>
    new Response(body, {
      headers: { "Content-Type": type + "; charset=utf-8", "Cache-Control": "public, max-age=3600" },
    });
  const main = url.origin === site.origins.production;
  if (path === "/sitemap.xml") {
    if (!main) return new Response("Not found", { status: 404 });
    const urls = PUBLIC_PAGES.map((p) => `  <url><loc>${url.origin}${p}</loc></url>\n`).join("");
    const xmlns = "http://www.sitemaps.org/schemas/sitemap/0.9";
    return text(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="${xmlns}">\n${urls}</urlset>\n`,
      "application/xml",
    );
  }
  if (url.origin === site.origins.test || /^(staging|test)\./.test(url.hostname))
    return text("User-agent: *\nDisallow: /\n", "text/plain");
  const sitemap = main ? `\nSitemap: ${url.origin}/sitemap.xml\n` : "";
  return text(`User-agent: *\nDisallow: /api/\nDisallow: /auth/\n${sitemap}`, "text/plain");
}
// Test site only: DEV_TOOLS_TOKEN is declared only by `cf deploy --mode test`, and only the test secrets file holds it
// (cf deploy uploads every key in the file, declared or not), so production has no token to match.
// A matching "Authorization: Bearer" acts as the owner, for scripts/devtools.ts (docs/DEVTOOLS.md), only on
// DEV_OWNER_PATHS: /api/dev/* and /api/admin/* (each op also on DEV_TOKEN_ALLOWED) and /api/assets/* (tests/upload-workerd.ts
// uploads and deletes in bulk with it; its writes also on DEV_TOKEN_ALLOWED). On every other route, /api/sentry/*,
// /api/feedback/* and viewer sprites included, it signs in nobody, so it can't read the sentry list or the feedback,
// upload or approve a viewer sprite, save a profile or buy.
const DEV_OWNER_PATHS = /^\/api\/(dev|admin|assets)\//;
async function devToken(request: Request, env: Env): Promise<boolean> {
  const m = /^Bearer ([A-Za-z0-9_-]{32,200})$/.exec(request.headers.get("Authorization") || "");
  if (!env.DEV_TOOLS_TOKEN || env.DEV_TOOLS_TOKEN.length < 32 || !m) return false;
  const hash = async (v: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)));
  const [a, b] = await Promise.all([hash(m[1]!), hash(env.DEV_TOOLS_TOKEN)]); // the pattern has one group
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!; // both are 32-byte SHA-256 digests
  return diff === 0;
}
// The site owner's Twitch id: OWNER_TWITCH_ID, else the owner record's (the dev token's user, and the !sentry owner check).
async function ownerId(env: Env): Promise<string> {
  return env.OWNER_TWITCH_ID || (await record<{ id?: string } | null>(env, "owner:" + site.owner.login))?.id || "";
}
async function devUser(env: Env): Promise<TwitchUser | null> {
  const id = await ownerId(env);
  return id ? { id, login: site.owner.login, displayName: site.owner.login + " (dev token)" } : null;
}
// A !sentry command (server/eventsub.ts): the room changes the setting, then the answer goes to the owner's Discord webhook.
// Nothing goes to chat, and a failed room call only logs. The room claims the message id first, so a redelivery changes and
// answers nothing. The id goes in the query, not the body: during a gradual rollout a room on the previous version ignores
// a query but refuses an extra body key.
async function sentryCommandNotice(
  env: Env,
  rooms: (channel: string, path: string, init?: RequestInit) => Promise<Response>,
  cmd: SentryCommand,
): Promise<void> {
  try {
    const r = await rooms(
      cmd.channel,
      "/sentry/settings?" + new URLSearchParams({ message: cmd.messageId, at: String(cmd.at) }),
      postJson({ enabled: cmd.enabled, level: cmd.level, by: cmd.by }),
    );
    if (!r.ok) {
      console.warn("sentry settings rejected", r.status);
      return;
    }
    const s = await r.json<{ enabled: boolean; level: number; duplicate?: boolean }>();
    if (s.duplicate) return;
    if (cmd.usage) {
      await sendSentryNotice(env, sentryUsageEmbed());
      return;
    }
    const asked = cmd.enabled === undefined && cmd.level === undefined;
    await sendSentryNotice(env, sentryStatusEmbed(cmd.channel, s, cmd.by, asked, Date.now()));
  } catch (e) {
    console.warn("sentry command failed", (e as Error)?.message);
  }
}
// The owner's sentry record (server/sentry.ts): GET lists the chatters, POST {"action":"forget","login"} deletes one,
// and POST {"action":"settings","enabled","level"} changes the settings.
// The site owner only, as /api/dev/ is, so a mod gets 403. A channel off the sentry list is 404 before any room is made.
async function sentryRoute(
  request: Request,
  env: Env,
  path: string,
  user: TwitchUser | null,
  owner: boolean,
): Promise<Response> {
  if (!user) return json({ error: "Sign in with Twitch", reason: "sign_in_required" }, 401);
  if (!owner) return json({ error: "Owner only", reason: "owner_only" }, 403);
  const channel = /^\/api\/sentry\/([a-z0-9_]{1,25})$/.exec(path)?.[1] ?? "";
  if (!sentryChannels(env).includes(channel)) return json({ error: "Not found" }, 404);
  if (request.method === "GET") {
    const r = await roomFetch(null, env, channel, "/sentry");
    return json(await r.json(), r.status);
  }
  if (request.method !== "POST") return json({ error: "Use GET or POST" }, 405);
  const data = await bodyJson(request, 4000);
  if (data.action === "settings") {
    const patch = parseSentrySettingsAction(data);
    if (!patch.ok) return json({ error: "Invalid body", reason: "invalid_body" }, 400);
    const r = await roomFetch(null, env, channel, "/sentry/settings", postJson({ ...patch.value, by: user.login }));
    return json(await r.json(), r.status);
  }
  const r = await roomFetch(null, env, channel, "/sentry/forget", postJson(data));
  return json(await r.json(), r.status);
}
// The owner's viewer feedback (server/feedback.ts): GET lists the newest 200 rows, newest first, for any registered
// channel (built-in, on or paused). The site owner only, so a mod gets 403; an unregistered channel is 404 before any
// room is made.
async function feedbackRoute(
  request: Request,
  env: Env,
  path: string,
  user: TwitchUser | null,
  owner: boolean,
): Promise<Response> {
  if (!user) return json({ error: "Sign in with Twitch", reason: "sign_in_required" }, 401);
  if (!owner) return json({ error: "Owner only", reason: "owner_only" }, 403);
  const channel = /^\/api\/feedback\/([a-z0-9_]{1,25})$/.exec(path)?.[1] ?? "";
  if (!channel || (await channelState(env, channel)) === null) return json({ error: "Not found" }, 404);
  if (request.method !== "GET") return json({ error: "Use GET" }, 405);
  const r = await roomFetch(null, env, channel, "/feedback");
  return json(await r.json(), r.status);
}
// Dev-token routes (/api/devtools/<channel>/<action>), the test site's scripts only: save a profile for any test account,
// or feed one fake chat line through the room (the bot's reply comes back in the JSON; nothing is posted to Twitch). The
// room repeats the DEV_TOOLS_TOKEN check.
async function devtoolsRoute(request: Request, env: Env, path: string, dev: boolean): Promise<Response> {
  // both groups are required in the pattern, so a match has them
  const m = /^\/api\/devtools\/([a-z0-9_]{1,25})\/(profile|chat|live|shop|style|sprite|export)$/.exec(path) as
    | (RegExpExecArray & [string, string, string])
    | null;
  if (!dev || !m) return json({ error: "Not found" }, 404);
  const [, channel, action] = m;
  const st = await channelState(env, channel);
  if (!isOn(st)) return json(offError(st), 403);
  const room = (p: string, body: JsonObject) => roomFetch(null, env, channel, p, postJson(body));
  // A copy of the channel for a site of its own (branch miolaf-frozen imports it): room tables and mod access.
  if (action === "export") {
    if (request.method !== "GET") return json({ error: "Use GET" }, 405);
    const r = await roomFetch(null, env, channel, "/export");
    if (!r.ok) return json(await r.json(), r.status);
    const [broadcaster, modsconnected] = await Promise.all([
      record(env, "broadcaster:" + channel),
      record(env, "modsconnected:" + channel),
    ]);
    return json({ channel, at: Date.now(), tables: await r.json(), auth: { broadcaster, modsconnected } });
  }
  if (action === "sprite") return devSprite(request, env, channel);
  if (request.method !== "POST") return json({ error: "Use POST" }, 405);
  const data = await bodyJson(request, 4000);
  // {live:true} starts a pretend stream for !checkin (a new stream id each time), {live:false} ends it, {live:null} asks Twitch again.
  if (action === "live") {
    const live = parseDevLive(data);
    if (!live.ok) return json({ error: live.error }, 400);
    return room("/dev-live", { live: live.value.live, streamId: live.value.streamId.slice(0, 40) });
  }
  const account = parseDevAccount(data);
  if (!account.ok) return json({ error: account.error }, 400);
  const userId = account.value.userId,
    username = account.value.username.toLowerCase(),
    displayName = (account.value.displayName || username).slice(0, 48);
  if (!/^[a-zA-Z0-9_:-]{1,64}$/.test(userId) || !/^[a-z0-9_]{1,25}$/.test(username))
    return json({ error: "userId and username required" }, 400);
  if (action === "profile") {
    // The dev tools may leave the look out (a plain fighter), and never send upgrades or a hat.
    const look = parseProfileSave({
      ...data,
      avatar: data.avatar === undefined ? "player" : data.avatar,
      color: data.color === undefined ? "#4FA3FF" : data.color,
      defaultAbility: data.defaultAbility === undefined ? "strike" : data.defaultAbility,
      stats: undefined,
      hat: undefined,
    });
    if (!look.ok) return json({ error: "Invalid profile fields" }, 400);
    const { avatar, color, defaultAbility, pet, loadout } = look.value;
    const profile = { userId, username, displayName, avatar, color, defaultAbility, pet, ...loadout };
    return internal(request, env, channel, "/profile", profile, userId);
  }
  // A bot buys a pet, a hat, a cosmetic or a build slot, the same room call as POST /api/shop.
  if (action === "shop") {
    const item = parseShopBuy(data);
    if (!item.ok) return json({ error: "Invalid item" }, 400);
    return internal(request, env, channel, "/shop", { userId, ...item.value }, userId);
  }
  // Style dollars as a channel point redemption adds them (server/points.ts), so the shop split can be tried without a
  // real reward; a negative amount takes them back.
  if (action === "style") {
    const amount = data.amount;
    if (typeof amount !== "number" || !Number.isInteger(amount) || Math.abs(amount) > 100000)
      return json({ error: "amount: a whole number up to 100000" }, 400);
    return room("/dev-style", { userId, amount });
  }
  const text = account.value.text.slice(0, 500);
  if (!text.trim()) return json({ error: "text required" }, 400);
  if (data.mod !== undefined && typeof data.mod !== "boolean") return json({ error: "mod: true or false" }, 400);
  return room("/dev-chat", { userId, username, displayName, text, mod: data.mod === true });
}
// A devtools bot's approved viewer sprite (devtoolsRoute, so the dev token and an open channel are already checked).
// POST {login:"testbot_a", label, image:"<base64 PNG>"} goes through validateSprite and the room's approval
// (seedDevSprite) -> 201 {ok, id, status:"live", worn, url}; DELETE {login} removes every sprite that bot owns ->
// {ok, userId, removed:[id]}; a DELETE body over 1 KB -> 413 body_too_large. Only testbot_a to testbot_d may own
// one (DEV_SPRITE_BOT), never a real viewer.
async function devSprite(request: Request, env: Env, channel: string): Promise<Response> {
  if (request.method !== "POST" && request.method !== "DELETE") return json({ error: "Use POST or DELETE" }, 405);
  const post = request.method === "POST";
  const tooLarge: [string, string] = post
    ? ["image_too_large", "The sprite is larger than 64 KB"]
    : ["body_too_large", "Send only {login}: the body is larger than 1 KB"];
  const body = await bodyOr(bodyJson(request, post ? SPRITE_BODY_LIMIT : 1000), tooLarge);
  if (body instanceof Response) return body;
  const letter = typeof body.login === "string" ? DEV_SPRITE_BOT.exec(body.login.toLowerCase())?.[1] : undefined;
  if (!letter) return refuse(400, "not_a_bot", "login: a devtools bot, testbot_a to testbot_d");
  const userId = "testbot:" + letter,
    username = "testbot_" + letter;
  if (request.method === "DELETE")
    return roomFetch(null, env, channel, "/dev-sprite?userId=" + encodeURIComponent(userId), { method: "DELETE" });
  const input = parseSpriteSubmit({ label: body.label, image: body.image });
  if (!input.ok) return refuse(400, input.error, "Send {login, label, image}");
  const checked = validateSprite(input.value);
  if (checked.reason) return refuse(checked.status, checked.reason, checked.error);
  const sprite = { userId, username, displayName: username, label: checked.label, image: input.value.image };
  return roomFetch(null, env, channel, "/dev-sprite", postJson(sprite));
}
async function staticCatalog(env: Env, url: URL): Promise<CatalogEntry[]> {
  const r = await env.ASSETS.fetch(new Request(url.origin + "/assets/characters.json"));
  return r.ok ? r.json<CatalogEntry[]>() : [];
}
// The /play/ channel picker in one request: each listed channel with its top three ranked fighters (and the uploaded
// looks they wear, which only that channel's catalog has), plus the built-in catalog once, and whether this site is full
// (the search then can't invite a streamer here). Kept a minute per isolate.
let pickerCache: { data: PickerData; at: number } | null = null;
async function picker(request: Request, env: Env, url: URL): Promise<PickerData> {
  if (pickerCache && Date.now() - pickerCache.at < 60000) return pickerCache.data;
  const [logins, catalog, full] = await Promise.all([publicChannels(env), staticCatalog(env, url), isFull(env)]),
    builtin = new Set(catalog.map((e) => e.id));
  const channels = await Promise.all(
    logins.map(async (login) => {
      try {
        const r = await internal(request, env, login, "/leaderboard"),
          board = r.ok ? await r.json<BoardRow[]>() : [];
        const top = board
          .filter((p) => p.wins + p.losses > 0)
          .slice(0, 3)
          .map(({ displayName, username, elo, avatar }) => ({ displayName, username, elo, avatar }));
        const own = top.filter((p) => !builtin.has(p.avatar)).map((p) => p.avatar);
        const c = own.length ? await internal(request, env, login, "/catalog") : null,
          looks = c?.ok ? (await c.json<CatalogEntry[]>()).filter((e) => own.includes(e.id)) : [];
        return { login, top, ...(looks.length ? { catalog: looks } : {}) };
      } catch {
        return { login, top: [] };
      }
    }),
  );
  pickerCache = { data: { channels, catalog, full }, at: Date.now() };
  return pickerCache.data;
}
// Every response leaves through secure() (server/security.ts): HSTS on https, and a locked-down CSP on /api and /auth.
const API_PATH = /^\/(api|auth)\//;
export default {
  // tests call it without a ctx
  async fetch(request: Request, env: Env, ctx?: ExecutionContext) {
    const r = await handle(request, env, ctx),
      url = new URL(request.url);
    // One place for all routes: a session still under the old cookie name moves to the __Host- one (until 2027-01-07).
    return migrateSessionCookie(request, env, secure(r, url, API_PATH.test(url.pathname) ? API_CSP : ""));
  },
  // The daily cron (cloudflare.config.ts): back up every channel into D1. With the BACKUP_FLOW binding it starts
  // today's BackupWorkflow (server/backup-workflow.ts, one retried step per channel); without it, or when the Workflow
  // can't be reached, it backs up channel by channel here (server/backups.ts).
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (!env.BACKUPS || !env.INTERNAL_SECRET) return;
    const at = controller.scheduledTime;
    const serial = () =>
      backupChannels(env, at, (channel, p, init) => roomFetch(null, env, channel, p, init)).then((results) => {
        const failed = results.filter((r) => !r.ok);
        if (failed.length)
          return logWorkerError(env, new Error(`Daily backup failed for ${failed.length} channel(s)`), { failed });
      });
    const run = (env.BACKUP_FLOW ? startBackupFlow(env.BACKUP_FLOW, at) : Promise.resolve(false))
      .then((started) => (started ? undefined : serial()))
      .catch((e) => logWorkerError(env, e, { source: "backup" }));
    ctx.waitUntil(run);
  },
} satisfies ExportedHandler<Env>;
async function handle(request: Request, env: Env, ctx: ExecutionContext | undefined): Promise<Response> {
  let path = "";
  try {
    const url = new URL(request.url),
      mutating = !["GET", "HEAD", "OPTIONS"].includes(request.method),
      rooms = (channel: string, p: string, init?: RequestInit) => roomFetch(null, env, channel, p, init);
    path = url.pathname;
    // Twitch EventSub posts here: no session and no Origin header; the HMAC signature authenticates it.
    if (path === EVENTSUB_PATH) {
      if (!env.INTERNAL_SECRET || !env.AUTH_SECRET) return json({ error: "Server secrets are not configured" }, 503);
      const botId = async () => (env.CHAT_BOT === "1" ? String((await record(env, "bot:twitch"))?.id || "") : "");
      return await handleEventsub(request, env, {
        channels: CHANNELS,
        roomFetch: rooms,
        origin: (channel) => siteOrigin(env, url, channel),
        findChannel: async (id) =>
          (id && (await listRecords(env, "channel:")).find((x) => x.value?.id === id)?.value?.login) || "",
        isEnabled: async (channel) => isOn(await channelState(env, channel)),
        botUserId: botId,
        sentry: sentryChannels(env),
        sentryOwnerId: () => ownerId(env),
        // A !sentry command: answered on the owner's Discord webhook after the 204, never in chat (sentryCommandNotice)
        sentryCommand: (cmd) => ctx?.waitUntil?.(sentryCommandNotice(env, rooms, cmd)),
        // Sentry mode: the line is counted in its channel's room after the 204 (server/sentry.ts); a failure is only logged.
        recordChat: (line) => {
          if (!ctx?.waitUntil) return; // no ctx (tests): nothing would keep the fetch alive, so it isn't started
          ctx.waitUntil(
            rooms(
              line.channel,
              "/sentry/chat",
              postJson({ messageId: line.messageId, userId: line.userId, login: line.login, features: line.features }),
            )
              .then((r) => {
                if (!r.ok) console.warn("sentry record rejected", r.status);
              })
              .catch((e) => console.warn("sentry record failed", e?.message)),
          );
        },
        // The bot's reply goes out after Twitch has its 204; what Twitch said goes back to the room (bot status and owner log).
        sendChat: (args) =>
          ctx?.waitUntil?.(
            sendChatMessages(env, args)
              .then((results) => rooms(args.channel, "/bot-sent", postJson({ results })))
              .catch((e) => console.warn("bot reply report failed", e?.message)),
          ),
        // A redemption: mark it on Twitch (FULFILLED, or CANCELED to refund), tell the room, then post the bot's line.
        onRedeemed: ({ redemption: r, mark, reply }) =>
          ctx?.waitUntil?.(
            (async () => {
              if (mark) {
                const marked = { channel: r.channel, rewardId: r.rewardId, redemptionId: r.id, status: mark };
                const status = await markRedemption(env, marked);
                await rooms(r.channel, "/points/marked", postJson({ redemptionId: r.id, status }));
              }
              const senderId = await botId();
              if (!reply || !senderId) return;
              const results = await sendChatMessages(env, {
                broadcasterId: r.broadcasterId,
                senderId,
                messages: [reply],
              });
              await rooms(r.channel, "/bot-sent", postJson({ results }));
            })().catch((e) => console.warn("redemption follow-up failed", e?.message)),
          ),
      });
    }
    // A dev token is not a browser credential, so it skips the same-origin check; a wrong one is refused outright.
    const dev = request.headers.has("Authorization") ? await devToken(request, env) : false;
    if (request.headers.has("Authorization") && !dev && path.startsWith("/api/"))
      return json({ error: "Invalid dev token" }, 401);
    if (mutating && !dev && request.headers.get("Origin") !== url.origin)
      return json({ error: "Same-origin request required" }, 403);
    if (path.startsWith("/auth/")) return await handleAuth(request, env, (p) => ctx?.waitUntil?.(p));
    if (path === "/robots.txt" || path === "/sitemap.xml") return seoFile(url, path);
    if (!path.startsWith("/api/")) return channelPageRedirect(env, url) || (await page(request, env, url, ctx));
    // Public health check: up or not, plus the build's app version and commit (public: the version is on /changelog/,
    // the commit is a build id) so scripts/deploy.ts can tell what is live. Twitch setup stays in /api/dev/diagnostics.
    if (path === "/api/health") {
      const ok = !!(env.INTERNAL_SECRET && env.AUTH_SECRET);
      return json({ ok, ...buildInfo(env) }, ok ? 200 : 503);
    }
    if (!env.INTERNAL_SECRET || !env.AUTH_SECRET) return json({ error: "Server secrets are not configured" }, 503);
    // The dev token is the owner only on DEV_OWNER_PATHS; elsewhere it is nobody (and reads no session cookie).
    const s = dev ? null : await session(request, env),
      user = dev ? (DEV_OWNER_PATHS.test(path) ? await devUser(env) : null) : s?.user || null,
      owner = await isOwner(env, user);
    if (path.startsWith("/api/devtools/")) return await devtoolsRoute(request, env, path, dev);
    if (path === "/api/session")
      return json({ user, owner, configured: configured(env), channels: CHANNELS, productionEnabled: false });
    // /play/ asks which stream the viewer watches, so nobody saves a fighter on the wrong channel.
    if (path === "/api/channels")
      return json({ channels: await publicChannels(env), defaultChannel: site.defaultChannel });
    // Also kept in the colo's cache, so a cold isolate doesn't ask every channel's room again (server/edge-cache.ts).
    if (path === "/api/picker")
      return await edgeCached(url.origin + path, EDGE_TTL.picker, ctx, async () =>
        json(await picker(request, env, url)),
      );
    if (path.startsWith("/api/sentry/")) return await sentryRoute(request, env, path, user, owner);
    if (path.startsWith("/api/feedback/")) return await feedbackRoute(request, env, path, user, owner);
    if (path.startsWith("/api/dev/"))
      return await handleDeveloper(request, env, {
        user,
        owner,
        dev,
        fresh: isFresh(s),
        url,
        path,
        bodyJson,
        roomFetch: rooms,
        chatAction: (channel, action, opts) => chatAction(env, url, channel, action, opts),
        waitUntil: (p) => ctx?.waitUntil?.(p),
      });
    const match = CHANNEL_ROUTE.exec(path);
    if (!match) return json({ error: "Not found" }, 404);
    // route and channel are required groups in the pattern, and route is a ROUTES key; id is optional
    const [, route, channel, id] = match as RegExpExecArray & [string, keyof typeof ROUTES, string, string | undefined];
    const state = await channelState(env, channel);
    const reads = request.method === "GET";
    // A channel the owner turned off, or held for review, keeps only the streamer's sign-in and admin page (read),
    // the public lists and the viewer's own reads. Its admin writes, uploads and public image bytes stay closed.
    const heldByOwner = state === "paused" && (await ownerTurnedOff(env, channel));
    const heldOpen =
      route === "access" ||
      (route === "admin" && reads) ||
      ((route === "leaderboard" || route === "catalog" || route === "shop" || route === "profile") && reads) ||
      (["assets", "pets", "sprites"].includes(route) && reads && !id);
    // The site owner is not held: the owner's switch on /api/admin turns the channel back on.
    if (heldByOwner && !owner && !heldOpen)
      return json(
        { error: "The site owner turned PixFray off for this channel", reason: "owner_off", off: "paused" },
        403,
      );
    // The shop list and the viewer's own profile stay readable while paused (like pets), so viewers still see their
    // fighter and what they own; saving and buying stay closed.
    const openWhenPaused = OPEN_WHEN_PAUSED.includes(route) || ((route === "shop" || route === "profile") && reads);
    if (!isOn(state) && !(state === "paused" && openWhenPaused)) return json(offError(state), 403);
    if (route === "live" && request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return json({ error: "WebSocket upgrade required" }, 426);
    // 30 writes a minute per signed-in user (profile saves, buys, uploads, admin changes), counted in AuthStore across channels. Reads and dev-token calls are not counted.
    if (mutating && user && !dev && WRITE_ROUTES.includes(route)) {
      const limited = await writeLimit(env, user.id);
      if (limited) return limited;
    }
    return await ROUTES[route]({
      request,
      env,
      url,
      channel,
      state,
      user,
      owner,
      dev,
      id: id || "",
      bodyJson,
      access: () => access(env, user, channel),
      roomFetch: (p, init) => rooms(channel, p, init),
      ctx,
    });
  } catch (error) {
    // what bodyJson, setPaused and chatAction throw; another Error has no status (a thrown null or undefined would
    // fail here, as it does on main)
    const e = error as HttpError;
    if (!e.status) {
      const logged = logWorkerError(env, error, { path });
      if (ctx?.waitUntil) ctx.waitUntil(logged);
      else await logged;
    }
    return json(
      {
        error: e.status ? e.message : "Service unavailable; check owner diagnostics",
        ...(e.status && e.reason ? { reason: e.reason } : {}),
        ...(e.reconnect ? { reconnect: e.reconnect } : {}),
        ...(e.connectedElsewhere ? { connectedElsewhere: e.connectedElsewhere } : {}),
      },
      e.status || 503,
    );
  }
}

/** What a channel route (/api/<route>/<channel>[/<id>]) gets once the gates in handle() have passed. */
type RouteArgs = {
  request: Request;
  env: Env;
  url: URL;
  channel: string;
  state: Awaited<ReturnType<typeof channelState>>;
  user: TwitchUser | null;
  owner: boolean;
  /** The test site's dev token sent this. It is the owner only on DEV_OWNER_PATHS, and on /api/dev, /api/admin and
   * /api/assets writes only for the ops in developer.ts DEV_TOKEN_ALLOWED; elsewhere it is nobody. */
  dev: boolean;
  id: string;
  bodyJson: typeof bodyJson;
  access: () => Promise<Access>;
  roomFetch: (path: string, init?: RequestInit) => Promise<Response>;
  /** Keeps a cache put alive after the answer (absent in tests, which then await it). */
  ctx: ExecutionContext | undefined;
};
type Route = (a: RouteArgs) => Promise<Response>;
// Read-only routes answer any other method, HEAD included, with 405.
const getOnly =
  (route: Route): Route =>
  async (a) =>
    a.request.method === "GET" ? route(a) : json({ error: "Method not allowed" }, 405);
const ROUTES = {
  // The public snapshot, the same for every viewer, kept 2 s in the colo's cache (server/edge-cache.ts). The owner and
  // the dev token pass a paused channel's gate, so their answer is never stored.
  state: getOnly(({ request, env, url, channel, owner, dev, ctx }) =>
    edgeCached(url.origin + url.pathname, EDGE_TTL.state, ctx, () => internal(request, env, channel, "/state"), {
      store: !owner && !dev,
      restamp: restampState,
    }),
  ),
  // Saved looks for the overlay: public, the same fields the leaderboard shows.
  live: getOnly(({ request, env, url, channel }) =>
    internal(request, env, channel, url.searchParams.get("role") === "overlay" ? "/live?role=overlay" : "/live"),
  ),
  profile,
  leaderboard: getOnly(leaderboard),
  looks: getOnly(({ request, env, url, channel }) =>
    internal(request, env, channel, "/looks?u=" + encodeURIComponent((url.searchParams.get("u") || "").slice(0, 600))),
  ),
  // Built-in characters plus the channel's own, the same for every viewer: kept 10 s in the colo's cache. ?fresh=1
  // skips the cached copy (and replaces it): the overlay after an unknown sprite id, the fighter page after a change.
  catalog: getOnly(({ request, env, url, channel, ctx }) =>
    edgeCached(
      url.origin + url.pathname,
      EDGE_TTL.catalog,
      ctx,
      async () => {
        const [s, d] = await Promise.all([staticCatalog(env, url), internal(request, env, channel, "/catalog")]);
        return json([...s, ...(d.ok ? await d.json<CatalogEntry[]>() : [])]);
      },
      { fresh: url.searchParams.get("fresh") === "1" },
    ),
  ),
  access: async (a) => json(await a.access()),
  admin,
  // Reads stay as handleUploads answers them; a dev-token write must be on DEV_TOKEN_ALLOWED (tests/upload-workerd.ts).
  assets: (a) =>
    a.dev && !["GET", "HEAD"].includes(a.request.method) && !devTokenAllowed(a.request.method, "assets")
      ? Promise.resolve(devTokenRefused())
      : handleUploads(a.request, a.env, a),
  // Pets (server/pets.ts): the public catalog and images; mods upload and delete their own.
  pets: (a) => handlePets(a.request, a),
  shop,
  // Viewer sprites (server/sprites.ts): a viewer sends one made from their own image (optionally redrawn by Workers
  // AI), mods approve or reject it.
  sprite: (a) => handleSprites(a.request, a.env, a, true),
  sprites: (a) => handleSprites(a.request, a.env, a, false),
} satisfies { [route: string]: Route };
const CHANNEL_ROUTE = new RegExp(
  "^/api/(" + Object.keys(ROUTES).join("|") + ")/([a-z0-9_]{1,25})(?:/([a-z0-9_-]{1,64}))?$",
);

// The leaderboard is public; ?private=1 (the mod page) adds dollars for mods and the owner only.
async function leaderboard({ request, env, url, channel, user, access: roles }: RouteArgs): Promise<Response> {
  if (url.searchParams.get("private") !== "1") return internal(request, env, channel, "/leaderboard");
  if (!(await roles()).canManage) return json({ error: "Moderator role required" }, user ? 403 : 401);
  return internal(request, env, channel, "/leaderboard?private=1");
}

// Shop: the public list with this channel's prices (GET), and a signed-in viewer buying with PixFray dollars (POST).
async function shop({ request, env, channel, user, id }: RouteArgs): Promise<Response> {
  if (request.method === "GET" && !id) return internal(request, env, channel, "/shop");
  if (request.method !== "POST" || id) return json({ error: "Use GET or POST" }, 405);
  if (!user) return json({ error: "Sign in to shop" }, 401);
  const item = parseShopBuy(await bodyJson(request, 1000));
  if (!item.ok) return json({ error: "Invalid item" }, 400);
  return internal(request, env, channel, "/shop", { userId: user.id, ...item.value }, user.id);
}

async function profile({ request, env, url, channel, user, id }: RouteArgs): Promise<Response> {
  if (!user) return json({ error: "Sign in to customize your profile" }, 401);
  if (id && (id !== "others" || request.method !== "GET")) return json({ error: "Not found" }, 404);
  if (id) return json({ fighters: await fightersElsewhere(request, env, user, channel) });
  if (request.method === "GET")
    return internal(request, env, channel, "/profile?userId=" + encodeURIComponent(user.id));
  if (request.method !== "POST") return json({ error: "Use GET or POST" }, 405);
  // stats/hat are optional; the room checks them against the saved wins (server/upgrades.ts).
  const look = parseProfileSave(await bodyJson(request, 4000));
  // A save refused here never reaches the room, so log it there as the room logs its own refusals (owner log, warn row).
  const refused = async (reason: string, error: string, status = 400) => {
    await internal(request, env, channel, "/dev/log", {
      source: "warn",
      message: `${user.login} profile not saved: ${reason}`,
      context: { channel, action: "save", userId: user.id, user: user.login, reason },
    }).catch(() => {});
    return json({ error }, status);
  };
  if (!look.ok) return refused(look.error, "Invalid profile fields");
  const { avatar, color, defaultAbility, stats, hat, pet, loadout } = look.value;
  const dynamicRes = await internal(request, env, channel, "/catalog");
  const dynamic = dynamicRes.ok ? await dynamicRes.json<CatalogEntry[]>() : [];
  const character = [...(await staticCatalog(env, url)), ...dynamic].find((x) => x.id === avatar);
  if (!character) return refused("unknown_character", "Unknown character");
  // An approved viewer sprite belongs to the viewer who made it.
  if (character.owner && character.owner !== user.id)
    return refused("sprite_not_owned", "That sprite belongs to another viewer", 403);
  const saved = await internal(
    request,
    env,
    channel,
    "/profile",
    {
      userId: user.id,
      username: user.login,
      displayName: user.displayName,
      avatar,
      color,
      defaultAbility,
      stats,
      hat,
      pet,
      ...loadout,
    },
    user.id,
  );
  if (saved.ok) {
    const channels = [channel, ...(await fighterIndex(env, user.id)).filter((c) => c !== channel)];
    const until = Date.now() + FIGHTER_INDEX_MS;
    await record(env, "fighters:" + user.id, { channels: channels.slice(0, FIGHTER_INDEX_MAX) }, until).catch((e) =>
      console.warn("fighter index write failed", e?.message),
    );
  }
  return saved;
}

async function admin(a: RouteArgs): Promise<Response> {
  if (a.request.method !== "GET" && a.request.method !== "POST") return json({ error: "Use GET or POST" }, 405);
  const roles = await a.access();
  if (!roles.canManage) return json({ error: roles.reason || "Moderator role required" }, a.user ? 403 : 401);
  if (a.dev && a.request.method === "GET" && !devTokenAllowed("GET", "admin")) return devTokenRefused();
  // canManage means a signed-in user
  return a.request.method === "GET" ? adminView(a, roles) : adminAction(a, roles, a.user!);
}

async function adminView({ request, env, channel, state }: RouteArgs, roles: Access): Promise<Response> {
  const r = await internal(request, env, channel, "/admin");
  if (!r.ok) return r;
  const data = await r.json<JsonObject>();
  // modsReady: the broadcaster's token is stored, so moderators can be checked and open this page too.
  // modsLapsed: mod access was connected once (modsconnected:<login>, never expires) but the token has expired since.
  // Viewing this page keeps a stored token alive, and a token seen without its marker (connected before the marker
  // existed) gets one.
  const [broadcaster, marker] = await Promise.all([
    record(env, "broadcaster:" + channel),
    record(env, "modsconnected:" + channel),
  ]);
  const modsReady = !!broadcaster,
    modsLapsed = !modsReady && !!marker;
  // pointsReady: the stored token carries channel:manage:redemptions (the points sign-in), read from the scopes sealed
  // with it; renewals keep them. Twitch can still refuse later, which createPointReward answers with the sign-in link.
  const pointsReady = broadcaster
    ? !!(await unseal<{ scopes?: string[] }>(env, broadcaster).catch(() => null))?.scopes?.includes(POINTS_SCOPE)
    : false;
  if (broadcaster)
    await Promise.all([
      touchBroadcaster(env, channel, broadcaster),
      marker ? null : markModsConnected(env, channel),
    ]).catch((e) => console.warn("mods record refresh failed", e?.message)); // rare writes: weekly, and once per channel
  const bot = env.CHAT_BOT === "1" ? await record<{ login?: string } | null>(env, "bot:twitch") : null;
  return json({
    ...data,
    access: roles,
    checkinTestAllowed: channel === site.defaultChannel,
    chatBot: env.CHAT_BOT === "1" ? { login: bot?.login || "", debug: env.BOT_DEBUG === "1" } : null,
    lootOn: lootChannels(env).includes(channel),
    modsReady,
    modsLapsed,
    pointsLogin: pointsLoginUrl(channel),
    pointsReady,
    channelState: state,
  });
}

async function adminAction(
  { request, env, url, channel, dev, roomFetch: room }: RouteArgs,
  roles: Access,
  user: TwitchUser,
): Promise<Response> {
  const actor = user.displayName || user.login;
  // Until the role checks below pass, data.action and data.takeover are only compared; then the body is parsed.
  const data = await bodyJson(request, 12000);
  if (dev && !devTokenAllowed("POST", "admin", data.action)) return devTokenRefused();
  // Turn PixFray off or back on: the broadcaster or the owner, never a mod. Fighters and ranks are kept.
  if (data.action === "pauseChannel" || data.action === "resumeChannel") {
    if (!roles.owner && !roles.broadcaster)
      return json({ error: "Only " + channel + " can turn PixFray off or on" }, 403);
    await setPaused(env, channel, data.action === "pauseChannel", roles.owner ? "owner" : "broadcaster");
    return json({ ok: true, channelState: data.action === "pauseChannel" ? "paused" : "on" });
  }
  // Sets one fighter's rank by hand, to repair a rank lost to a bug: the site owner only, so no channel can raise its own.
  if (data.action === "restoreRank" && !roles.owner)
    return json({ error: "Only the site owner can restore a rank", reason: "owner_only" }, 403);
  // Can't be undone, or moves chat away from another site: the broadcaster or the owner, never a mod.
  const only =
    (data.action === "resetAllRanks" && "reset all ranks") ||
    (data.takeover === true && "move chat from another site") ||
    ((data.action === "createPointReward" || data.action === "deletePointReward") && "change channel point rewards") ||
    (data.action === "removePlayer" && "remove a fighter's saved profile");
  if (only && !roles.owner && !roles.broadcaster)
    return json({ error: `Only ${channel} can ${only}`, reason: "broadcaster_only" }, 403);
  const parsed = parseAdminBody(data);
  if (!parsed.ok) return json({ ok: false, reason: parsed.error, error: parsed.error }, 400);
  const { action, takeover, value } = parsed.value;
  // Check-in test mode: !checkin answers while offline for 15 minutes, saving nothing. Any mod can turn it on or off,
  // on the site's own channel only, so a test never reaches another streamer's chat.
  if (action === "checkinTest") {
    if (channel !== site.defaultChannel)
      return json({ error: "Check-in test mode is only for " + site.defaultChannel + "'s channel" }, 403);
    const r = await room("/checkin-test", postJson({ on: value, by: actor }));
    return json(await r.json(), r.status);
  }
  if (action === "createPointReward" || action === "deletePointReward")
    return pointsAction(env, url, channel, action, parsed.value.payload, actor);
  if (action === "connectChat" && env.CHAT_BOT !== "1" && channel !== site.defaultChannel)
    return json({ error: "This channel needs the PixFray chat bot for chat." }, 400);
  if (action === "connectChat" || action === "disconnectChat")
    return chatAction(env, url, channel, action, { takeover });
  return internal(
    request,
    env,
    channel,
    "/admin",
    // after the fields, so a role sent in the body can't replace the one access() found (mods have gift limits)
    {
      ...parsed.value.fields,
      actorId: user.id,
      actorName: actor,
      actorRole: roles.owner ? "owner" : roles.broadcaster ? "broadcaster" : "mod",
    },
    user.id,
  );
}
