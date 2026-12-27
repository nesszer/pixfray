// The weekly crown race: scoring, places, last week's winner and the bot's lines (server/crown.ts, server/replies.ts).
import test from "node:test";
import assert from "node:assert/strict";
import {
  champion,
  crownBoard,
  crownCheckin,
  crownResult,
  forgetCrown,
  newWeek,
  ordinal,
  PAIR_FIGHTS_PER_DAY,
  recordCrown,
  standings,
  weekStart,
} from "../server/crown.ts";
import { chatCheckinText, chatNewWeekText, chatResultText } from "../server/replies.ts";
import type { CheckinCrown, CrownResult } from "../server/replies.ts";
import type { Duel } from "../server/model.ts";
import { must } from "./fakes.ts";
import { shortWaits } from "./short-waits.ts";
import { botRoom, fakeTwitch, RESULT_LINE, room, type TestRoom } from "./channel-room.ts";

shortWaits();

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const MONDAY = Date.UTC(2026, 11, 21); // 2026-12-21 is a Monday
const NOON = MONDAY + 2 * DAY + DAY / 2;

let duels = 0;
/** Puts a finished duel in the room's state and scores it. Partial on purpose: recordCrown reads only these fields. */
function fight(r: TestRoom, winner: string, loser: string, at: number, extra: Partial<Duel> = {}) {
  const duel = {
    id: "f" + ++duels,
    a: loser,
    b: winner,
    status: "completed",
    winnerId: winner,
    endedAt: at,
    revealAt: at,
    ...extra,
  };
  const s = r.state();
  s.duels.push(duel as Duel); // partial on purpose, see above
  const marked = recordCrown(r, s, at);
  return { duel: must(s.duels.at(-1)), state: s, marked };
}
/** Last week's race, written straight to the table. */
function lastWeek(r: TestRoom, points: Record<string, number>) {
  const at = weekStart(Date.now()) - DAY;
  for (const [id, n] of Object.entries(points))
    r.sql("INSERT INTO crown_points VALUES (?, 'x', 'old', ?, 1, ?)", id, n, at);
}
const table = (r: TestRoom, week: number, through: number) =>
  standings(r, week, through).map((row) => [row.userId, row.points]);
async function fighters(...logins: string[]) {
  const r = room({}, { quick: true });
  await r.saveAll(...logins);
  return r;
}
/** Plays one duel in chat, shown on stream a moment ago. */
async function chatDuel(r: Awaited<ReturnType<typeof botRoom>>) {
  await r.say("u1", "alice", "!challenge @bob");
  await r.say("u2", "bob", "!accept");
  const duel = r.completed();
  assert.equal(duel.crown, "counted", "scored as the duel ends");
  assert.deepEqual(crownBoard(r).rows, [], "the board waits for the stream to show it");
  const shown = Date.now() - 1;
  r.edit((s) => (must(s.duels.find((d) => d.id === duel.id)).revealAt = shown));
  r.sql("UPDATE crown_points SET shown_at = ? WHERE duel_id = ?", shown, duel.id);
  return duel;
}

test("a week runs from Monday 00:00 UTC to the next Monday", () => {
  assert.equal(weekStart(MONDAY), MONDAY);
  assert.equal(weekStart(MONDAY + WEEK - 1), MONDAY, "Sunday's last moment");
  assert.equal(weekStart(MONDAY - 1), MONDAY - WEEK);
  assert.equal(weekStart(MONDAY + WEEK), MONDAY + WEEK);
});

test("places read 1st, 2nd, 3rd, 4th, 11th, 12th, 13th, 21st, 112th", () => {
  assert.equal([1, 2, 3, 4, 11, 12, 13, 21, 112].map(ordinal).join(" "), "1st 2nd 3rd 4th 11th 12th 13th 21st 112th");
});

test("a win is 3 points and a loss is 1, once per duel, from its reveal on", async () => {
  const r = await fighters("alice", "bob");
  const { state } = fight(r, "u1", "u2", NOON);
  assert.equal(recordCrown(r, state, NOON), false, "already scored");
  assert.deepEqual(table(r, MONDAY, NOON - 1), [], "hidden until the reveal");
  assert.deepEqual(table(r, MONDAY, NOON), [
    ["u1", 3],
    ["u2", 1],
  ]);
});

