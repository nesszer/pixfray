// Open Ingest / Local Bridge Webhook (docs/CONTRACTS.md §1, §2 and §4b).
// A streamer's local bridge (Streamer.bot, Mix It Up, SAMMI or a self-hosted bot) posts signed '!' command lines for a
// channel; the room answers synchronously with the bot's reply lines and nothing is posted to Twitch or another platform.
import { hex, randomToken, record, seal, unseal } from "./auth.ts";
import type { Sealed } from "./auth.ts";
import { channelOwnerId, channelState, isOn, offError } from "./channels.ts";
import { siteOrigin } from "./hosts.ts";
import { concat, json, readBody } from "./http.ts";
import type { HttpError } from "./http.ts";
import { isObject } from "./parse.ts";
import { isPlatformEnabled, parseChannelKey } from "./platforms.ts";
import { validUserId } from "./room-shared.ts";
import type { Env } from "./env.ts";
import type { BotMessage } from "./room-shared.ts";

export const INGEST_SECRET_MS = 20 * 365 * 86400000;
export const INGEST_MAX_BYTES = 4096;
export const INGEST_MAX_SKEW_MS = 5 * 60_000;
export const INGEST_DEDUPE_MS = 10 * 60_000;
const INGEST_KEY_PREFIX = "ingest:";
const TIMESTAMP_HEADER = "X-PixFray-Timestamp";
const SIGNATURE_HEADER = "X-PixFray-Signature";

export type IngestPlatform = "youtube" | "tiktok" | "rumble" | "bridge";
export const INGEST_PLATFORMS: readonly IngestPlatform[] = ["youtube", "tiktok", "rumble", "bridge"];
const USER_ID_PREFIX: { [platform in IngestPlatform]: string } = {
  youtube: "yt",
  tiktok: "tt",
  rumble: "rumble",
  bridge: "bridge",
};

export type IngestUser = {
  id: string;
  login: string;
  displayName: string;
  color: string;
  isMod: boolean;
  isBroadcaster: boolean;
};
export type IngestPayload = {
  platform: IngestPlatform;
  messageId: string;
  timestamp: number;
  user: IngestUser;
  text: string;
};

type IngestSecretRecord = { sealed: Sealed; createdAt: number; rotatedAt?: number };
const secretKey = (channel: string): string => INGEST_KEY_PREFIX + channel;
const canonicalChannel = (channel: string): string => parseChannelKey(channel)?.key ?? "";

/** Issues a fresh bridge secret for a channel (64 hex chars, 32 random bytes), saved sealed in AuthStore for ~20 years. */
export async function issueIngestSecret(env: Env, channel: string): Promise<string> {
  const key = canonicalChannel(channel);
  if (!key) throw new Error("invalid channel");
  const secret = randomToken();
  const now = Date.now();
  const previous = await record<IngestSecretRecord | null>(env, secretKey(key));
  const saved: IngestSecretRecord = {
    sealed: await seal(env, secret),
    createdAt: now,
    ...(previous ? { rotatedAt: now } : {}),
  };
  await record(env, secretKey(key), saved, now + INGEST_SECRET_MS);
  return secret;
}
/** Rotating is issuing a new secret: the old one stops working at once. */
export const rotateIngestSecret = issueIngestSecret;
/** Removes a channel's bridge secret. */
export async function clearIngestSecret(env: Env, channel: string): Promise<void> {
  const key = canonicalChannel(channel);
  if (key) await record(env, secretKey(key), null);
}
/** The channel's current bridge secret, or "" when none is saved or it cannot be opened. */
export async function readIngestSecret(env: Env, channel: string): Promise<string> {
  const key = canonicalChannel(channel);
  if (!key) return "";
  const saved = await record<IngestSecretRecord | null>(env, secretKey(key));
  if (!saved?.sealed) return "";
  try {
    const secret = await unseal<string>(env, saved.sealed);
    return typeof secret === "string" ? secret : "";
  } catch {
    return "";
  }
}

