// Debug traces and per-room daily counters (docs/CONTRACTS.md §2, owner logs and stats).
// Every trace prints one JSON line to Workers Logs (free, 3 days). SQLite rows are the scarce budget (100k writes a
// day for the whole account), so the room keeps only a capped tail of the busy sources and one counter row per day.
// With the ANALYTICS binding (Workers Analytics Engine, its own 100k points a day, kept 3 months with no way to delete a
// row) each stored trace of a busy source is also one data point there, and those sources keep a shorter SQLite tail
// (ANALYTICS_STORE_CAP). A data point holds only the source, the message, the channel and four numbers: busy messages
// are fixed texts (an event type, alarm reasons), never a viewer's login or id. The other sources name viewers
// ("<login> loot -> <outcome>") and stay in SQLite and Workers Logs.
import type { JsonObject } from "./parse.ts";
import { besideKept } from "./room-kept.ts";

type Room = { ctx: DurableObjectState; env?: { ANALYTICS?: AnalyticsEngineDataset | undefined } };

/** Every source the room log stores; the owner page filters by these. */
export const LOG_SOURCES = ["room", "worker", "command", "warn", "alarm", "duel", "chat", "points"];
/** Rows kept per source in error_log. Busy trace sources keep a shorter tail. */
export const KEEP_ROWS: { [source: string]: number } = { alarm: 200, duel: 200, chat: 200 };
const KEEP_DEFAULT = 500;
/** Busy sources store at most this many rows a day; the rest go to Workers Logs only. */
export const DAILY_STORE_CAP = 300;
/** With ANALYTICS bound, busy sources store this many rows a day in SQLite; Analytics Engine has the rest. */
export const ANALYTICS_STORE_CAP = 50;
/** Data points a busy source sends a day per room, so one runaway room can't spend the account's 100k points. Only busy
 * sources send any, so this caps every point a room sends: 1,000 a day at most. */
export const ANALYTICS_DAILY_CAP = 1000;
/** Context numbers sent as the data point's doubles, in this order (0 when missing). */
export const ANALYTICS_DOUBLES = ["lateMs", "inMs", "ms", "run"];
const TRIM_EVERY = 25;
/** A request, or an alarm in a burst, flushes dirty counters once this long has passed since the last write. */
export const SETTLE_MS = 300_000;
const KEEP_DAYS = 14;
/** A run of this many alarms each under BURST_GAP_MS apart logs a warning (at most every BURST_ALERT_MS). */
export const BURST_RUN = 20;
const BURST_GAP_MS = 1000;
const BURST_ALERT_MS = 10 * 60_000;
/** Requests plus alarms in one room and day that log a warning, once each (the Free plan allows 100k a day). */
const DAILY_ALERTS = [25_000, 50_000];

type Counts = { [name: string]: number };
type Tracker = {
  day: string;
  counts: Counts;
  dirty: boolean;
  flushedAt: number;
  sinceTrim: Counts;
  lastAlarmAt: number;
  alarmRun: number;
  burstAlertAt: number;
};

const trackers = new WeakMap<DurableObjectState, Tracker>();

export function ensureTrackerSchema(sql: SqlStorage): void {
  sql.exec("CREATE TABLE IF NOT EXISTS daily_stats (day TEXT PRIMARY KEY, data TEXT NOT NULL)");
}

const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);

// A daily_stats data column, or {} when it is missing or unreadable.
function parseCounts(data: string | undefined): Counts {
  try {
    // JSON.parse is typed any; flush writes this column from a Counts object
    return data ? JSON.parse(data) : {};
  } catch {
    return {};
  }
}