test("unrated duels, bots and fighters without a saved profile score nothing", async () => {
  const r = await fighters("alice", "bob");
  assert.equal(fight(r, "u1", "u2", NOON, { unrated: "offline" }).marked, false);
  assert.equal(fight(r, "u1", "u4", NOON).marked, false, "u4 has no fighter");
  r.edit((s) => (must(s.players.find((p) => p.userId === "u2")).bot = true));
  assert.equal(fight(r, "u1", "u2", NOON).marked, false);
  assert.deepEqual(table(r, MONDAY, NOON), []);
});

test("a pair's first 3 fights a day count, whoever wins; the next day and other pairs start fresh", async () => {
  const r = await fighters("alice", "bob", "cara");
  const marks = [0, 1, 2, 3].map((i) => {
    const [w, l] = i % 2 ? ["u2", "u1"] : ["u1", "u2"];
    return fight(r, String(w), String(l), NOON + i).duel.crown;
  });
  assert.equal(PAIR_FIGHTS_PER_DAY, 3);
  assert.deepEqual(marks, ["counted", "counted", "counted", "capped"]);
  assert.equal(fight(r, "u1", "u3", NOON + 5).duel.crown, "counted");
  assert.equal(fight(r, "u1", "u2", NOON + DAY).duel.crown, "counted");
  // u1: 3 + 1 + 3 with bob, 3 with cara, 3 the next day
  assert.deepEqual(table(r, MONDAY, NOON + DAY)[0], ["u1", 13]);
});

test("ties go to more wins, then to who got there first", async () => {
  const r = await fighters("alice", "bob", "cara", "dan");
  fight(r, "u1", "u4", NOON); // alice 3
  fight(r, "u2", "u4", NOON + 1); // bob 3, later
  for (const i of [2, 3, 4]) fight(r, "u4", "u3", NOON + i); // cara 3 from three losses
  assert.deepEqual(
    table(r, MONDAY, NOON + 9).map(([id]) => id),
    ["u4", "u1", "u2", "u3"],
  );
});

test("last week's winner keeps the crown all week, even when overtaken, and everyone starts again at 0", async () => {
  const r = await fighters("alice", "bob", "cara");
  fight(r, "u1", "u2", NOON);
  const next = MONDAY + WEEK;
  assert.equal(champion(r, NOON), null, "nobody won the week before");
  assert.equal(champion(r, next)?.userId, "u1");
  assert.deepEqual(table(r, next, next), []);
  fight(r, "u2", "u3", next + 1);
  const board = crownBoard(r, next + 2);
  assert.deepEqual([board.champion?.userId, board.rows[0]?.userId], ["u1", "u2"]);
  assert.deepEqual([board.week, board.resetsAt], [next, next + WEEK]);
  assert.equal(champion(r, next + WEEK)?.userId, "u2", "the week after");
  assert.equal(champion(r, next + 2 * WEEK), null, "a week without fights has no champion");
});

test("a duel that ended before the race existed never scores, so the champion can't change mid-week", async () => {
  const r = await fighters("alice", "bob");
  const next = MONDAY + WEEK;
  const s = r.state();
  // as an older version left it: finished last week, no crown mark
  s.duels.push({
    id: "old",
    a: "u1",
    b: "u2",
    status: "completed",
    winnerId: "u2",
    endedAt: next - 9000,
    revealAt: next - 1,
  } as Duel); // partial, as in fight()
  assert.equal(recordCrown(r, s, next + 1), false);
  assert.equal(champion(r, next + 2), null);
});

test("a deleted fighter leaves the race and passes the crown on; opponents keep their points", async () => {
  const r = await fighters("alice", "bob");
  fight(r, "u1", "u2", NOON);
  assert.equal(champion(r, MONDAY + WEEK)?.userId, "u1");
  r.deleteProfile("u1");
  assert.equal(champion(r, MONDAY + WEEK)?.userId, "u2");
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM crown_points WHERE user_id = 'u1' OR opponent_id = 'u1'")[0].n, 0);
  forgetCrown(r, "nobody");
  assert.deepEqual(table(r, MONDAY, NOON), [["u2", 1]]);
});

test("a rank reset leaves the race alone", async () => {
  const r = await fighters("alice", "bob");
  fight(r, "u1", "u2", Date.now() - 1);
  const before = crownBoard(r).rows;
  assert.equal(before.length, 2);
  assert.equal((await r.admin("resetAllRanks")).status, 200);
  assert.deepEqual(crownBoard(r).rows, before);
});

