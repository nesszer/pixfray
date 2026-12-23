// @ts-check
// One place to run your own copy of PixFray: who owns the site, which channels are built in, and where it deploys.
// cloudflare.config.ts, the Worker (server/) and the pages (src/) all read it. docs/SELF_HOSTING.md walks through it.
/** @type {import("./types/site.ts").SiteConfig} */
export default {
  owner: { login: "nesszerra", twitchId: "445610108" }, // the only account that opens /admin/dev
  builtinChannels: ["nesszerra", "miolafff"], // always on; others sign up on /start
  builtinChannelIds: { nesszerra: "445610108", miolafff: "951906189" }, // each built-in channel's Twitch id: only that account is its broadcaster
  defaultChannel: "nesszerra", // used when a URL names no channel; the only channel that may use the broadcaster EventSub connect=1 flow
  workers: { production: "nesszerra-mini-chat", test: "nesszerra-mini-chat-test" }, // Durable Object data is tied to these names
  origins: { production: "https://pixfray.xyz", test: "https://staging.pixfray.xyz" },
  channelDomains: { production: {}, test: {} }, // miolafff moved to pixfray.xyz; the old chat.miolaf.xyz Workers were deleted on 2026-10-08
  sentry: { production: ["nesszerra", "miolafff"], test: ["nesszerra"] }, // sentry mode: channels whose chat is recorded per chatter (server/sentry.ts); omit an env to record nothing
  loot: { production: ["nesszerra", "miolafff", "itskrillzz"], test: ["nesszerra"] }, // loot drops: channels that run them (server/loot.ts); omit an env to run none
  bot: { production: "pixfray", test: "pixfray" }, // PixFray chat bot account per environment (CHAT_BOT); omit an env to keep the bot off there
  // server errors go to this Sentry project (server/error-report.ts); your own copy: use your DSN, or delete this
  errors: {
    production: "https://8ff378ec59d7723fa6c9899977861eb8@o4512635460517888.ingest.us.sentry.io/4512650003546112",
    test: "https://8ff378ec59d7723fa6c9899977861eb8@o4512635460517888.ingest.us.sentry.io/4512650003546112",
  },
  // turnstile: { production: "<site key>", test: "<site key>" }, // optional Turnstile check before sign-up; needs the TURNSTILE_SECRET secret (docs/SELF_HOSTING.md)
};
