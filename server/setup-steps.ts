// How far new sign-ups get, for the owner page (docs/CONTRACTS.md §2, /api/dev/signups and /api/dev/progress). Totals only:
// the site counts sign-up page opens and new Twitch sign-ins per UTC day in the AuthStore object "steps" (apart from the
// sign-ins, so a flood of page opens can't slow those), and each room keeps when its first overlay connected and its first
// duel finished. The channels themselves come from the registry (server/channels.ts).
import { authStub } from "./auth.ts";
import type { Env } from "./env.ts";
import type { GameState } from "./model.ts";

/** The steps that happen before a channel exists, counted for the whole site. */
export const SITE_STEPS = ["start", "signin"] as const;
export type SiteStep = (typeof SITE_STEPS)[number];
/** Site totals over the last STEP_DAYS UTC days, today included. from: the first count in them (ms), 0 with none. */
export type StepTotals = { from: number } & Record<SiteStep, number>;
type StepDay = { at: number } & Partial<Record<SiteStep, number>>;

export const STEP_DAYS = 30;
/** Each step counts at most this many a day: every count is one SQLite row write, of 100k a day for the account. */
export const STEP_DAILY_CAP = 5000;
const DAY_MS = 86_400_000;
const PREFIX = "steps:";
const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);

// ---------- inside AuthStore ----------
/** One more for today. False when today is full. The read and the write run in one synchronous step. */
export function addStep(sql: SqlStorage, step: SiteStep, now: number = Date.now()): boolean {
  if (!SITE_STEPS.includes(step)) throw new Error("Invalid step");
  const key = PREFIX + utcDay(now),
    row = sql.exec<{ value: string }>("SELECT value FROM entries WHERE key=?", key).toArray()[0];
  // JSON.parse is typed any; only this function writes the row
  const day: StepDay = row ? JSON.parse(row.value) : { at: now };
  const n = day[step] || 0;
  if (n >= STEP_DAILY_CAP) return false;
  sql.exec(
    "INSERT INTO entries(key,value,expires) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    key,
    JSON.stringify({ ...day, [step]: n + 1 }),
    now + (STEP_DAYS + 1) * DAY_MS,
  );
  return true;
}
export function sumSteps(sql: SqlStorage, now: number = Date.now()): StepTotals {
  const total: StepTotals = { from: 0, start: 0, signin: 0 };
  const since = PREFIX + utcDay(now - (STEP_DAYS - 1) * DAY_MS),
    end = PREFIX + "~"; // sorts after every date
  const query = "SELECT value FROM entries WHERE key>=? AND key<? ORDER BY key";
  for (const { value } of sql.exec<{ value: string }>(query, since, end)) {
    const day: StepDay = JSON.parse(value); // as in addStep
    total.from ||= day.at;
    for (const step of SITE_STEPS) total[step] += day[step] || 0;
  }
  return total;
}

// ---------- in the Worker ----------
const stepStub = (env: Pick<Env, "AUTH">) => authStub(env, "steps");
// The day a step reached its cap, per isolate, so the rest of that day's opens don't ask the store again.
const fullOn: Partial<Record<SiteStep, string>> = {};
/** Counts one site step after the response. A failed count is logged and never reaches the visitor. */
export function countStep(env: Env, step: SiteStep, waitUntil?: (p: Promise<unknown>) => void): void {
  const today = utcDay(Date.now());
  if (fullOn[step] === today) return;
  const run = (async () => {
    if (!(await stepStub(env).addStep(step))) fullOn[step] = today;
  })().catch((e) => console.warn("sign-up step not counted", step, (e as Error | undefined)?.message)); // any thrown value
  waitUntil?.(run);
}
export const stepTotals = (env: Env): Promise<StepTotals> => stepStub(env).sumSteps();
/**
 * A person opening the sign-up page: a browser loading it as a page. Crawlers and link previews mostly send no
 * Sec-Fetch-Dest, a prefetch may never be seen, and ?error=, ?confirm= and ?switch= are someone already counted.
 */
export const opensStart = (request: Request, url: URL): boolean =>
  request.method === "GET" &&
  /^\/start\/(index\.html)?$/.test(url.pathname) &&
  !["error", "confirm", "switch"].some((k) => url.searchParams.has(k)) &&
  request.headers.get("Sec-Fetch-Dest") === "document" &&
  !/prefetch|prerender/.test(request.headers.get("Sec-Purpose") || "");

// ---------- in a channel's room ----------
type Room = { ctx: DurableObjectState };
export type RoomStep = "overlay" | "duel";
const marked = new WeakMap<DurableObjectState, Set<RoomStep>>();

export function ensureSetupSchema(sql: SqlStorage): void {
  sql.exec("CREATE TABLE IF NOT EXISTS setup_steps (step TEXT PRIMARY KEY, at INTEGER NOT NULL)");
}
/** Keeps the first time this room reached `step`; at most one write per step and wake. True only when this call kept it. Never throws. */
export function markStep(room: Room, step: RoomStep, now: number = Date.now()): boolean {
  try {
    const seen = marked.get(room.ctx) || new Set<RoomStep>();
    if (seen.has(step)) return false;
    const wrote =
      room.ctx.storage.sql.exec("INSERT OR IGNORE INTO setup_steps (step, at) VALUES (?, ?)", step, now).rowsWritten >
      0;
    marked.set(room.ctx, seen.add(step));
    return wrote;
  } catch {
    return false;
  }
}
/**
 * Counts a channel's first overlay, and when the stage is empty sends that overlay the welcome fight
 * (src/served/overlay-welcome.ts). A channel with a saved fighter was played before first overlays were counted, so its
 * streamer gets no surprise fight on air.
 */
export function welcomeFirstOverlay(room: Room, server: WebSocket, state: GameState): void {
  if (!markStep(room, "overlay")) return;
  const busy = state.players.length > 0 || state.duels.some((d) => d.status === "pending" || d.status === "active");
  if (busy) return;
  try {
    const sql = room.ctx.storage.sql;
    const replay = sql.exec("DELETE FROM setup_steps WHERE step = 'replay'").rowsWritten > 0;
    if (!replay && sql.exec("SELECT 1 FROM profiles LIMIT 1").toArray().length > 0) return;
    server.send(JSON.stringify({ type: "welcome" }));
  } catch {} // the socket closed already; the connection goes on without the welcome
}
/** Makes the next overlay the first again, with the welcome even when fighters are saved (the test site's "welcome" op). */
export function replayWelcome(room: Room): void {
  marked.get(room.ctx)?.delete("overlay");
  room.ctx.storage.sql.exec("DELETE FROM setup_steps WHERE step = 'overlay'");
  room.ctx.storage.sql.exec("INSERT OR IGNORE INTO setup_steps (step, at) VALUES ('replay', ?)", Date.now());
}
/** When this room's first overlay connected and its first duel finished (ms), 0 for not yet. */
export function readSteps(room: Room): { firstOverlayAt: number; firstDuelAt: number } {
  const at = Object.fromEntries(
    room.ctx.storage.sql
      .exec<{ step: string; at: number }>("SELECT step, at FROM setup_steps")
      .toArray()
      .map((r) => [r.step, r.at]),
  );
  return { firstOverlayAt: at.overlay || 0, firstDuelAt: at.duel || 0 };
}
/** For the setup page: overlays open now, and when the first ever connected (ms, 0 for never). */
export const overlayProgress = (room: Room) => ({
  overlays: room.ctx.getWebSockets("overlay").length,
  firstOverlayAt: readSteps(room).firstOverlayAt,
});
