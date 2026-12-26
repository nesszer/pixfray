import { DurableObject } from "cloudflare:workers";
import site from "../site.config.js";
import { recordBotModerated, takeBotLine, type ModeratedReport } from "./bot-lines.ts";
import { channelState, isBroadcaster } from "./channels.ts";
import { authOrigin, safeNext } from "./hosts.ts";
import { fromBase64, toBase64 } from "./http.ts";
import { sentSecret } from "./internal-key.ts";
import { dailyHit, hit } from "./ratelimit.ts";
import { signedInRecords, storeReads } from "./request-auth.ts";
import type { Reads } from "./request-auth.ts";
import { addStep, sumSteps } from "./setup-steps.ts";
import { confirmSignUp, holdSignUp, logSignUp } from "./sign-up.ts";
import { turnstileOn, verifyTurnstile } from "./turnstile.ts";
import type { DailyResult, HitResult } from "./ratelimit.ts";
import type { SiteStep, StepTotals } from "./setup-steps.ts";
import { parseHelixUsers, parseTwitchTokens, parseTwitchValidation } from "./parse.ts";
import type { Env } from "./env.ts";
import type { Parsed, TwitchTokens } from "./parse.ts";
export type { HelixUser } from "./parse.ts";

/** A signed-in Twitch account: the immutable id, the login and the display name Twitch gave at sign-in. */
export type TwitchUser = { id: string; login: string; displayName: string };
/**
 * The session:<sha256 of the session cookie's value> record in AuthStore, written at sign-in. signedInAt is when Twitch
 * sign-in finished; verifiedAt is set only when that sign-in was one Twitch made the person approve again (force_verify:
 * fresh=1 or sign-up), and it is what the fresh-login checks read. gen is the user's sign-out generation then (sessgen:<id>).
 * Records from before these fields existed have none of them: they stay signed in, are never fresh, and count as generation 0.
 */
export type Session = { user: TwitchUser; createdAt: number; signedInAt?: number; verifiedAt?: number; gen?: number };
/** sessgen:<user id>: bumped to the current time by "Sign out everywhere"; sessions with a lower gen are gone. */
export type SessionGen = { gen: number };
/**
 * What access() decides for a user on a channel. `owner` and `broadcaster` tell the roles apart; a refusal and a
 * moderator check carry `reason` ('' for a moderator). Every member names every key, so callers can read any of them.
 */
export type Access =
  | { owner: true; broadcaster?: never; moderator: false; canManage: true; reason?: never }
  | { owner: false; broadcaster: true; moderator: false; canManage: true; reason?: never }
  | { owner: false; broadcaster?: never; moderator: boolean; canManage: boolean; reason: string };
/** An AES-GCM sealed value (seal/unseal), as base64 parts. */
export type Sealed = { iv: string; data: string };
/** broadcaster:<login>: the sealed broadcaster token plus when it was last used. */
export type StoredSeal = Sealed & { touched?: number };
/** The sign-in's pending details, sealed into the OAuth state (sealState/openState). */
export type OAuthPending = {
  bot?: boolean;
  signup?: boolean;
  mods?: boolean;
  channel?: string;
  connect?: boolean;
  connectMods?: boolean;
  connectBot?: boolean;
  connectPoints?: boolean;
  /** The sign-in was clicked on our own page (Sec-Fetch-Site same-origin); without it the bot never joins chat by itself. */
  clicked?: boolean;
  /** force_verify was sent to Twitch: the sign-in is a verified one (Session.verifiedAt). Sealed, so the client cannot set it. */
  verify?: boolean;
  next?: string;
};
/** The broadcaster token as it is sealed in broadcaster:<login>: Twitch's token answer plus the account and check. */
type BroadcasterToken = TwitchTokens & { userId: string; validatedAt: number; scopes?: string[] };
type EntryRow = { value: string; expires: number };
/** What AuthStore.write answers: ok, or the refusal with the HTTP status the fetch route gives it. */
export type WriteResult = { ok: true } | { ok: false; error: string; status: 400 | 409 | 413 };
/** One row from AuthStore.list. */
export type ListedRow = { key: string; value: unknown };
/**
 * AuthStore's RPC methods (the Worker calls them on the stub; docs/CONTRACTS.md §8). Each throws "Invalid key" for an
 * empty key or one over 200 characters.
 */
export interface AuthApi {
  /** The live value (null when missing or expired); a session comes back with its sign-out generation applied. */
  read(key: string): unknown;
  /** The live records a signed-in channel request needs, by key (server/request-auth.ts); RPC only. */
  readSignedIn(key: string, channel: string): Record<string, unknown>;
  /** Stores value until expires (ms), or only while the live value is still `was` (409); refuses a bad expiry (400) or over 20,000 JSON characters (413). */
  write(key: string, value: unknown, expires: number, was?: unknown): Promise<WriteResult>;
  remove(key: string): void;
  /** Removes the row and answers its live value in one statement, so a code can only ever be read once. */
  take(key: string): unknown;
  /** One more write in the sliding window (ratelimit.ts hit). */
  hit(key: string, limit?: number, windowMs?: number): Promise<HitResult>;
  /** One more for today, UTC (ratelimit.ts dailyHit). */
  daily(key: string, limit: number): Promise<DailyResult>;
  /** Every live row under 'channel:' (the only prefix allowed). */
  list(prefix: string): ListedRow[];
  /** One more sign-up step for today, UTC (setup-steps.ts); false when today is full. */
  addStep(step: SiteStep): Promise<boolean>;
  /** The sign-up steps of the last 30 days. */
  sumSteps(): StepTotals;
  /** One line for the bot account's Twitch budget (bot-lines.ts); {ok:false} when the window has no room for it. */
  botLine(line: { channel: string; system: boolean }): Promise<{ ok: boolean }>;
  /** The bot's moderator or VIP answer for one channel, from a chat event (bot-lines.ts). */
  botModerated(report: ModeratedReport): Promise<void>;
}
/** The AuthStore stub as the Worker calls it: every method answers a promise. */
export type AuthRpc = {
  [K in keyof AuthApi]: (...args: Parameters<AuthApi[K]>) => Promise<Awaited<ReturnType<AuthApi[K]>>>;
};
const checkKey = (key: unknown): string => {
  if (typeof key !== "string" || !key || key.length > 200) throw new Error("Invalid key");
  return key;
};

