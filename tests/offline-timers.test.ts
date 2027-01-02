// ChannelRoom tests: timers while the channel is offline. The room is parked: it wakes for the hourly check, not for
// every reminder or drop, until the channel goes live.
// Run with: node --import ./tests/register.ts --test tests/offline-timers.test.ts
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  BotRoom,
  botRoom,
  fakeTwitch,
  LOOT,
  LOOT_CLOSED,
  lootOpenAt,
  lootSummaryOwed,
  lootWindowWithRoll,
  upgradeAt,
  withFakePair,
  type TestRoom,
} from "./channel-room.ts";
import { realSetTimeout, shortWaits } from "./short-waits.ts";
import { type Loose, must } from "./fakes.ts";

shortWaits();

const MIN = 60_000;
const HOUR = 60 * MIN;

// The mock clock starts here; each test enables it on its own clock.
// Runs the alarm loop for a span of simulated time and returns how many times the room woke.
async function runAlarms(t: TestContext, r: TestRoom, span: number): Promise<number> {
  const end = Date.now() + span;
  let wakes = 0;
  for (;;) {
    const alarm = r.ctx.storage.alarm;
    if (alarm === null || alarm > end) break;
    assert.ok(alarm > Date.now(), "the alarm must move forward, got " + alarm + " at " + Date.now());
    wakes++;
    assert.ok(wakes <= 10_000, "the alarm loop did not end");
    t.mock.timers.setTime(alarm);
    await r.alarm();
    await Promise.all(r.ctx.waited);
  }
  t.mock.timers.setTime(end);
  return wakes;
}

// Each test gets its own mock clock, reset when the test ends so no timer is left behind.
function clock(t: TestContext): number {
  const start = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  t.after(() => t.mock.timers.reset());
  return start;
}

// Counts the rows a room writes to SQL plus its alarm writes: each one costs on Cloudflare.
function countWrites(r: TestRoom): () => number {
  const sql = r.ctx.storage.sql;
  const exec = sql.exec.bind(sql);
  let rows = 0;
  sql.exec = (query: string, ...params: Loose[]) => {
    const cursor: Loose = exec(query, ...params);
    rows += cursor.rowsWritten ?? 0;
    return cursor;
  };
  return () => rows + r.ctx.storage.alarmWrites;
}

const lines = (tw: ReturnType<typeof fakeTwitch>) => tw.sent.map((m: Loose) => String(m.message ?? ""));
const countLines = (tw: ReturnType<typeof fakeTwitch>, re: RegExp) => lines(tw).filter((l) => re.test(l)).length;
const LOOT_LINE = /^A loot drop appeared!/;
const DUEL_LINE = /join the fray: /;

// A bot room that has learned its bot account: without a first command bot_reminder has no row and nothing is posted.
async function timerRoom(tw: ReturnType<typeof fakeTwitch>, login: string): Promise<BotRoom> {
  const r = await botRoom({ ...tw.env, ...LOOT }, login);
  r.edit((s: Loose) => {
    s.config.reminderMin = 30;
    s.config.lootEveryMin = 15;
  });
  await r.say("u1", login, "!ranks");
  return r;
}

// Runs the first hour offline, so the reminder or drop alarm has parked the timers.
async function parkedRoom(t: TestContext, tw: ReturnType<typeof fakeTwitch>): Promise<BotRoom> {
  const r = await timerRoom(tw, "alice");
  await r.devLive(false);
  await runAlarms(t, r, HOUR);
  assert.equal(parkedFlag(r), 1, "the timers are parked");
  return r;
}
const parkedFlag = (r: TestRoom) => Number(r.sql("SELECT parked FROM loot_drop WHERE id = 1")[0]!.parked); // one row always exists

// The room's live row, written by raw SQL the way the dev route does.
function goLiveRow(r: TestRoom) {
  r.sql(`INSERT OR REPLACE INTO dev_live (id, stream_id, started_at) VALUES (1, 'dev-1', ${Date.now()})`);
}

