// Streamer terms agreements: one version constant, the saved record under terms:<userId>, and the mod-page notice/action.
import site from "../site.config.js";
import { authStub, record } from "./auth.ts";
import { json } from "./http.ts";
import type { Access, ListedRow, TwitchUser, WriteResult } from "./auth.ts";
import type { Env } from "./env.ts";
import type { JsonObject } from "./parse.ts";

/** The current version of the Terms and Privacy page, as an ISO date; the pages and server read this one value. */
export const TERMS_VERSION = "2026-12-30";
/** How long an agreement is kept: as long as a channel record, about 20 years. */
export const TERMS_MS = 20 * 365 * 86400000;
/** Where the streamer agreed: the sign-up question or the mod page notice. */
export type TermsSource = "signup" | "admin";
/** terms:<Twitch user id> in AuthStore: what was agreed, to which version, when and where. */
export type TermsRecord = { userId: string; login: string; version: string; at: number; where: TermsSource };
/** The owner overview's short view of an agreement. */
export type TermsSummary = { version: string; at: number };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const termsKey = (userId: string): string => "terms:" + userId;
/** A saved version counts for target when it is the same or newer (ISO dates sort as text). */
export const isCurrentOrNewer = (saved: string, target = TERMS_VERSION): boolean =>
  DATE_RE.test(saved) && DATE_RE.test(target) && saved >= target;
export const needsTerms = (rec: TermsRecord | null | undefined, target = TERMS_VERSION): boolean =>
  !rec || !isCurrentOrNewer(rec.version, target);

export function readTerms(env: Env, userId: string): Promise<TermsRecord | null> {
  return record<TermsRecord | null>(env, termsKey(userId));
}

/** Saves the agreement once per version (a newer saved version is kept), retrying a lost race with another save. */
export async function saveTermsAgreement(
  env: Env,
  user: TwitchUser,
  version: string,
  where: TermsSource,
  tries = 3,
): Promise<{ wrote: boolean; record: TermsRecord }> {
  const key = termsKey(user.id);
  let existing = await readTerms(env, user.id);
  if (existing && isCurrentOrNewer(existing.version, version)) return { wrote: false, record: existing };
  let remaining = tries;
  for (;;) {
    const next: TermsRecord = {
      userId: user.id,
      login: user.login.toLowerCase(),
      version,
      at: Date.now(),
      where,
    };
    let done: WriteResult;
    try {
      done = await authStub(env).write(key, next, Date.now() + TERMS_MS, existing);
    } catch {
      throw new Error("Auth storage unavailable");
    }
    if (done.ok) return { wrote: true, record: next };
    if (done.status !== 409) throw new Error("Auth storage unavailable");
    const after = await readTerms(env, user.id);
    if (after && isCurrentOrNewer(after.version, version)) return { wrote: false, record: after };
    if (remaining <= 1) throw new Error("Auth storage unavailable");
    remaining -= 1;
    existing = after;
  }
}

const isTermsRecord = (value: unknown): value is TermsRecord => {
  if (typeof value !== "object" || value === null) return false;
  // as: narrowed to a non-null object above; every field is checked as unknown
  const row = value as Record<string, unknown>;
  return (
    typeof row.userId === "string" &&
    typeof row.login === "string" &&
    typeof row.version === "string" &&
    typeof row.at === "number" &&
    Number.isFinite(row.at) &&
    (row.where === "signup" || row.where === "admin")
  );
};

/** Every valid saved agreement, by Twitch user id; a failed listing or a bad row is left out. */
export async function listTermsMap(env: Env): Promise<Map<string, TermsRecord>> {
  const rows: ListedRow[] = await authStub(env)
    .list("terms:")
    .catch(() => []);
  const map = new Map<string, TermsRecord>();
  for (const row of rows) if (isTermsRecord(row.value)) map.set(row.value.userId, row.value);
  return map;
}

/** Whether this user is the channel's own broadcaster (the site owner only on the site's own default channel). */
export const isChannelBroadcaster = (
  roles: Access,
  user: TwitchUser | null | undefined,
  channel: string,
  dev = false,
): boolean => {
  if (dev || !user) return false;
  if (roles.broadcaster) return true;
  return Boolean(roles.owner && channel === site.defaultChannel && user.login.toLowerCase() === channel);
};

/** The mod page's terms notice fields; reads the agreement only for the channel's own broadcaster. */
export async function adminTermsFields(
  env: Env,
  channel: string,
  roles: Access,
  user: TwitchUser | null | undefined,
  dev = false,
): Promise<{ termsNeeded: boolean; termsVersion: string }> {
  const check = isChannelBroadcaster(roles, user, channel, dev);
  const agreed = check && user ? await readTerms(env, user.id) : null;
  return { termsNeeded: Boolean(check && needsTerms(agreed)), termsVersion: TERMS_VERSION };
}

/** The mod page's "I agree" action: only the broadcaster may agree, and only to the current version. */
export async function agreeTermsAction(
  env: Env,
  channel: string,
  roles: Access,
  user: TwitchUser,
  data: JsonObject,
): Promise<Response> {
  if (!isChannelBroadcaster(roles, user, channel, false))
    return json({ error: `Only ${channel}'s broadcaster can agree to the Terms`, reason: "broadcaster_only" }, 403);
  const version = typeof data.version === "string" ? data.version : "";
  if (!version)
    return json(
      {
        error: "Reload the page to review and agree to the current Terms.",
        reason: "terms_required",
        termsVersion: TERMS_VERSION,
      },
      400,
    );
  if (version !== TERMS_VERSION)
    return json(
      {
        error: "The Terms have been updated. Reload the page to review the current version.",
        reason: "terms_outdated",
        termsVersion: TERMS_VERSION,
      },
      400,
    );
  const saved = await saveTermsAgreement(env, user, TERMS_VERSION, "admin");
  return json({ ok: true, termsNeeded: false, version: saved.record.version, at: saved.record.at });
}