export class AuthStore extends DurableObject<Env, unknown> implements AuthApi {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS entries (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires INTEGER NOT NULL)",
    );
  }
  read(key: string): unknown {
    checkKey(key);
    const sql = this.ctx.storage.sql;
    const get = (k: string) => {
      const rows = [...sql.exec<EntryRow>("SELECT value,expires FROM entries WHERE key=?", k)];
      return rows[0] && rows[0].expires > Date.now() ? JSON.parse(rows[0].value) : null;
    };
    const value = get(key);
    // A session is read with its user's sign-out generation in the same call, so session() stays one round trip.
    return key.startsWith("session:") && value?.user?.id ? liveSession(value, get("sessgen:" + value.user.id)) : value;
  }
  readSignedIn(key: string, channel: string): Record<string, unknown> {
    return signedInRecords((k) => this.read(k), key, channel);
  }
  async write(key: string, value: unknown, expires: number, was?: unknown): Promise<WriteResult> {
    checkKey(key);
    // Channel registry rows and the modsconnected markers live ~20 years; everything else at most 100 days.
    if (
      !Number.isFinite(expires) ||
      expires > Date.now() + (/^(channel|modsconnected|bot):/.test(key) ? 21 * 365 : 100) * 86400000
    )
      return { ok: false, error: "Invalid expiry", status: 400 };
    const text = JSON.stringify(value);
    if (text === undefined || text.length > 20000) return { ok: false, error: "Record too large", status: 413 };
    if (was !== undefined && JSON.stringify(this.read(key)) !== JSON.stringify(was))
      return { ok: false, error: "Record changed", status: 409 };
    this.ctx.storage.sql.exec(
      "INSERT INTO entries(key,value,expires) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,expires=excluded.expires",
      key,
      text,
      expires,
    );
    // Only when none is pending: pushing it back on every write would keep it from ever running under steady traffic.
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 3600000);
    return { ok: true };
  }
  remove(key: string): void {
    this.ctx.storage.sql.exec("DELETE FROM entries WHERE key=?", checkKey(key));
  }
  take(key: string): unknown {
    const row = this.ctx.storage.sql
      .exec<EntryRow>("DELETE FROM entries WHERE key=? RETURNING value,expires", checkKey(key))
      .toArray()[0];
    return row && row.expires > Date.now() ? JSON.parse(row.value) : null;
  }
  // per-user write limit (server/ratelimit.ts); hit() clamps whatever numbers arrive
  hit(key: string, limit?: number, windowMs?: number): Promise<HitResult> {
    return hit(this.ctx, checkKey(key), limit, windowMs);
  }
  daily(key: string, limit: number): Promise<DailyResult> {
    return dailyHit(this.ctx, checkKey(key), Number(limit));
  }
  list(prefix: string): ListedRow[] {
    // Owner listings only: the channel registry (server/channels.ts). Never sessions or tokens.
    if (checkKey(prefix) !== "channel:") throw new Error("Invalid prefix");
    const end = prefix.slice(0, -1) + ";"; // ';' sorts right after ':'
    const rows = [
      ...this.ctx.storage.sql.exec<{ key: string; value: string }>(
        "SELECT key,value FROM entries WHERE key>=? AND key<? AND expires>? ORDER BY key",
        prefix,
        end,
        Date.now(),
      ),
    ];
    return rows.map((r) => ({ key: r.key, value: JSON.parse(r.value) }));
  }
  async addStep(step: SiteStep): Promise<boolean> {
    const counted = addStep(this.ctx.storage.sql, step);
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 3600000);
    return counted;
  }
  sumSteps(): StepTotals {
    return sumSteps(this.ctx.storage.sql);
  }
  // One line for the bot account's Twitch budget, across every channel (bot-lines.ts).
  async botLine(line: { channel: string; system: boolean }): Promise<{ ok: boolean }> {
    return takeBotLine(this.ctx.storage.sql, line, Date.now());
  }
  // The bot's moderator or VIP answer for one channel (bot-lines.ts).
  async botModerated(report: ModeratedReport): Promise<void> {
    recordBotModerated(this.ctx.storage.sql, report, Date.now());
  }
  // The HTTP form of the methods above (not the sign-up steps or readSignedIn), for the deploy window and the tests that drive it; the Worker uses RPC.
  async fetch(request: Request): Promise<Response> {
    if (!this.env.INTERNAL_SECRET || sentSecret(request) !== this.env.INTERNAL_SECRET)
      return Response.json({ error: "Forbidden" }, { status: 403 });
    const url = new URL(request.url),
      key = url.searchParams.get("key");
    if (!key || key.length > 200) return Response.json({ error: "Invalid key" }, { status: 400 });
    if (url.pathname === "/hit" && request.method === "POST") {
      const { limit, windowMs } = await request
        .json<{ limit?: number; windowMs?: number }>()
        .catch((): { limit?: number; windowMs?: number } => ({}));
      return Response.json(await this.hit(key, limit, windowMs));
    }
    if (url.pathname === "/daily" && request.method === "POST") {
      const { limit } = await request.json<{ limit?: number }>().catch((): { limit?: number } => ({}));
      return Response.json(await this.daily(key, Number(limit)));
    }
    if (url.pathname === "/consume" && request.method === "POST") return Response.json(this.take(key));
    if (url.pathname === "/list" && request.method === "GET") {
      if (key !== "channel:") return Response.json({ error: "Invalid prefix" }, { status: 400 });
      return Response.json(this.list(key));
    }
    if (request.method === "GET") return Response.json(this.read(key));
    if (request.method === "POST") {
      // write() checks expires with Number.isFinite before it is used
      const { value, expires, was } = await request.json<{ value: unknown; expires: number; was?: unknown }>();
      const done = await this.write(key, value, expires, was);
      return done.ok ? Response.json({ ok: true }) : Response.json({ error: done.error }, { status: done.status });
    }
    if (request.method === "DELETE") {
      this.remove(key);
      return Response.json({ ok: true });
    }
    return new Response("Method not allowed", { status: 405 });
  }
  async alarm() {
    this.ctx.storage.sql.exec("DELETE FROM entries WHERE expires<=?", Date.now());
    // as: COUNT(*) always returns exactly one row
    const [{ n }] = [...this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM entries")] as [
      { n: number },
    ];
    if (n) await this.ctx.storage.setAlarm(Date.now() + 3600000);
  }
}
export const hex = (bytes: ArrayBuffer | Uint8Array): string =>
  Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, "0")).join("");
