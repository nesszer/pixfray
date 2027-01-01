// The Worker's bindings, as cloudflare.config.ts declares them (types only). Bindings that config adds only for some
// modes (production, test, local dev) are optional, and so are the live-fix secrets set by hand (docs/LIVE_FIX.md).
export type Env = {
  ASSETS: Fetcher;
  ROOMS: DurableObjectNamespace;
  AUTH: DurableObjectNamespace;
  BACKUPS?: D1Database; // not on a local server
  AI?: Ai; // not on a local server
  REGISTRY?: KVNamespace; // copy of the channel registry for the /play/ picker (server/channels.ts); not on a local server
  ANALYTICS?: AnalyticsEngineDataset; // room traces (server/tracker.ts); not on a local server
  BACKUP_FLOW?: Workflow<{ at: number }>; // the daily backup as a Workflow (server/backup-workflow.ts); not on a local server
  WRITE_LIMIT?: RateLimit; // Workers rate limiter for writes (server/ratelimit.ts writeLimit); not on a local server
  TURNSTILE_SITE_KEY?: string; // public Turnstile key from site.config.js turnstile (server/turnstile.ts)
  TURNSTILE_SECRET?: string; // optional Worker secret: the Turnstile secret key; sign-up checks only with both
  ERROR_REPORT_DSN?: string; // Worker secret: the Sentry DSN server errors go to (server/error-report.ts); unset sends none
  AUTH_SECRET: string;
  INTERNAL_SECRET: string;
  TWITCH_CLIENT_ID: string;
  TWITCH_CLIENT_SECRET: string;
  KICK_CLIENT_ID?: string; // optional Worker secret: Kick app client id; Kick stays off without it and KICK_CLIENT_SECRET
  KICK_CLIENT_SECRET?: string; // optional Worker secret: Kick app client secret (server/kick.ts)
  CF_VERSION_METADATA: WorkerVersionMetadata;
  PUBLIC_ORIGIN: string;
  BUILD_VERSION?: string; // package.json version at build time (server/build.ts); public
  BUILD_COMMIT?: string; // git commit at build time, `<sha>-dirty` or `unknown` (server/build.ts); public
  CHANNEL_ORIGINS?: string; // JSON: channel -> https origin
  OWNER_TWITCH_ID?: string;
  DEV_TOOLS_TOKEN?: string; // test site only
  CHAT_BOT?: string; // "1" when the PixFray bot is configured
  ENABLED_PLATFORMS?: string; // comma list or JSON array of non-Twitch platforms to switch on (server/platforms.ts); Twitch is always on
  BOT_LOGIN?: string;
  BOT_DEBUG?: string; // test site only
  SENTRY_DISCORD_WEBHOOK?: string; // Worker secret: the owner's Discord webhook for sentry pings (server/discord.ts)
  FEEDBACK_DISCORD_WEBHOOK?: string; // Worker secret: the owner's Discord webhook for !feedback; unset, the sentry one gets it
  SENTRY_CONFIG?: string; // Worker secret, JSON: sentry mode's channels and rule limits (server/sentry.ts)
  LOOT_CHANNELS?: string; // JSON: the channels that run loot drops (server/loot.ts)
  MINI_LOCAL_TEST?: string; // cf dev under scripts/test-all.ts only
  CHANNEL_NAME?: string;
  GITHUB_TOKEN?: string;
  GITHUB_REPO?: string;
  GITHUB_BASE_BRANCH?: string;
  GITHUB_WORKFLOW?: string;
  CF_API_TOKEN?: string;
  CF_ACCOUNT_ID?: string;
};