const enc = new TextEncoder();
// HMAC-SHA256 over "<timestamp>.<raw body>"; crypto.subtle.verify compares in constant time.
async function hmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}
const signedBytes = (timestamp: string, raw: Uint8Array): Uint8Array => concat([enc.encode(timestamp + "."), raw]);
/** The X-PixFray-Signature value for a body: "sha256=" + hex(HMAC-SHA256(secret, timestamp + "." + rawBody)). */
export async function signIngestRequest(
  secret: string,
  timestamp: string | number,
  raw: string | Uint8Array,
): Promise<string> {
  const body = typeof raw === "string" ? enc.encode(raw) : raw;
  const key = await hmacKey(secret, "sign");
  const mac = await crypto.subtle.sign("HMAC", key, signedBytes(String(timestamp), body));
  return "sha256=" + hex(mac);
}
/** True when signature matches the canonical string for this timestamp and raw body. */
export async function verifyIngestSignature(
  secret: string,
  timestamp: string,
  raw: Uint8Array,
  signature: string,
): Promise<boolean> {
  const match = /^sha256=([0-9a-f]{64})$/i.exec(signature);
  if (!match) return false;
  const pairs = (match[1] ?? "").match(/../g) ?? [];
  const mac = Uint8Array.from(pairs, (x) => parseInt(x, 16));
  return crypto.subtle.verify("HMAC", await hmacKey(secret, "verify"), mac, signedBytes(timestamp, raw));
}
/** Checks the channel secret, timestamp skew and HMAC signature; null when valid, else the JSON refusal to return. */
export async function verifyIngestRequest(
  env: Env,
  channel: string,
  request: Request,
  raw: Uint8Array,
  knownSecret?: string,
): Promise<Response | null> {
  const secret = knownSecret ?? (await readIngestSecret(env, channel));
  if (!secret)
    return json({ error: "Local bridge is not set up for this channel", reason: "ingest_not_configured" }, 401);
  const timestamp = request.headers.get(TIMESTAMP_HEADER) || "";
  if (!/^\d{1,12}$/.test(timestamp))
    return json({ error: "Missing or invalid " + TIMESTAMP_HEADER, reason: "invalid_timestamp" }, 401);
  const at = Number(timestamp) * 1000;
  if (!Number.isFinite(at) || Math.abs(Date.now() - at) > INGEST_MAX_SKEW_MS)
    return json({ error: "Stale timestamp", reason: "stale_timestamp" }, 401);
  const signature = request.headers.get(SIGNATURE_HEADER) || "";
  if (!(await verifyIngestSignature(secret, timestamp, raw, signature)))
    return json({ error: "Invalid signature", reason: "invalid_signature" }, 401);
  return null;
}

const MAX_MESSAGE_ID = 128;
const MAX_USER_ID = 64;
const MAX_LOGIN = 64;
const MAX_DISPLAY_NAME = 64;
const MAX_TEXT = 512;

