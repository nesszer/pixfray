// Kick public API client, sealed broadcaster/app tokens, webhook subscription lifecycle and the Kick ChatAdapter.
// Tokens are sealed with AUTH_SECRET under broadcaster:<channel> and app-token:kick; refresh is single-flight per
// isolate and compare-and-swap in AuthStore so two isolates rotating a refresh token never lose the newer one.
import { authStub, keepBroadcaster, randomToken, record, seal, unseal, POINTS_SCOPE } from "./auth.ts";
import type { Sealed, StoredSeal } from "./auth.ts";
import { registerChatAdapter } from "./chat-adapter.ts";
import type { SubscriptionCheck } from "./chat-adapter.ts";
import { channelOwnerId, channelState, isOn } from "./channels.ts";
import { localTestMode } from "./eventsub.ts";
import type { ChatLine, ChatSubscriptionSummary, ConnectChatOptions } from "./eventsub.ts";
import { httpError } from "./http.ts";
import {
  parseKickChatResp,
  parseKickLivestreams,
  parseKickPostSubscriptions,
  parseKickSubscriptions,
  parseKickTokens,
} from "./kick-parse.ts";
import type { KickSubscription, KickTokens } from "./kick-parse.ts";
import { PLATFORM_CAPS, channelPlatform, isPlatformEnabled } from "./platforms.ts";
import site from "../site.config.js";
import type { Env } from "./env.ts";
import type { SendResult } from "./model.ts";
import type { JsonObject } from "./parse.ts";
export * from "./kick-parse.ts";

export const KICK_AUTH_HOST = "https://id.kick.com";
export const KICK_API_HOST = "https://api.kick.com";
export const KICK_CHAT_MAX_GRAPHEMES = 500;
export const KICK_CHAT_MAX_UTF8_BYTES = 2048;
export const KICK_CHAT_EVENT = "chat.message.sent";

const TOKEN_MS = 90 * 86400000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether ENABLED_PLATFORMS switches Kick on. */
export const kickEnabled = (env: Pick<Env, "ENABLED_PLATFORMS">): boolean => isPlatformEnabled(env, "kick");
/** Whether the Kick app credentials and sealing secrets are all bound. */
export const kickConfigured = (env: Env): boolean =>
  !!(env.KICK_CLIENT_ID && env.KICK_CLIENT_SECRET && env.AUTH_SECRET && env.INTERNAL_SECRET);

/** The Kick bot display name from the site's bot login (site.config.js keeps the account login). */
function kickBotDisplay(): string {
  const login = site.bot.production || site.bot.test || "";
  return login ? login.charAt(0).toUpperCase() + login.slice(1).replace(/fray$/, "Fray") : "";
}

/** Admin view fields and token upkeep for any channel: Kick hides Twitch mod state and channel points and names its bot. */
export async function adminViewFields(
  env: Env,
  channel: string,
  bot: { login?: string } | null,
  touch: (env: Env, channel: string, sealed: StoredSeal) => Promise<unknown> | null,
  mark: (env: Env, channel: string) => Promise<unknown>,
): Promise<JsonObject> {
  const kick = channelPlatform(channel) === "kick";
  const [broadcaster, marker] = await Promise.all([
    record<StoredSeal | null>(env, "broadcaster:" + channel),
    record<StoredSeal | null>(env, "modsconnected:" + channel),
  ]);
  const modsReady = !kick && !!broadcaster,
    modsLapsed = !kick && !modsReady && !!marker;
  if (broadcaster)
    await Promise.all([touch(env, channel, broadcaster), kick || marker ? null : mark(env, channel)]).catch((e) =>
      console.warn("mods record refresh failed", e?.message),
    ); // rare writes: weekly, and once per channel
  const pointsReady = broadcaster
    ? !!(await unseal<{ scopes?: string[] }>(env, broadcaster).catch(() => null))?.scopes?.includes(POINTS_SCOPE)
    : false;
  return {
    platform: channelPlatform(channel) ?? "twitch",
    chatBot: kick
      ? { login: kickBotDisplay(), debug: false }
      : env.CHAT_BOT === "1"
        ? { login: bot?.login || "", debug: env.BOT_DEBUG === "1" }
        : null,
    ...(kick ? { points: null } : {}),
    modsReady,
    modsLapsed,
    pointsReady,
  };
}

// ---------- chat text ----------

