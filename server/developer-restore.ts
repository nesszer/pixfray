import { authStub, randomToken, record } from "./auth.ts";
import { channelState, LOGIN } from "./channels.ts";
import { json, postJson } from "./http.ts";
import { parseRestore } from "./parse.ts";
import type { Env } from "./env.ts";
import type { JsonObject } from "./parse.ts";
import type { OwnerContext, RouteArgs } from "./developer.ts";

const fail = (status: number, error: string, reason: string, extra: JsonObject = {}): Response =>
  json({ error, reason, ...extra }, status);

// Point-in-time restore. Cloudflare keeps 30 days of every change to a room's SQLite storage (fighters, ranks, dollars,
// settings, logs), so one channel can go back to any minute in that window. POST {channel, at} restores to `at`;
// POST {channel, undo: true} goes back to just before the last restore. The undo point lives in AuthStore, because the
// room's own storage is the thing being rolled back. GET ?channel= reads the last restore for the owner page.
/** The last restore of a channel, kept in AuthStore under restore:<login>. */
type RestoreRecord = { at: number; restoredAt: number; by: string; undo: string };
/** A room's refusal body. */
type RoomRefusal = { error?: string; reason?: string };
const DAY_MS = 86400000,
  RESTORE_WINDOW_MS = 30 * DAY_MS,
  RESTORE_MARGIN_MS = 60000,
  // A restore holds restore-lock:<login> while it runs. The lock expires by itself, so a restore that dies frees the channel.
  RESTORE_LOCK_MS = 2 * 60000;
export async function restoreInfo({ env, query }: RouteArgs): Promise<Response> {
  const login = String(query.get("channel") || "").toLowerCase();
  if (!LOGIN.test(login)) return fail(400, "Use ?channel=<login>", "channel_required");
  const last = await record<RestoreRecord | null>(env, "restore:" + login);
  return json({
    channel: login,
    last: last ? { at: last.at, restoredAt: last.restoredAt, by: last.by } : null,
    windowDays: 30,
  });
}
// Writes the lock only when no live lock exists (was: null), and returns the token that releases it, or null while
// another restore holds it.
async function takeRestoreLock(env: Env, login: string): Promise<string | null> {
  const token = randomToken(),
    done = await authStub(env).write("restore-lock:" + login, token, Date.now() + RESTORE_LOCK_MS, null);
  return done.ok ? token : null;
}
// Takes the lock again just before the record is written: a restore that stalled past the two minutes may have lost it.
// True while no other restore of the channel holds it, or finished since `last` was read.
async function keepRestoreLock(
  env: Env,
  login: string,
  token: string,
  last: RestoreRecord | null | undefined,
): Promise<boolean> {
  const take = async (was: string | null): Promise<boolean> =>
    (await authStub(env).write("restore-lock:" + login, token, Date.now() + RESTORE_LOCK_MS, was)).ok;
  if (await take(token)) return true;
  if (!(await take(null))) return false;
  const current = await record<RestoreRecord | null>(env, "restore:" + login);
  return JSON.stringify(current) === JSON.stringify(last);
}
// Expires the lock now, but only while it still holds our token. A failed release is left to expire on its own.
async function releaseRestoreLock(env: Env, login: string, token: string): Promise<void> {
  await authStub(env)
    .write("restore-lock:" + login, token, Date.now(), token)
    .catch(() => null);
}
export async function restore({ env, c, body }: RouteArgs): Promise<Response> {
  const input = parseRestore(body);
  if (!input.ok) return fail(400, "Send {channel, at} or {channel, undo: true}", input.error);
  const login = input.value.channel.toLowerCase(),
    now = Date.now();
  if (!LOGIN.test(login) || !(await channelState(env, login)))
    return fail(404, `${login || "That channel"} is not set up`, "unknown_channel");
  // Two overlapping restores could leave the room on one restore and the record naming the other, so one runs at a time.
  const lock = await takeRestoreLock(env, login);
  if (!lock)
    return fail(409, "A restore of this channel is already running. Wait for it to finish.", "restore_running");
  try {
    return await restoreLocked({ env, c, login, lock, undo: input.value.undo, at: input.value.at }, now);
  } finally {
    await releaseRestoreLock(env, login, lock);
  }
}
// The restore itself, run while the channel's restore lock is held: the undo point read, the room call and the record write.
async function restoreLocked(
  {
    env,
    c,
    login,
    lock,
    undo,
    at,
  }: { env: Env; c: OwnerContext; login: string; lock: string; undo: boolean; at: number },
  now: number,
): Promise<Response> {
  const key = "restore:" + login;
  // Only an undo needs the last record. A time restore runs without it (undefined: not read, which matches no record).
  const last = await record<RestoreRecord | null>(env, key).catch((error: unknown) => {
    if (undo) throw error;
    return undefined;
  });
  if (undo && !last?.undo) return fail(409, `There is no restore to undo on ${login}`, "nothing_to_undo");
  const inWindow =
    Number.isFinite(at) && at >= now - RESTORE_WINDOW_MS + RESTORE_MARGIN_MS && at <= now - RESTORE_MARGIN_MS;
  if (!undo && !inWindow) return fail(400, "Pick a time between 30 days ago and 1 minute ago", "invalid_restore_time");
  const post = (path: string, data: unknown) => c.roomFetch(login, path, postJson(data));
  // undo is only true here when last.undo is set (checked above)
  const r = await post("/dev/restore", undo ? { bookmark: last!.undo } : { at });
  if (!r.ok) {
    const e = await r.json<RoomRefusal>().catch((): RoomRefusal => ({}));
    const status = r.status === 501 ? 501 : 502;
    return fail(status, e.error || "The channel room could not be restored", e.reason || "room_unavailable");
  }
  const point = await r.json<{ undo: string; revision: number }>(); // the room's /dev/restore answer
  // The restore is now armed for the room's next start, so restart it right away: waiting would apply it at some
  // random later moment. ctx.abort() ends the room's session, so this call fails by design.
  await post("/dev/restart", {}).catch(() => null);
  let after: { players: number; profiles: number } | null = null;
  for (let i = 0; i < 3 && !after; i++)
    after = await post("/dev/restored", { revision: point.revision })
      // the room's /dev/restored answer
      .then((x) => (x.ok ? x.json<{ players: number; profiles: number }>() : null))
      .catch(() => null);
  const saved = undo ? null : { at, restoredAt: now, by: c.user.login, undo: point.undo };
  const undoSaved = await keepRestoreLock(env, login, lock, last)
    .then(async (kept) => kept && Boolean(await record(env, key, saved, now + RESTORE_WINDOW_MS)))
    .catch(() => false);
  if (!after) {
    const error = "Restored, but the room has not started again yet. Open the channel page in a minute to check.";
    return fail(502, error, "restart_pending", { undoSaved });
  }
  return json({
    ok: true,
    channel: login,
    at: undo ? null : at,
    undone: undo,
    undoSaved,
    players: after.players,
    profiles: after.profiles,
  });
}