/** Parses and validates a bridge payload; caps lengths and prefixes user ids so they cannot collide with Twitch/Kick. */
export function parseIngestPayload(
  value: unknown,
  now = Date.now(),
): { ok: true; value: IngestPayload } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  if (!isObject(value)) return bad("JSON object required");
  const rawPlatform = value.platform === undefined ? "bridge" : value.platform;
  const isIngestPlatform = (x: unknown): x is IngestPlatform =>
    typeof x === "string" && INGEST_PLATFORMS.some((p) => p === x);
  if (!isIngestPlatform(rawPlatform)) return bad("platform must be youtube, tiktok, rumble or bridge");
  const platform = rawPlatform;
  const messageId = value.messageId;
  if (typeof messageId !== "string" || !messageId || messageId.length > MAX_MESSAGE_ID)
    return bad("messageId is required (1-128 characters)");
  const timestamp = value.timestamp === undefined ? now : value.timestamp;
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp) || timestamp <= 0)
    return bad("timestamp must be a positive number");
  const text = value.text;
  if (typeof text !== "string" || !text || text.length > MAX_TEXT) return bad("text is required (1-512 characters)");
  const rawUser = value.user;
  if (!isObject(rawUser)) return bad("user object is required");
  const rawId = rawUser.id;
  if (typeof rawId !== "string" || !rawId.trim() || rawId.length > MAX_USER_ID)
    return bad("user.id is required (1-64 characters)");
  const rawLogin = rawUser.login;
  if (typeof rawLogin !== "string" || !rawLogin.trim() || rawLogin.length > MAX_LOGIN)
    return bad("user.login is required (1-64 characters)");
  const displayNameRaw = rawUser.displayName === undefined ? "" : rawUser.displayName;
  if (typeof displayNameRaw !== "string" || displayNameRaw.length > MAX_DISPLAY_NAME)
    return bad("user.displayName must be a string (up to 64 characters)");
  const colorRaw = rawUser.color === undefined ? "" : rawUser.color;
  if (typeof colorRaw !== "string" || colorRaw.length > 16) return bad("user.color must be a short string");
  const isModRaw = rawUser.isMod === undefined ? false : rawUser.isMod;
  const isBroadcasterRaw = rawUser.isBroadcaster === undefined ? false : rawUser.isBroadcaster;
  if (typeof isModRaw !== "boolean" || typeof isBroadcasterRaw !== "boolean")
    return bad("user.isMod and user.isBroadcaster must be booleans");
  const nativeId = rawId.trim();
  const userId = nativeId.includes(":") ? nativeId : USER_ID_PREFIX[platform] + ":" + nativeId;
  if (!validUserId(userId) || /^(kick|twitch):/i.test(userId))
    return bad("user.id must be 1-64 letters, digits, '_', '-' or ':' and not use a Twitch/Kick prefix");
  const login = rawLogin
    .trim()
    .replace(/^@/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .slice(0, 25);
  if (!login) return bad("user.login has no usable characters");
  const displayName = displayNameRaw.trim().slice(0, 48) || login;
  const color = /^#[0-9a-f]{6}$/i.test(colorRaw) ? colorRaw.toUpperCase() : "";
  return {
    ok: true,
    value: {
      platform,
      messageId,
      timestamp,
      user: {
        id: userId,
        login,
        displayName,
        color,
        isMod: isModRaw,
        isBroadcaster: isBroadcasterRaw,
      },
      text,
    },
  };
}

/** Builds the room's BotMessage shape; the room route replaces the synthetic subscription with its own local one. */
export function ingestBotMessage(payload: IngestPayload, channel: string, broadcasterId: string): BotMessage {
  return {
    messageId: payload.messageId,
    messageType: "notification",
    subscription: { id: "ingest", status: "enabled" },
    timestamp: Date.now(),
    event: {
      broadcaster_user_id: broadcasterId,
      broadcaster_user_login: channel,
      chatter_user_id: payload.user.id,
      chatter_user_login: payload.user.login,
      chatter_user_name: payload.user.displayName,
      color: payload.user.color,
      message_id: payload.messageId,
      message: { text: payload.text },
      mod: payload.user.isMod || payload.user.isBroadcaster,
    },
  };
}

// Per-isolate dedupe window for repeated messageIds (documented limit: resets on isolate restart, not shared across isolates).
const seenMessages = new Map<string, number>();
function seenRecently(key: string, now: number): boolean {
  const at = seenMessages.get(key);
  if (at !== undefined && now - at <= INGEST_DEDUPE_MS) return true;
  if (at !== undefined) seenMessages.delete(key);
  if (seenMessages.size > 2000) {
    for (const [k, stamp] of seenMessages) {
      if (now - stamp <= INGEST_DEDUPE_MS && seenMessages.size <= 2000) break;
      seenMessages.delete(k);
    }
  }
  return false;
}
function rememberMessage(key: string, now: number): void {
  seenMessages.set(key, now);
}
function forgetMessage(key: string): void {
  seenMessages.delete(key);
}
/** Test helper: clears the per-isolate dedupe window. */
export function forgetIngestDedupe(): void {
  seenMessages.clear();
}

