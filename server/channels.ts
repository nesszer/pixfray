// Channel registry. CHANNELS (server/auth.ts) are built in and always on; any other streamer signs up on /start and
// their channel lives in AuthStore:
//   channel:<login> = { id, login, enabledAt, pausedAt?, pausedBy?, review? }   kept ~20 years; paused keeps fighters and ranks
//   review = { reasons, at }: sign-up didn't pass the streamer check and waits, off, for the owner to turn it on.
import { authStub, record, CHANNELS, BUILTIN_IDS } from "./auth.ts";
import { httpError, json } from "./http.ts";
import { parseChannelRows } from "./parse.ts";
import type { TwitchUser, HelixUser } from "./auth.ts";
import type { Env } from "./env.ts";
import { storeReads } from "./request-auth.ts";
import {
  channelPlatform,
  formatChannelKey,
  isPlatformEnabled,
  isValidChannelKey,
  parseChannelKey,
  platformUserId,
  userPlatform,
} from "./platforms.ts";
import type { PlatformId } from "./platforms.ts";
import { listTermsMap, TERMS_VERSION } from "./terms.ts";
import type { Reads } from "./request-auth.ts";

/** Who turned a channel off. */
export type PausedBy = "owner" | "broadcaster";
/** channel:<login> in AuthStore (see the header comment). */
export type ChannelRecord = {
  id: string;
  login: string;
  platform?: PlatformId;
  enabledAt: number;
  pausedAt?: number;
  pausedBy?: PausedBy;
  review?: { reasons: string[]; at: number };
};
/** One live row from listRecords. */
export type ChannelRow = { key: string; value: ChannelRecord };
/** 'builtin' | 'on' | 'paused' | null (never set up). */
export type ChannelState = "builtin" | "on" | "paused" | null;
/** A Helix list response; only `data` is read. */
export type HelixPage = { data?: unknown[] };

export const MAX_CHANNELS = 200;
export const CHANNEL_MS = 20 * 365 * 86400000;
// About how many held sign-ups wait for the owner at once (sign-ups finishing together can pass it), so waiting rows can't grow without limit. One the owner hasn't approved
// after REVIEW_MS is dropped (its streamer can sign up again): the owner can't reject one, so a flood must clear itself.
export const MAX_WAITING = 500;
export const REVIEW_MS = 30 * 86400000;
export const LOGIN = /^[a-z0-9_]{3,25}$/;
export const STREAMER_MIN_AGE_MS = 30 * 86400000;

// Per-isolate cache, so a page load or a chat command doesn't read AuthStore every time. Another isolate can serve
// a just-paused channel for up to a minute.
const cache = new Map<string, { state: ChannelState; id: string; at: number }>();
const HIT_MS = 60000,
  MISS_MS = 10000;
// Bumped whenever a channel record or its cached state is forgotten, so short-lived per-channel caches elsewhere
// (server/profile-elsewhere.ts) know to look again.
let channelGeneration = 0;
export const channelsGeneration = (): number => channelGeneration;
// forgetChannel() with no channel also drops the registry list copies below (tests start each store with it).
export function forgetChannel(channel?: string): void {
  channelGeneration += 1;
  if (channel) return void cache.delete(channel);
  cache.clear();
  rowsCache = null;
  channelList = null;
  verifiedAt = 0;
}