test("offline: wakes and row writes stay near a control room with the timers off", async (t) => {
  const start = clock(t);
  const tw = fakeTwitch(t);
  const quiet = await timerRoom(tw, "alice");
  quiet.edit((s: Loose) => {
    s.config.reminderMin = 0;
    s.config.lootEveryMin = 0;
  });
  const quietWrites = countWrites(quiet);
  await quiet.devLive(false);
  const wakesControl = await runAlarms(t, quiet, 24 * HOUR);
  const writesControl = quietWrites();

  t.mock.timers.setTime(start);
  const busy = await timerRoom(tw, "bob");
  const busyWrites = countWrites(busy);
  await busy.devLive(false);
  const wakesBusy = await runAlarms(t, busy, 24 * HOUR);
  const writesBusy = busyWrites();
  t.diagnostic(`wakes control=${wakesControl} busy=${wakesBusy}; writes control=${writesControl} busy=${writesBusy}`);
  assert.ok(wakesControl >= 20, "the control room should still wake hourly, got " + wakesControl);
  assert.ok(wakesBusy <= 28, "expected about one wake an hour, got " + wakesBusy);
  assert.ok(wakesBusy <= wakesControl + 3, "offline timers wake the room too often: " + wakesBusy);
  assert.ok(writesBusy <= writesControl + 10, "offline timers write too many rows: " + writesBusy);
});

test("offline: coming back live posts no timer line at that moment, then one drop and one reminder", async (t) => {
  clock(t);
  const tw = fakeTwitch(t);
  const r = await timerRoom(tw, "alice");
  await r.devLive(false);
  await runAlarms(t, r, 2 * HOUR);
  // the live cache holds an offline answer for 60 s, so wait past it before the stream goes live
  t.mock.timers.setTime(Date.now() + 2 * MIN);
  tw.sent.length = 0;
  await r.devLive(true);
  await runAlarms(t, r, MIN); // a timer left in the past would fire 1 ms after the wake
  assert.equal(tw.sent.length, 0, "no line in the first minute after the stream goes live");
  await runAlarms(t, r, 14 * MIN);
  assert.equal(countLines(tw, LOOT_LINE), 1, "one loot drop line");
  await runAlarms(t, r, 15 * MIN);
  assert.equal(countLines(tw, DUEL_LINE), 1, "one reminder line");
});

test("offline: a chat message wakes the room without posting a timer line", async (t) => {
  clock(t);
  const tw = fakeTwitch(t);
  const r = await timerRoom(tw, "alice");
  await r.devLive(false);
  await runAlarms(t, r, HOUR);
  t.mock.timers.setTime(Date.now() + 2 * MIN);
  goLiveRow(r);
  tw.sent.length = 0;
  await r.say("u1", "alice", "!ranks");
  await Promise.all(r.ctx.waited);
  await runAlarms(t, r, MIN);
  assert.equal(countLines(tw, LOOT_LINE) + countLines(tw, DUEL_LINE), 0, "no timer line in the minute after the chat");
  await runAlarms(t, r, 14 * MIN);
  assert.equal(countLines(tw, LOOT_LINE), 1, "the drop comes within 15 minutes");
  await runAlarms(t, r, 15 * MIN);
  assert.equal(countLines(tw, DUEL_LINE), 1, "the reminder comes within 30 minutes");
});

test("offline: the hourly check alone brings the drop and the reminder within an hour plus one interval", async (t) => {
  clock(t);
  const tw = fakeTwitch(t);
  const r = await timerRoom(tw, "alice");
  await r.devLive(false);
  await runAlarms(t, r, HOUR);
  t.mock.timers.setTime(Date.now() + 2 * MIN);
  goLiveRow(r);
  const toCheck = must(r.ctx.storage.alarm, "the hourly check is set") - Date.now();
  await runAlarms(t, r, toCheck + MIN);
  assert.equal(parkedFlag(r), 0, "the hourly check starts the timers again");
  assert.equal(countLines(tw, LOOT_LINE) + countLines(tw, DUEL_LINE), 0, "no timer line in the minute after the check");
  await runAlarms(t, r, HOUR + 14 * MIN - toCheck);
  assert.ok(countLines(tw, LOOT_LINE) >= 1, "a loot drop line within an hour plus one interval");
  await runAlarms(t, r, 15 * MIN);
  assert.ok(countLines(tw, DUEL_LINE) >= 1, "a reminder line within an hour plus one interval");
});

