// Strict parsers for Kick OAuth and public API answers (server/kick.ts re-exports them).
import { isObject } from "./parse.ts";
import type { Parsed } from "./parse.ts";

const BAD = "invalid_kick_answer";
const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const bad = (error: string): Parsed<never> => ({ ok: false, error });
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const optString = (v: unknown): v is string | undefined => v === undefined || typeof v === "string";

export type KickTokens = {
  access_token: string;
  refresh_token?: string;
  token_type?: string;
  expires_in: number;
  scope: string;
};
const kickExpires = (v: unknown): number | null => {
  if (v === undefined) return 3600;
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? v : null;
  if (typeof v !== "string" || !/^\d+(?:\.\d+)?$/.test(v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};
export function parseKickTokens(v: unknown): Parsed<KickTokens> {
  if (!isObject(v)) return bad(BAD);
  const { access_token, refresh_token, token_type, expires_in, scope } = v;
  if (typeof access_token !== "string" || !access_token) return bad(BAD);
  if (refresh_token !== undefined && typeof refresh_token !== "string") return bad(BAD);
  if (token_type !== undefined && typeof token_type !== "string") return bad(BAD);
  if (scope !== undefined && typeof scope !== "string") return bad(BAD);
  const expires = kickExpires(expires_in);
  if (expires === null) return bad(BAD);
  return ok({
    access_token,
    ...(refresh_token !== undefined ? { refresh_token } : {}),
    ...(token_type !== undefined ? { token_type } : {}),
    expires_in: expires,
    scope: scope ?? "",
  });
}

export type KickUser = { user_id: number; name: string; profile_picture?: string; email?: string };
export function parseKickUsers(v: unknown): Parsed<KickUser[]> {
  if (!isObject(v) || !Array.isArray(v.data)) return bad(BAD);
  const users: KickUser[] = [];
  for (const row of v.data) {
    if (!isObject(row) || !isInt(row.user_id) || typeof row.name !== "string") return bad(BAD);
    if (!optString(row.profile_picture) || !optString(row.email)) return bad(BAD);
    users.push({
      user_id: row.user_id,
      name: row.name,
      ...(row.profile_picture !== undefined ? { profile_picture: row.profile_picture } : {}),
      ...(row.email !== undefined ? { email: row.email } : {}),
    });
  }
  return ok(users);
}

export type KickChannel = {
  broadcaster_user_id: number;
  slug: string;
  active_subscribers_count?: number;
  channel_description?: string;
  stream_title?: string;
};
export function parseKickChannels(v: unknown): Parsed<KickChannel[]> {
  if (!isObject(v) || !Array.isArray(v.data)) return bad(BAD);
  const channels: KickChannel[] = [];
  for (const row of v.data) {
    if (!isObject(row) || !isInt(row.broadcaster_user_id) || typeof row.slug !== "string") return bad(BAD);
    if (row.active_subscribers_count !== undefined && !isInt(row.active_subscribers_count)) return bad(BAD);
    if (!optString(row.channel_description) || !optString(row.stream_title)) return bad(BAD);
    channels.push({
      broadcaster_user_id: row.broadcaster_user_id,
      slug: row.slug,
      ...(row.active_subscribers_count !== undefined ? { active_subscribers_count: row.active_subscribers_count } : {}),
      ...(row.channel_description !== undefined ? { channel_description: row.channel_description } : {}),
      ...(row.stream_title !== undefined ? { stream_title: row.stream_title } : {}),
    });
  }
  return ok(channels);
}

export type KickChatResp = { is_sent: boolean; message_id: string };
export function parseKickChatResp(v: unknown): Parsed<KickChatResp> {
  if (!isObject(v) || !isObject(v.data)) return bad(BAD);
  const { is_sent, message_id } = v.data;
  if (typeof is_sent !== "boolean" || typeof message_id !== "string") return bad(BAD);
  return ok({ is_sent, message_id });
}

export type KickSubscription = {
  id: string;
  event: string;
  version: number;
  method: string;
  broadcaster_user_id?: number;
  created_at?: string;
};
export function parseKickSubscriptions(v: unknown): Parsed<KickSubscription[]> {
  if (!isObject(v) || !Array.isArray(v.data)) return bad(BAD);
  const subs: KickSubscription[] = [];
  for (const row of v.data) {
    if (!isObject(row)) return bad(BAD);
    const { id, event, version, method, broadcaster_user_id, created_at } = row;
    if (typeof id !== "string" || typeof event !== "string" || !isInt(version) || typeof method !== "string")
      return bad(BAD);
    if (broadcaster_user_id !== undefined && !isInt(broadcaster_user_id)) return bad(BAD);
    if (!optString(created_at)) return bad(BAD);
    subs.push({
      id,
      event,
      version,
      method,
      ...(broadcaster_user_id !== undefined ? { broadcaster_user_id } : {}),
      ...(created_at !== undefined ? { created_at } : {}),
    });
  }
  return ok(subs);
}

export type KickPostSubscription = {
  name: string;
  version: number;
  subscription_id?: string;
  error?: string;
};
export function parseKickPostSubscriptions(v: unknown): Parsed<KickPostSubscription[]> {
  if (!isObject(v) || !Array.isArray(v.data)) return bad(BAD);
  const subs: KickPostSubscription[] = [];
  for (const row of v.data) {
    if (!isObject(row) || typeof row.name !== "string" || !isInt(row.version)) return bad(BAD);
    if (!optString(row.subscription_id) || !optString(row.error)) return bad(BAD);
    subs.push({
      name: row.name,
      version: row.version,
      ...(row.subscription_id !== undefined ? { subscription_id: row.subscription_id } : {}),
      ...(row.error !== undefined ? { error: row.error } : {}),
    });
  }
  return ok(subs);
}

export type KickLivestream = {
  id: string;
  started_at: string;
  broadcaster_user: { id: number; username: string };
  channel: { slug: string };
};
export function parseKickLivestreams(v: unknown): Parsed<KickLivestream[]> {
  if (!isObject(v) || !Array.isArray(v.data)) return bad(BAD);
  const streams: KickLivestream[] = [];
  for (const row of v.data) {
    if (!isObject(row) || typeof row.id !== "string" || typeof row.started_at !== "string") return bad(BAD);
    const user = row.broadcaster_user,
      channel = row.channel;
    if (!isObject(user) || !isInt(user.id) || typeof user.username !== "string") return bad(BAD);
    if (!isObject(channel) || typeof channel.slug !== "string") return bad(BAD);
    streams.push({
      id: row.id,
      started_at: row.started_at,
      broadcaster_user: { id: user.id, username: user.username },
      channel: { slug: channel.slug },
    });
  }
  return ok(streams);
}
