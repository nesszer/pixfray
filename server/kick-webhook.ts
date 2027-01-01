// Kick chat webhook: POST /api/kick/webhook. RSA-SHA256 verifies `<messageId>.<timestamp>.<rawBody>` against
// Kick's public key (cached per isolate, refetched on a rotation at most once a minute), then only command lines reach
// the channel's Durable Object. Plain chat lines are acknowledged and dropped without touching AuthStore, KV or a room.
import { isObject } from "./parse.ts";
import { parseTwitchTime } from "./eventsub.ts";
import type { BotChat } from "./eventsub.ts";
import { EVENTSUB_DEDUPE_MS, EVENTSUB_MAX_AGE_MS, EVENTSUB_MAX_SKEW_MS } from "./dedupe.ts";
import { MOD_BADGES } from "./badges.ts";
import { kickAppToken, kickConfigured, kickEnabled, sendKickChatMessages } from "./kick.ts";
import { channelOwnerId, channelState, isOn } from "./channels.ts";
import { siteOrigin } from "./hosts.ts";
import { concat, fromBase64, httpError, postJson, readBody } from "./http.ts";
import { formatChannelKey, parseChannelKey, platformUserId } from "./platforms.ts";
import { toRoomBotMessage } from "./chat-adapter.ts";
import type { NormalizedChatEvent } from "./chat-adapter.ts";
import type { Env } from "./env.ts";

export const KICK_WEBHOOK_PATH = "/api/kick/webhook";
export const MAX_KICK_WEBHOOK_BYTES = 64 * 1024;
export const KICK_PUBLIC_KEY_TTL_MS = 6 * 3600_000;
export const KICK_KEY_REFETCH_COOLDOWN_MS = 60_000;

const KICK_PUBLIC_KEY_URL = "https://api.kick.com/public/v1/public-key";
const MAX_SEEN_MESSAGES = 5000;
const enc = new TextEncoder();
const text = (body: string, status: number): Response =>
  new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
const noContent = (): Response => new Response(null, { status: 204 });

let keyCache: { key: CryptoKey; fetchedAt: number } | null = null;
let lastRefetchAt = 0;
const seenMessages = new Map<string, number>();
const ownerWarned = new Set<string>();

/** Clears this isolate's Kick public key, refetch timer and in-memory message dedupe (tests and a fresh isolate). */
export function forgetKickWebhookCaches(): void {
  keyCache = null;
  lastRefetchAt = 0;
  seenMessages.clear();
  ownerWarned.clear();
}

/** Imports Kick's PEM public key (SPKI DER, RSA PKCS#1 v1.5 SHA-256) for signature verification. */
export async function importKickPublicKey(pem: string): Promise<CryptoKey> {
  const body = pem
    .replace(/-----BEGIN PUBLIC KEY-----/g, "")
    .replace(/-----END PUBLIC KEY-----/g, "")
    .replace(/\s+/g, "");
  const der = fromBase64(body);
  return crypto.subtle.importKey("spki", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
}

/** Fetches Kick's current public key, accepting either the JSON `{data:{public_key}}` or raw PEM response. */
export async function fetchKickPublicKey(env: Env): Promise<CryptoKey> {
  const get = (headers: HeadersInit = {}): Promise<Response> => fetch(KICK_PUBLIC_KEY_URL, { headers });
  let r: Response;
  try {
    r = await get();
  } catch {
    throw httpError("Kick public key unavailable", 503);
  }
  if (r.status === 401 && kickConfigured(env)) {
    let token: string;
    try {
      token = await kickAppToken(env);
    } catch {
      throw httpError("Kick public key unavailable", 503);
    }
    try {
      r = await get({ Authorization: "Bearer " + token });
    } catch {
      throw httpError("Kick public key unavailable", 503);
    }
  }
  if (!r.ok) throw httpError("Kick public key unavailable", 503);
  let body: string;
  try {
    body = await r.text();
  } catch {
    throw httpError("Kick public key unavailable", 503);
  }
  let pem = "";
  if (body.trim().startsWith("-----BEGIN PUBLIC KEY-----")) pem = body.trim();
  else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw httpError("Kick public key unavailable", 503);
    }
    const data = isObject(parsed) && isObject(parsed.data) ? parsed.data : null;
    if (data && typeof data.public_key === "string") pem = data.public_key;
  }
  if (!pem) throw httpError("Kick public key unavailable", 503);
  try {
    return await importKickPublicKey(pem);
  } catch {
    throw httpError("Kick public key unavailable", 503);
  }
}