test("offline: an overlay connecting to a parked room sets an alarm within 15 minutes", async (t) => {
  clock(t);
  const tw = fakeTwitch(t);
  const r = await parkedRoom(t, tw);
  const before = must(r.ctx.storage.alarm, "the hourly check is set");
  assert.ok(before > Date.now() + 15 * MIN, "while parked only the hourly check is set");
  await withFakePair(() => upgradeAt(r, "1.2.3.4", true, true));
  await Promise.all(r.ctx.waited);
  assert.equal(parkedFlag(r), 0, "the overlay starts the timers again");
  const alarm = must(r.ctx.storage.alarm, "an alarm is set for the overlay");
  assert.ok(alarm <= Date.now() + 15 * MIN, "the overlay alarm is at most 15 minutes out");
});

test("offline: an open overlay for 3 hours keeps waking the room at least 12 times", async (t) => {
  clock(t);
  const tw = fakeTwitch(t);
  const r = await timerRoom(tw, "alice");
  await r.devLive(false);
  await withFakePair(() => upgradeAt(r, "1.2.3.4", true, true));
  await Promise.all(r.ctx.waited);
  const wakes = await runAlarms(t, r, 3 * HOUR);
  assert.ok(wakes >= 12, "the overlay keeps the room on a short check, got " + wakes);
});

test("a failing live lookup: the room keeps waking at least 12 times in 3 hours", async (t) => {
  clock(t);
  // Each check asks Twitch twice, half a second apart. The room runs on the mock clock, so that wait adds nothing here.
  t.mock.method(globalThis, "setTimeout", (run: () => void, ms = 0) => realSetTimeout(run, ms >= 500 ? 0 : ms));
  const tw = fakeTwitch(t);
  const r = await timerRoom(tw, "alice");
  r.sql("DELETE FROM dev_live");
  // no dev_live row and the Twitch lookup fails: the room falls back to offline and keeps its checks
  const wakes = await runAlarms(t, r, 3 * HOUR);
  assert.ok(wakes >= 12, "a failing lookup keeps the checks running, got " + wakes);
});

test("live: the first reminder is due 30 minutes out and the first drop 15 minutes out", async (t) => {
  const start = clock(t);
  const tw = fakeTwitch(t);
  const r = await timerRoom(tw, "alice");
  await r.devLive(true);
  r.sql(`UPDATE bot_reminder SET next_at = ${start + 30 * MIN} WHERE id = 1`);
  r.sql(`UPDATE loot_drop SET next_at = ${start + 15 * MIN} WHERE id = 1`);
  await r.scheduleAlarm(r.state());
  const alarm = must(r.ctx.storage.alarm, "an alarm is set while live");
  assert.ok(alarm <= start + 15 * MIN, "the live alarm fires for the 15-minute drop, got " + (alarm - start));
});

test("a parked room closes its loot window on time and still sends the owed summary", async (t) => {
  clock(t);
  const tw = fakeTwitch(t);
  const { r, close } = await lootWindowWithRoll(tw);
  await r.devLive(false);
  // the stream ended and a timer parked the room while the window was open
  r.sql("UPDATE loot_drop SET parked = 1 WHERE id = 1");
  await r.scheduleAlarm(r.state());
  tw.down = true; // Twitch refuses the summary at the close, so it stays owed
  await runAlarms(t, r, close - Date.now() + 1000);
  assert.equal(lootOpenAt(r), 0, "the window is closed");
  assert.ok(lootSummaryOwed(r), "the refused summary is owed");
  tw.down = false;
  await runAlarms(t, r, MIN);
  const closed = lines(tw).filter((l) => LOOT_CLOSED.test(l));
  assert.equal(closed.length, 1, "the closing line was sent");
  assert.doesNotMatch(closed.join("\n"), /Back in about/, "a parked timer gives no time for the next drop");
  assert.equal(lootSummaryOwed(r), null, "no summary is owed");
  assert.equal(parkedFlag(r), 1, "the room stayed parked");
});

