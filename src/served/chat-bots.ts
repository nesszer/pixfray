// Chat bots never walk into the arena. The overlay's copy of server/chat-bots.ts: a served module can't import from
// server/ (the browser loads it as /chat-bots.js), so tests/served.test.ts checks the two lists match.
export const CHAT_BOTS: ReadonlySet<string> = new Set([
  "streamelements",
  "nightbot",
  "moobot",
  "fossabot",
  "streamlabs",
  "wizebot",
  "sery_bot",
  "soundalerts",
  "kofistreambot",
  "botrixoficial",
  "pixfray",
]);
