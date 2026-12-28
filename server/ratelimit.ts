import { authStub } from "./auth.ts";
import type { Env } from "./env.ts";
import { bodyJson } from "./http.ts";

/** What hit() returns and AuthStore sends back from POST /hit. */
export type HitResult = { limited: boolean; retryAfter: number };
/** What dailyHit() returns and AuthStore sends back from POST /daily: limited, today's count after this
 * call, and the seconds left of the day it counted (a caller's own clock may already be past midnight). */
export type DailyResult = { limited: boolean; used: number; retryAfter: number };

// Per-user write limit: 30 writes per minute for profile saves, shop buys, uploads and admin changes.
// On Cloudflare the WRITE_LIMIT rate limiter binding counts them (writeLimit below). Otherwise the counter lives in an AuthStore shard (authShard: one of AUTH_SHARDS objects picked by the key, so the count follows
// the user across isolates and channels): the Worker makes one extra DO request per write (the hit RPC), and the shard
// updates the count in a single synchronous step, so two requests at once can't both read the same count. Counts are
// rows in the shard's `entries` table with a short expiry, so its hourly alarm removes them.
export const WRITE_LIMIT = 30,
  WINDOW_MS = 60000;
// Daily totals per signed-in account (UTC days): saves, buys, uploads and other viewer writes; admin changes, which keep their own total;
// and sign-ins. They count after the minute check passes, and each one has its own key in the account's shard.
export const WRITES_PER_DAY = 300,
  ADMIN_WRITES_PER_DAY = 1000,
  SIGN_INS_PER_DAY = 50;
// "Reset all ranks" per channel and UTC day: one press writes several rows for every saved fighter, so the admin total
// alone would let one channel use up the rows all channels share.
export const RANK_RESETS_PER_DAY = 5;
// Past the daily totals, what must still work, each capped per account so it can't use up rows either: turning PixFray back
// on, and the sign-ins that renew access (server/auth.ts). Turning it off has no cap, so nobody is stuck with it on: an
// off of a channel that is already off saves nothing (setPaused), so offs that write can't outnumber ons by more than one.
export const RESUMES_PAST_TOTAL = 5;
export const RENEWALS_PAST_TOTAL = 10;

// Rate-limit counters carry nothing long-lived, so they stay off the 'auth' object that holds sessions and the registry:
// each key lands on one of 8 AuthStore objects named auth:0 .. auth:7 by a stable hash (FNV-1a), which spreads the load
// and keeps one key's count in one place (the single ai:site key stays global). Changing AUTH_SHARDS only resets counts.
export const AUTH_SHARDS = 8;
export function shardOf(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193);
  return (h >>> 0) % AUTH_SHARDS;
}
export const authShard = (env: Pick<Env, "AUTH">, key: string) => authStub(env, "auth:" + shardOf(key));

// Inside an AuthStore shard (the hit RPC, or POST /hit?key=<user>): a sliding window made of two fixed windows. The previous window counts for
// the share of it that still lies inside the last windowMs, so a burst split across a minute boundary can't double up.
// A refused request is not counted, so waiting retryAfter seconds is enough. Returns { limited, retryAfter }.
export async function hit(
  ctx: Pick<DurableObjectState, "storage">,
  key: string,
  limit: number = WRITE_LIMIT,
  windowMs: number = WINDOW_MS,
  now: number = Date.now(),
): Promise<HitResult> {
  limit = Math.min(Math.max(Math.floor(limit) || WRITE_LIMIT, 1), 10000);
  windowMs = Math.min(Math.max(Math.floor(windowMs) || WINDOW_MS, 1000), 3600000);
  const sql = ctx.storage.sql,
    w = Math.floor(now / windowMs),
    frac = (now % windowMs) / windowMs;
  const slot = (n: number): string => "rl:" + key + ":" + n;
  const read = (n: number): number =>
    Number(
      sql.exec<{ value: string }>("SELECT value FROM entries WHERE key=? AND expires>?", slot(n), now).toArray()[0]
        ?.value,
    ) || 0;
  const cur = read(w),
    prev = read(w - 1);
  if (cur + prev * (1 - frac) + 1 > limit) {
    // When room opens up: this window if it still has space for one more (only the previous window's share must fade),
    // otherwise the next window, where this one becomes the previous.
    const [fixed, before, at] = cur + 1 <= limit ? [cur, prev, w] : [0, cur, w + 1],
      need = limit - 1 - fixed;
    const f = before > 0 && need < before ? 1 - need / before : 0;
    return { limited: true, retryAfter: Math.max(1, Math.ceil(((at + f) * windowMs - now) / 1000)) };
  }
  sql.exec(
    "INSERT INTO entries(key,value,expires) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,expires=excluded.expires",
    slot(w),
    String(cur + 1),
    (w + 2) * windowMs,
  );
  if ((await ctx.storage.getAlarm()) === null) await ctx.storage.setAlarm(now + 3600000);
  return { limited: false, retryAfter: 0 };
}