function tracker(room: Room, now: number): Tracker {
  let t = trackers.get(room.ctx);
  const day = utcDay(now);
  if (t && t.day === day) return t;
  if (t) flush(room, t);
  const sql = room.ctx.storage.sql;
  // a restarted room keeps counting where the last flush left today
  const row = sql.exec<{ data: string }>("SELECT data FROM daily_stats WHERE day = ?", day).toArray()[0];
  const counts = parseCounts(row?.data);
  if (!t) sql.exec("DELETE FROM daily_stats WHERE day < ?", utcDay(now - KEEP_DAYS * 86_400_000));
  t = {
    day,
    counts,
    dirty: false,
    // 0, so the first request or alarm after a wake writes what it counted before the room can sleep again
    flushedAt: 0,
    sinceTrim: t?.sinceTrim || {},
    lastAlarmAt: t?.lastAlarmAt || 0,
    alarmRun: t?.alarmRun || 0,
    burstAlertAt: t?.burstAlertAt || 0,
  };
  trackers.set(room.ctx, t);
  return t;
}

function flush(room: Room, t: Tracker): void {
  if (!t.dirty) return;
  t.dirty = false;
  t.flushedAt = Date.now();
  t.counts.rows_written = (t.counts.rows_written || 0) + 1;
  const save = "INSERT INTO daily_stats (day, data) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET data = excluded.data";
  // the counters are saved every 5 min of traffic, which must not throw away the kept leaderboard and character list
  besideKept(room.ctx, () => room.ctx.storage.sql.exec(save, t.day, JSON.stringify(t.counts)));
}

/** Adds to today's counter. Counts reach SQLite at the end of each request and alarm (settleCounts). Never throws. */
export function count(room: Room, name: string, n = 1): void {
  try {
    const now = Date.now(),
      t = tracker(room, now);
    t.counts[name] = (t.counts[name] || 0) + n;
    t.dirty = true;
    if (name === "requests" || name === "alarms") {
      const { requests = 0, alarms = 0 } = t.counts;
      for (const at of DAILY_ALERTS)
        if (requests + alarms >= at && !t.counts["alert_" + at]) {
          t.counts["alert_" + at] = 1;
          trace(room, "warn", `room load passed ${at} requests and alarms today`, { requests, alarms });
        }
    }
  } catch {}
}

/**
 * Called at the end of every request (`always` false) and alarm (`always` true): a room idle for seconds hibernates and
 * drops what is only in memory. An alarm already writes state, so its counters go with it; a request (or an alarm in a
 * burst) writes them once SETTLE_MS has passed, which bounds the rows a chatty channel or a runaway alarm adds. Never throws.
 */
export function settleCounts(room: Room, always = false): void {
  try {
    const now = Date.now(),
      t = tracker(room, now);
    // during an alarm burst (the runaway loop) an alarm saves like a request, so the counters never double its writes
    if ((always && t.alarmRun < BURST_RUN) || now - t.flushedAt >= SETTLE_MS) flush(room, t);
  } catch {}
}

/** Writes today's counters now (the stats route and tests read them straight after). Never throws. */
function flushCounts(room: Room): void {
  try {
    flush(room, tracker(room, Date.now()));
  } catch {}
}

/** The last `days` days of counters, newest first. */
export function readCounts(room: Room, days = 7): { day: string; counts: Counts }[] {
  flushCounts(room);
  return room.ctx.storage.sql
    .exec<{ day: string; data: string }>("SELECT day, data FROM daily_stats ORDER BY day DESC LIMIT ?", days)
    .toArray()
    .map((r) => ({ day: r.day, counts: parseCounts(r.data) }));
}

/** Traces an alarm target being set; a parked room's chat_check next set stays in Workers Logs only. */
export function traceAlarmSet(
  room: Room,
  why: string,
  channel: string,
  inMs: number,
  due: number,
  parked: boolean,
): void {
  trace(room, "alarm", "set " + why, { channel, inMs, due }, !(parked && why === "chat_check"));
}

/**
 * One debug line. Always printed to Workers Logs as JSON ({log, message, ...context}). Stored in the room's log
 * unless `store` is false; the busy sources (KEEP_ROWS) store at most DAILY_STORE_CAP rows a day. With ANALYTICS bound
 * the first ANALYTICS_DAILY_CAP stored traces a day of each busy source are also Analytics Engine data points (no context
 * JSON), and busy sources store at most ANALYTICS_STORE_CAP rows. Never throws.
 */