test("!fray debug says a parked reminder waits for the stream", async (t) => {
  clock(t);
  const tw = fakeTwitch(t);
  const r = await parkedRoom(t, tw);
  const line = await r.line("u2", "modmia", "!fray debug", { mod: true });
  assert.match(line, /reminder every 30 min, waits until the stream is live/);
});

test("a parked room that restarts on a table without the parked column runs its timers, then parks again", async (t) => {
  clock(t);
  const tw = fakeTwitch(t);
  const r = await parkedRoom(t, tw);
  await r.devLive(false);
  r.sql("ALTER TABLE loot_drop DROP COLUMN parked"); // a room from before the column
  const again = new BotRoom(r.ctx, r.env);
  assert.equal(parkedFlag(again), 0, "the column is back, and unparked");
  await again.scheduleAlarm(again.state());
  await runAlarms(t, again, HOUR);
  assert.equal(parkedFlag(again), 1, "the timers are parked again");
});

test("a parked room keeps its parked timers over a restart and starts them when the stream is live", async (t) => {
  clock(t);
  const tw = fakeTwitch(t);
  const r = await parkedRoom(t, tw);
  const again = new BotRoom(r.ctx, r.env);
  assert.equal(parkedFlag(again), 1, "still parked");
  assert.ok((await runAlarms(t, again, 6 * HOUR)) <= 7, "about one wake an hour");
  t.mock.timers.setTime(Date.now() + 2 * MIN);
  tw.sent.length = 0;
  await again.devLive(true);
  await runAlarms(t, again, 30 * MIN);
  assert.ok(countLines(tw, LOOT_LINE) >= 1, "drops run again");
  assert.equal(countLines(tw, DUEL_LINE), 1, "the reminder runs again");
});

test("timers switched off and on while parked run again when the stream is live", async (t) => {
  clock(t);
  const tw = fakeTwitch(t);
  const r = await parkedRoom(t, tw);
  const setTimers = (reminderMin: number, lootEveryMin: number) =>
    r.edit((s: Loose) => {
      s.config.reminderMin = reminderMin;
      s.config.lootEveryMin = lootEveryMin;
    });
  setTimers(0, 0);
  await runAlarms(t, r, 2 * HOUR);
  setTimers(30, 15);
  await runAlarms(t, r, 2 * HOUR);
  t.mock.timers.setTime(Date.now() + 2 * MIN);
  tw.sent.length = 0;
  await r.devLive(true);
  await runAlarms(t, r, HOUR);
  assert.ok(countLines(tw, LOOT_LINE) >= 1, "drops run again");
  assert.ok(countLines(tw, DUEL_LINE) >= 1, "the reminder runs again");
});

test("offline: a parked room's hourly chat_check stores no alarm rows; a live check still does", async (t) => {
  clock(t);
  const tw = fakeTwitch(t);
  const r = await parkedRoom(t, tw);
  const alarmLog = (room: TestRoom) =>
    room.sql("SELECT message FROM error_log WHERE source = 'alarm' ORDER BY id").map((x) => String(x.message));
  const before = alarmLog(r).length;
  const wakes = await runAlarms(t, r, HOUR + 5 * MIN);
  assert.ok(wakes >= 1, "the hourly check wakes the parked room");
  assert.equal(parkedFlag(r), 1, "the room stayed parked");
  assert.deepEqual(alarmLog(r).slice(before), [], "parked chat_check run and next set stay in Workers Logs only");

  const live = await timerRoom(tw, "bob");
  await live.devLive(true);
  await runAlarms(t, live, HOUR + 5 * MIN);
  const liveLog = alarmLog(live);
  assert.ok(
    liveLog.some((m) => m.startsWith("ran chat_check")),
    "a live chat_check run is stored",
  );
  assert.ok(liveLog.includes("set chat_check"), "a live chat_check next set is stored");
});