type IngestDeps = { roomFetch: (channel: string, path: string, init?: RequestInit) => Promise<Response> };

/** POST /api/ingest/<channel>: HMAC-authenticated bridge line; no session, cookie or Origin check. */
export async function handleIngest(
  request: Request,
  env: Env,
  rawChannel: string,
  { roomFetch }: IngestDeps,
): Promise<Response> {
  if (!env.INTERNAL_SECRET || !env.AUTH_SECRET) return json({ error: "Server secrets are not configured" }, 503);
  if (request.method !== "POST") return json({ error: "Use POST", reason: "method_not_allowed" }, 405);
  const key = parseChannelKey(rawChannel);
  if (!key) return json({ error: "Unknown channel", reason: "invalid_channel" }, 404);
  const channel = key.key;
  if (!isPlatformEnabled(env, key.platform)) return json(offError(null), 403);
  const state = await channelState(env, channel);
  if (!isOn(state)) return json(offError(state), 403);
  const secret = await readIngestSecret(env, channel);
  if (!secret)
    return json({ error: "Local bridge is not set up for this channel", reason: "ingest_not_configured" }, 401);
  let raw: Uint8Array;
  try {
    raw = await readBody(request, INGEST_MAX_BYTES);
  } catch (error) {
    const e = error as HttpError; // readBody throws HttpError(413)
    const tooLarge = e.status === 413;
    return json(
      {
        error: tooLarge ? "Request too large" : "Invalid request body",
        reason: tooLarge ? "body_too_large" : "invalid_body",
      },
      e.status || 400,
    );
  }
  const refused = await verifyIngestRequest(env, channel, request, raw, secret);
  if (refused) return refused;
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return json({ error: "Invalid JSON", reason: "invalid_json" }, 400);
  }
  const parsed = parseIngestPayload(value);
  if (!parsed.ok) return json({ error: parsed.error, reason: "invalid_body" }, 400);
  const payload = parsed.value;
  if (!payload.text.trimStart().startsWith("!"))
    return json({ ok: true, accepted: false, reason: "not_command", reply: "", replies: [] });
  const now = Date.now();
  const dedupeKey = JSON.stringify([channel, payload.messageId]);
  if (seenRecently(dedupeKey, now))
    return json({ ok: false, accepted: false, reason: "duplicate", error: "Duplicate messageId" }, 409);
  rememberMessage(dedupeKey, now);
  const broadcasterId = await channelOwnerId(env, channel);
  let response: Response;
  try {
    response = await roomFetch(channel, "/ingest-chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(ingestBotMessage(payload, channel, broadcasterId)),
    });
  } catch {
    forgetMessage(dedupeKey);
    return json({ error: "Room unavailable", reason: "room_unavailable" }, 502);
  }
  if (response.status >= 500) {
    forgetMessage(dedupeKey);
    return json({ error: "Room unavailable", reason: "room_unavailable" }, 502);
  }
  if (!response.ok) return json({ error: "Room refused the message", reason: "room_refused" }, response.status);
  const data: { reply?: unknown; replies?: unknown; reason?: unknown; accepted?: unknown } = await response
    .json<{ reply?: unknown; replies?: unknown; reason?: unknown }>()
    .catch(() => ({}));
  const reply = typeof data.reply === "string" ? data.reply : "";
  const replies = Array.isArray(data.replies)
    ? data.replies.filter((x): x is string => typeof x === "string" && x.length > 0)
    : reply
      ? [reply]
      : [];
  return json({
    ok: true,
    accepted: data.accepted !== false,
    reason: typeof data.reason === "string" ? data.reason : "ok",
    reply,
    replies,
  });
}

/** Admin action ingestSecret: issues (or rotates) the channel's bridge secret and returns the webhook URL once. */
export async function ingestSecretAction(env: Env, url: URL, channel: string): Promise<Response> {
  const secret = await issueIngestSecret(env, channel);
  const origin = siteOrigin(env, url, channel).replace(/\/+$/, "");
  return json({ ok: true, secret, webhookUrl: origin + "/api/ingest/" + channel });
}
