// @ts-check
// One place to run your own copy of PixFray: who owns the site, which channels are built in, and where it deploys.
// cloudflare.config.ts, the Worker (server/) and the pages (src/) all read it. docs/SELF_HOSTING.md walks through it.
/** @type {import("./types/site.ts").SiteConfig} */
export default {
  owner: { login: "nesszerra", twitchId: "445610108", email: "ness@pixfray.xyz" }, // the only account that opens /admin/dev; the terms page shows the email
  builtinChannels: ["nesszerra", "miolafff"], // always on; others sign up on /start
  builtinChannelIds: { nesszerra: "445610108", miolafff: "951906189" }, // each built-in channel's Twitch id: only that account is its broadcaster
  defaultChannel: "nesszerra", // used when a URL names no channel; the only channel that may use the broadcaster EventSub connect=1 flow
  workers: { production: "nesszerra-mini-chat", test: "nesszerra-mini-chat-test" }, // Durable Object data is tied to these names
  origins: { production: "https://pixfray.xyz", test: "https://staging.pixfray.xyz" },
  media: "https://media.pixfray.xyz", // public file storage (R2) for videos too big for the site's own files; the home page plays its video from here
  source: "https://github.com/nesszer/pixfray", // where this copy's source code is; every footer links it, as the AGPL asks of a changed copy
  channelDomains: { production: {}, test: {} }, // miolafff moved to pixfray.xyz; the old chat.miolaf.xyz Workers were deleted on 2026-10-08
  restoreTestChannel: "nesszers", // the only channel the test site's dev token may restore (bun run test:staging); omit it to allow none
  loot: { production: ["*"], test: ["*"] }, // loot drops: "*" runs them on every channel, or list logins to run them on those only (server/loot.ts); omit an env to run none
  boss: { production: ["nesszerra", "miolafff"], test: ["*"] }, // chat boss: same shape as loot (server/boss.ts); omit an env to run none
  bot: { production: "pixfray", test: "pixfray" }, // PixFray chat bot account per environment (CHAT_BOT); omit an env to keep the bot off there
  // turnstile: { production: "<site key>", test: "<site key>" }, // optional Turnstile check before sign-up; needs the TURNSTILE_SECRET secret (docs/SELF_HOSTING.md)
};