const graphemes = (text: string): string[] => {
  if (typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    return Array.from(segmenter.segment(text), (part) => part.segment);
  }
  return Array.from(text);
};
/** One bot line for Kick: collapsed spaces, a PixFray prefix before a command character, then 500 graphemes / 2048 bytes. */
export function kickBotMessage(message: unknown): string {
  const text = String(message || "")
    .replace(/\s+/g, " ")
    .trim();
  const full = /^[!/.]/.test(text) ? "PixFray: " + text : text;
  const parts = graphemes(full).slice(0, KICK_CHAT_MAX_GRAPHEMES);
  const encoder = new TextEncoder();
  while (parts.length && encoder.encode(parts.join("")).length > KICK_CHAT_MAX_UTF8_BYTES) parts.pop();
  return parts.join("");
}

// ---------- sealed broadcaster token and race-safe refresh ----------

export type KickBroadcasterToken = {
  access_token: string;
  refresh_token: string;
  expiresAt: number;
  scope: string;
  userId: string;
  nativeId: string;
  slug: string;
  validatedAt: number;
};
export type KickTokenInfo = { userId: string; nativeId: string; slug: string; scope?: string };
export type KickBroadcaster = {
  userId: string;
  nativeId: string;
  slug: string;
  call: (path: string, init?: RequestInit) => Promise<Response>;
};

export async function keepKickToken(env: Env, channel: string, tokens: KickTokens, info: KickTokenInfo): Promise<void> {
  if (!tokens.refresh_token) throw new Error("Kick refresh token is missing");
  const now = Date.now();
  const token: KickBroadcasterToken = {
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
    expiresAt: now + tokens.expires_in * 1000,
    scope: info.scope ?? tokens.scope,
    userId: info.userId,
    nativeId: info.nativeId,
    slug: info.slug,
    validatedAt: now,
  };
  await keepBroadcaster(env, channel, await seal(env, token));
}

const inFlightRefresh = new Map<string, Promise<KickBroadcasterToken>>();
const readKickSeal = (env: Env, channel: string): Promise<StoredSeal | null> =>
  record<StoredSeal | null>(env, "broadcaster:" + channel);
async function readKickToken(env: Env, channel: string): Promise<KickBroadcasterToken | null> {
  const stored = await readKickSeal(env, channel);
  return stored ? unseal<KickBroadcasterToken>(env, stored) : null;
}
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

async function refreshKickToken(
  env: Env,
  channel: string,
  token: KickBroadcasterToken,
  prevStored: StoredSeal,
): Promise<KickBroadcasterToken> {
  let r: Response;
  try {
    r = await fetch(KICK_AUTH_HOST + "/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: token.refresh_token,
        client_id: env.KICK_CLIENT_ID || "",
        client_secret: env.KICK_CLIENT_SECRET || "",
      }),
    });
  } catch {
    throw httpError("Kick authorization unavailable", 502);
  }
  if (r.ok) {
    const parsed = parseKickTokens(await r.json<unknown>().catch(() => undefined));
    if (!parsed.ok) throw httpError("Kick authorization unavailable", 502);
    const next: KickBroadcasterToken = {
      ...token,
      access_token: parsed.value.access_token,
      refresh_token: parsed.value.refresh_token || token.refresh_token,
      expiresAt: Date.now() + parsed.value.expires_in * 1000,
      scope: parsed.value.scope || token.scope,
      validatedAt: Date.now(),
    };
    const sealed = await seal(env, next);
    const written = await authStub(env).write(
      "broadcaster:" + channel,
      { ...sealed, touched: Date.now() },
      Date.now() + TOKEN_MS,
      prevStored,
    );
    if (written.ok) return next;
    if (written.status === 409) {
      const newer = await readKickToken(env, channel);
      if (newer && newer.userId === token.userId) return newer;
      throw httpError("Kick authorization unavailable", 502);
    }
    throw httpError("Kick authorization unavailable", 502);
  }
  if (r.status !== 400 && r.status !== 401) throw httpError("Kick authorization unavailable", 502);
  // A definite refusal: another isolate may already have rotated the refresh token; adopt its saved token.
  let now = await readKickToken(env, channel);
  if (now?.refresh_token === token.refresh_token) {
    await wait(300);
    now = await readKickToken(env, channel);
  }
  if (now && now.userId === token.userId && now.refresh_token !== token.refresh_token) return now;
  throw httpError("Broadcaster must reconnect Kick", 401);
}