test("GET /crown and the snapshot name the champion", async () => {
  const r = await fighters("alice", "bob");
  assert.equal(r.publicState(r.state()).crown.championId, "");
  lastWeek(r, { u2: 9 });
  r.deleteProfile("nobody"); // drops the kept champion, as a scored duel does
  assert.equal(r.publicState(r.state()).crown.championId, "u2");
  const { status, body } = await r.call("/crown");
  assert.deepEqual([status, body.champion.displayName, body.champion.points, body.rows], [200, "bob", 9, []]);
});

test("the bot says the winner's crown points and place, after last week's winner, each once", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob", "cara");
  lastWeek(r, { u3: 31, u1: 29 });
  await chatDuel(r);
  await r.alarm();
  const said = tw.sent.map((m) => String(m.message));
  assert.equal(said.length, 2);
  assert.equal(
    said[0],
    "New week! cara won the crown with 31 points, 2 ahead of alice. Everyone is back to 0, so !fight to take it.",
  );
  assert.match(must(said[1]), RESULT_LINE);
  assert.match(must(said[1]), / \+3 crown points, now 1st, 2 ahead of (alice|bob)\.$/);
  await r.alarm();
  assert.equal(tw.sent.length, 2, "said once");
  await r.devLive(true);
  assert.match(
    await r.line("u3", "cara", "!daily"),
    /Crown race: (alice|bob) leads with 3, type !fight @(alice|bob)\./,
  );
  assert.equal(tw.sent.length, 2, "not again on a check-in the same week");
});

test("the first check-in of the week names last week's winner; fake chat doesn't", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  lastWeek(r, { u2: 7 });
  await r.devLive(true);
  await r.devChat("u1", "alice", "!daily");
  assert.equal(tw.sent.length, 0, "fake chat posts nothing");
  const reply = await r.line("u2", "bob", "!daily");
  assert.match(reply, /^@bob checked in/);
  assert.doesNotMatch(reply, /Crown race/, "nobody has points this week");
  assert.deepEqual(
    tw.sent.map((m) => m.message),
    ["New week! bob won the crown with 7 points. Everyone is back to 0, so !fight to take it."],
  );
});

test("a new-week line Twitch refuses is tried again and never holds up the reply", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  lastWeek(r, { u2: 7 });
  await r.devLive(true);
  tw.down = true;
  assert.match(await r.line("u1", "alice", "!daily"), /^@alice checked in/);
  assert.equal(tw.sent.length, 0);
  assert.ok(newWeek(r, Date.now()), "still owed");
  tw.down = false;
  await r.line("u2", "bob", "!daily");
  assert.equal(tw.sent.length, 1);
  assert.equal(newWeek(r, Date.now()), null);
});

test("a new-week line the bot's shared line budget refuses is said later", async (t) => {
  const tw = fakeTwitch(t);
  let ok = false;
  // The Worker's AUTH binding with only its line budget changed: full until `ok` turns true.
  const auth = tw.env.AUTH;
  const AUTH = {
    idFromName: (name: string) => name,
    get: (name: string) => (name === "bot-lines" ? { botLine: async () => ({ ok }) } : auth.get()),
  };
  const r = await botRoom({ ...tw.env, AUTH }, "alice", "bob");
  lastWeek(r, { u2: 7 });
  await r.devLive(true);
  assert.match(await r.line("u1", "alice", "!daily"), /^@alice checked in/);
  assert.equal(tw.sent.length, 0);
  assert.ok(newWeek(r, Date.now()), "still owed");
  ok = true;
  await r.line("u2", "bob", "!daily");
  assert.equal(tw.sent.length, 1);
  assert.equal(newWeek(r, Date.now()), null);
});

test("near the reply cap the new-week line waits; the result and the !daily reply still go out", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob", "cara");
  lastWeek(r, { u3: 31 });
  await chatDuel(r);
  r.botReplies = Array(17).fill(Date.now());
  await r.alarm();
  assert.equal(tw.sent.length, 1);
  assert.match(String(tw.sent[0]?.message), RESULT_LINE);
  await r.devLive(true);
  r.botReplies = Array(13).fill(Date.now());
  assert.match(await r.line("u1", "alice", "!daily"), /^@alice checked in/);
  assert.equal(tw.sent.length, 1);
  assert.ok(newWeek(r, Date.now()), "still owed");
  r.botReplies = [];
  await r.line("u2", "bob", "!daily");
  assert.match(String(tw.sent[1]?.message), /^New week! cara won/);
});

