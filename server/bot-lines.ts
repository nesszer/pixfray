/** The bot account's Twitch line allowance is 20 lines per 30 s across every channel. The gate keeps 18 of them. */
export const BOT_WINDOW_MS = 30000;
export const BOT_ACCOUNT_LINES = 18;
export const BOT_OTHER_LINES = 14;
export const BOT_SHARED_LINES = 17;
export const BOT_CHANNEL_LINES = 3;

export type BotLine = { time: number; channel: string };

/** The lines still inside the window at `now`. */
export const pruneBotLines = (lines: BotLine[], now: number): BotLine[] =>
  lines.filter((line) => line.time > now - BOT_WINDOW_MS);

/**
 * Whether one more line fits. System lines (duel results, expired challenges, reminders, loot) may use the
 * whole budget. Other lines stop at 14, or at 17 while their channel has fewer than 3 lines in the window.
 */
export const botLineFits = (lines: BotLine[], channel: string, system: boolean): boolean => {
  const total = lines.length;
  if (total >= BOT_ACCOUNT_LINES) return false;
  if (system || total < BOT_OTHER_LINES) return true;
  if (total >= BOT_SHARED_LINES) return false;
  return lines.filter((line) => line.channel === channel).length < BOT_CHANNEL_LINES;
};

const BOT_WINDOW_KEY = "bot-lines:window";
// The window per SQL handle (one per AuthStore object): kept in memory, and read back from its entries row after a restart.
const windows = new WeakMap<SqlStorage, BotLine[]>();
// The window is saved once it holds this many lines, so quiet use writes nothing.
const SAVE_AT_LINES = 6;

const readWindow = (sql: SqlStorage, now: number): BotLine[] => {
  const [row] = [
    ...sql.exec<{ value: string }>("SELECT value FROM entries WHERE key=? AND expires>?", BOT_WINDOW_KEY, now),
  ];
  // as: only takeBotLine writes this row, always as a JSON array of { time, channel }
  return row ? pruneBotLines(JSON.parse(row.value) as BotLine[], now) : [];
};

/** Takes one line from the bot's budget if it fits at `now`; a refused line is not counted. */
export function takeBotLine(sql: SqlStorage, line: { channel: string; system: boolean }, now: number): { ok: boolean } {
  const lines = pruneBotLines(windows.get(sql) ?? readWindow(sql, now), now);
  const ok = botLineFits(lines, line.channel, line.system);
  if (ok) lines.push({ time: now, channel: line.channel });
  windows.set(sql, lines);
  if (ok && lines.length >= SAVE_AT_LINES) {
    sql.exec(
      "INSERT INTO entries(key,value,expires) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,expires=excluded.expires",
      BOT_WINDOW_KEY,
      JSON.stringify(lines),
      now + BOT_WINDOW_MS,
    );
  }
  return { ok };
}