function decodeSignature(signatureB64: string): Uint8Array<ArrayBuffer> | null {
  const clean = signatureB64.replace(/\s+/g, "");
  if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 === 1) return null;
  try {
    const bytes = fromBase64(clean);
    return bytes.length ? bytes : null;
  } catch {
    return null;
  }
}

/** Verifies a Kick webhook signature; a failed key fetch throws (503 when no cached key can answer). */
export async function verifyKickSignature(
  env: Env,
  messageId: string,
  timestamp: string,
  rawBody: Uint8Array,
  signatureB64: string,
  now: number,
): Promise<boolean> {
  const sig = decodeSignature(signatureB64);
  if (!sig) return false;
  const signed = concat([enc.encode(messageId + "." + timestamp + "."), rawBody]);
  const check = (key: CryptoKey): Promise<boolean> =>
    crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sig, signed).catch(() => false);
  let key = keyCache && now - keyCache.fetchedAt < KICK_PUBLIC_KEY_TTL_MS ? keyCache.key : null;
  const fromCache = key !== null;
  if (!key) {
    key = await fetchKickPublicKey(env);
    keyCache = { key, fetchedAt: now };
  }
  let ok = await check(key);
  if (!ok && fromCache && now - lastRefetchAt >= KICK_KEY_REFETCH_COOLDOWN_MS) {
    lastRefetchAt = now;
    try {
      const fresh = await fetchKickPublicKey(env);
      keyCache = { key: fresh, fetchedAt: now };
      ok = await check(fresh);
    } catch {
      ok = false;
    }
  }
  return ok;
}

export type KickWebhookDeps = {
  isEnabled: (channel: string) => Promise<boolean>;
  channelOwnerId: (channel: string) => Promise<string>;
  roomFetch: (channel: string, path: string, init?: RequestInit) => Promise<Response>;
  origin?: (channel: string) => string;
  sendChat?: (opts: BotChat) => void;
  now?: number;
};

const nativeIdOf = (value: unknown): string => {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && /^\d+$/.test(value)) return value;
  return "";
};

function pruneSeen(now: number): void {
  for (const [id, at] of seenMessages) {
    if (now - at <= EVENTSUB_DEDUPE_MS && seenMessages.size <= MAX_SEEN_MESSAGES) break;
    seenMessages.delete(id);
  }
  while (seenMessages.size >= MAX_SEEN_MESSAGES) {
    const oldest = seenMessages.keys().next().value;
    if (oldest === undefined) break;
    seenMessages.delete(oldest);
  }
}