// The state and the Twitch id a channel was signed up with ("" when there is no record or no id). One cache entry and
// one store read serve both channelState and channelOwnerId.
async function channelRecordState(
  env: Env,
  channel: string,
  read: Reads,
): Promise<{ state: ChannelState; id: string }> {
  const parsed = parseChannelKey(channel);
  if (!parsed || (parsed.platform !== "twitch" && !isPlatformEnabled(env, parsed.platform)))
    return { state: null, id: "" };
  const key = parsed.key;
  if (parsed.platform === "twitch" && CHANNELS.includes(key)) return { state: "builtin", id: BUILTIN_IDS[key] || "" };
  const hit = cache.get(key),
    now = Date.now();
  if (hit && now - hit.at < (hit.state ? HIT_MS : MISS_MS)) return hit;
  const rec = await read<ChannelRecord | null>("channel:" + key);
  const state: ChannelState = !rec ? null : rec.pausedAt ? "paused" : "on";
  const entry = { state, id: rec?.id || "", at: now };
  if (cache.size > 1000) cache.clear();
  cache.set(key, entry);
  return entry;
}
export async function channelState(env: Env, channel: string, read: Reads = storeReads(env)): Promise<ChannelState> {
  return (await channelRecordState(env, channel, read)).state;
}
// The Twitch id a channel was signed up with: BUILTIN_IDS for a built-in channel, the record's id otherwise. "" when it
// is unknown, and the caller then skips the owner check. Adds no store read beyond channelState's.
export async function channelOwnerId(env: Env, channel: string, read: Reads = storeReads(env)): Promise<string> {
  return (await channelRecordState(env, channel, read)).id;
}
export const isOn = (state: ChannelState): boolean => state === "builtin" || state === "on";
// True when the owner turned the channel off, including a sign-up held for review (pausedBy owner).
export async function ownerTurnedOff(env: Env, channel: string, read: Reads = storeReads(env)): Promise<boolean> {
  const key = parseChannelKey(channel)?.key;
  if (!key) return false;
  const rec = await read<ChannelRecord | null>("channel:" + key);
  return rec?.pausedBy === "owner";
}
// The refusal for a channel that is off: 403 with off = 'paused' | 'not_enabled'.
export const offError = (state: ChannelState): { error: string; off: "paused" | "not_enabled" } =>
  state === "paused"
    ? { error: "PixFray is off on this channel right now", off: "paused" }
    : { error: "PixFray is not enabled for this channel", off: "not_enabled" };

// Every live row under a prefix ('channel:'), from AuthStore (the source of truth).
export async function listRecords(env: Env, prefix: string): Promise<ChannelRow[]> {
  const listed = await authStub(env).list(prefix);
  // AuthStore lists only the channel: prefix; a record of the wrong shape is left out and logged, the rest still list
  const parsed = parseChannelRows(listed);
  if (!parsed.ok) throw new Error("Auth storage unavailable");
  if (parsed.value.skipped.length) console.warn("registry records skipped", parsed.value.skipped.join(","));
  return parsed.value.rows;
}

// The registry list for readers that may lag a minute (the /play/ picker and its "full" flag), so the hot page loads
// don't list AuthStore: this isolate's copy (a minute), then the REGISTRY Workers KV key, then AuthStore. AuthStore
// stays the source of truth: saveChannel rewrites the KV key once per change (KV Free allows 1,000 writes a day) and
// lists AuthStore once more to catch a change another isolate made meanwhile (putRegistry), and each isolate compares
// KV with AuthStore at most hourly, rewriting it only when they differ (a missed write-through).
// KV can take up to 60 s to show a change in other locations. Readers where that lag matters stay on listRecords: the
// sign-up and turn-on "full" checks, EventSub routing (findChannel), backups, the owner pages, and channelState.
export const REGISTRY_KEY = "channels";
const VERIFY_MS = 3600000;
let rowsCache: { rows: ChannelRow[]; at: number } | null = null,
  verifiedAt = 0;
/** Times putRegistry writes KV again when AuthStore changed while it wrote. */
export const REGISTRY_RECHECKS = 2;
// KV has no compare-and-set: an isolate that listed before another isolate's change could write the older list last.
// So every writer lists AuthStore again after its put and writes once more when the list moved on. The last put then
// always comes from a list taken after the change. Returns the rows KV last got.
const putRegistry = async (env: Env, rows: ChannelRow[]): Promise<ChannelRow[]> => {
  for (let round = 0; ; round++) {
    try {
      await env.REGISTRY?.put(REGISTRY_KEY, JSON.stringify(rows));
    } catch (e) {
      // A thrown value of any kind: ?. reads undefined when it has no message
      console.warn("registry KV write failed", (e as Error | undefined)?.message);
      verifiedAt = 0; // the next read compares KV with AuthStore again
      return rows;
    }
    if (round >= REGISTRY_RECHECKS) {
      verifiedAt = 0; // this last put wasn't checked, so the next read compares KV with AuthStore again
      return rows;
    }
    const now = await listRecords(env, "channel:").catch(() => null);
    if (!now) {
      verifiedAt = 0;
      return rows;
    }
    if (JSON.stringify(now) === JSON.stringify(rows)) return rows;
    rows = now;
  }
};
export async function registryRows(env: Env): Promise<ChannelRow[]> {
  const now = Date.now();
  if (rowsCache && now - rowsCache.at < HIT_MS) return rowsCache.rows;
  let kept: ChannelRow[] | null = null,
    readable = !!env.REGISTRY;
  if (env.REGISTRY) {
    try {
      const parsed = parseChannelRows(await env.REGISTRY.get(REGISTRY_KEY, "json"));
      if (parsed.ok) kept = parsed.value.rows;
    } catch (e) {
      readable = false;
      // A thrown value of any kind: ?. reads undefined when it has no message
      console.warn("registry KV read failed", (e as Error | undefined)?.message);
    }
  }
  let rows = kept;
  if (!rows || now - verifiedAt >= VERIFY_MS) {
    // the hourly check falls back to the KV copy when AuthStore can't answer; with no copy the failure is the caller's
    const fresh = await listRecords(env, "channel:").catch((e) => {
      if (!kept) throw e;
      return null;
    });
    if (fresh) {
      rows = fresh;
      verifiedAt = now;
      if (readable && JSON.stringify(fresh) !== JSON.stringify(kept)) rows = await putRegistry(env, fresh);
    }
  }
  if (!rows) throw new Error("Auth storage unavailable"); // unreachable: listRecords answered or threw above
  rowsCache = { rows, at: now };
  return rows;
}

