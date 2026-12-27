/** The bot account's Twitch line allowance is 20 lines per 30 s across every channel. The gate keeps 18 of them. */
export const BOT_WINDOW_MS = 30000;
export const BOT_ACCOUNT_LINES = 18;
export const BOT_OTHER_LINES = 14;
export const BOT_SHARED_LINES = 17;
export const BOT_CHANNEL_LINES = 3;
/** A moderated channel gets 100 lines per 30 s from Twitch, so its lines fit up to 75 and stop at 95 on the account total. */
export const BOT_MODERATED_LINES = 75;
export const BOT_MODERATED_STOP_LINES = 95;
/** How long a moderated answer counts as known, and how long one stays unchanged before it is re-reported. */
export const MODERATED_KNOWN_MS = 2 * 60 * 60 * 1000;
export const MODERATED_SAME_MS = 30 * 60 * 1000;
/** The bot's line budget and moderator answers, as the Worker calls them through the AuthStore stub (auth.ts). */
export type BotLineIn = { channel: string; system: boolean };
export interface BotGate {
  /** One line for the bot account's Twitch budget; {ok:false} when the window has no room for it. */
  botLine(line: BotLineIn): Promise<{ ok: boolean }>;
  /** The bot's moderator or VIP answer for one channel, from a chat event. */
  botModerated(report: ModeratedReport): Promise<void>;
}
export type BotLine = { time: number; channel: string };
export type ModeratedReport = { channel: string; moderated: boolean };
export type ModeratedMemo = Map<string, { moderated: boolean; at: number }>;
export const pruneBotLines = (lines: BotLine[], now: number): BotLine[] =>
  lines.filter((line) => line.time > now - BOT_WINDOW_MS);
/**
 * Whether one more line fits. A moderated channel fits to 75 lines, then only with under 3 of its own lines, and stops at 95.
 * Other channels: system lines may use the whole budget; other lines stop at 14, or at 17 while their channel has fewer than 3 lines in the window.
 */
export const botLineFits = (lines: BotLine[], channel: string, system: boolean, moderated = false): boolean => {
  const total = lines.length;
  const own = () => lines.filter((line) => line.channel === channel).length;
  if (moderated) {
    if (total >= BOT_MODERATED_STOP_LINES) return false;
    if (total < BOT_MODERATED_LINES) return true;
    return own() < BOT_CHANNEL_LINES;
  }
  if (total >= BOT_ACCOUNT_LINES) return false;
  if (system || total < BOT_OTHER_LINES) return true;
  if (total >= BOT_SHARED_LINES) return false;
  return own() < BOT_CHANNEL_LINES;
};
const BOT_WINDOW_KEY = "bot-lines:window";
const BOT_MODERATED_KEY = "bot-moderated";
const windows = new WeakMap<SqlStorage, BotLine[]>();
const SAVE_AT_LINES = 6;
/** Stands for a line that may have gone out just before a restart, unsaved. No real channel id is empty. */
const UNSAVED_CHANNEL = "";
type ModeratedMap = Record<string, { moderated: boolean; at: number }>;
const readWindow = (sql: SqlStorage, now: number): BotLine[] => {
  const [row] = [
    ...sql.exec<{ value: string }>("SELECT value FROM entries WHERE key=? AND expires>?", BOT_WINDOW_KEY, now),
  ];
  // as: only takeBotLine writes this row, always as a JSON array of { time, channel }
  return row ? pruneBotLines(JSON.parse(row.value) as BotLine[], now) : [];
};
const readModerated = (sql: SqlStorage, now: number): ModeratedMap => {
  const [row] = [
    ...sql.exec<{ value: string }>("SELECT value FROM entries WHERE key=? AND expires>?", BOT_MODERATED_KEY, now),
  ];
  // as: only recordBotModerated writes this row, always as a JSON map of channel -> { moderated, at }
  return row ? (JSON.parse(row.value) as ModeratedMap) : {};
};
/**
 * The window after a restart. Fewer than SAVE_AT_LINES lines may have been sent and never saved, so the saved window is
 * filled up to that many, dated now: the true total stays within the budget, and a quiet bot still writes nothing.
 */
