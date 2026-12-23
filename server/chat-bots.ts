import site from "../site.config.js";

// Chat bots never walk into the arena or duel, and the overlay skips their lines.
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
  // The PixFray bot account is per environment in site.config.js (bot.production, bot.test).
  ...Object.values(site.bot).filter((login): login is string => login !== undefined),
]);