export const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export const digest = async (value: string): Promise<string> =>
  hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
// Sign-in lasts 30 days, so a viewer coming back for the next stream still sees their own fighter. Signing out ends it.
export const SESSION_S = 30 * 86400;
// Changing production (owner code saves, deploys, promote, hotfix, rollback) needs a sign-in this recent.
export const FRESH_MS = 10 * 60000;
export const isFresh = (s: Session | null | undefined, now = Date.now()): boolean =>
  typeof s?.verifiedAt === "number" && now - s.verifiedAt >= 0 && now - s.verifiedAt < FRESH_MS;
// sessgen:<id> outlives every session older than its bump (30 days), so an expired one never brings them back.
const SESSGEN_MS = 2 * SESSION_S * 1000;
/** The session, or null when "Sign out everywhere" ran after it was made (a missing gen counts as 0). */
export const liveSession = (s: Session | null, current: SessionGen | null): Session | null =>
  s && (s.gen || 0) >= (current?.gen || 0) ? s : null;
// The AuthStore object `name` as its RPC stub. Durable keys (sessions, tokens, the channel registry, bot and owner
// records) live in 'auth'; rate-limit counters live in shard objects (ratelimit.ts authShard).
export const authStub = (env: Pick<Env, "AUTH">, name = "auth"): AuthRpc =>
  // as: the binding is untyped (env.ts); AuthStore implements AuthApi, and its methods are what the stub exposes
  env.AUTH.get(env.AUTH.idFromName(name)) as unknown as AuthRpc;
// Per-isolate copies of the records read on hot paths that change only at a sign-in: bot:twitch (read on every bot
// command), owner:<login> and modsconnected:<login> (read on every mod page refresh, never deleted). A write through
// record() in this isolate updates the copy at once; another isolate sees a new bot sign-in within 5 minutes. A missing
// record isn't kept, so the first sign-in counts at once everywhere. memoryAuth and sqliteAuth (tests) clear the
// copies.
const RECORD_MS = 300000;
const cachedRecords = new Map<string, { value: unknown; at: number }>();
const cachedKey = (key: string): boolean => key === "bot:twitch" || /^(owner|modsconnected):/.test(key);
export const OWNER_KEY = "owner:" + site.owner.login;
export function forgetAuthCaches(): void {
  cachedRecords.clear();
}
// Answers a read of key: the per-isolate copy while it is younger than RECORD_MS, else load(), kept when the key is cached.
export async function readRecord<T = any>(key: string, load: () => Promise<unknown>): Promise<T> {
  const cached = cachedKey(key),
    hit = cached ? cachedRecords.get(key) : undefined;
  // as: the copy holds what AuthStore answered for this key, which the caller's T describes
  if (hit && Date.now() - hit.at < RECORD_MS) return hit.value as T;
  const read = await load();
  if (cached && read !== null && read !== undefined) cachedRecords.set(key, { value: read, at: Date.now() });
  return read as T; // as: AuthStore answers the stored JSON value, which the caller's T describes
}
// T is what the caller knows the key holds (null when it is missing or expired). The default is any for the .js
// callers (worker.ts, developer.ts), which read fields straight off the result; .ts callers pass T.
// A rejected call (AuthStore unreachable) rejects; a refused write throws "Auth storage unavailable".
export async function record<T = any>(env: Env, key: string, value?: unknown, expires?: number): Promise<T> {
  const stub = authStub(env),
    cached = cachedKey(key);
  if (value === undefined) return readRecord<T>(key, () => stub.read(key));
  if (cached) cachedRecords.delete(key);
  if (value === null) {
    await stub.remove(key);
    return { ok: true } as T; // as: the fetch form answered { ok: true } for a delete, and no caller reads it
  }
  // expires is checked with Number.isFinite inside write()
  const done = await stub.write(key, value, Number(expires));
  if (!done.ok) throw new Error("Auth storage unavailable");
  if (cached) cachedRecords.set(key, { value: JSON.parse(JSON.stringify(value)), at: Date.now() }); // as stored
  return { ok: true } as T; // as: the fetch form answered { ok: true } for a write, and no caller reads it
}
// Broadcaster token (Helix moderator checks): kept 90 days from its last use. `touched` sits beside the sealed fields, so
// a successful check or an admin page view can push the expiry out without opening the token.
const TOKEN_MS = 90 * 86400000,
  TOUCH_MS = 7 * 86400000,
  MARKER_MS = 20 * 365 * 86400000;