/** The channel's sealed Kick broadcaster token, or null when no Kick account is connected. */
export async function openKickBroadcaster(env: Env, channel: string): Promise<KickBroadcaster | null> {
  let sealStored = await readKickSeal(env, channel);
  if (!sealStored) return null;
  let token = await unseal<KickBroadcasterToken>(env, sealStored);
  const refresh = (): Promise<KickBroadcasterToken> => {
    const running = inFlightRefresh.get(channel);
    if (running) return running;
    const prev = sealStored as StoredSeal; // as: checked non-null above and kept current after each refresh
    const pending = refreshKickToken(env, channel, token, prev);
    inFlightRefresh.set(channel, pending);
    const clear = () => {
      if (inFlightRefresh.get(channel) === pending) inFlightRefresh.delete(channel);
    };
    pending.then(clear, clear);
    return pending;
  };
  const adopt = async (): Promise<void> => {
    token = await refresh();
    sealStored = (await readKickSeal(env, channel)) ?? sealStored;
  };
  const call = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const request = (): Promise<Response> => {
      const headers = new Headers(init.headers);
      headers.set("Authorization", "Bearer " + token.access_token);
      if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
      return fetch(KICK_API_HOST + path, { ...init, headers });
    };
    if (Date.now() >= token.expiresAt - 60_000) await adopt();
    let r = await request();
    if (r.status === 401) {
      await adopt();
      r = await request();
    }
    return r;
  };
  return { userId: token.userId, nativeId: token.nativeId, slug: token.slug, call };
}

// ---------- app token ----------

let appTokenCache: { clientId: string; token: string; expiresAt: number } | null = null;
/** Clears this isolate's app token and in-flight refresh map (tests and a fresh isolate). */
export function forgetKickCaches(): void {
  appTokenCache = null;
  inFlightRefresh.clear();
}
export async function kickAppToken(env: Env, fresh = false): Promise<string> {
  if (fresh) appTokenCache = null;
  const live = (t: { expiresAt: number }) => t.expiresAt > Date.now() + 60000;
  if (appTokenCache && appTokenCache.clientId === env.KICK_CLIENT_ID && live(appTokenCache)) return appTokenCache.token;
  if (!fresh) {
    const sealed = await record<Sealed | null>(env, "app-token:kick");
    if (sealed) {
      try {
        const t = await unsealApp(env, sealed);
        if (live(t)) {
          appTokenCache = { clientId: env.KICK_CLIENT_ID || "", token: t.access_token, expiresAt: t.expiresAt };
          return t.access_token;
        }
      } catch {}
    }
  }
  const r = await fetch(KICK_AUTH_HOST + "/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: env.KICK_CLIENT_ID || "",
      client_secret: env.KICK_CLIENT_SECRET || "",
    }),
  });
  if (!r.ok) throw httpError("Kick app token request failed (" + r.status + ")", 502);
  const parsed = parseKickTokens(await r.json<unknown>().catch(() => undefined));
  if (!parsed.ok) throw httpError("Kick app token request failed", 502);
  const expiresAt = Date.now() + Math.min(parsed.value.expires_in, 99 * 86400) * 1000;
  await record(
    env,
    "app-token:kick",
    await seal(env, { access_token: parsed.value.access_token, expiresAt }),
    expiresAt,
  );
  appTokenCache = { clientId: env.KICK_CLIENT_ID || "", token: parsed.value.access_token, expiresAt };
  return parsed.value.access_token;
}
const unsealApp = (env: Env, sealed: Sealed): Promise<{ access_token: string; expiresAt: number }> =>
  unseal<{ access_token: string; expiresAt: number }>(env, sealed);

async function kickAppFetch(env: Env, path: string, init: RequestInit = {}): Promise<Response> {
  const send = async (token: string): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set("Authorization", "Bearer " + token);
    headers.set("Accept", "application/json");
    if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    return fetch(KICK_API_HOST + path, { ...init, headers });
  };
  let r = await send(await kickAppToken(env));
  if (r.status === 401) r = await send(await kickAppToken(env, true));
  return r;
}

// ---------- chat out ----------

/** Posts one line as the Kick bot; never type user and never a broadcaster_user_id. */
export async function sendKickChatMessage(env: Env, line: ChatLine & { channel: string }): Promise<SendResult> {
  const broadcaster = await openKickBroadcaster(env, line.channel);
  if (!broadcaster) return { sent: false, reason: "broadcaster_not_connected" };
  const content = kickBotMessage(line.message);
  if (!content) return { sent: false, reason: "empty" };
  const sleep = line.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const replyTo = line.replyTo || "";
  const body = {
    content,
    type: "bot",
    ...(UUID_RE.test(replyTo) ? { reply_to_message_id: replyTo } : {}),
  };
  const post = () => broadcaster.call("/public/v1/chat", { method: "POST", body: JSON.stringify(body) });
  let r = await post();
  for (const base of [1100, 2200]) {
    if (r.status !== 429) break;
    const header = Number(r.headers.get("Retry-After"));
    const retryMs = Number.isFinite(header) && header >= 0 ? header * 1000 : 0;
    await sleep(Math.max(base, retryMs <= 2000 ? retryMs : 0));
    r = await post();
  }
  if (!r.ok) throw httpError("Kick send chat message failed (" + r.status + ")", 502);
  const parsed = parseKickChatResp(await r.json<unknown>().catch(() => undefined));
  if (!parsed.ok) throw httpError("Kick send chat message failed", 502);
  return { sent: parsed.value.is_sent, reason: parsed.value.is_sent ? "" : "not_sent" };
}