export function trace(room: Room, source: string, message: string, context: JsonObject = {}, store = true): void {
  try {
    const line = JSON.stringify({ log: source, message, ...context });
    if (source === "room" || source === "worker") console.error(line);
    else if (source === "warn") console.warn(line);
    else console.log(line);
  } catch {}
  try {
    count(room, "log_" + source);
    const t = tracker(room, Date.now()),
      n = t.counts["log_" + source] || 0,
      busy = source in KEEP_ROWS,
      analytics = room.env?.ANALYTICS;
    if (!store) return;
    if (analytics && busy && n <= ANALYTICS_DAILY_CAP && writePoint(analytics, source, message, context))
      count(room, "analytics_points");
    if (busy && n > (analytics ? ANALYTICS_STORE_CAP : DAILY_STORE_CAP)) return;
    storeLog(room, t, source, message, context);
  } catch {}
}

// One Analytics Engine data point: index the channel; blobs source, message, channel; doubles ANALYTICS_DOUBLES. The
// context JSON stays out (a duel event carries the fighters' logins and ids). writeDataPoint queues the write and
// returns at once. False when it threw.
function writePoint(analytics: AnalyticsEngineDataset, source: string, message: string, context: JsonObject): boolean {
  try {
    const channel = typeof context?.channel === "string" ? context.channel : "";
    analytics.writeDataPoint({
      indexes: [channel.slice(0, 96)],
      blobs: [source, String(message || "unknown").slice(0, 500), channel],
      doubles: ANALYTICS_DOUBLES.map((k) => {
        const v = context?.[k];
        return typeof v === "number" && Number.isFinite(v) ? v : 0;
      }),
    });
    return true;
  } catch {
    return false;
  }
}

function storeLog(room: Room, t: Tracker, source: string, message: string, context: JsonObject): void {
  const sql = room.ctx.storage.sql;
  let ctx = JSON.stringify(context ?? {}) || "{}";
  if (ctx.length > 2000) ctx = JSON.stringify({ truncated: ctx.slice(0, 1900) });
  const insert = "INSERT INTO error_log (at, source, message, context) VALUES (?, ?, ?, ?)";
  sql.exec(insert, Date.now(), source, String(message || "unknown").slice(0, 500), ctx);
  t.counts.rows_written = (t.counts.rows_written || 0) + 1;
  // Trimming scans the table, so it runs every TRIM_EVERY rows per source: each source keeps its own tail, and a burst
  // of traces never pushes the errors out.
  t.sinceTrim[source] = (t.sinceTrim[source] || 0) + 1;
  if (t.sinceTrim[source] < TRIM_EVERY) return;
  t.sinceTrim[source] = 0;
  const trim =
    "DELETE FROM error_log WHERE source = ? AND id <= (SELECT id FROM error_log WHERE source = ? ORDER BY id DESC LIMIT 1 OFFSET ?)";
  const cut = sql.exec(trim, source, source, KEEP_ROWS[source] ?? KEEP_DEFAULT);
  t.counts.rows_written += cut.rowsWritten ?? 0;
}

/**
 * Counts one alarm run, traces why it ran and how late, and warns on a burst: BURST_RUN alarms in a row, each under a
 * second after the last, is the loop that once spent the request budget. quiet skips the trace (still counted). Never
 * throws.
 */
export function noteAlarm(
  room: Room,
  reasons: string[],
  lateMs: number | null,
  channel: string,
  quiet = false,
  store = true,
): void {
  try {
    const now = Date.now(),
      t = tracker(room, now);
    t.alarmRun = now - t.lastAlarmAt < BURST_GAP_MS ? t.alarmRun + 1 : 1;
    t.lastAlarmAt = now;
    count(room, "alarms");
    if (!reasons.length) count(room, "alarms_idle");
    if (!quiet)
      trace(
        room,
        "alarm",
        "ran " + (reasons.join(",") || "nothing due"),
        {
          channel,
          reasons,
          lateMs,
          run: t.alarmRun,
        },
        store,
      );
    if (t.alarmRun >= BURST_RUN && now - t.burstAlertAt >= BURST_ALERT_MS) {
      t.burstAlertAt = now;
      trace(room, "warn", `alarm burst: ${t.alarmRun} alarms under a second apart`, { channel, reasons });
    }
  } catch {}
}