export const keepBroadcaster = (env: Env, channel: string, sealed: StoredSeal): Promise<unknown> =>
  record(env, "broadcaster:" + channel, { ...sealed, touched: Date.now() }, Date.now() + TOKEN_MS);
export const touchBroadcaster = (env: Env, channel: string, sealed: StoredSeal): Promise<unknown> | null =>
  Date.now() - (sealed?.touched || 0) > TOUCH_MS ? keepBroadcaster(env, channel, sealed) : null;
// modsconnected:<login> = {at}: written whenever mod access is connected and never expires, so the admin page can tell
// "never connected" from "connected, but the token lapsed" (modsLapsed).
export const markModsConnected = (env: Env, channel: string): Promise<unknown> =>
  record(env, "modsconnected:" + channel, { at: Date.now() }, Date.now() + MARKER_MS);
export async function consume(env: Env, key: string): Promise<unknown> {
  return authStub(env).take(key);
}
/** The AES-GCM key derived from AUTH_SECRET. */
const sealKey = async (env: Env, use: "encrypt" | "decrypt"): Promise<CryptoKey> =>
  crypto.subtle.importKey(
    "raw",
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(env.AUTH_SECRET)),
    { name: "AES-GCM" },
    false,
    [use],
  );
export async function seal(env: Env, value: unknown): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12)),
    data = new TextEncoder().encode(JSON.stringify(value));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sealKey(env, "encrypt"), data);
  return { iv: toBase64(iv), data: toBase64(new Uint8Array(cipher)) };
}
// OAuth state: sealed with AUTH_SECRET, in the state parameter and __Host-mini_oauth; no AuthStore write per login.
const b64url = (bytes: Uint8Array): string =>
  toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (text: string): Uint8Array => fromBase64(text.replace(/-/g, "+").replace(/_/g, "/"));
export const OAUTH_STATE = /^[A-Za-z0-9_-]{40,1500}$/;
export const OAUTH_COOKIE = "__Host-mini_oauth";
export async function sealState(env: Env, pending: OAuthPending): Promise<string> {
  const { iv, data } = await seal(env, { oauth: pending, exp: Date.now() + 600000, n: randomToken().slice(0, 16) });
  return b64url(new Uint8Array([...fromBase64(iv), ...fromBase64(data)]));
}
export async function openState(env: Env, state: string): Promise<OAuthPending | null> {
  if (!OAUTH_STATE.test(state || "")) return null;
  try {
    const raw = unb64url(state);
    if (raw.length < 29) return null;
    const v = await unseal<{ oauth?: OAuthPending; exp?: unknown } | null>(env, {
      iv: toBase64(raw.slice(0, 12)),
      data: toBase64(raw.slice(12)),
    });
    return v && v.oauth && typeof v.exp === "number" && v.exp > Date.now() ? v.oauth : null;
  } catch {
    return null;
  }
}
// T is what the caller sealed; unseal only decrypts and parses it.
export async function unseal<T = unknown>(env: Env, value: Sealed): Promise<T> {
  const key = await sealKey(env, "decrypt");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(value.iv) }, key, fromBase64(value.data));
  return JSON.parse(new TextDecoder().decode(plain));
}
// connect=1 (the default channel only): mod checks plus the chat-read scopes the EventSub channel.chat.message webhook needs.
// Built-in channels. Only the default channel can use EventSub; every other channel chats through the PixFray bot.
export const CHANNELS = site.builtinChannels;
// Each built-in channel's Twitch id: only that account is its broadcaster (isBroadcaster). Tests set their own ids here.
export const BUILTIN_IDS: Record<string, string> = site.builtinChannelIds;
export const CONNECT_SCOPES = ["moderation:read", "user:read:chat", "user:bot", "channel:bot"];
// bot=1 (test site, CHAT_BOT): the BOT_LOGIN account lets the app read and send chat as it. Only its id is stored
// (bot:twitch); the app token does the rest. connect=bot: a broadcaster allows the bot in their chat (channel:bot).
export const BOT_SCOPES = ["user:read:chat", "user:write:chat", "user:bot"];
// connect=points: a broadcaster lets PixFray make channel point rewards and fulfil or refund their redemptions.
export const POINTS_SCOPE = "channel:manage:redemptions";
// The points sign-in replaces the stored broadcaster token, so it asks again for every scope the earlier sign-ins
// granted (the default channel's chat read included): Twitch may give the new token only what it asks for.
export function pointsScopes(env: Env, channel: string): string[] {
  const base =
    channel === site.defaultChannel
      ? CONNECT_SCOPES
      : env.CHAT_BOT === "1"
        ? ["moderation:read", "channel:bot"]
        : ["moderation:read"];
  return [...base, POINTS_SCOPE];
}
/** A Twitch answer through its parser (server/parse.ts): null for an error status, a non-JSON body or a refusal. */
export async function answer<T>(r: Response | null, parse: (v: unknown) => Parsed<T>): Promise<T | null> {
  if (!r?.ok) return null;
  const parsed = parse(await r.json<unknown>().catch(() => undefined));
  return parsed.ok ? parsed.value : null;
}
/** A JSON refusal { error } with this status. */
const fail = (error: string, status: number): Response => Response.json({ error }, { status });
export function configured(env: Env): boolean {
  return !!(env.TWITCH_CLIENT_ID && env.TWITCH_CLIENT_SECRET && env.AUTH_SECRET && env.INTERNAL_SECRET);
}
// The session cookie. The __Host- prefix makes browsers keep it only when it is Secure, Path=/ and has no Domain, so
// another pixfray.xyz host (staging) can't plant a session on this site.
export const SESSION_COOKIE = "__Host-mini_session";
// The session cookie's name before 2026-12-07, read only when SESSION_COOKIE is absent and moved to it by
// migrateSessionCookie. Sessions last 30 days: remove it, migrateSessionCookie and its call after 2027-01-07.
export const OLD_SESSION_COOKIE = "mini_session";
// A session cookie's raw value, matched at a cookie-name boundary so a cookie such as xmini_session isn't read as it.
export const cookieValue = (request: Request, name: string) =>
  request.headers.get("Cookie")?.match(new RegExp("(?:^|;\\s*)" + name + "=([a-f0-9]{64})(?:;|$)"))?.[1];
