// Sentry mode, step 2 (PR A): the Discord webhook that pings the owner when a chatter trips a rule. The ping
// carries the login and the rule names only, never message text. Every failure here is logged, never thrown.
import type { Env } from "./env.ts";

export type SentryPing = {
  login: string;
  rules: string[];
  accountAgeDays: number | null;
  streamsSeen: number;
  firstTime: boolean;
  heldBack: number;
};

const DEFAULT_ORIGIN = "https://pixfray.xyz";
const TIMEOUT_MS = 5_000;
const PING_LIMIT = 5;
const PING_WINDOW_MS = 60_000;

/** Escape Discord markdown so a login prints as typed. */
export function escapeMarkdown(text: string): string {
  return text.replace(/[\\*_~`|>]/g, "\\$&");
}

/** The webhook content line. Pure; no message text is ever an input. */
export function sentryPingText(origin: string, channel: string, ping: SentryPing): string {
  const age = ping.accountAgeDays === null ? "account age unknown" : `account ${ping.accountAgeDays} days old`;
  const seen = ping.firstTime ? "first time in chat" : `seen on ${ping.streamsSeen} streams`;
  let text =
    `**${escapeMarkdown(ping.login)}** in ${escapeMarkdown(channel)}: ${ping.rules.join(", ")}` +
    ` · ${age} · ${seen} · ${origin}/api/sentry/${channel}`;
  if (ping.heldBack > 0) text += ` (+${ping.heldBack} more held back, see the owner page)`;
  return text;
}

/** POST one message to the owner's webhook, with no mentions. Pings and notices share it, and neither uses the ping limiter.
 * Returns false on no webhook, non-2xx or any throw. The URL is never logged. */
export async function sendSentryNotice(env: Env, content: string, fetcher: typeof fetch = fetch): Promise<boolean> {
  const webhook = env.SENTRY_DISCORD_WEBHOOK;
  if (!webhook) return false;
  try {
    const res = await fetcher(webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn(`sentry discord post failed: HTTP ${res.status}`);
      return false;
    }
    return true;
  } catch {
    console.warn("sentry discord post failed: request error");
    return false;
  }
}

/** POST one sentry ping to the owner's webhook. Returns false on no webhook, non-2xx or any throw. */
export function sendSentryPing(
  env: Env,
  channel: string,
  ping: SentryPing,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  const origin = env.PUBLIC_ORIGIN || DEFAULT_ORIGIN;
  return sendSentryNotice(env, sentryPingText(origin, channel, ping), fetcher);
}

/** At most 5 pings per rolling 60 s. Pings over the cap are counted as held back until drain(). */
export function pingLimiter() {
  const sent: number[] = [];
  let heldBack = 0;
  return {
    take(now: number): boolean {
      while (sent.length > 0 && now - (sent[0] ?? now) >= PING_WINDOW_MS) sent.shift();
      if (sent.length < PING_LIMIT) {
        sent.push(now);
        return true;
      }
      heldBack++;
      return false;
    },
    held(): number {
      return heldBack;
    },
    drain(): number {
      const n = heldBack;
      heldBack = 0;
      return n;
    },
  };
}
