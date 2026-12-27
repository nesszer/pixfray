// The weekly crown race: scoring, places, last week's winner and the bot's lines (server/crown.ts, server/replies.ts).
import test from "node:test";
import assert from "node:assert/strict";
import {
  champion,
  crownBoard,
  crownCheckin,
  crownOut,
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

test("the bot says the winner's crown points and place, then last week's winner, each once", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob", "cara");
  lastWeek(r, { u3: 31, u1: 29 });
  await chatDuel(r);
  await r.alarm();
  const said = tw.sent.map((m) => String(m.message));
  assert.equal(said.length, 2);
  assert.equal(
    said[1],
    "New week! cara won the crown with 31 points, 2 ahead of alice. Everyone is back to 0, so !fight to take it.",
  );
  assert.match(must(said[0]), RESULT_LINE);
  assert.match(must(said[0]), / \+3 crown points, now 1st, 2 ahead of (alice|bob)\.$/);
  await r.alarm();
  assert.equal(tw.sent.length, 2, "said once");
  await r.devLive(true);
  assert.match(
    await r.line("u3", "cara", "!daily"),
    /Crown race: (alice|bob) leads with 3, type !fight @(alice|bob)\./,
  );
  assert.equal(tw.sent.length, 2, "not again on a check-in the same week");
});

test("a check-in never posts the new-week line, from real or fake chat", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  lastWeek(r, { u2: 7 });
  await r.devLive(true);
  await r.devChat("u1", "alice", "!daily");
  const reply = await r.line("u2", "bob", "!daily");
  assert.match(reply, /^@bob checked in/);
  assert.doesNotMatch(reply, /Crown race/, "nobody has points this week");
  assert.equal(tw.sent.length, 0);
  assert.ok(newWeek(r, Date.now()), "still owed, to the first fight");
});

/** A result refused at first: nothing goes out and the new week stays owed; once lines get through, both do, in order. */
async function refusedThenSaid(
  r: Awaited<ReturnType<typeof botRoom>>,
  tw: ReturnType<typeof fakeTwitch>,
  open: () => void,
) {
  lastWeek(r, { u2: 7 });
  await chatDuel(r);
  await r.alarm();
  assert.equal(tw.sent.length, 0);
  assert.ok(newWeek(r, Date.now()), "still owed");
  open();
  await r.alarm();
  assert.equal(tw.sent.length, 2);
  assert.match(String(tw.sent[0]?.message), RESULT_LINE);
  assert.match(String(tw.sent[1]?.message), /^New week! bob won/);
  assert.equal(newWeek(r, Date.now()), null);
}

test("while Twitch refuses the result, the new-week line stays owed", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  tw.down = true;
  await refusedThenSaid(r, tw, () => (tw.down = false));
});

/** The Worker's AUTH binding with only its line budget changed: `left` more lines fit. */
function lineBudget(tw: ReturnType<typeof fakeTwitch>, left: number) {
  const budget = { left };
  const botLine = async () => ({ ok: budget.left-- > 0 });
  const auth = tw.env.AUTH;
  const AUTH = {
    idFromName: (name: string) => name,
    get: (name: string) => (name === "bot-lines" ? { botLine } : auth.get()),
  };
  return { budget, env: { ...tw.env, AUTH } };
}

test("while the bot's shared line budget is full, the result and the new-week line both wait", async (t) => {
  const tw = fakeTwitch(t);
  const { budget, env } = lineBudget(tw, 0);
  const r = await botRoom(env, "alice", "bob");
  await refusedThenSaid(r, tw, () => (budget.left = 9));
});

test("with room for one line in the shared budget the result takes it; the next result brings the new week", async (t) => {
  const tw = fakeTwitch(t);
  const { budget, env } = lineBudget(tw, 1);
  const r = await botRoom(env, "alice", "bob", "cara");
  lastWeek(r, { u3: 31 });
  await chatDuel(r);
  await r.alarm();
  assert.equal(tw.sent.length, 1);
  assert.match(String(tw.sent[0]?.message), RESULT_LINE);
  assert.ok(newWeek(r, Date.now()), "still owed");
  budget.left = 9;
  await r.alarm();
  assert.equal(tw.sent.length, 1, "it waits for a fight");
  // the same duel as a second one, shown just now
  r.edit((s) => s.duels.push({ ...must(s.duels.at(-1)), id: "again", revealAt: Date.now() }));
  await r.alarm();
  assert.equal(tw.sent.length, 3);
  assert.match(String(tw.sent[1]?.message), RESULT_LINE);
  assert.match(String(tw.sent[2]?.message), /^New week! cara won/);
});

test("a ranked fight with someone out of the race still brings the new week", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob", "cara");
  lastWeek(r, { u3: 31 });
  assert.equal((await r.admin("crownOut", { username: "alice", out: true })).status, 200);
  await r.say("u1", "alice", "!challenge @bob");
  await r.say("u2", "bob", "!accept");
  const duel = r.completed();
  assert.deepEqual([duel.crown, duel.unrated], [undefined, undefined], "ranked, but outside the race");
  r.edit((s) => (must(s.duels.find((d) => d.id === duel.id)).revealAt = Date.now() - 1));
  await r.alarm();
  assert.equal(tw.sent.length, 2);
  assert.match(String(tw.sent[0]?.message), RESULT_LINE);
  assert.match(String(tw.sent[1]?.message), /^New week! cara won/);
});