const sessionCookie = (request: Request) =>
  cookieValue(request, SESSION_COOKIE) ?? cookieValue(request, OLD_SESSION_COOKIE);
// The session record's key for this request's cookie, or null without one.
export const sessionKey = async (request: Request): Promise<string | null> => {
  const raw = sessionCookie(request);
  return raw ? "session:" + (await digest(raw)) : null;
};
// The reads default to AuthStore calls one by one; a signed-in channel request passes request-auth.ts's reads instead.
export async function session(request: Request, env: Env, read: Reads = storeReads(env)): Promise<Session | null> {
  const key = await sessionKey(request);
  return key ? read<Session | null>(key) : null;
}
export async function isOwner(
  env: Env,
  user: TwitchUser | null | undefined,
  read: Reads = storeReads(env),
): Promise<boolean> {
  if (!user) return false;
  if (env.OWNER_TWITCH_ID) return user.id === env.OWNER_TWITCH_ID;
  const owner = await read<{ id: string } | null>(OWNER_KEY);
  return owner?.id === user.id;
}
export { safeNext };
export { access } from "./access.ts";
export function cookie(name: string, value: string, age: number): string {
  return name + "=" + value + "; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=" + age;
}
/** Sign-out's answer: both session cookie names cleared. */
function signedOut(): Response {
  const headers = new Headers();
  headers.append("Set-Cookie", cookie(SESSION_COOKIE, "", 0));
  headers.append("Set-Cookie", cookie(OLD_SESSION_COOKIE, "", 0));
  return Response.json({ ok: true }, { headers });
}
/**
 * A request signed in under OLD_SESSION_COOKIE only gets SESSION_COOKIE with the same value (for the session's
 * remaining lifetime) and the old one cleared. Skipped for a WebSocket upgrade, a publicly cacheable answer and one
 * that sets a session cookie itself (sign-in, sign-out). Remove after 2027-01-07 (see OLD_SESSION_COOKIE).
 */
