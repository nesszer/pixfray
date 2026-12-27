// Sentry mode, step 2 (PR A): the Discord webhook that pings the owner when a chatter trips a rule. Sentry pings
// carry the login and the rule names only, never message text; !feedback embeds do carry the viewer's feedback text.
// Every failure here is logged, never thrown.
import site from "../site.config.js";
import type { Env } from "./env.ts";

export type SentryPing = {
  login: string;
  rules: string[];
  accountAgeDays: number | null;
  streamsSeen: number;
  firstTime: boolean;
  heldBack: number;
  level: number;
  at: number;
};

/** One Discord embed, the fields PixFray uses. Every ping and notice is one embed with no content line. */
export type DiscordEmbed = {
  title?: string;
  author?: { name: string; url?: string };
  url?: string;
  description?: string;
  color: number;
  fields?: { name: string; value: string; inline?: boolean }[];
  footer?: { text: string };
  timestamp?: string;
};

export const DEFAULT_ORIGIN = site.origins.production;
const TIMEOUT_MS = 5_000;
const PING_LIMIT = 5;
const PING_WINDOW_MS = 60_000;
const FOOTER = "PixFray Sentry";

// Embed side colours: red for chat behaviour, amber for account signals only, green on, gray off, help or a test,
// PixFray gold for feedback.
const COLOR = { behaviour: 0xe5484d, account: 0xf5a524, on: 0x30a46c, off: 0x8b8d98, feedback: 0xc9a45c } as const;

const RULE_LABELS: Record<string, string> = {
  new_account: "New account",
  early_link: "Early link",
  repeat_spam: "Repeat spam",
  mass_mention: "Mass mention",
  caps_wall: "Caps wall",
  emote_wall: "Emote wall",
};
const BEHAVIOUR_RULES = new Set(["repeat_spam", "mass_mention", "caps_wall", "emote_wall"]);