/** Sequential reply lines with the same ~1.1 s spacing as Twitch's sendChatMessages. */
export async function sendKickChatMessages(
  env: Env,
  {
    messages = [],
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    ...rest
  }: Omit<ChatLine, "message"> & { channel: string; messages?: string[] },
): Promise<SendResult[]> {
  const out: SendResult[] = [];
  for (const [i, message] of messages.entries()) {
    if (i) await sleep(1100);
    out.push(
      await sendKickChatMessage(env, { ...rest, message, sleep }).catch((e) => ({
        sent: false,
        reason: String(e?.message || e),
      })),
    );
  }
  return out;
}

// ---------- subscriptions and live lookup ----------

const nativeIdOf = (id: string): string => (id.startsWith("kick:") ? id.slice(5) : id);
const safeUrl = (origin: string): URL => {
  try {
    return new URL(origin);
  } catch {
    return new URL("https://localhost");
  }
};
const errorStatus = (error: unknown): unknown =>
  // as: httpError attaches status; anything else has no status and reads undefined
  typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
const isAuthError = (error: unknown): boolean => errorStatus(error) === 401 || errorStatus(error) === 403;

const matchingChatSubs = (subs: KickSubscription[], nativeId: string): KickSubscription[] =>
  subs.filter(
    (s) =>
      s.event === KICK_CHAT_EVENT &&
      s.version === 1 &&
      s.method === "webhook" &&
      (s.broadcaster_user_id === undefined || String(s.broadcaster_user_id) === nativeId),
  );
const kickSummary = (s: KickSubscription): ChatSubscriptionSummary => ({
  subscriptionId: s.id,
  status: "enabled",
  createdAt: Date.parse(s.created_at || "") || Date.now(),
});

