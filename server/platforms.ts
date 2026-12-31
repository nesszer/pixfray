// Platform-neutral channel and user keys for multi-platform support (docs/CONTRACTS.md §1).
// Twitch keeps its bare lowercase login and numeric ids unchanged; every other platform uses "<platform>:<slug>"
// channel keys and "<platform>:<nativeId>" user ids, so Twitch data never moves and the two can never collide.
import type { Env } from "./env.ts";

export type PlatformId = "twitch" | "kick";
export const PLATFORM_IDS: readonly PlatformId[] = ["twitch", "kick"];
/** What each platform supports, so callers can skip a Twitch-only check or UI step. */
export type PlatformCaps = {
  /** Ask the platform who moderates a channel (Twitch Helix). */
  webModCheck: boolean;
  /** Twitch channel point rewards. */
  channelPoints: boolean;
  /** Read chat in the browser over Twitch IRC (the overlay). */
  browserChatIrc: boolean;
  /** Look up when an account was created. */
  accountAge: boolean;
  /** Ask whether a channel is live. */
  liveCheck: boolean;
  /** Post bot replies to chat. */
  chatOut: boolean;
  /** Push chat events to a webhook. */
  webhookPush: boolean;
};
export const PLATFORM_CAPS: { [platform in PlatformId]: PlatformCaps } = {
  twitch: {
    webModCheck: true,
    channelPoints: true,
    browserChatIrc: true,
    accountAge: true,
    liveCheck: true,
    chatOut: true,
    webhookPush: true,
  },
  kick: {
    webModCheck: false,
    channelPoints: false,
    browserChatIrc: false,
    accountAge: false,
    liveCheck: true,
    chatOut: true,
    webhookPush: true,
  },
};

const TWITCH_LOGIN = /^[a-z0-9_]{1,25}$/;
const KICK_SLUG = /^[a-z0-9_-]{3,40}$/;
const PREFIXED = /^([a-z]+):([a-z0-9_-]+)$/;
/** Regex source for a channel key in a route path: a bare Twitch login or "<platform>:<slug>". */
export const CHANNEL_KEY_PATTERN = "(?:[a-z0-9_]{1,25}|kick:[a-z0-9_-]{3,40})";
/** Regex source for a channel key in a URL path: the colon may arrive percent-encoded (%3A / %3a). */
export const CHANNEL_ROUTE_PATTERN = "(?:[a-z0-9_]{1,25}|kick(?:%3[Aa]|:)[a-z0-9_-]{3,40})";

export type ChannelKey = { platform: PlatformId; slug: string; key: string };

/** Reads a channel key from a URL, record or header; null when it is not a valid key. */
export function parseChannelKey(raw: unknown): ChannelKey | null {
  const value = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (!value) return null;
  if (TWITCH_LOGIN.test(value)) return { platform: "twitch", slug: value, key: value };
  const m = PREFIXED.exec(value);
  if (!m) return null;
  const name = m[1] ?? "",
    slug = m[2] ?? "",
    platform = PLATFORM_IDS.find((p) => p === name);
  if (!platform || platform === "twitch" || !KICK_SLUG.test(slug)) return null;
  return { platform, slug, key: platform + ":" + slug };
}
export const isValidChannelKey = (raw: unknown): boolean => parseChannelKey(raw) !== null;
/** Decodes a percent-encoded channel path segment and returns its canonical key; null for malformed escapes or an invalid key. */
export function decodeChannelKey(raw: unknown): string | null {
  let value = String(raw ?? "");
  try {
    value = decodeURIComponent(value);
  } catch {
    return null;
  }
  return parseChannelKey(value)?.key ?? null;
}
/** The canonical key for a platform and its login/slug. */
export function formatChannelKey(platform: PlatformId, slug: string): string {
  const clean = slug.trim().toLowerCase();
  return platform === "twitch" ? clean : platform + ":" + clean;
}
/** The platform a channel key belongs to; null when the key is invalid. */
export function channelPlatform(raw: unknown): PlatformId | null {
  return parseChannelKey(raw)?.platform ?? null;
}
/** The login/slug part of a channel key ("" when invalid). */
export function channelSlug(raw: unknown): string {
  return parseChannelKey(raw)?.slug ?? "";
}
/** The platform a user id belongs to: a prefixed id names its platform, a bare numeric id is Twitch. */
export function userIdPlatform(id: string): PlatformId {
  const m = PREFIXED.exec(id);
  if (!m) return "twitch";
  const platform = PLATFORM_IDS.find((p) => p === m[1]);
  return platform ?? "twitch";
}
/** The platform of a signed-in user: the explicit field when set, else the id prefix. */
export function userPlatform(user: { id: string; platform?: PlatformId } | null | undefined): PlatformId {
  if (!user) return "twitch";
  if (user.platform) return user.platform;
  return userIdPlatform(user.id);
}
/** A platform's user id: Twitch ids stay bare, other platforms are prefixed once. */
export function platformUserId(platform: PlatformId, nativeId: string): string {
  if (platform === "twitch") return nativeId;
  return nativeId.startsWith(platform + ":") ? nativeId : platform + ":" + nativeId;
}
/** Whether a non-Twitch platform is switched on by ENABLED_PLATFORMS (comma list or JSON array); Twitch is always on. */
export function isPlatformEnabled(
  env: Pick<Env, "ENABLED_PLATFORMS"> | null | undefined,
  platform: PlatformId,
): boolean {
  if (platform === "twitch") return true;
  const raw = String(env?.ENABLED_PLATFORMS ?? "").trim();
  if (!raw) return false;
  if (raw.startsWith("[")) {
    try {
      const list: unknown = JSON.parse(raw);
      return Array.isArray(list) && list.some((x) => String(x).trim().toLowerCase() === platform);
    } catch {
      return false;
    }
  }
  return raw
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .includes(platform);
}