/** What each !sentry level checks, as the notices say it (the numbers live in server/sentry-rules.ts SENTRY_LEVELS). */
export const LEVEL_SUMMARY: Record<number, string> = {
  1: "New accounts and early links only",
  2: "Adds repeat spam and mass mentions",
  3: "Adds caps and emote walls; skips subs and regulars",
  4: "Stricter: older accounts count as new too, lower limits",
  5: "Strictest: lowest limits, subs and regulars checked too",
};

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** Escape Discord markdown so a login prints as typed. */
export function escapeMarkdown(text: string): string {
  return text.replace(/[\\*_~`|>]/g, "\\$&");
}

/** The embed for one ping. Pure; no message text is ever an input. */
export function sentryPingEmbed(origin: string, channel: string, ping: SentryPing): DiscordEmbed {
  const age =
    ping.accountAgeDays === null
      ? "Age unknown"
      : ping.accountAgeDays < 1
        ? "Under a day old"
        : plural(ping.accountAgeDays, "day") + " old";
  const fields = [
    { name: "Channel", value: escapeMarkdown(channel), inline: true },
    { name: "Account", value: age, inline: true },
    {
      name: "In chat",
      value: ping.firstTime ? "First time" : "Seen on " + plural(ping.streamsSeen, "stream"),
      inline: true,
    },
  ];
  if (ping.heldBack > 0)
    fields.push({
      name: "Held back",
      value: `${plural(ping.heldBack, "more ping")} in the last minute`,
      inline: false,
    });
  const rules = ping.rules.map((r) => "**" + (RULE_LABELS[r] ?? r) + "**").join(" · ");
  return {
    title: escapeMarkdown(ping.login),
    url: "https://www.twitch.tv/" + encodeURIComponent(ping.login),
    description: `${rules}\n[Sentry record](${origin}/api/sentry/${channel})`,
    color: ping.rules.some((r) => BEHAVIOUR_RULES.has(r)) ? COLOR.behaviour : COLOR.account,
    fields,
    footer: { text: `${FOOTER} · level ${ping.level}` },
    timestamp: new Date(ping.at).toISOString(),
  };
}

/** The embed answering !sentry, !sentry on|off and !sentry level N. */
export function sentryStatusEmbed(
  channel: string,
  s: { enabled: boolean; level: number },
  by: string,
  asked: boolean,
  at: number,
): DiscordEmbed {
  return {
    title: `Sentry ${s.enabled ? "on" : "off"} in ${escapeMarkdown(channel)}`,
    description: s.enabled
      ? `Level ${s.level} of 5: ${LEVEL_SUMMARY[s.level] ?? ""}`
      : "Nothing is recorded or pinged until `!sentry on`.",
    color: s.enabled ? COLOR.on : COLOR.off,
    footer: { text: `${asked ? "Asked" : "Set"} by ${by} · ${FOOTER}` },
    timestamp: new Date(at).toISOString(),
  };
}

/** The embed for a !sentry line it couldn't read. */
export function sentryUsageEmbed(): DiscordEmbed {
  const levels = [1, 2, 3, 4, 5].map((n) => `\`${n}\` ${LEVEL_SUMMARY[n]}`).join("\n");
  return {
    title: "Sentry commands",
    description:
      "`!sentry` status\n`!sentry on` / `!sentry off`\n`!sentry level 1-5` strength, 3 is the default\n\n" + levels,
    color: COLOR.off,
    footer: { text: FOOTER },
  };
}

export type FeedbackNotice = {
  login: string;
  text: string;
  at: number;
  heldBack: number;
  test: boolean;
};

/** Make viewer text inert in a Discord embed: links, mentions and markdown print as typed, nothing clicks or pings. */
export const inertText = (text: string): string =>
  text
    .replace(/:\/\//g, "\u200B://")
    .replace(/@/g, "@\u200B")
    .replace(/[\\*_~`|<>[\]()#@:-]/g, "\\$&")
    .replace(/^(\d+)\./, "$1\\.");

// Feedback up to this many characters prints as a heading; longer text would be a wall of bold, so it prints plain.
const FEEDBACK_HEADING_MAX = 120;

/** The embed for one !feedback message: a small line naming the viewer and channel, the escaped words as the biggest
 * thing on the card, then small links. A fake chat test is gray and says so; held-back pings are counted in the footer. */
export function feedbackEmbed(origin: string, channel: string, n: FeedbackNotice): DiscordEmbed {
  const twitch = "https://www.twitch.tv/";
  const words = inertText(n.text);
  const idea = Array.from(n.text).length <= FEEDBACK_HEADING_MAX ? `### ${words}` : words;
  const links = `[Channel](${twitch}${encodeURIComponent(channel)}) · [All feedback](${origin}/api/feedback/${channel})`;
  return {
    // Discord prints an author name as plain text, so the logins need no escaping here.
    author: {
      name: `${n.test ? "TEST · " : ""}${n.login} in ${channel}`,
      url: twitch + encodeURIComponent(n.login),
    },
    description: `${idea}\n-# ${links}`,
    color: n.test ? COLOR.off : COLOR.feedback,
    ...(n.heldBack > 0 ? { footer: { text: `+${n.heldBack} more saved without a ping` } } : {}),
    timestamp: new Date(n.at).toISOString(),
  };
}

/** POST one embed to a Discord webhook, with no mentions. Returns false on no webhook, non-2xx or any throw. The URL is
 * never logged; `kind` names the sender in the log. */
async function postEmbed(
  webhook: string | undefined,
  kind: "sentry" | "feedback",
  embed: DiscordEmbed,
  fetcher: typeof fetch,
): Promise<boolean> {
  if (!webhook) return false;
  try {
    const res = await fetcher(webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn(`${kind} discord post failed: HTTP ${res.status}`);
      return false;
    }
    return true;
  } catch {
    console.warn(`${kind} discord post failed: request error`);
    return false;
  }
}

/** POST one embed to the owner's sentry webhook. Pings and notices share it, and neither uses the ping limiter. */
export function sendSentryNotice(env: Env, embed: DiscordEmbed, fetcher: typeof fetch = fetch): Promise<boolean> {
  return postEmbed(env.SENTRY_DISCORD_WEBHOOK, "sentry", embed, fetcher);
}

/** POST one !feedback embed to the owner's feedback webhook, or to the sentry one while no feedback webhook is set. */
export function sendFeedbackNotice(env: Env, embed: DiscordEmbed, fetcher: typeof fetch = fetch): Promise<boolean> {
  return postEmbed(env.FEEDBACK_DISCORD_WEBHOOK || env.SENTRY_DISCORD_WEBHOOK, "feedback", embed, fetcher);
}

/** POST one sentry ping to the owner's webhook. Returns false on no webhook, non-2xx or any throw. */
export function sendSentryPing(
  env: Env,
  channel: string,
  ping: SentryPing,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  const origin = env.PUBLIC_ORIGIN || DEFAULT_ORIGIN;
  return sendSentryNotice(env, sentryPingEmbed(origin, channel, ping), fetcher);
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
    /** Puts back n held-back pings whose send failed, so the next ping that goes out counts them. */
    giveBack(n: number): void {
      heldBack += n;
    },
    drain(): number {
      const n = heldBack;
      heldBack = 0;
      return n;
    },
  };
}