export async function handleKickWebhook(request: Request, env: Env, deps: KickWebhookDeps): Promise<Response> {
  if (!kickEnabled(env)) return text("Not found", 404);
  if (request.method !== "POST") return text("Use POST", 405);
  const h = (name: string): string => request.headers.get("Kick-Event-" + name) || "";
  const id = h("Message-Id"),
    subscriptionId = h("Subscription-Id"),
    signature = h("Signature"),
    timestamp = h("Message-Timestamp"),
    eventType = h("Type"),
    version = h("Version");
  if (
    !id ||
    !subscriptionId ||
    !signature ||
    !timestamp ||
    !eventType ||
    !version ||
    id.length > 100 ||
    subscriptionId.length > 100 ||
    timestamp.length > 40 ||
    signature.length > 1024
  )
    return text("Missing webhook headers", 400);
  let raw: Uint8Array;
  try {
    raw = await readBody(request, MAX_KICK_WEBHOOK_BYTES);
  } catch {
    return text("Payload too large", 413);
  }
  const now = deps.now ?? Date.now();
  let valid: boolean;
  try {
    valid = await verifyKickSignature(env, id, timestamp, raw, signature, now);
  } catch {
    return text("Kick public key unavailable", 503);
  }
  if (!valid) return text("Invalid signature", 403);
  const at = parseTwitchTime(timestamp);
  if (!Number.isFinite(at) || now - at > EVENTSUB_MAX_AGE_MS || at - now > EVENTSUB_MAX_SKEW_MS)
    return text("Stale message", 403);
  if (eventType !== "chat.message.sent") return noContent();
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return text("Invalid JSON", 400);
  }
  if (!isObject(parsed) || !isObject(parsed.broadcaster) || !isObject(parsed.sender))
    return text("Invalid payload", 400);
  const content = parsed.content;
  // Fast plain-line drop: chat that isn't a command never wakes a Durable Object or reads a store.
  if (typeof content !== "string" || !content.trimStart().startsWith("!")) return noContent();
  const bodyMessageId = typeof parsed.message_id === "string" ? parsed.message_id : "";
  if (!bodyMessageId || bodyMessageId.length > 100) return noContent();
  const prior = seenMessages.get(bodyMessageId);
  if (prior !== undefined && now - prior <= EVENTSUB_DEDUPE_MS) return noContent();
  pruneSeen(now);
  seenMessages.set(bodyMessageId, now);
  const dropSeen = (): void => {
    if (seenMessages.get(bodyMessageId) === now) seenMessages.delete(bodyMessageId);
  };
  const broadcaster = parsed.broadcaster,
    sender = parsed.sender;
  const broadcasterNativeId = nativeIdOf(broadcaster.user_id),
    senderNativeId = nativeIdOf(sender.user_id),
    broadcasterSlug = typeof broadcaster.channel_slug === "string" ? broadcaster.channel_slug.trim().toLowerCase() : "";
  const senderName = typeof sender.username === "string" ? sender.username : "";
  if (
    sender.is_anonymous === true ||
    broadcaster.is_anonymous === true ||
    !broadcasterNativeId ||
    !senderNativeId ||
    !senderName ||
    parseChannelKey("kick:" + broadcasterSlug)?.platform !== "kick"
  )
    return noContent();
  const channelKey = formatChannelKey("kick", broadcasterSlug);
  const enabled = await deps.isEnabled(channelKey).catch(() => false);
  if (!enabled) return noContent();
  const owner = await deps.channelOwnerId(channelKey).catch(() => "");
  const broadcasterId = platformUserId("kick", broadcasterNativeId);
  if (!owner || owner !== broadcasterId) {
    if (!ownerWarned.has(channelKey)) {
      ownerWarned.add(channelKey);
      console.warn(
        "PixFray dropped Kick events for " + channelKey + ": their Kick id is not the one this channel is set up with",
      );
    }
    return noContent();
  }
  const identity = isObject(sender.identity) ? sender.identity : null;
  const badges = identity ? identity.badges : undefined;
  const isBroadcaster = senderNativeId === broadcasterNativeId;
  const isMod =
    isBroadcaster ||
    (Array.isArray(badges) &&
      badges.some((b) => isObject(b) && typeof b.type === "string" && MOD_BADGES.has(b.type.toLowerCase())));
  const color = identity && typeof identity.username_color === "string" ? identity.username_color : "";
  const ev: NormalizedChatEvent = {
    platform: "kick",
    channelKey,
    subscriptionId,
    messageId: bodyMessageId,
    timestamp: at,
    broadcasterId,
    chatterId: platformUserId("kick", senderNativeId),
    username: senderName.toLowerCase(),
    displayName: senderName,
    color,
    text: content.slice(0, 512),
    isBroadcaster,
    isMod,
  };
  const roomMsg = { ...toRoomBotMessage(ev), bot: true, botId: "kick:bot" };
  const origin = deps.origin ?? (() => "");
  let r: Response;
  try {
    r = await deps.roomFetch(
      channelKey,
      "/eventsub?origin=" + encodeURIComponent(origin(channelKey)),
      postJson(roomMsg),
    );
  } catch {
    dropSeen();
    return text("Room unavailable", 503);
  }
  if (r.status >= 500) {
    dropSeen();
    return text("Room unavailable", 503);
  }
  const d: { replies?: unknown; reply?: unknown } = r.ok ? await r.json<object>().catch(() => ({})) : {};
  const messages = (Array.isArray(d.replies) ? d.replies : [d.reply])
    .map((x) => String(x || ""))
    .filter(Boolean)
    .slice(0, 6);
  if (messages.length && deps.sendChat)
    deps.sendChat({
      channel: channelKey,
      broadcasterId,
      senderId: "kick:bot",
      messages,
      replyTo: bodyMessageId,
    });
  return noContent();
}

/** Worker route glue: builds the deps for handleKickWebhook and posts replies after the 204 via waitUntil. */
export async function handleKickWebhookRoute(
  request: Request,
  env: Env,
  url: URL,
  ctx: ExecutionContext | undefined,
  rooms: (channel: string, path: string, init?: RequestInit) => Promise<Response>,
): Promise<Response> {
  return handleKickWebhook(request, env, {
    roomFetch: rooms,
    origin: (channel) => siteOrigin(env, url, channel),
    isEnabled: async (channel) => isOn(await channelState(env, channel)),
    channelOwnerId: (channel) => channelOwnerId(env, channel),
    sendChat: (args) => {
      if (!ctx?.waitUntil) return;
      ctx.waitUntil(
        sendKickChatMessages(env, args).catch((e) =>
          console.warn("Kick bot reply failed", e instanceof Error ? e.message : String(e)),
        ),
      );
    },
  });
}