export async function migrateSessionCookie(request: Request, env: Env, response: Response): Promise<Response> {
  const raw = cookieValue(request, OLD_SESSION_COOKIE);
  if (!raw || cookieValue(request, SESSION_COOKIE) || response.status === 101 || response.webSocket) return response;
  if (/\bpublic\b/.test(response.headers.get("Cache-Control") || "")) return response;
  const named = (c: string) => c.startsWith(SESSION_COOKIE + "=") || c.startsWith(OLD_SESSION_COOKIE + "=");
  if (response.headers.getSetCookie().some(named)) return response;
  const s = await session(request, env).catch(() => null);
  if (!s) return response;
  const left = Math.ceil((s.createdAt + SESSION_S * 1000 - Date.now()) / 1000);
  response.headers.append(
    "Set-Cookie",
    cookie(SESSION_COOKIE, raw, Number.isFinite(left) ? Math.min(SESSION_S, Math.max(3600, left)) : SESSION_S),
  );
  response.headers.append("Set-Cookie", cookie(OLD_SESSION_COOKIE, "", 0));
  return response;
}
export async function handleAuth(
  request: Request,
  env: Env,
  waitUntil?: (p: Promise<unknown>) => void,
  joinChat?: (channel: string, asked: boolean) => Promise<boolean>,
): Promise<Response> {
  const url = new URL(request.url),
    path = url.pathname;
  if (path === "/auth/logout") {
    if (request.method !== "POST") return new Response("Use POST", { status: 405 });
    const raw = sessionCookie(request);
    if (raw) await record(env, "session:" + (await digest(raw)), null);
    // the page reloads itself, so signing out stays on the same page and channel
    return signedOut();
  }
  // Sign out everywhere: every session of this account made before now is gone (the same-origin check is worker.ts's).
  if (path === "/auth/logout-everywhere") {
    if (request.method !== "POST") return new Response("Use POST", { status: 405 });
    const s = await session(request, env);
    if (!s) return fail("Sign in with Twitch", 401);
    const now = Date.now(),
      current = await record<SessionGen | null>(env, "sessgen:" + s.user.id);
    await record(env, "sessgen:" + s.user.id, { gen: Math.max(now, (current?.gen || 0) + 1) }, now + SESSGEN_MS);
    await record(env, "session:" + (await digest(sessionCookie(request)!)), null); // !: session() found it
    return signedOut();
  }
  if (!configured(env))
    return fail("Twitch app is not configured yet. Add the app client ID and secret to the Worker.", 503);
  const callback = authOrigin(env, url) + "/auth/callback";
  if (path === "/auth/login") {
    let pending: OAuthPending,
      scope = "";
    const clicked = request.headers.get("Sec-Fetch-Site") === "same-origin" ? { clicked: true } : {};
    if (url.searchParams.get("bot") === "1") {
      if (env.CHAT_BOT !== "1" || !env.BOT_LOGIN) return fail("This site has no PixFray chat bot", 403);
      pending = { bot: true, channel: site.defaultChannel, next: "/admin/" };
      scope = BOT_SCOPES.join(" ");
    } else if (url.searchParams.get("signup") === "1") {
      // The optional Turnstile check (server/turnstile.ts): /start sends its token as ?turnstile=.
      if (
        turnstileOn(env) &&
        !(await verifyTurnstile(env, url.searchParams.get("turnstile"), request.headers.get("CF-Connecting-IP")))
      ) {
        logSignUp("refused", { reason: "turnstile_failed" });
        return startPage("turnstile_failed");
      }
      // Sign-up from /start turns on the signed-in account's own channel. moderation:read lets its mods open the
      // admin page; on bot sites channel:bot lets the PixFray bot read and answer its chat. mods=0 asks for neither.
      const mods = url.searchParams.get("mods") !== "0";
      pending = { signup: true, mods, next: "/admin/" };
      scope = mods ? (env.CHAT_BOT === "1" ? "moderation:read channel:bot" : "moderation:read") : "";
    } else {
      // No ?channel (the bare /admin/ page): sign in only; the Worker then opens the account's own channel (own-admin.ts).
      const asked = safeNext(url.searchParams.get("next") || "/"),
        askedUrl = new URL(asked, "https://next.invalid");
      const bare =
          !url.searchParams.get("channel") && askedUrl.pathname === "/admin/" && !askedUrl.searchParams.get("channel"),
        channel = url.searchParams.get("channel") || site.defaultChannel;
      // A turned-off channel still signs in, so its broadcaster can turn it back on.
      if (!(await channelState(env, channel))) return fail("PixFray is not enabled for this channel", 403);
      const connect = url.searchParams.get("connect") === "1",
        connectBot = env.CHAT_BOT === "1" && url.searchParams.get("connect") === "bot",
        connectPoints = url.searchParams.get("connect") === "points",
        connectMods = connectBot || connectPoints || url.searchParams.get("connect") === "mods";
      if (connect && channel !== site.defaultChannel)
        return fail("Chat for this channel comes through the PixFray chat bot; no Twitch connection needed", 403);
      const next = connectMods ? "/admin/" : asked;
      pending = {
        ...(bare && !connect && !connectMods ? {} : { channel }),
        connect,
        ...(connectMods ? { connectMods: true } : {}),
        ...(connectBot ? { connectBot: true, ...clicked } : {}),
        ...(connectPoints ? { connectPoints: true } : {}),
        next,
      };
      scope = connect
        ? CONNECT_SCOPES.join(" ")
        : connectPoints
          ? pointsScopes(env, channel).join(" ")
          : connectBot
            ? "moderation:read channel:bot"
            : connectMods
              ? "moderation:read"
              : "";
    }
    // Sign-up asks Twitch to show the account picker (it decides which channel gets PixFray), and fresh=1 asks again
    // before the owner changes production; other sign-ins go straight through. The state records which one was sent.
    const verify = Boolean(pending.signup || url.searchParams.get("fresh") === "1"),
      nonce = await sealState(env, verify ? { ...pending, verify } : pending);
    const target = new URL("https://id.twitch.tv/oauth2/authorize");
    Object.entries({
      client_id: env.TWITCH_CLIENT_ID,
      redirect_uri: callback,
      response_type: "code",
      scope,
      state: nonce,
      ...(verify ? { force_verify: "true" } : {}),
    }).forEach(([k, v]) => target.searchParams.set(k, v));
    if (pending.signup) logSignUp("sent_to_twitch");
    return new Response(null, {
      status: 302,
      headers: { Location: target.href, "Set-Cookie": cookie(OAUTH_COOKIE, nonce, 600) },
    });
  }
  if (path === "/auth/confirm") return confirmSignUp(request, env, url, waitUntil, joinChat);
  if (path !== "/auth/callback") return new Response("Not found", { status: 404 });
  const state = url.searchParams.get("state"),
    cookieState = request.headers.get("Cookie")?.match(new RegExp(`(?:^|;\\s*)${OAUTH_COOKIE}=([A-Za-z0-9_-]+)`))?.[1];
  if (!state || state !== cookieState) {
    // our own sealed state without its cookie: the person came back in another browser, or the cookie was dropped
    if (state && (await openState(env, state))?.signup) logSignUp("refused", { reason: "state_mismatch" });
    return fail("OAuth state mismatch. Restart sign-in.", 400);
  }
  const pending = await openState(env, state);
  if (pending?.signup && !url.searchParams.get("code")) {
    const reason = url.searchParams.get("error") === "access_denied" ? "denied" : "failed";
    logSignUp("refused", { reason });
    return startPage(reason);
  }
  // !: a connectMods sign-in always carries its channel (the login branch above)
  if (pending?.connectMods && !url.searchParams.get("code"))
    return adminPage(pending.channel!, pending.connectPoints ? "points=denied" : "mods=denied");
  if (!pending || !url.searchParams.get("code")) return fail("Authorization expired or denied", 400);
  // fail(), with a sign-up's line in the logs
  const refuse = (reason: string, error: string, status: number): Response => {
    if (pending.signup) logSignUp("refused", { reason });
    return fail(error, status);
  };
  const tokenRes = await fetch("https://id.twitch.tv/oauth2/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: env.TWITCH_CLIENT_ID,
      client_secret: env.TWITCH_CLIENT_SECRET,
      // !: checked by the `!url.searchParams.get("code")` return above
      code: url.searchParams.get("code")!,
      grant_type: "authorization_code",
      redirect_uri: callback,
    }),
  });
  const tokens = await answer(tokenRes, parseTwitchTokens);
  if (!tokens) return refuse("token_exchange", "Twitch token exchange failed", 502);
  const headers = { "Client-Id": env.TWITCH_CLIENT_ID, Authorization: "Bearer " + tokens.access_token };
  // The owner lookup only needs the token, so it runs in the same wave as the identity checks.
  const [identityRes, validationRes, ownerRes] = await Promise.all([
    fetch("https://api.twitch.tv/helix/users", { headers }),
    fetch("https://id.twitch.tv/oauth2/validate", { headers: { Authorization: "OAuth " + tokens.access_token } }),
    fetch("https://api.twitch.tv/helix/users?login=" + site.owner.login, { headers }).catch(
      (): null => null, // typed: the loose worker program would widen a bare null to any
    ),
  ]);
  const identities = await answer(identityRes, parseHelixUsers),
    validation = await answer(validationRes, parseTwitchValidation);
  if (!identities || !validation) return refuse("identity_check", "Twitch identity validation failed", 502);
  const identity = identities[0];
  if (!identity || validation.client_id !== env.TWITCH_CLIENT_ID || validation.user_id !== identity.id)
    return refuse("identity_mismatch", "Twitch identity mismatch", 403);
  const user = { id: identity.id, login: identity.login, displayName: identity.display_name };
  // Resolve the channel's current immutable ID from Twitch, never from a claimed form field.
  // A failed lookup only blocks connecting chat; viewers still sign in and the last stored owner record stays.
  const owner = (await answer(ownerRes, parseHelixUsers))?.[0]; // an unreadable answer counts as a failed lookup
  // A plain sign-in only needs its sign-out generation next, so that read runs beside the owner write.
  const plain = !pending.signup && !pending.connectMods && !pending.connect && !pending.bot;
  // With OWNER_TWITCH_ID set, a login that now resolves to another id belongs to someone else: keep the stored owner record.
  const drifted = Boolean(owner && env.OWNER_TWITCH_ID && env.OWNER_TWITCH_ID !== owner.id);
  let gen: Promise<number> | undefined;
  if (owner) {
    if (drifted && pending.connect) return refuse("owner_config", "Owner configuration mismatch", 403);
    if (drifted)
      console.warn("owner login resolves to another Twitch id than OWNER_TWITCH_ID; owner record not written");
    const kept = drifted
      ? undefined
      : record(env, "owner:" + site.owner.login, { id: owner.id }, Date.now() + 90 * 86400000);
    if (plain) gen = signOutGen(env, user.id);
    await Promise.all([kept, gen]);
  } else if (pending.connect) return fail("Cannot resolve channel owner", 502);
  const lacking = (need: string[]) => need.filter((x) => !validation.scopes?.includes(x));
  const notGranted = (missing: string[], restart: string) =>
    fail(`Twitch permissions were not granted: ${missing.join(", ")}. Restart at /auth/login?${restart}.`, 403);
  if (pending.connect) {
    // !: without an owner, pending.connect returned 502 above
    if (user.id !== owner!.id) return fail("Only " + site.owner.login + " can connect broadcaster authorization", 403);
    const missing = lacking(CONNECT_SCOPES);
    if (missing.length) return notGranted(missing, "connect=1");
    await keepToken(env, site.defaultChannel, tokens, user.id);
  }
  if (pending.bot) {
    if (String(user.login).toLowerCase() !== String(env.BOT_LOGIN).toLowerCase())
      return fail("Sign in as the bot account " + env.BOT_LOGIN + ", not " + user.login, 403);
    const missing = lacking(BOT_SCOPES);
    if (missing.length) return notGranted(missing, "bot=1");
    await record(env, "bot:twitch", { id: user.id, login: user.login, at: Date.now() }, Date.now() + MARKER_MS);
  }
  // A sign-up stops here and /start asks "Set up PixFray on <name>?": Twitch signs in whichever account the browser has
  // open, so the person first learns now which channel it would be.
  if (pending.signup)
    return holdSignUp(env, {
      tokens,
      identity,
      scopes: validation.scopes || [],
      mods: Boolean(pending.mods),
      verify: Boolean(pending.verify),
    });
  const modScope = validation.scopes?.includes("moderation:read");
  if (pending.connectMods) {
    const channel = pending.channel!; // !: a connectMods sign-in always carries its channel (the login branch above)
    if (!(await isBroadcaster(env, user, channel))) return adminPage(channel, "mods=wrong_account");
    if (pending.connectPoints) {
      if (lacking(pointsScopes(env, channel)).length) return adminPage(channel, "points=denied");
    } else if (!modScope || (pending.connectBot && !validation.scopes?.includes("channel:bot")))
      return adminPage(channel, "mods=denied");
    await keepToken(env, channel, tokens, user.id, { scopes: validation.scopes || [] });
  }
  // The PixFray bot joins the broadcaster's own chat on a clicked "Add the PixFray bot" (sign-in-chat.ts decides the rest);
  // connectMods above checked the broadcaster and the channel:bot scope.
  const channel = pending.channel;
  const botJoined = Boolean(pending.connectBot && pending.clicked && channel && (await joinChat?.(channel, true)));
  // Back to the page the sign-in started on; the viewer and mod pages get the channel when the address lacks it.
  const to = new URL(safeNext(pending.next || "/"), url.origin);
  for (const k of ["signed_in", "mods", "bot", "points"]) to.searchParams.delete(k);
  if (pending.channel && ["/", "/admin/"].includes(to.pathname) && !to.searchParams.get("channel"))
    to.searchParams.set("channel", pending.channel);
  to.searchParams.set("signed_in", "1");
  // bot=joined: the server joined the PixFray bot to chat just now; bot=allowed: the admin page connects it when it opens
  if (botJoined) to.searchParams.set("bot", "joined");
  else if (pending.connectBot) to.searchParams.set("bot", "allowed");
  else if (pending.connectPoints) to.searchParams.set("points", "connected");
  else if (pending.connectMods) to.searchParams.set("mods", "connected");
  if (pending.bot) to.searchParams.set("bot", "connected");
  if (pending.connectMods) to.hash = "chat";
  const response = new Response(null, { status: 303, headers: { Location: to.pathname + to.search + to.hash } });
  response.headers.append("Set-Cookie", await startSession(env, user, undefined, gen, Boolean(pending.verify)));
  response.headers.append("Set-Cookie", cookie(OAUTH_COOKIE, "", 0));
  return response;
}
/** The account's sign-out generation: "sign out everywhere" raises it, and sessions from before it stop working. */
const signOutGen = async (env: Env, userId: string): Promise<number> =>
  (await record<SessionGen | null>(env, "sessgen:" + userId))?.gen || 0;