// In the Worker: null when the user may write, else the 429 to return. Dev-token requests never get here (worker.ts).
// With the WRITE_LIMIT binding (Workers rate limiter, cloudflare.config.ts: 30 a minute) the count costs no Durable
// Object request. That count is kept per Cloudflare location and is approximate, so a user whose writes reach several
// locations, or a fast burst, can get a few more than 30 through in a minute; that is fine for a spam guard. Without the
// binding (local servers), with other limits, or when the binding throws, the AuthStore shard counts exactly.
// If neither can be reached the write goes through: the same outage already stops sign-in and every other call.
export async function writeLimit(
  env: Pick<Env, "AUTH" | "WRITE_LIMIT">,
  userId: string,
  {
    limit = WRITE_LIMIT,
    windowMs = WINDOW_MS,
    daily = "viewer",
    passes,
  }: {
    limit?: number;
    windowMs?: number;
    daily?: "viewer" | "admin";
    /** Asked only when the daily total is used up: true lets the write through all the same. */
    passes?: () => Promise<boolean>;
  } = {},
): Promise<Response | null> {
  let result: Partial<HitResult> | null = null;
  const key = "w:" + userId;
  if (env.WRITE_LIMIT && limit === WRITE_LIMIT && windowMs === WINDOW_MS)
    try {
      const { success } = await env.WRITE_LIMIT.limit({ key });
      // the binding doesn't say when its window ends: a whole window is the longest wait
      result = success ? { limited: false, retryAfter: 0 } : { limited: true, retryAfter: windowMs / 1000 };
    } catch (error) {
      // A thrown value of any kind: ?. reads undefined when it has no message
      console.warn("write rate limiter failed", (error as Error | undefined)?.message);
    }
  if (!result)
    try {
      result = await authShard(env, key).hit(key, limit, windowMs);
    } catch (error) {
      // A thrown value of any kind: ?. reads undefined when it has no message
      console.warn("write limit check failed", (error as Error | undefined)?.message);
    }
  if (!result?.limited) {
    const refused = await dailyWriteLimit(env, userId, daily);
    return refused && (await passes?.()) ? null : refused;
  }
  const retryAfter = Number(result.retryAfter) || 1;
  return rateLimited("Too many changes in a minute. Try again in " + retryAfter + " s.", "rate_limited", retryAfter);
}

// The limits on one write to a channel route: the 429 to return, or the request to go on with. Only an admin change past the
// daily total has its body read here, to let the off and on switch through (pastTotal; an on then asks resumeLimit); that
// request carries the body again.
export async function limitWrite(
  env: Pick<Env, "AUTH" | "WRITE_LIMIT">,
  userId: string,
  request: Request,
  admin: boolean,
): Promise<Response | { request: Request; pastTotal: boolean }> {
  let next = { request, pastTotal: false };
  const passes = async (): Promise<boolean> => {
    const data = await bodyJson(request, 12000).catch(() => null); // malformed or too long: no switch
    const action = data?.action;
    if (action !== "pauseChannel" && action !== "resumeChannel") return false;
    next = { request: new Request(request, { body: JSON.stringify({ action }) }), pastTotal: true };
    return true;
  };
  return (await writeLimit(env, userId, admin ? { daily: "admin", passes } : {})) ?? next;
}