// Public: the logins a viewer can pick on the /play/ picker (built-in channels first, then by sign-up). Cached a minute.
let channelList: { logins: string[]; at: number } | null = null;
export async function publicChannels(env: Env): Promise<string[]> {
  if (channelList && Date.now() - channelList.at < HIT_MS) return channelList.logins;
  const keyOf = (c: ChannelRecord) => formatChannelKey(c.platform ?? "twitch", c.login || "");
  const rows = (await registryRows(env))
    .map((r) => r.value)
    .filter((c) => {
      if (!c || c.pausedAt) return false;
      const key = keyOf(c),
        platform = channelPlatform(key);
      return !!platform && isValidChannelKey(key) && isPlatformEnabled(env, platform) && !CHANNELS.includes(key);
    });
  const logins = [...CHANNELS, ...rows.sort((a, b) => (a.enabledAt || 0) - (b.enabledAt || 0)).map(keyOf)];
  channelList = { logins, at: Date.now() };
  return logins;
}

// A registry change takes effect in this isolate at once (its copies are replaced) and is written through to KV.
// `was` is the record the caller read (null for none): the save is refused, with false, when it has changed since.
const saveChannel = async (env: Env, rec: ChannelRecord, was?: ChannelRecord | null): Promise<boolean> => {
  const key = formatChannelKey(rec.platform ?? "twitch", rec.login);
  forgetChannel(key);
  const until = rec.review ? rec.review.at + REVIEW_MS : Date.now() + CHANNEL_MS;
  const done = await authStub(env).write("channel:" + key, rec, until, was);
  if (!done.ok && done.status === 409) return false;
  if (!done.ok) throw new Error("Auth storage unavailable");
  channelList = null;
  rowsCache = null;
  if (!env.REGISTRY) return true;
  const rows = await listRecords(env, "channel:").catch((e) => {
    // A thrown value of any kind: ?. reads undefined when it has no message
    console.warn("registry refresh failed", (e as Error | undefined)?.message);
    verifiedAt = 0; // the next read compares KV with AuthStore again
    return null;
  });
  if (!rows) return true;
  verifiedAt = Date.now();
  rowsCache = { rows: await putRegistry(env, rows), at: Date.now() };
  return true;
};
const waitingCount = (rows: ChannelRow[]): number =>
  rows.filter((r) => r.value.review && r.value.review.at > Date.now() - REVIEW_MS).length;
const enabledCount = (rows: ChannelRow[]): number => rows.filter((r) => !r.value.pausedAt).length;
// No room for another channel that is on: the /play/ search stops inviting streamers here (may lag a minute)...
export const isFull = async (env: Env): Promise<boolean> => enabledCount(await registryRows(env)) >= MAX_CHANNELS;
// ...while sign-up and turning a channel back on check AuthStore itself, so the cap holds.
const fullNow = async (env: Env): Promise<boolean> => enabledCount(await listRecords(env, "channel:")) >= MAX_CHANNELS;
const fail = (status: number, error: string, reason: string) => httpError(error, status, { reason });

