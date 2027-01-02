// The shape of site.config.js (docs/SELF_HOSTING.md).
export type Environment = "production" | "test";

export type SiteConfig = {
  owner: { login: string; twitchId: string; email: string };
  builtinChannels: string[];
  builtinChannelIds: Record<string, string>;
  defaultChannel: string;
  workers: Record<Environment, string>;
  origins: Record<Environment, string>;
  // Origin of the bucket that holds the home page video; public/_headers repeats it.
  media: string;
  // Where this copy's source code is public. Every footer links it (AGPL section 13).
  source: string;
  channelDomains: Record<Environment, Record<string, string>>;
  // The one channel the test site's dev token may restore to an earlier time (tests/staging-check.ts); omit to allow none.
  restoreTestChannel?: string;
  loot?: Partial<Record<Environment, string[]>>;
  boss?: Partial<Record<Environment, string[]>>;
  bot: Partial<Record<Environment, string>>;
  // Cloudflare Turnstile site key (public) per environment: the bot check before sign-up on /start. Needs the
  // TURNSTILE_SECRET Worker secret too; omit an env to keep the check off there.
  turnstile?: Partial<Record<Environment, string>>;
};