// The 429 for a refused write, the same body and headers for the minute limit and the daily total.
function rateLimited(error: string, reason: string, retryAfter: number): Response {
  return Response.json(
    { error, reason, retryAfter },
    {
      status: 429,
      headers: { "Retry-After": String(retryAfter), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
    },
  );
}

// Site-wide AI redraws per UTC day, across every channel and viewer (server/sprites.ts redraw). The per-viewer (3) and
// per-channel (60) limits live in each room; this one caps the Workers AI bill when many channels redraw at once:
// 250 is about 7,900 of the 10,000 free daily neurons (60 a channel is about 1,900).
export const AI_SITE_PER_DAY = 250;
// One account's AI redraws per UTC day, across every channel (server/sprites.ts redraw): a viewer's 3 per channel
// can't add up past this. The count is the AuthStore key "ai:user:<twitch id>".
export const AI_ACCOUNT_PER_DAY = 6;
const DAY_MS = 86400000;

// Seconds from now until the next 00:00 UTC, at least 1: the Retry-After of a daily refusal.
export function secondsToMidnight(now: number): number {
  return Math.max(1, Math.ceil(((Math.floor(now / DAY_MS) + 1) * DAY_MS - now) / 1000));
}

// The daily total behind writeLimit, taken once the minute check has passed: one more for today in the account's shard,
// under "w:<id>" (WRITES_PER_DAY) for viewer writes or "wa:<id>" (ADMIN_WRITES_PER_DAY) for admin changes. A refusal writes
// nothing. Fails open like the minute check: if the shard can't be reached the write goes through.
async function dailyWriteLimit(
  env: Pick<Env, "AUTH">,
  userId: string,
  daily: "viewer" | "admin",
): Promise<Response | null> {
  const admin = daily === "admin";
  const key = (admin ? "wa:" : "w:") + userId;
  const limit = admin ? ADMIN_WRITES_PER_DAY : WRITES_PER_DAY;
  return dailyLimit(env, key, limit, madeToday(limit));
}
const madeToday = (limit: number): string =>
  `You've made ${limit} changes today, the most one account can make in a day. Try again after 00:00 UTC.`;

// Before an account past its admin total turns PixFray back on: null, or the 429 to return.
export const resumeLimit = (env: Pick<Env, "AUTH">, userId: string): Promise<Response | null> =>
  dailyLimit(env, "resumeChannel:" + userId, RESUMES_PAST_TOTAL, madeToday(ADMIN_WRITES_PER_DAY));

// Before a reset of every rank in a channel, once the caller's role is checked: null, or the 429 to return.
export async function rankResetLimit(env: Pick<Env, "AUTH">, channel: string): Promise<Response | null> {
  const error = `Ranks were reset ${RANK_RESETS_PER_DAY} times today, the most a channel can. Try again after 00:00 UTC.`;
  return dailyLimit(env, "ranks:" + channel, RANK_RESETS_PER_DAY, error);
}

// One more for today under key, or the 429 once the day holds limit. Fails open with a warning.
async function dailyLimit(env: Pick<Env, "AUTH">, key: string, limit: number, error: string): Promise<Response | null> {
  const result = await takeDaily(env, key, limit);
  if (!result?.limited) return null;
  // a shard still on the version before retryAfter doesn't send it
  return rateLimited(error, "daily_limit", result.retryAfter || secondsToMidnight(Date.now()));
}

// One more for today under key in its shard, or null with a warning when the shard can't be reached.
async function takeDaily(
  env: Pick<Env, "AUTH">,
  key: string,
  limit: number,
  what = "daily write",
): Promise<Partial<DailyResult> | null> {
  try {
    return await authShard(env, key).daily(key, limit);
  } catch (error) {
    // A thrown value of any kind: ?. reads undefined when it has no message
    console.warn(what + " limit check failed", (error as Error | undefined)?.message);
    return null;
  }
}

// One account's sign-ins per UTC day (SIGN_INS_PER_DAY), checked by the auth callback before it writes anything. True when
// today's count is used up. Fails open: if the shard can't be reached the sign-in goes through.
export async function signInLimited(env: Pick<Env, "AUTH">, userId: string): Promise<boolean> {
  return Boolean((await takeDaily(env, "signin:" + userId, SIGN_INS_PER_DAY, "sign-in"))?.limited);
}
// The same for the sign-ins that must still work past that total: RENEWALS_PAST_TOTAL more, counted apart.
export async function renewalLimited(env: Pick<Env, "AUTH">, userId: string): Promise<boolean> {
  return Boolean((await takeDaily(env, "renewal:" + userId, RENEWALS_PAST_TOTAL, "sign-in"))?.limited);
}

// Inside an AuthStore shard (the daily RPC, or POST /daily?key=<name>): one more for today (UTC) unless today already holds limit. The read and
// the write run in one synchronous step, so two requests at once can't both take the last one. The row lives until a
// day after its day ends, then the hourly alarm removes it. Returns { limited, used, retryAfter }.
export async function dailyHit(
  ctx: Pick<DurableObjectState, "storage">,
  key: string,
  limit: number,
  now: number = Date.now(),
): Promise<DailyResult> {
  limit = Math.min(Math.max(Math.floor(limit) || 1, 1), 100000);
  const sql = ctx.storage.sql,
    day = Math.floor(now / DAY_MS),
    slot = "day:" + key + ":" + new Date(day * DAY_MS).toISOString().slice(0, 10);
  const used =
    Number(
      sql.exec<{ value: string }>("SELECT value FROM entries WHERE key=? AND expires>?", slot, now).toArray()[0]?.value,
    ) || 0;
  const retryAfter = secondsToMidnight(now);
  if (used >= limit) return { limited: true, used, retryAfter };
  sql.exec(
    "INSERT INTO entries(key,value,expires) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,expires=excluded.expires",
    slot,
    String(used + 1),
    (day + 2) * DAY_MS,
  );
  if ((await ctx.storage.getAlarm()) === null) await ctx.storage.setAlarm(now + 3600000);
  return { limited: false, used: used + 1, retryAfter };
}

// Inside the Worker, before an AI redraw runs: null when the count can take one more, else the response to return.
// Unlike writeLimit this fails closed: if its shard can't be reached or answers anything but { limited: false }, no
// redraw runs, so an outage can't turn into an unbounded bill. A refusal counts nothing (dailyHit writes only when the
// day has room).
async function aiDailyLimit(
  env: Pick<Env, "AUTH">,
  key: string,
  limit: number,
  reason: string,
  message: string,
  what: string,
  now: number,
): Promise<Response | null> {
  let result: Partial<DailyResult> | null = null;
  try {
    result = await authShard(env, key).daily(key, limit);
  } catch (error) {
    // A thrown value of any kind: ?. reads undefined when it has no message
    console.warn(what + " limit check failed", (error as Error | undefined)?.message);
  }
  if (result?.limited === false) return null;
  const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  if (result?.limited !== true)
    return Response.json(
      { error: "AI redraw isn't available right now. Try again later.", reason: "ai_unavailable" },
      { status: 503, headers },
    );
  const retryAfter = result.retryAfter || secondsToMidnight(now);
  return Response.json(
    { error: message, reason, retryAfter },
    { status: 429, headers: { ...headers, "Retry-After": String(retryAfter) } },
  );
}

// The site-wide cap (AI_SITE_PER_DAY), always in the AuthStore shard for "ai:site".
export async function siteAiLimit(env: Pick<Env, "AUTH">, now: number = Date.now()): Promise<Response | null> {
  return aiDailyLimit(
    env,
    "ai:site",
    AI_SITE_PER_DAY,
    "ai_site_limit",
    "AI redraws are used up for today. Try again tomorrow.",
    "AI site",
    now,
  );
}

// One account's cap (AI_ACCOUNT_PER_DAY), across every channel. Same fail-closed rules as siteAiLimit.
export async function accountAiLimit(
  env: Pick<Env, "AUTH">,
  userId: string,
  now: number = Date.now(),
): Promise<Response | null> {
  return aiDailyLimit(
    env,
    "ai:user:" + userId,
    AI_ACCOUNT_PER_DAY,
    "ai_account_limit",
    `You've used your ${AI_ACCOUNT_PER_DAY} AI redraws for today. The pixel version still works.`,
    "AI account",
    now,
  );
}