test("two check-ins at once say the new week once", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  lastWeek(r, { u2: 7 });
  await r.devLive(true);
  await Promise.all([r.line("u1", "alice", "!daily"), r.line("u2", "bob", "!daily")]);
  assert.equal(tw.sent.length, 1);
});

test("the result line gives the points won, the place and the gap", () => {
  const base = { winner: "Bean", loser: "Aria", w: { after: 1014, delta: 14 }, l: { after: 989, delta: -11 } };
  // what the crown adds to the line
  const line = (crown: CrownResult, compact = false) =>
    chatResultText({ ...base, crown, compact }).slice(chatResultText({ ...base, compact }).length);
  const pixel = (by: number) => ({ name: "Pixel", login: "pixel", by });
  assert.equal(line({ won: 3, place: 3, points: 9, above: pixel(4) }), " +3 crown points, now 3rd, 4 behind Pixel.");
  assert.equal(line({ won: 3, place: 2, points: 9, above: pixel(0) }), " +3 crown points, now 2nd, level with Pixel.");
  assert.equal(line({ won: 3, place: 1, points: 9, second: pixel(4) }), " +3 crown points, now 1st, 4 ahead of Pixel.");
  assert.equal(line({ won: 3, place: 1, points: 3 }), " +3 crown points, now 1st.");
  assert.equal(line("capped"), " No crown points: only a pair's first 3 fights a day count.");
  assert.equal(line({ won: 3, place: 3, points: 9, above: pixel(4) }, true), ", 3rd in the crown race");
});

test("!daily gives the place and who to fight next, with the site link last", () => {
  const say = (crown: CheckinCrown, extra = {}, opts = {}) =>
    chatCheckinText({ reason: "checked_in", streak: 4, points: 1, crown, ...extra }, { who: "Mochi", ...opts });
  const head = "@Mochi checked in, 4 streams in a row! +1 point.";
  const ninja = { name: "Ninja", login: "ninja", by: 1 };
  assert.equal(
    say({ place: 4, points: 9, above: ninja }),
    head + " Crown race: 4th with 9. Ninja is 1 ahead, type !fight @Ninja.",
  );
  assert.equal(
    say({ place: 2, points: 9, above: { name: "忍者", login: "ninja", by: 0 } }),
    head + " Crown race: 2nd with 9. 忍者 is level with you, type !fight @ninja.",
  );
  assert.equal(say({ place: 1, points: 9, second: ninja }), head + " Crown race: 1st with 9, 1 ahead of Ninja.");
  assert.equal(say({ leader: ninja }), head + " Crown race: Ninja leads with 1, type !fight @Ninja.");
  const site = { origin: "https://example.test", channel: "nesszerra" };
  assert.match(
    say({ place: 1, points: 9 }, { unspent: 3 }, site),
    /\+1 point\. Crown race: 1st with 9\. 3 points to spend at https:\/\/\S+#upgrades$/,
  );
  assert.equal(
    say({ place: 4, points: 9, above: ninja }, {}, { compact: true }),
    "@Mochi checked in, 4 in a row! +1 point. Crown race: 4th with 9.",
  );
  assert.doesNotMatch(say({ place: 1, points: 9 }, { test: true }), /Crown/);
});

test("the new-week line covers a tie, a lone fighter and compact replies", () => {
  const second = { name: "Knight", login: "knight", by: 0 };
  assert.match(
    chatNewWeekText({ winner: "Mochi", points: 3, second }),
    /with 3 points, on a tiebreak with Knight\. Everyone/,
  );
  assert.equal(
    chatNewWeekText({ winner: "Mochi", points: 1, second }, true),
    "New week! Mochi won the crown with 1 point.",
  );
});

test("crownResult and crownCheckin read the race at their own moment", async () => {
  const r = await fighters("alice", "bob");
  assert.equal(crownCheckin(r, "u1", NOON), undefined, "nobody has points");
  const { duel } = fight(r, "u1", "u2", NOON);
  fight(r, "u2", "u1", NOON + 10);
  fight(r, "u2", "u1", NOON + 20);
  assert.deepEqual(crownResult(r, duel, NOON + 30), {
    won: 3,
    place: 1,
    points: 3,
    second: { name: "bob", login: "bob", by: 2 },
  });
  assert.equal(crownResult(r, { ...duel, crown: "capped" }, NOON), "capped");
  assert.deepEqual(crownCheckin(r, "u1", NOON + 30), {
    place: 2,
    points: 5,
    above: { name: "bob", login: "bob", by: 2 },
  });
});