export async function connectKickChat(
  env: Env,
  opts: ConnectChatOptions & { channel: string },
): Promise<ChatSubscriptionSummary> {
  if (localTestMode(env, opts.url))
    return { subscriptionId: "local-kick-" + randomToken().slice(0, 16), status: "enabled", createdAt: Date.now() };
  if (!kickEnabled(env)) throw httpError("Kick is not enabled", 403);
  if (!kickConfigured(env)) throw httpError("Kick is not set up yet", 503);
  const nativeId = nativeIdOf(opts.broadcasterId || "");
  if (!/^\d+$/.test(nativeId)) throw httpError("Kick channel id is missing", 409);
  const broadcaster = await openKickBroadcaster(env, opts.channel);
  const call = (path: string, init?: RequestInit): Promise<Response> =>
    broadcaster ? broadcaster.call(path, init) : kickAppFetch(env, path, init);
  const deleteSub = async (id: string): Promise<void> => {
    const r = await call("/public/v1/events/subscriptions?id=" + encodeURIComponent(id), { method: "DELETE" });
    if (!r.ok && r.status !== 404) throw httpError("Kick subscription delete failed (" + r.status + ")", 502);
  };
  const listPath = "/public/v1/events/subscriptions?broadcaster_user_id=" + encodeURIComponent(nativeId);
  const listed = await call(listPath);
  if (!listed.ok)
    throw httpError(
      "Kick subscription list failed (" + listed.status + ")",
      listed.status === 401 || listed.status === 403 ? listed.status : 502,
    );
  const parsed = parseKickSubscriptions(await listed.json<unknown>().catch(() => undefined));
  if (!parsed.ok) throw httpError("Kick subscription list failed", 502);
  const matching = matchingChatSubs(parsed.value, nativeId);
  const [keep, ...dupes] = matching;
  for (const dupe of dupes) await deleteSub(dupe.id);
  if (keep) return kickSummary(keep);
  const body = {
    events: [{ name: KICK_CHAT_EVENT, version: 1 }],
    method: "webhook",
    ...(broadcaster ? {} : { broadcaster_user_id: Number(nativeId) }),
  };
  const created = await call("/public/v1/events/subscriptions", {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (!created.ok)
    throw httpError(
      "Kick rejected the chat subscription (" + created.status + ")",
      created.status === 401 || created.status === 403 ? created.status : 502,
    );
  const posts = parseKickPostSubscriptions(await created.json<unknown>().catch(() => undefined));
  const first = posts.ok ? posts.value[0] : undefined;
  if (!first || first.error || !first.subscription_id)
    throw httpError("Kick chat subscription failed" + (first?.error ? ": " + first.error : ""), 502);
  return { subscriptionId: first.subscription_id, status: "enabled", createdAt: Date.now() };
}

export async function disconnectKickChat(
  env: Env,
  { channel, subscriptionId, url }: { channel: string; subscriptionId?: string | null; url: URL },
): Promise<void> {
  if (!subscriptionId || subscriptionId.startsWith("local-") || localTestMode(env, url)) return;
  const broadcaster = await openKickBroadcaster(env, channel);
  const path = "/public/v1/events/subscriptions?id=" + encodeURIComponent(subscriptionId);
  const r = broadcaster
    ? await broadcaster.call(path, { method: "DELETE" })
    : await kickAppFetch(env, path, { method: "DELETE" });
  if (!r.ok && r.status !== 404) throw httpError("Kick subscription delete failed (" + r.status + ")", 502);
}

export async function reconcileKickSubscription(
  env: Env,
  channel: string,
  subscriptionId: string,
): Promise<SubscriptionCheck | null> {
  if (!kickEnabled(env) || !kickConfigured(env)) return null;
  const ownerId = await channelOwnerId(env, channel);
  const nativeId = nativeIdOf(ownerId);
  if (!/^\d+$/.test(nativeId)) return null;
  const listPath = "/public/v1/events/subscriptions?broadcaster_user_id=" + encodeURIComponent(nativeId);
  let broadcaster: KickBroadcaster | null;
  try {
    broadcaster = await openKickBroadcaster(env, channel);
  } catch (error) {
    return isAuthError(error) ? { status: "authorization_revoked" } : null;
  }
  let listed: Response;
  try {
    listed = broadcaster ? await broadcaster.call(listPath) : await kickAppFetch(env, listPath);
  } catch (error) {
    return isAuthError(error) ? { status: "authorization_revoked" } : null;
  }
  if (!listed.ok) {
    if (listed.status === 401 || listed.status === 403) return { status: "authorization_revoked" };
    return null;
  }
  const parsed = parseKickSubscriptions(await listed.json<unknown>().catch(() => undefined));
  if (!parsed.ok) return null;
  const matching = matchingChatSubs(parsed.value, nativeId);
  if (matching.some((s) => s.id === subscriptionId)) return { status: "enabled" };
  const found = matching[0];
  if (found) return { status: "enabled", subscriptionId: found.id };
  if (!isOn(await channelState(env, channel))) return { status: "missing" };
  try {
    const sub = await connectKickChat(env, {
      broadcasterId: ownerId,
      channel,
      origin: env.PUBLIC_ORIGIN || "",
      url: safeUrl(env.PUBLIC_ORIGIN || ""),
    });
    return { status: "enabled", subscriptionId: sub.subscriptionId, createdAt: sub.createdAt };
  } catch (error) {
    return isAuthError(error) ? { status: "authorization_revoked" } : null;
  }
}

export async function kickLiveStream(env: Env, channel: string): Promise<{ id: string; startedAt: number } | null> {
  const ownerId = await channelOwnerId(env, channel);
  const nativeId = nativeIdOf(ownerId);
  if (!/^\d+$/.test(nativeId)) return null;
  const path = "/public/v1/users/livestreams?user_id=" + encodeURIComponent(nativeId);
  let r = await kickAppFetch(env, path).catch((): null => null);
  if (!r || r.status >= 500) {
    await wait(500);
    r = await kickAppFetch(env, path);
  }
  if (!r.ok) throw httpError("Kick stream lookup failed (" + r.status + ")", 502);
  const parsed = parseKickLivestreams(await r.json<unknown>().catch(() => undefined));
  if (!parsed.ok) throw httpError("Kick stream lookup failed", 502);
  const live = parsed.value[0];
  return live ? { id: live.id, startedAt: Date.parse(live.started_at) || 0 } : null;
}

// ---------- adapter registration ----------

export function registerKickAdapter(): void {
  registerChatAdapter({
    platform: "kick",
    caps: PLATFORM_CAPS.kick,
    sendChat: (env, line) => sendKickChatMessage(env, line),
    liveStream: (env, channel) => kickLiveStream(env, channel),
    connectChat: (env, opts) => connectKickChat(env, opts),
    disconnectChat: (env, opts) => disconnectKickChat(env, opts),
    reconcileSubscription: (env, channel, subscriptionId) => reconcileKickSubscription(env, channel, subscriptionId),
  });
}
registerKickAdapter();
