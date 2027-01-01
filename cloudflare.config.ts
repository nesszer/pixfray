import { defineConfig, defineWorker, bindings, exports, triggers } from "cf/config";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
// site.config.js is read as text, not imported: under cf dev the Worker can't load a file this config process has loaded.
const site = (await import("data:text/javascript," + encodeURIComponent(readFileSync("site.config.js", "utf8"))))
  .default;
// The app version and git commit this build comes from, for /api/health (server/build.ts) and scripts/deploy.ts. Public
// text bindings, not secrets: they also show in the Cloudflare version detail, so tools can read a version's commit
// without a request. Changed tracked files mark the commit `-dirty`; no git (a tarball) gives `unknown`.
const buildVersion: string = JSON.parse(readFileSync("package.json", "utf8")).version;
function buildCommit(): string {
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); // cwd, as site.config.js
  try {
    const sha = git("rev-parse", "HEAD");
    return git("status", "--porcelain", "--untracked-files=no") ? sha + "-dirty" : sha;
  } catch {
    return "unknown";
  }
}
const buildCommitId = buildCommit();
export default defineConfig(({ mode }) => {
  const testing = mode === "test";
  const environment = testing ? "test" : "production";
  const name = site.workers[environment];
  // MINI_LOCAL_TEST=1 is only for `cf dev` in scripts/test-all.ts: chat can then be marked connected without Twitch,
  // and PUBLIC_ORIGIN is the loopback dev server. It can never reach a build or a deploy.
  const localTest = process.env.MINI_LOCAL_TEST === "1";
  if (localTest && (testing || process.argv.some((a) => /^(build|deploy|publish|versions)$/.test(a))))
    throw new Error("MINI_LOCAL_TEST is only allowed with cf dev");
  const origin = localTest ? "http://127.0.0.1:" + (Number(process.env.MINI_PORT) || 5173) : site.origins[environment];
  // Channel domains open their configured channel, and pages for other channels move to the main site.
  // The API and the overlay still answer there, so older OBS and StreamElements links keep working (server/hosts.ts).
  const channelDomains: Record<string, string> = site.channelDomains[environment] || {};
  const channelOrigins = Object.fromEntries(
    Object.entries(channelDomains).map(([channel, domain]) => [channel, "https://" + domain]),
  );
  // A local server: the local test server, or `cf dev`. cf dev runs this file in a vite process without "dev" in its
  // arguments, so the mode tells (development there, production or test in a build or a deploy).
  const local = localTest || mode === "development";
  if (local && process.argv.some((a) => /^(build|deploy|publish|versions)$/.test(a)))
    throw new Error("--mode development is only for cf dev: a build would lose the bot and the cloud bindings");
  const bot = local ? "" : site.bot[environment]; // no chat bot on a local server
  // Loot drops (server/loot.ts): the channels that run them; none on a local server.
  const loot: string[] = local ? [] : site.loot?.[environment] || [];
  // Turnstile on sign-up (server/turnstile.ts): the public site key; off for the local test server.
  const turnstile: string = localTest ? "" : site.turnstile?.[environment] || "";
  // Cloud-only bindings: a local server (cf dev or the local test server) goes without them.
  const cloud = !local;
  return {
    worker: defineWorker({
      name,
      compatibilityDate: "2026-09-25",
      entrypoint: "./server/worker.ts",
      domains: [new URL(origin).hostname, ...Object.values(channelDomains)],
      // Daily backup of every channel into the BACKUPS D1 database at 09:00 UTC (server/backups.ts).
      ...(localTest ? {} : { triggers: [triggers.scheduled({ schedule: "0 9 * * *" })] }),
      // The pages go through the Worker too, so a channel domain can send other channels' pages to the main site.
      assets: {
        runWorkerFirst: [
          "/api/*",
          "/auth/*",
          "/",
          "/index.html",
          "/admin",
          "/admin/*",
          "/start",
          "/start/*",
          "/play",
          "/play/*",
          "/changelog",
          "/changelog/*",
          "/privacy",
          "/privacy/*",
          "/terms",
          "/terms/*",
          "/stream-avatars-alternative",
          "/stream-avatars-alternative/*",
          "/assets/clips/*", // byte ranges for video (server/clips.ts)
          "/intro",
          "/intro/*",
          "/robots.txt",
          "/sitemap.xml",
        ],
        notFoundHandling: "404-page",
      },
      // Workers Logs: console output and requests, kept by Cloudflare (dashboard: Workers > this worker > Logs).
      // redactQueryString keeps StreamElements keys (?k=...) out of the stored request URLs.
      observability: { enabled: true, redactQueryString: true, logs: { enabled: true, invocationLogs: true } },
      exports: {
        ChannelRoom: exports.durableObject({ storage: "sqlite" }),
        AuthStore: exports.durableObject({ storage: "sqlite" }),
        // The daily backup as a Workflow (server/backup-workflow.ts): one retried step per channel. Steps stay under
        // the Free plan's 1,024 a Workflow: MAX_CHANNELS (200, server/channels.ts) plus the built-in ones and 3 more.
        ...(cloud ? { BackupWorkflow: exports.workflow({ name: name + "-backups" }) } : {}),
      },
      env: {
        ASSETS: bindings.assets(),
        ROOMS: bindings.durableObject({ worker: name, exportName: "ChannelRoom" }),
        AUTH: bindings.durableObject({ worker: name, exportName: "AuthStore" }),
        // Daily backups, kept 90 days (server/backups.ts). One D1 database per Worker, named after it. A local server goes
        // without, and the owner routes answer backups_unavailable.
        ...(cloud ? { BACKUPS: bindings.d1({ name: name + "-backups" }) } : {}),
        // The cron starts one BackupWorkflow instance a day; without it (local) the cron backs up channel by channel.
        ...(cloud
          ? { BACKUP_FLOW: bindings.workflow({ name: name + "-backups", worker: name, exportName: "BackupWorkflow" }) }
          : {}),
        // Workers rate limiter for profile saves, shop buys, uploads and admin changes (server/ratelimit.ts writeLimit):
        // 30 a minute, the same as WRITE_LIMIT there, counted per Cloudflare location. The namespace id is an account-
        // wide integer, one per site so test writes never use up production counts. Local servers count in AuthStore.
        ...(cloud
          ? {
              WRITE_LIMIT: bindings.rateLimit({
                namespace: testing ? "7302" : "7301",
                simple: { limit: 30, period: 60 },
              }),
            }
          : {}),
        // A Workers KV copy of the channel registry for the /play/ picker (server/channels.ts registryRows), made on the
        // first deploy. AuthStore stays the source of truth; a local server goes without and lists AuthStore.
        ...(cloud ? { REGISTRY: bindings.kv() } : {}),
        // Workers Analytics Engine (its own 100k points a day): every room trace (server/tracker.ts), so the busy trace
        // sources keep only a short tail in SQLite. The dataset name is a SQL table name, so only letters, digits and _.
        // A local server goes without and keeps the longer SQLite tail.
        ...(cloud
          ? { ANALYTICS: bindings.analyticsEngineDataset({ name: name.replace(/\W/g, "_") + "_events" }) }
          : {}),
        AUTH_SECRET: bindings.secret(),
        INTERNAL_SECRET: bindings.secret(),
        TWITCH_CLIENT_ID: bindings.secret(),
        TWITCH_CLIENT_SECRET: bindings.secret(),
        // Turnstile before sign-up: the public site key from site.config.js. The check runs only when the optional
        // TURNSTILE_SECRET secret is also in the secrets file (not declared here, for the reason below).
        ...(turnstile ? { TURNSTILE_SITE_KEY: bindings.text(turnstile) } : {}),
        // Live-fix (/admin/dev): current version id. GITHUB_TOKEN, GITHUB_REPO, CF_API_TOKEN and CF_ACCOUNT_ID are optional:
        // add them to the file `cf deploy --secrets-file` uploads (docs/SELF_HOSTING.md); declaring them here would make
        // them required (docs/LIVE_FIX.md).
        // KICK_CLIENT_ID and KICK_CLIENT_SECRET are optional secrets kept in that same secrets file and not declared
        // here (like TURNSTILE_SECRET and GITHUB_TOKEN); ENABLED_PLATFORMS switches Kick on (server/platforms.ts).
        CF_VERSION_METADATA: bindings.versionMetadata(),
        PUBLIC_ORIGIN: bindings.text(origin),
        BUILD_VERSION: bindings.text(buildVersion),
        BUILD_COMMIT: bindings.text(buildCommitId),
        ...(localTest ? {} : { CHANNEL_ORIGINS: bindings.text(JSON.stringify(channelOrigins)) }),
        // The configured owner's Twitch user id (public, not a secret): owner access no longer depends on the owner record,
        // which expires 90 days after the last sign-in. Sign-in still refreshes that record. Not declared for the local
        // test server, whose seeded sessions use their own owner id (tests/seed-local.ts).
        ...(localTest ? {} : { OWNER_TWITCH_ID: bindings.text(site.owner.twitchId) }),
        // Test site only: owner access for scripts/devtools.ts (docs/DEVTOOLS.md). Production never declares it.
        ...(testing ? { DEV_TOOLS_TOKEN: bindings.secret() } : {}),
        // When configured, the PixFray bot reads and answers chat as BOT_LOGIN (signed in once at /auth/login?bot=1).
        // BOT_DEBUG: on test, the bot also plays (sparring partner, !fray spar, !fray e2e; server/channel.ts botDebug).
        ...(bot
          ? {
              CHAT_BOT: bindings.text("1"),
              BOT_LOGIN: bindings.text(bot),
              ...(testing ? { BOT_DEBUG: bindings.text("1") } : {}),
            }
          : {}),
        // SENTRY_CONFIG (sentry mode) and ERROR_REPORT_DSN (error reports) are optional secrets, not declared here for the
        // reason above, so their values stay out of this public repo.
        ...(loot.length ? { LOOT_CHANNELS: bindings.text(JSON.stringify(loot)) } : {}),
        // Workers AI for the optional sprite redraw (server/sprites.ts); a local server goes without it.
        ...(local ? {} : { AI: bindings.ai() }),
        ...(localTest ? { MINI_LOCAL_TEST: bindings.text("1") } : {}),
      },
    }),
  };
});