// The streamer check for a new sign-up, from the signed-in Helix user: why it needs the owner's approval, [] when it
// doesn't. 'young': the account is under 30 days old. 'never_streamed': not Affiliate or Partner and no past broadcast
// saved. 'unchecked': the past-broadcast lookup failed. helix(path) returns the parsed JSON or throws.
export async function reviewReasons(
  identity: HelixUser,
  helix: (path: string) => Promise<HelixPage | null | undefined>,
  now = Date.now(),
): Promise<string[]> {
  const reasons: string[] = [],
    created = Date.parse(identity?.created_at || "") || 0;
  if (!created || now - created < STREAMER_MIN_AGE_MS) reasons.push("young");
  if (!["affiliate", "partner"].includes(identity?.broadcaster_type || "")) {
    const streamed = await helix("/videos?type=archive&first=1&user_id=" + encodeURIComponent(identity.id)).then(
      (d) => (d?.data?.length as number) > 0, // as: undefined > 0 is false, the intended answer
      () => null,
    );
    if (!streamed) reasons.push(streamed === null ? "unchecked" : "never_streamed");
  }
  return reasons;
}

// Sign-up from /start: the signed-in Twitch account turns on its own channel, never anyone else's. Signing up again
// is a no-op (a channel turned off stays off; its broadcaster turns it back on from Stream setup). A new channel that
// fails check() is saved off with a review note for the owner, and sign-up stops with 'review'. When about MAX_WAITING
// such notes already wait, a new failing sign-up is refused 'full' and nothing is saved.
export async function signUp(env: Env, user: TwitchUser, check = async (): Promise<string[]> => []): Promise<string> {
  const platform = userPlatform(user),
    login = String(user.login || "").toLowerCase(),
    key = formatChannelKey(platform, login),
    userId = platformUserId(platform, user.id);
  if (!parseChannelKey(key) || (platform === "twitch" && !LOGIN.test(login)))
    throw fail(
      400,
      platform === "twitch" ? "This Twitch account name is not supported" : "This account name is not supported",
      "failed",
    );
  // A Twitch name can pass to a new account after a rename; the channel stays with the account that set it up.
  const taken = () =>
    fail(
      403,
      platform === "twitch"
        ? "This channel name was set up by another Twitch account"
        : "This channel name was set up by another account",
      "taken",
    );
  if (platform === "twitch" && CHANNELS.includes(key)) {
    if (BUILTIN_IDS[key] !== user.id) throw taken();
    return key;
  }
  const existing = await record<ChannelRecord | null>(env, "channel:" + key);
  if (existing?.id && existing.id !== userId) throw taken();
  if (existing?.review) throw fail(403, "This channel is waiting for the site owner to approve it", "review");
  if (existing) return key;
  const rows = await listRecords(env, "channel:");
  if (enabledCount(rows) >= MAX_CHANNELS) throw fail(403, "PixFray is full right now", "full");
  const reasons = await check();
  const extra = platform === "twitch" ? {} : { platform };
  if (reasons.length) {
    if (waitingCount(rows) >= MAX_WAITING) throw fail(403, "PixFray is full right now", "full");
    const now = Date.now();
    const review = { reasons, at: now };
    const held: ChannelRecord = {
      id: userId,
      login,
      ...extra,
      enabledAt: now,
      pausedAt: now,
      pausedBy: "owner",
      review,
    };
    if (!(await saveChannel(env, held, null))) return signUp(env, user, check); // saved meanwhile: answer from that record
    throw fail(403, "This channel is waiting for the site owner to approve it", "review");
  }
  if (!(await saveChannel(env, { id: userId, login, ...extra, enabledAt: Date.now() }, null)))
    return signUp(env, user, check);
  return key;
}

// The signed-in account is this channel's broadcaster: same login and the same Twitch id, so a new holder of a renamed
// account's old name gets nothing. Built-in channels use their id in site.config.js (BUILTIN_IDS); a signed-up channel
// the id it signed up with. Every sign-up writes the id, so a channel with no record or no id has no broadcaster.
export async function isBroadcaster(
  env: Env,
  user: TwitchUser | null | undefined,
  channel: string,
  read: Reads = storeReads(env),
): Promise<boolean> {
  const parsed = parseChannelKey(channel);
  if (!parsed) {
    // Test and dev channel names outside the Twitch login shape keep the old Twitch broadcaster check.
    if (!user?.id || userPlatform(user) !== "twitch" || String(user.login || "").toLowerCase() !== channel)
      return false;
    if (CHANNELS.includes(channel)) return BUILTIN_IDS[channel] === user.id;
    const rec = await read<ChannelRecord | null>("channel:" + channel);
    return !!rec?.id && rec.id === user.id;
  }
  if (!user?.id || userPlatform(user) !== parsed.platform) return false;
  if (String(user.login || "").toLowerCase() !== parsed.slug) return false;
  if (parsed.platform === "twitch" && CHANNELS.includes(parsed.key)) return BUILTIN_IDS[parsed.key] === user.id;
  const rec = await read<ChannelRecord | null>("channel:" + parsed.key);
  return !!rec?.id && rec.id === user.id && (rec.platform ?? "twitch") === parsed.platform;
}

