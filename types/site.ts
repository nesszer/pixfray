// The shape of site.config.js (docs/SELF_HOSTING.md).
export type Environment = "production" | "test";

export type SiteConfig = {
  owner: { login: string; twitchId: string };
  builtinChannels: string[];
  builtinChannelIds: Record<string, string>;
  defaultChannel: string;
  workers: Record<Environment, string>;
  origins: Record<Environment, string>;
  channelDomains: Record<Environment, Record<string, string>>;
  sentry?: Partial<Record<Environment, string[]>>;
  loot?: Partial<Record<Environment, string[]>>;
  bot: Partial<Record<Environment, string>>;
  // Cloudflare Turnstile site key (public) per environment: the bot check before sign-up on /start. Needs the
  // TURNSTILE_SECRET Worker secret too; omit an env to keep the check off there.
  turnstile?: Partial<Record<Environment, string>>;
};