/**
 * Signs the account in: stores a new session and returns its Set-Cookie. `signedInAt`: when Twitch answered.
 * `genRead`: the account's sign-out generation, when the caller already asked for it. `verified`: Twitch made the
 * person approve again (force_verify), so the session gets `verifiedAt` (= `signedInAt`) and is fresh for the 10-minute checks.
 */
export async function startSession(
  env: Env,
  user: TwitchUser,
  signedInAt = Date.now(),
  genRead?: Promise<number>,
  verified = false,
): Promise<string> {
  const key = randomToken(),
    gen = await (genRead ?? signOutGen(env, user.id)),
    now = Date.now();
  const made: Session = { user, createdAt: now, signedInAt, gen, ...(verified ? { verifiedAt: signedInAt } : {}) };
  await record(env, "session:" + (await digest(key)), made, now + SESSION_S * 1000);
  return cookie(SESSION_COOKIE, key, SESSION_S);
}
/** Stores the broadcaster token, sealed with the account it belongs to, plus the mods-connected marker. */
export async function keepToken(
  env: Env,
  channel: string,
  tokens: TwitchTokens,
  userId: string,
  extra: { scopes?: string[] } = {},
): Promise<void> {
  const sealed = await seal(env, { ...tokens, userId, ...extra, validatedAt: Date.now() });
  await keepBroadcaster(env, channel, sealed);
  await markModsConnected(env, channel);
}