const restartWindow = (sql: SqlStorage, now: number): BotLine[] => {
  const lines = readWindow(sql, now);
  while (lines.length < SAVE_AT_LINES - 1) lines.push({ time: now, channel: UNSAVED_CHANNEL });
  return lines;
};
/** The stored answer for a channel, or undefined when none is known (never reported, or older than 2 h). */
const moderatedAnswer = (sql: SqlStorage, channel: string, now: number): boolean | undefined => {
  const seen = readModerated(sql, now)[channel];
  return seen && now - seen.at < MODERATED_KNOWN_MS ? seen.moderated : undefined;
};
export function takeBotLine(sql: SqlStorage, line: BotLineIn, now = Date.now()): { ok: boolean } {
  const lines = pruneBotLines(windows.get(sql) ?? restartWindow(sql, now), now);
  const moderated = moderatedAnswer(sql, line.channel, now) === true;
  const seen = lines.filter((sent) => sent.channel !== UNSAVED_CHANNEL);
  // A moderated channel stops at 95 seen lines, so 5 unseen ones still keep the account within Twitch's 100.
  const ok = botLineFits(moderated ? seen : lines, line.channel, line.system, moderated);
  if (ok) lines.push({ time: now, channel: line.channel });
  windows.set(sql, lines);
  if (ok && seen.length + 1 >= SAVE_AT_LINES) {
    sql.exec(
      "INSERT INTO entries(key,value,expires) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,expires=excluded.expires",
      BOT_WINDOW_KEY,
      JSON.stringify(lines),
      now + BOT_WINDOW_MS,
    );
  }
  return { ok };
}
/** Stores whether the bot is a moderator or VIP in a channel. Unchanged answers under 30 min old are not written again; entries older than 2 h are dropped. */
export function recordBotModerated(sql: SqlStorage, report: ModeratedReport, now = Date.now()): void {
  const map = readModerated(sql, now);
  const seen = map[report.channel];
  if (seen && seen.moderated === report.moderated && now - seen.at < MODERATED_SAME_MS) return;
  for (const [channel, entry] of Object.entries(map)) {
    if (now - entry.at >= MODERATED_KNOWN_MS) delete map[channel];
  }
  map[report.channel] = { moderated: report.moderated, at: now };
  sql.exec(
    "INSERT INTO entries(key,value,expires) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,expires=excluded.expires",
    BOT_MODERATED_KEY,
    JSON.stringify(map),
    now + MODERATED_KNOWN_MS,
  );
}
/**
 * Wraps the gate call for chat reports. A repeat of the same answer within 30 min is skipped, a changed answer goes at once,
 * and a failed send is not remembered, so the next event tries again.
 */
export const moderatedReports =
  (send: (report: ModeratedReport) => Promise<void>, now: () => number = Date.now, memo: ModeratedMemo = new Map()) =>
  async (report: ModeratedReport): Promise<void> => {
    const at = now();
    const seen = memo.get(report.channel);
    if (seen && seen.moderated === report.moderated && at - seen.at < MODERATED_SAME_MS) return;
    await send(report);
    memo.set(report.channel, { moderated: report.moderated, at });
  };
// A gate that has not answered in 2 s counts as unreachable, so a line never waits on it forever.
const BOT_GATE_MS = 2000;
// Every call that waits on the bot gate or reports to it shares this limit: no answer in 2 s is a failed call.
export async function withinGateLimit<T>(call: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const unanswered = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("bot gate: no answer in 2 s")), BOT_GATE_MS);
    });
    return await Promise.race([call, unanswered]);
  } finally {
    clearTimeout(timer);
  }
}