// The admin page's off and on switch, for the broadcaster or the site owner.
export async function switchChannel(
  env: Env,
  channel: string,
  off: boolean,
  roles: { owner?: boolean; broadcaster?: boolean },
  admitOn?: () => Promise<Response | null>,
): Promise<Response> {
  if (!roles.owner && !roles.broadcaster)
    return json({ error: "Only " + channel + " can turn PixFray off or on" }, 403);
  const done = await setPaused(env, channel, off, roles.owner ? "owner" : "broadcaster", admitOn);
  return done instanceof Response ? done : json({ ok: true, channelState: off ? "paused" : "on" });
}

// Off and back on. by = 'owner' | 'broadcaster'. A channel the owner turned off stays off until the owner turns it
// back on; that's the owner's switch for a channel that misuses open sign-up. admitOn is asked once, before an on that
// would change the channel is saved; the response it gives back is the refusal to return.
export async function setPaused(
  env: Env,
  login: string,
  paused: boolean,
  by: PausedBy = "owner",
  admitOn?: () => Promise<Response | null>,
  tries = 3,
): Promise<ChannelRecord | Response> {
  const parsed = parseChannelKey(login),
    key = parsed?.key ?? login;
  if (parsed?.platform === "twitch" && CHANNELS.includes(key))
    throw fail(400, key + " is built in and always on", "builtin");
  const rec = await record<ChannelRecord | null>(env, "channel:" + key);
  if (!rec) throw fail(404, key + " is not set up", "not_found");
  if (!paused && rec.pausedBy === "owner" && by !== "owner")
    throw fail(403, "The site owner turned PixFray off for this channel", "owner_off");
  if (!paused && rec.pausedAt && (await fullNow(env))) throw fail(403, "PixFray is full right now", "full");
  // Nothing would change: nothing is saved, and this isolate reads the channel again in case its copy was old.
  if (paused ? rec.pausedAt && (rec.pausedBy === "owner" || rec.pausedBy === by) : !rec.pausedAt && !rec.review) {
    forgetChannel(key);
    return rec;
  }
  const held = paused ? null : await admitOn?.();
  if (held) return held;
  // turning it on approves a channel waiting for review
  const { pausedAt, pausedBy, review, ...rest } = rec;
  const next: ChannelRecord = paused
    ? {
        ...rest,
        pausedAt: pausedAt || Date.now(),
        pausedBy: pausedBy === "owner" ? "owner" : by,
        ...(review ? { review } : {}),
      }
    : rest;
  // The owner's change always saves. The streamer's saves only over the record it was checked against, so an owner's off
  // that lands in between is read again and refused above instead of being overwritten.
  if (await saveChannel(env, next, by === "owner" ? undefined : rec)) return next;
  if (tries <= 1) throw fail(409, "This channel was just changed somewhere else. Try again.", "changed");
  return setPaused(env, login, paused, by, undefined, tries - 1); // already admitted
}

// Owner view for /admin/dev: live channels, newest first.
export async function overview(env: Env) {
  const [channels, terms] = await Promise.all([listRecords(env, "channel:"), listTermsMap(env)]);
  const summaryOf = (id: string) => {
    const rec = terms?.get(id);
    return rec ? { version: rec.version, at: rec.at } : null;
  };
  return {
    builtin: CHANNELS,
    builtinTerms: Object.fromEntries(CHANNELS.map((login) => [login, summaryOf(BUILTIN_IDS[login] || "")])),
    termsKnown: terms !== null,
    currentVersion: TERMS_VERSION,
    max: MAX_CHANNELS,
    channels: channels
      .map((r) => ({
        key: formatChannelKey(r.value.platform ?? "twitch", r.value.login),
        login: r.value.login,
        enabledAt: r.value.enabledAt,
        pausedAt: r.value.pausedAt || 0,
        pausedBy: r.value.pausedBy || "",
        ...(r.value.review ? { review: r.value.review } : {}),
        terms: summaryOf(r.value.id),
      }))
      .sort((a, b) => b.enabledAt - a.enabledAt),
  };
}