// Back to a page, with the sign-in's state cookie cleared.
export const backTo = (location: string): Response =>
  new Response(null, { status: 303, headers: { Location: location, "Set-Cookie": cookie(OAUTH_COOKIE, "", 0) } });
// Back to /start with the reason sign-up didn't finish (full, denied, failed, turnstile_failed, ...).
const startPage = (error: string) => backTo("/start/?error=" + encodeURIComponent(error));
const adminPage = (channel: string, query: string) => backTo("/admin/?channel=" + channel + "&" + query + "#chat");
/** A channel's stored broadcaster token (broadcaster:<login>), from openBroadcaster. */
export type Broadcaster = {
  userId: string;
  /** The scopes Twitch granted: from the hourly validation, else the token answer. */
  scopes: () => string[];
  /** Checks the token with Twitch at most hourly (renewing it when expired); `checked` says whether it ran now. */
  validate: () => Promise<{ scopes: string[]; checked: boolean }>;
  /** A Helix call as the broadcaster; a 401 renews the token once and retries. */
  helix: (path: string, init?: RequestInit) => Promise<Response>;
};
// The broadcaster token a sign-in stored for this channel, or null. Renewals and validations are saved back.
export async function openBroadcaster(
  env: Env,
  channel: string,
  read: Reads = storeReads(env),
): Promise<Broadcaster | null> {
  const encrypted = await read<StoredSeal | null>("broadcaster:" + channel);
  if (!encrypted) return null;
  let token = await unseal<BroadcasterToken>(env, encrypted);
  const keep = async () => keepBroadcaster(env, channel, await seal(env, token));
  const renew = async () => {
    const r = await fetch("https://id.twitch.tv/oauth2/token", {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: token.refresh_token,
        client_id: env.TWITCH_CLIENT_ID,
        client_secret: env.TWITCH_CLIENT_SECRET,
      }),
    });
    const renewed = await answer(r, parseTwitchTokens);
    if (!renewed) throw new Error("Broadcaster must reconnect Twitch");
    token = { ...token, ...renewed, validatedAt: 0 };
    await keep(); // before any use: Twitch may have retired the old refresh token already
  };
  // Twitch's token answer lists its scopes as `scope`; a validation stores them as `scopes`.
  const scopes = (): string[] =>
    token.scopes || (Array.isArray(token.scope) ? token.scope.filter((x) => typeof x === "string") : []);
  return {
    userId: token.userId,
    scopes,
    async validate() {
      if (Date.now() - token.validatedAt <= 3600000) return { scopes: scopes(), checked: false };
      const check = () =>
        fetch("https://id.twitch.tv/oauth2/validate", { headers: { Authorization: "OAuth " + token.access_token } });
      let r = await check();
      if (r.status === 401) {
        await renew();
        r = await check();
      }
      const v = await answer(r, parseTwitchValidation);
      if (!v) throw new Error("Twitch authorization unavailable");
      if (v.user_id !== token.userId || v.client_id !== env.TWITCH_CLIENT_ID)
        throw new Error("Broadcaster authorization is invalid");
      token = { ...token, scopes: v.scopes || [], validatedAt: Date.now() };
      await keep();
      return { scopes: scopes(), checked: true };
    },
    async helix(path, init = {}) {
      const call = () =>
        fetch("https://api.twitch.tv/helix" + path, {
          ...init,
          headers: {
            "Client-Id": env.TWITCH_CLIENT_ID,
            Authorization: "Bearer " + token.access_token,
            ...(init.body ? { "Content-Type": "application/json" } : {}),
          },
        });
      let r = await call();
      if (r.status === 401) {
        await renew();
        r = await call();
      }
      return r;
    },
  };
}