test("near the room's reply cap the result still goes out and the new-week line waits", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob", "cara");
  lastWeek(r, { u3: 31 });
  await chatDuel(r);
  r.botReplies = Array(17).fill(Date.now());
  await r.alarm();
  assert.equal(tw.sent.length, 1);
  assert.match(String(tw.sent[0]?.message), RESULT_LINE);
  assert.ok(newWeek(r, Date.now()), "still owed");
});

test("a banned chatter keeps their crown points: a Twitch ban doesn't reach the race", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  fight(r, "u1", "u2", Date.now() - 1);
  // PixFray subscribes to no ban event, so one that arrives anyway changes nothing.
  await r.eventsub("nesszerra", {
    messageId: "ban1",
    messageType: "notification",
    subscriptionType: "channel.ban",
    // Twitch's ban event, not a chat line: ChatEvent has none of these fields
    event: { user_id: "u1", user_login: "alice", is_permanent: true } as object,
  });
  assert.equal(crownBoard(r).rows[0]?.userId, "u1", "a mod takes them out by hand (crownOut)");
});

test("a mod takes a fighter out of the race and puts them back; the fighter and opponents' points stay", async () => {
  const r = await fighters("alice", "bob");
  const now = Date.now();
  fight(r, "u1", "u2", now - 1);
  const before = crownBoard(r).rows,
    saved = await r.profile("u1");
  const out = await r.admin("crownOut", { username: "@Alice", out: true });
  assert.deepEqual([out.status, out.body.reason, out.body.displayName], [200, "crown_out", "alice"]);
  assert.deepEqual(out.body.crownOut, [{ userId: "u1", username: "alice", displayName: "alice" }]);
  assert.deepEqual((await r.adminView()).crownOut, out.body.crownOut);
  assert.deepEqual(
    crownBoard(r).rows.map((p) => [p.userId, p.points]),
    [["u2", 1]],
  );
  assert.deepEqual(await r.profile("u1"), saved);
  assert.equal(crownCheckin(r, "u1", now), undefined, "!daily doesn't send them after the leader");
  assert.equal((await r.admin("crownOut", { username: "alice", out: true })).status, 200, "twice is fine");
  const back = await r.admin("crownOut", { username: "alice", out: false });
  assert.deepEqual([back.body.reason, back.body.crownOut], ["crown_in", []]);
  assert.deepEqual(crownBoard(r).rows, before, "with the points they had");
});

test("fights with someone out of the race score for neither side, and never later", async () => {
  const r = await fighters("alice", "bob", "cara");
  await r.admin("crownOut", { username: "alice", out: true });
  const lost = fight(r, "u2", "u1", NOON);
  const won = fight(r, "u1", "u2", NOON + 1);
  assert.deepEqual([lost.marked, won.marked], [false, false]);
  assert.equal(crownResult(r, won.duel, NOON + 1), undefined, "the result line says nothing about the race");
  assert.equal(fight(r, "u2", "u3", NOON + 2).marked, true, "others go on");
  await r.admin("crownOut", { username: "alice", out: false });
  assert.equal(recordCrown(r, won.state, NOON + 3), false);
  assert.equal(fight(r, "u1", "u2", NOON + 4).marked, true, "back in, from the next fight on");
});

test("taking the champion out passes the crown to the runner-up on every open overlay", async () => {
  const r = await fighters("alice", "bob");
  lastWeek(r, { u1: 9, u2: 4 });
  const worn = () => r.publicState(r.state()).crown.championId;
  assert.equal(worn(), "u1");
  assert.equal((await r.admin("crownOut", { username: "alice", out: true })).status, 200);
  assert.equal(r.liveState !== undefined, true, "a snapshot is on its way to the overlays");
  assert.equal(worn(), "u2");
  assert.equal(newWeek(r, Date.now())?.winner, "bob");
  await r.admin("crownOut", { username: "bob", out: true });
  assert.equal(worn(), "", "nobody left");
  await r.admin("crownOut", { username: "alice", out: false });
  assert.equal(worn(), "u1");
});

test("out of the race outlasts a deleted fighter, so saving a new one is no way back", async () => {
  const r = await fighters("alice", "bob");
  await r.admin("crownOut", { username: "alice", out: true });
  r.deleteProfile("u1");
  assert.deepEqual(crownOut(r), [], "no fighter to show");
  await r.save("u1", "alice");
  assert.equal(crownOut(r).length, 1);
  assert.equal(fight(r, "u1", "u2", NOON).marked, false);
});

test("crownOut needs a saved fighter and a true or false", async () => {
  const r = await fighters("alice");
  const missing = await r.admin("crownOut", { username: "zed", out: true });
  assert.deepEqual([missing.status, missing.body.reason], [404, "profile_not_found"]);
  const unclear = await r.admin("crownOut", { username: "alice", out: "yes" });
  assert.deepEqual([unclear.status, unclear.body.reason], [400, "invalid_out"]);
  assert.deepEqual(crownOut(r), []);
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
