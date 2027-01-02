// ChannelRoom tests: quick duels, giving, daily and check-in words, dollars and account age.
// Run with: node --import ./tests/register.ts --test tests/channel-chat.test.ts
import test, { type TestContext } from "node:test";
import { streamNews } from "../server/room-economy.ts";
import assert from "node:assert/strict";
import type { SQLInputValue } from "node:sqlite";
import { LATEST_RELEASE } from "../server/release.ts";
import { asEnv, fakeCtx, fakeSql, must } from "./fakes.ts";
import type { FakeSql, Loose } from "./fakes.ts";
import { shortWaits } from "./short-waits.ts";
import {
  SECRET,
  SITE,
  DEV,
  noFighter,
  noRival,
  OWNER,
  TestRoom,
  room,
  ranks,
  helixRoom,
  BotRoom,
  benchRoom,
  fakeTwitch,
  RESULT_LINE,
} from "./channel-room.ts";

shortWaits();

test("bot quick duel: !fight settles it at once, but chat sees the result only after the stream shows it", async (t) => {
  const tw = fakeTwitch(t); // the bot's result line goes to Helix
  const r = await benchRoom(tw.env, { quick: true });
  await r.saveAll("alice", "bob");
  await r.reply("u1", "alice", "challenge", "bob");
  assert.equal(
    await r.reply("u2", "bob", "accept"),
    "Fight on: alice (1000) vs bob (1000)! Watch the stream for the winner.",
  );
  assert.equal(await r.reply("u2", "bob", "accept"), "bob, nobody has challenged you yet. Start one: !fight @name");
  // Until the overlay has played the duel (plus stream delay), every read shows the pre-fight numbers.
  const duel = r.completed();
  const wait = duel.revealAt - Date.now();
  assert.ok(wait > 6000 && wait < 40_000, "revealed after the replay and the stream delay");
  const before = await r.board();
  assert.deepEqual(ranks(before), [1000, 0, 0, 1000, 0, 0], "leaderboard holds the result back");
  assert.match(await r.reply("u2", "bob", "top"), /^Top 2: 1\. alice 1000 · 2\. bob 1000\./);
  assert.equal((await r.profile("u2")).wins, 0);
  assert.equal((await r.call("/looks?u=alice")).body.alice.elo, 1000);
  // The loser's knockout (hp 0, respawnAt) would name them, so public reads leave it out; so does a website save.
  const standing = before.every((p) => p.hp === 100 && !(p.respawnAt > Date.now()));
  assert.ok(standing, "leaderboard shows nobody knocked out");
  for (const id of ["u1", "u2"]) {
    const p = await r.profile(id);
    assert.ok(p.hp !== 0 && !(p.respawnAt > Date.now()), id);
  }
  const shown = ranks([(await r.save("u1", "alice")).body.profile]);
  assert.deepEqual(shown, [1000, 0, 0], "a save answers with the shown numbers");
  // A third viewer challenging either fighter hears the same thing, so the reply can't tell the winner from the loser.
  await r.save("u3", "cara");
  for (const target of ["alice", "bob"])
    assert.equal(
      await r.reply("u3", "cara", "challenge", target),
      `cara is in line to fight ${target}. The challenge goes out when the arena is ready (held 2 min). !decline leaves the line.`,
      target,
    );
  const clock = t.mock.method(Date, "now", () => duel.revealAt + 1);
  const after = await r.board();
  const tally = [after[0].wins, after.at(-1).losses, after[0].elo > 1000, after.at(-1).elo < 1000];
  assert.deepEqual(tally, [1, 1, true, true], "shown once the stream has shown it");
  const rank = after.findIndex((p) => p.username === "alice");
  assert.match(await r.reply("u1", "alice", "top"), new RegExp(`alice ${after[rank].elo}`));
  clock.mock.restore();
  // The result is saved, so the next command (which reloads the stored profile) keeps it. A flawless win adds 3 Elo.
  const [a, b] = r.sql("SELECT elo, wins, losses FROM profiles WHERE user_id IN ('u1', 'u2') ORDER BY user_id");
  assert.deepEqual([a.wins + b.wins, a.losses + b.losses, [2000, 2003].includes(a.elo + b.elo)], [1, 1, true]);
  assert.notEqual(a.elo, 1000);
  // Every command lands in the dev log with what came in, the game's decision and the reply.
  const log = (await r.logs("command")).filter((x) => x.context.action !== "save");
  const trail = ["challenge", "quick_duel", "challenge_not_found", "top", "queued", "queued", "top"];
  assert.deepEqual(log.map((x) => x.context.reason).reverse(), trail);
  const quick = log.find((x) => x.context.reason === "quick_duel");
  assert.match(quick.context.swings, /^([1-6][hxcm] ?)+$/);
  // The bot's account-age and live lookups have no Twitch stub here; any other warning fails the test.
  const warns = (await r.logs("warn")).filter((x) => !/account age lookup failed|live check failed/.test(x.message));
  assert.equal(warns.length, 0);
  // A result that didn't reach the stored profile is flagged.
  const state = r.state();
  must(state.players.find((p) => p.userId === "u1")).wins += 5;
  r.checkSavedProfiles(state, quick.context.duelId);
  assert.match((await r.logs("warn"))[0].message, /profile for alice not saved/);
});

test("!give: a receiver whose fighter is gone after the live check is refused, and the giver keeps the dollars", async (t) => {
  const sent: Loose[] = [];
  const AUTH = { idFromName: () => "auth", get: () => ({ fetch: async () => Response.json(null) }) };
  const r = await benchRoom({ AUTH, AUTH_SECRET: "test-auth-secret", TWITCH_CLIENT_ID: "cid" }, { quick: true });
  // No DEV_TOOLS_TOKEN here, so the live check awaits Helix; the stream answer removes the receiver's fighter mid-lookup.
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    if (url.startsWith("https://id.twitch.tv/oauth2/token"))
      return Response.json({ access_token: "app", expires_in: 3600 });
    if (url.includes("/helix/streams")) {
      r.sql("DELETE FROM profiles WHERE user_id = 'u2'");
      return Response.json({
        data: [{ id: "s9", type: "live", started_at: new Date().toISOString() }],
        pagination: {},
      });
    }
    if (url.endsWith("/helix/chat/messages")) {
      sent.push(JSON.parse(init.body as string));
      return Response.json({ data: [{ is_sent: true }] });
    }
    throw new Error("unexpected fetch " + url);
  });
  await r.saveAll("alice", "bob");
  r.sql("UPDATE profiles SET wins = 3, losses = 2, dollars = 100 WHERE user_id = 'u1'");
  assert.equal(await r.reply("u1", "alice", "give", "bob", { amount: "10" }), noRival("bob"));
  assert.equal(
    r.sql("SELECT dollars FROM profiles WHERE user_id = 'u1'")[0].dollars,
    100,
    "the giver keeps the dollars",
  );
});

test("!give: two gives at once from one wallet spend it once, and the loser is told what is left", async () => {
  const r = await benchRoom(DEV, { quick: true });
  await r.saveAll("alice", "bob", "cara");
  await r.devLive(true);
  r.sql("UPDATE profiles SET wins = 3, losses = 2, dollars = 100 WHERE user_id = 'u1'");
  const replies = await Promise.all([
    r.reply("u1", "alice", "give", "bob", { amount: "all" }),
    r.reply("u1", "alice", "give", "cara", { amount: "all" }),
  ]);
  assert.equal(replies.filter((x) => x.startsWith("@alice gave $100 to @")).length, 1);
  assert.equal(replies.filter((x) => x === "@alice, you only have $0.").length, 1);
  // !: SUM always gives one row
  assert.equal(r.sql("SELECT SUM(dollars) AS total FROM profiles")[0]!.total, 100);
});

// Sets the give switch from inside a Helix answer, so it changes while the give waits on its own live check.
function setGiveSwitch(r: BotRoom, giveEnabled: boolean) {
  const state = r.state();
  r.writeState({ ...state, config: { ...state.config, giveEnabled } });
}

// A give from alice (u1, $100, enough duels) to bob, with the stream check answering live once, after `during` runs.
async function liveGiveRoom(t: TestContext, during: (r: BotRoom) => void) {
  const fake = helixRoom(t, true);
  // helixRoom returns the base room type; the bot tests need BotRoom's methods.
  const r = fake.r as BotRoom;
  await r.connectChat("sub-bot");
  await r.saveAll("alice", "bob");
  r.sql("UPDATE profiles SET wins = 3, losses = 2, dollars = 100 WHERE user_id = 'u1'");
  fake.helix = () => {
    if (!fake.calls.at(-1)?.includes("/streams")) return Response.json({ data: [], pagination: {} });
    during(r);
    return Response.json({ data: [{ id: "4242", type: "live", started_at: "2026-10-04T10:00:00Z" }], pagination: {} });
  };
  return { r, reply: await r.reply("u1", "alice", "give", "bob", { amount: "10" }) };
}

test("!give: a give waiting on the live check stops when a mod turns gifts off", async (t) => {
  const { r, reply } = await liveGiveRoom(t, (room) => setGiveSwitch(room, false));
  assert.equal(reply, "Giving dollars is off on this channel.");
  assert.equal(
    // alice and bob were both saved above, so their rows exist.
    r.sql("SELECT dollars FROM profiles WHERE user_id = 'u1'")[0]!.dollars,
    100,
    "the giver keeps the dollars",
  );
  // bob's row exists: he was saved above.
  assert.equal(r.sql("SELECT dollars FROM profiles WHERE user_id = 'u2'")[0]!.dollars, 0, "the receiver gets nothing");
});

test("!give: a give waiting on the live check still pays while gifts stay on", async (t) => {
  const { r, reply } = await liveGiveRoom(t, () => {});
  assert.match(reply, /^@alice gave \$10 to @bob\./);
  // alice's row exists: she was saved above.
  assert.equal(r.sql("SELECT dollars FROM profiles WHERE user_id = 'u1'")[0]!.dollars, 90);
});

test("!give: a give waiting on the live check still pays when gifts are turned off and back on before the check answers", async (t) => {
  const { r, reply } = await liveGiveRoom(t, (room) => {
    setGiveSwitch(room, false);
    setGiveSwitch(room, true);
  });
  assert.match(reply, /^@alice gave \$10 to @bob\./);
  // alice's row exists: she was saved above.
  assert.equal(r.sql("SELECT dollars FROM profiles WHERE user_id = 'u1'")[0]!.dollars, 90);
});

test("storage: dollars and style dollars can't go negative, even by a direct write", async () => {
  const r = room({});
  await r.saveAll("alice");
  assert.throws(() => r.sql("UPDATE profiles SET dollars = -1 WHERE user_id = 'u1'"), /negative balance/);
  assert.throws(() => r.sql("UPDATE profiles SET style_dollars = -1 WHERE user_id = 'u1'"), /negative balance/);
  assert.equal(r.sql("SELECT dollars FROM profiles WHERE user_id = 'u1'")[0].dollars, 0);
});

test("storage: a room that starts on stored negative balances or an older profiles table ends with none negative", async () => {
  const sql = fakeSql();
  const start = () => new TestRoom(fakeCtx({ sql }), asEnv({ INTERNAL_SECRET: SECRET }));
  const r = start();
  await r.saveAll("alice", "bob");
  const money = () =>
    r.sql("SELECT dollars, style_dollars FROM profiles ORDER BY user_id").map((x) => [x.dollars, x.style_dollars]);
  r.sql("DROP TRIGGER profiles_money_nonneg_update");
  r.sql("UPDATE profiles SET dollars = -5, style_dollars = -7 WHERE user_id = 'u1'");
  r.sql("UPDATE profiles SET dollars = 9 WHERE user_id = 'u2'");
  // The room is marked from the start above: remove the mark so the next start runs the repair (a room without it).
  r.sql("DELETE FROM room_marks WHERE name = 'balance_triggers'");
  for (const run of ["first start", "second start"]) {
    start();
    assert.deepEqual(
      money(),
      [
        [0, 0],
        [9, 0],
      ],
      run,
    );
  }
  assert.throws(() => r.sql("UPDATE profiles SET dollars = -1 WHERE user_id = 'u1'"), /negative balance/);
  assert.throws(
    () => r.sql("INSERT INTO profiles (user_id, username, display_name, dollars) VALUES ('u8', 'h', 'h', -1)"),
    /negative balance/,
  );
  // A table from before style dollars: the column is added before the triggers that name it.
  r.sql("DROP TRIGGER profiles_money_nonneg_update");
  r.sql("DROP TRIGGER profiles_money_nonneg_insert");
  r.sql("ALTER TABLE profiles DROP COLUMN style_dollars");
  r.sql("DELETE FROM room_marks WHERE name = 'balance_triggers'");
  start();
  assert.deepEqual(money(), [
    [0, 0],
    [9, 0],
  ]);
  assert.throws(() => r.sql("UPDATE profiles SET style_dollars = -1 WHERE user_id = 'u1'"), /negative balance/);
});

test("storage: a room with both balance triggers doesn't rescan profiles on each start", () => {
  const sql: FakeSql = fakeSql();
  const run = sql.exec.bind(sql);
  let clamps = 0;
  sql.exec = (query: string, ...params: SQLInputValue[]) => {
    if (query.startsWith("UPDATE profiles SET dollars = MAX(")) clamps++;
    return run(query, ...params);
  };
  const start = () => new TestRoom(fakeCtx({ sql }), asEnv({ INTERNAL_SECRET: SECRET }));
  start();
  assert.equal(clamps, 1, "a new room clamps once, before its triggers exist");
  start();
  start();
  assert.equal(clamps, 1, "starts with both triggers skip the clamp");
  // One trigger gone: the next start clamps again and recreates it.
  sql.exec("DROP TRIGGER profiles_money_nonneg_insert");
  sql.exec("DELETE FROM room_marks WHERE name = 'balance_triggers'");
  sql.exec(
    "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses, last_seen, dollars) VALUES ('u9', 'n', 'n', '', '#ffffff', 'strike', 1000, 0, 0, 0, -4)",
  );
  start();
  assert.equal(clamps, 2);
  assert.deepEqual(sql.exec("SELECT dollars FROM profiles WHERE user_id = 'u9'").toArray(), [{ dollars: 0 }]);
  assert.throws(
    () =>
      sql.exec(
        "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses, last_seen, dollars) VALUES ('u8', 'h', 'h', '', '#ffffff', 'strike', 1000, 0, 0, 0, -1)",
      ),
    /negative balance/,
  );
});

test("alarm: a failing step doesn't stop a due duel's result line from posting", async (t) => {
  const tw = fakeTwitch(t);
  const r = await benchRoom(tw.env, { quick: true });
  await r.saveAll("alice", "bob");
  await r.reply("u1", "alice", "challenge", "bob");
  await r.reply("u2", "bob", "accept");
  const duel = r.completed();
  const advance = r.advance.bind(r);
  let failed = false;
  t.mock.method(r, "advance", (...args: Parameters<typeof advance>) => {
    if (!failed) {
      failed = true;
      throw new Error("forced alarm step failure");
    }
    return advance(...args);
  });
  t.mock.method(Date, "now", () => duel.revealAt + 1);
  tw.sent.length = 0;
  await r.alarm();
  assert.ok(failed, "the tick step ran and failed");
  assert.ok(
    tw.sent.some((m) => RESULT_LINE.test(String(m.message))),
    "the result line still posted",
  );
});

test("bot !rematch challenges the last opponent, saved with the profile; two !rematch start the duel", async (t) => {
  const r = await benchRoom({}, { quick: true });
  await r.saveAll("alice", "bob", "cara");
  const nobody = "alice, you have nobody to rematch yet. Start one: !fight @name";
  assert.equal(await r.reply("u1", "alice", "rematch"), nobody);
  await r.reply("u1", "alice", "challenge", "bob");
  assert.match(await r.reply("u2", "bob", "accept"), /^Fight on: alice \(\d+\) vs bob \(\d+\)!/);
  const rows = r.sql("SELECT user_id, last_opponent FROM profiles ORDER BY user_id");
  const opponents = rows.flatMap((x) => [x.user_id, x.last_opponent]);
  assert.deepEqual(opponents, ["u1", "u2", "u2", "u1", "u3", ""]);
  const cooling = /^Rematch in \d+ s! Catch your breath first\.$|^That fight is still playing on stream/;
  assert.match(await r.reply("u2", "bob", "rematch"), cooling);
  // A website save carries no opponent and must not clear it; the game state forgetting the players must not either.
  await r.save("u2", "bob", { color: "#445566" });
  r.edit((s) => {
    s.players = [];
    s.rematchLocks = [];
  });
  const realNow = Date.now;
  const clock = t.mock.method(Date, "now", () => realNow() + 60_000); // past the respawn and the stream reveal
  const named =
    "bob wants a rematch with @alice! @alice, type !rematch or !accept to fight, or !decline to back out within 60 s.";
  assert.equal(await r.reply("u2", "bob", "rematch", "cara"), named, "a name after !rematch is ignored");
  assert.equal(
    await r.reply("u3", "cara", "challenge", "alice"),
    "cara is in line to fight alice. The challenge goes out when the arena is ready (held 2 min). !decline leaves the line.",
  );
  // the Elo each had after their first duel
  const started = /^Fight on: bob \(\d+\) vs alice \(\d+\)! Watch the stream for the winner\.$/;
  assert.match(await r.reply("u1", "alice", "rematch"), started, "answering !rematch with !rematch starts it");
  clock.mock.restore();
  const logs = (await r.logs("command")).filter((x) => x.context.action !== "save");
  const reasons = logs.map((x) => x.context.reason).reverse();
  const want = ["no_previous_opponent", "challenge", "quick_duel", "rematch", "queued", "quick_duel"];
  assert.deepEqual(reasons.toSpliced(3, 1), want);
  assert.match(reasons[3], /^(rematch_cooldown|respawning)$/);
});

test("bot !ranks, !new, !fray, legacy hints and retired notices work even while duels are paused", async () => {
  const r = await benchRoom();
  const alice = (action: string, target = "") => r.reply("u1", "alice", action, target);
  // Nothing follows the link: Twitch would take it into the link.
  assert.equal(await alice("help"), `@alice, the arena's missing you! Make your fighter and join the fray: ${SITE}`);
  const emptyTop = `The arena has no champions yet! Gear up at ${SITE} and win a duel.`;
  assert.equal(await alice("top"), emptyTop);
  assert.equal(await r.line("u1", "alice", "!top"), `Use !ranks instead of !top. ${emptyTop}`);
  assert.equal(await r.line("u1", "alice", "!elo"), "!elo is retired. Use !ranks for the leaderboard.");
  assert.equal(await r.line("u1", "alice", "!look"), `!look is retired. See your fighter on ${SITE}`);
  await r.saveAll("alice", "bob", "cara");
  assert.equal(await alice("help"), `@alice, back to the fray! Your fighter and gear: ${SITE}`);
  r.sql("UPDATE profiles SET elo = 1040, wins = 3, losses = 1 WHERE user_id = 'u2'");
  r.sql("UPDATE profiles SET elo = 990, wins = 0, losses = 1 WHERE user_id = 'u3'");
  const top = `Top 3: 1. bob 1040 · 2. alice 1000 · 3. cara 990. Full list: ${SITE}#ranks`;
  assert.equal(await alice("top"), top);
  assert.equal(await r.line("u1", "alice", "!top"), `Use !ranks instead of !top. ${top}`);
  const release = `PixFray ${LATEST_RELEASE.version}: ${LATEST_RELEASE.name}. Every change: https://test.example/changelog/`;
  assert.equal(await alice("changelog"), release);
  assert.equal(await r.line("u1", "alice", "!changelog"), `!changelog is now !new. ${release}`);
  assert.equal((await r.logs("command"))[0].context.reason, "changelog");
});

test("!daily and !checkin share exactly one SQL award per live stream in both orders", async () => {
  const hint = "!checkin is now !daily. ";
  for (const words of [
    ["!checkin", "!daily"],
    ["!DAILY", "!CHECKIN"],
  ]) {
    const r = await benchRoom(DEV, { quick: true });
    await r.saveAll("alice");
    await r.cfg({ enabled: false });
    await r.devLive(true, "s1");
    const reward = `@alice checked in! +1 point, 1 point to spend at ${SITE}#upgrades`;
    const claimed = "@alice, you already checked in this stream (1-stream streak). Come back next stream!";
    for (const [i, word] of words.entries()) {
      const out = await r.say("u1", "alice", word);
      const reply = (word.toLowerCase() === "!checkin" ? hint : "") + (i === 0 ? reward : claimed);
      assert.deepEqual(out.replies, [reply], word);
      assert.equal(out.reply, reply);
      assert.deepEqual(r.sql("SELECT bonus_points, checkins, streak, last_stream FROM profiles"), [
        { bonus_points: 1, checkins: 1, streak: 1, last_stream: "dev-s1" },
      ]);
    }
    assert.deepEqual(
      (await r.logs("command")).slice(0, 2).map((x) => x.context.reason),
      ["already_checked_in", "checked_in"],
    );
  }
});

test("!checkin prefixes missing-fighter and offline replies; !daily stays clean", async () => {
  const r = await benchRoom(DEV, { quick: true });
  const hint = "!checkin is now !daily. ";
  assert.equal(await r.line("u1", "alice", "!checkin"), hint + noFighter("alice"));
  assert.equal(await r.line("u1", "alice", "!daily"), noFighter("alice"));
  await r.saveAll("alice");
  await r.devLive(false);
  const offline = "Check-ins open while nesszerra is live. See you next stream!";
  assert.equal(await r.line("u1", "alice", "!checkin"), hint + offline);
  assert.equal(await r.line("u1", "alice", "!daily"), offline);
  assert.equal(r.sql("SELECT checkins FROM profiles")[0].checkins, 0);
});

test("!checkin prefixes the Twitch failure reply without awarding points", async (t) => {
  const fake = helixRoom(t, true);
  const r = fake.r;
  assert.ok(r instanceof BotRoom);
  await r.connectChat("sub-bot");
  await r.saveAll("alice");
  fake.helix = () => new Response("down", { status: 503 });
  const error = "Couldn't reach Twitch to check the stream. Try again in a minute!";
  assert.equal(await r.line("u1", "alice", "!checkin"), "!checkin is now !daily. " + error);
  assert.equal(await r.line("u1", "alice", "!daily"), error);
  assert.deepEqual(r.sql("SELECT bonus_points, checkins FROM profiles"), [{ bonus_points: 0, checkins: 0 }]);
});

test("saved custom !checkin still wins, but both daily words reject new custom saves", async () => {
  const r = await benchRoom(DEV, { quick: true });
  await r.saveAll("alice");
  await r.devLive(true, "s1");
  r.sql(
    "INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES (?, ?, ?, ?)",
    "!checkin",
    "custom check-in ${count visits}",
    1,
    "mod",
  );
  const row = r.sql("SELECT * FROM bot_commands");
  assert.equal(await r.line("u1", "alice", "!checkin"), "custom check-in 1");
  assert.deepEqual(r.sql("SELECT * FROM bot_commands"), row);
  assert.equal(r.sql("SELECT value FROM bot_counters WHERE name = 'visits'")[0].value, 1);
  assert.equal(r.sql("SELECT checkins FROM profiles")[0].checkins, 0);
  for (const name of ["!checkin", "!daily"]) {
    assert.equal((await r.admin("saveCommand", { name, reply: "new reply" }, OWNER)).body.error, "command_name_taken");
  }
  assert.match(await r.line("u1", "alice", "!daily"), /^@alice checked in!/);
  assert.equal(r.sql("SELECT checkins FROM profiles")[0].checkins, 1);
  assert.equal(
    (await r.admin("saveCommand", { name: "!visit", oldName: "!checkin", reply: row[0].reply }, OWNER)).body.ok,
    true,
  );
  assert.equal(await r.line("u1", "alice", "!visit"), "custom check-in 2");
  assert.match(await r.line("u1", "alice", "!checkin"), /^!checkin is now !daily\. @alice, you already checked in/);
});

test("fake chat preserves a saved custom !checkin without granting a daily reward", async () => {
  const r = room(DEV, { quick: true });
  await r.saveAll("alice");
  await r.devLive(true, "s1");
  r.sql(
    "INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES (?, ?, ?, ?)",
    "!checkin",
    "custom check-in",
    1,
    "mod",
  );
  const out = (await r.devChat("u1", "alice", "!CHECKIN")).body;
  assert.deepEqual(out.replies, ["custom check-in"]);
  assert.equal(r.sql("SELECT checkins FROM profiles")[0].checkins, 0);
  const daily = (await r.devChat("u1", "alice", "!daily")).body;
  assert.equal(daily.reason, "checked_in");
  assert.match(daily.reply, /^@alice checked in!/);
  assert.equal(r.sql("SELECT checkins FROM profiles")[0].checkins, 1);
});

test("fake chat accepts both daily words, preserves reward JSON and offline test mode", async () => {
  for (const words of [
    ["!checkin", "!daily"],
    ["!DAILY", "!CHECKIN"],
  ]) {
    const r = room(DEV, { quick: true });
    const hint = "!checkin is now !daily. ";
    assert.equal((await r.devChat("u1", "alice", "!checkin")).body.reason, "no_fighter");
    await r.saveAll("alice");
    await r.devLive(false);
    for (const word of words) {
      const out = (await r.devChat("u1", "alice", word)).body;
      assert.deepEqual(out, {
        reason: "not_live",
        reply:
          (word.toLowerCase() === "!checkin" ? hint : "") +
          "Check-ins open while nesszerra is live. See you next stream!",
      });
    }
    await r.post("/checkin-test", { on: true, by: "Mod" });
    for (const word of words) {
      const out = (await r.devChat("u1", "alice", word)).body;
      const prefix = word.toLowerCase() === "!checkin" ? hint : "";
      assert.equal(out.reason, "checked_in");
      assert.deepEqual([out.test, out.points, out.streak, out.total, out.unspent], [true, 1, 1, 1, 1]);
      assert.equal(out.reply, prefix + "[Test, not saved] @alice would check in! +1 point, 1 point to spend.");
      assert.equal(r.sql("SELECT checkins FROM profiles")[0].checkins, 0);
      assert.equal(r.sql("SELECT COUNT(*) AS n FROM streams")[0].n, 0);
    }
    await r.devLive(true, "s1");
    for (const [i, word] of words.entries()) {
      const out = (await r.devChat("u1", "alice", word)).body;
      const prefix = word.toLowerCase() === "!checkin" ? hint : "";
      assert.equal(out.reason, i === 0 ? "checked_in" : "already_checked_in");
      assert.equal(out.streak, 1);
      if (i === 0) {
        assert.deepEqual([out.points, out.milestone, out.freeMiss, out.total, out.unspent], [1, false, false, 1, 1]);
        assert.equal(out.reply, prefix + "@alice checked in! +1 point, 1 point to spend.");
      } else
        assert.equal(
          out.reply,
          prefix + "@alice, you already checked in this stream (1-stream streak). Come back next stream!",
        );
      assert.deepEqual(r.sql("SELECT bonus_points, checkins, streak FROM profiles"), [
        { bonus_points: 1, checkins: 1, streak: 1 },
      ]);
    }
  }
});

test("daily words obey subscription, bot-off and the ordinary reply budget", async () => {
  const r = await benchRoom(DEV, { quick: true });
  await r.saveAll("alice");
  await r.devLive(true, "s1");
  for (const word of ["!daily", "!checkin"]) {
    assert.equal((await r.say("u1", "alice", word, { sub: "old-sub" })).reason, "unknown_subscription");
  }
  await r.cfg({ botEnabled: false });
  for (const word of ["!daily", "!checkin"]) {
    assert.equal((await r.say("u1", "alice", word)).reason, "bot_off");
  }
  assert.equal(r.sql("SELECT checkins FROM profiles")[0].checkins, 0);
  await r.cfg({ botEnabled: true });
  for (let i = 0; i < 13; i++) await r.line("u2", "bob", "!daily");
  const out = await r.say("u1", "alice", "!checkin");
  assert.equal(out.replies.length, 1);
  assert.match(out.reply, /^!checkin is now !daily\. @alice checked in!/);
  assert.equal((await r.say("u1", "alice", "!daily")).reason, "reply_limit");
  assert.equal(must(r.botReplies).length, 14);
  assert.equal(r.sql("SELECT checkins FROM profiles")[0].checkins, 1);
});

test("long legacy daily reward keeps its hint and final link below 480 characters", async () => {
  const r = await benchRoom(DEV, { quick: true });
  await r.saveAll("alice", "bob");
  await r.devLive(true, "s1");
  await r.line("u1", "alice", "!daily");
  r.sql("UPDATE profiles SET streak = 364, bonus_points = 999989 WHERE user_id = 'u1'");
  await r.devLive(true, "s2");
  await r.line("u2", "bob", "!daily");
  await r.devLive(true, "s3");
  const name = "a".repeat(25);
  const out = await r.say("u1", name, "!checkin");
  const reply = `!checkin is now !daily. @${name} checked in, 365 streams in a row! +11 points with a streak bonus (free miss used), 1000000 points to spend at ${SITE}#upgrades`;
  assert.deepEqual(out.replies, [reply]);
  assert.ok(reply.length <= 480, `${reply.length} characters`);
});

test("retired notices obey subscription, bot-off and the ordinary reply budget", async () => {
  const r = await benchRoom(DEV, { quick: true });
  await r.saveAll("alice", "bob");
  const words = ["!pet", "!stats", "!look", "!elo"];
  for (const word of words) {
    assert.equal((await r.say("u1", "alice", word, { sub: "old-sub" })).reason, "unknown_subscription", word);
  }
  await r.cfg({ botEnabled: false });
  for (const word of words) {
    assert.equal((await r.say("u1", "alice", word)).reason, "bot_off", word);
    assert.equal((await r.say("u1", "alice", `${word} @bob`)).reason, "bot_off", word);
  }
  await r.cfg({ botEnabled: true });
  for (let i = 0; i < 14; i++) assert.notEqual(await r.line("u2", "bob", "!ranks"), "");
  const capped = await r.say("u1", "alice", "!pet");
  assert.deepEqual([capped.reason, capped.reply, capped.replies], ["reply_limit", "", []]);
  assert.equal(must(r.botReplies).length, 14);
  r.botReplies = [];
  assert.equal(await r.line("u1", "alice", "!pet"), `!pet is retired. See your fighter on ${SITE}`);
});

test("custom rows win over legacy and retired words; retired names stay free", async () => {
  const r = await benchRoom(DEV, { quick: true });
  await r.saveAll("alice", "bob");
  for (const word of ["!pet", "!stats", "!look", "!elo"]) {
    const saved = await r.admin("saveCommand", { name: word, reply: `custom ${word}` }, OWNER);
    assert.equal(saved.body.ok, true, word);
    for (const line of [word, `${word} @bob`]) {
      r.commandCooldowns?.clear();
      assert.equal(await r.line("u1", "alice", line), `custom ${word}`, line);
    }
  }
  for (const name of ["!checkin", "!changelog", "!top", "!daily", "!new", "!ranks"]) {
    assert.equal((await r.admin("saveCommand", { name, reply: "x" }, OWNER)).body.error, "command_name_taken", name);
  }
  for (const [name, reply] of [
    ["!top", "custom top"],
    ["!changelog", "custom changelog"],
  ] as [string, string][]) {
    r.sql("INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES (?, ?, ?, ?)", name, reply, 1, "mod");
    r.commandCooldowns?.clear();
    assert.equal(await r.line("u1", "alice", name), reply, name);
  }
});

test("legacy hints keep their replies under 480 characters", async () => {
  const r = await benchRoom(DEV, { quick: true });
  const long = "a".repeat(25);
  await r.saveAll("alice", "bob", "cara", "dan");
  await r.save("u5", "erin");
  r.sql("UPDATE profiles SET display_name = ?", long);
  const top = await r.say("u1", "alice", "!top");
  assert.equal(top.replies.length, 1);
  assert.ok(top.reply.startsWith("Use !ranks instead of !top. "), top.reply);
  assert.ok(top.reply.length <= 480, `${top.reply.length} characters`);
  const release = await r.say("u1", "alice", "!changelog");
  assert.equal(release.replies.length, 1);
  assert.ok(release.reply.startsWith("!changelog is now !new. "), release.reply);
  assert.ok(release.reply.length <= 480, `${release.reply.length} characters`);
});

test("!daily: once per stream while live, streaks with one free miss a week, milestone bonus; points survive a rank reset", async () => {
  const r = await benchRoom(DEV, { quick: true });
  const say = (id: string, login: string) => r.reply(id, login, "checkin");
  assert.equal(await say("u1", "alice"), noFighter("alice"));
  await r.saveAll("alice", "bob");
  assert.deepEqual((await r.devLive(false)).body, { ok: true, live: false, streamId: "" });
  assert.equal(await say("u1", "alice"), "Check-ins open while nesszerra is live. See you next stream!");
  await r.devLive(true, "s1");
  const first = `@alice checked in! +1 point, 1 point to spend at ${SITE}#upgrades`;
  assert.equal(await say("u1", "alice"), first);
  const again = "@alice, you already checked in this stream (1-stream streak). Come back next stream!";
  assert.equal(await say("u1", "alice"), again);
  // Alice misses s4: the free miss keeps her streak. Missing s6 too, within the week, starts it over.
  for (const [stream, who, want] of [
    ["s2", ["u1", "alice"], "checked in, 2 streams in a row! +1 point, 2 points to spend at "],
    ["s3", ["u1", "alice"], "checked in, 3 streams in a row! +2 points with a streak bonus, 4 points to spend at "],
    ["s4", ["u2", "bob"], "@bob checked in! +1 point, 1 point to spend at "],
    ["s5", ["u1", "alice"], "checked in, 4 streams in a row! +1 point (free miss used), 5 points to spend at "],
    ["s6", ["u2", "bob"], "@bob checked in, 2 streams in a row! +1 point (free miss used), 2 points to spend at "],
    ["s7", ["u1", "alice"], "@alice checked in! +1 point, 6 points to spend at "],
  ] satisfies [string, [string, string], string][]) {
    await r.devLive(true, stream);
    const reply = await say(...who);
    assert.ok(reply.includes(want), stream + ": " + reply);
  }
  let p = await r.profile("u1");
  assert.deepEqual([p.bonus, p.checkins, p.streak, p.upgrades.points, p.upgrades.fromCheckins], [6, 5, 1, 6, 6]);
  assert.equal(r.player("u1").bonus, 6, "the next duel counts the new points");
  assert.equal((await r.logs("command"))[0].context.reason, "checked_in");
  // The points are spendable, and a rank reset keeps them.
  r.sql("UPDATE profiles SET wins = 3 WHERE user_id = 'u1'");
  const saved = (await r.save("u1", "alice", { stats: { power: 8, guard: 1 } })).body.profile;
  assert.deepEqual([saved.bonus, saved.checkins, saved.streak], [6, 5, 1], "the save answer keeps the streak");
  assert.equal((await r.save("u1", "alice", { stats: { power: 8, guard: 2 } })).body.error, "invalid_upgrades");
  await r.admin("resetRank", { userId: "u1" });
  p = await r.profile("u1");
  assert.deepEqual([p.wins, p.bonus, p.upgrades.points], [0, 6, 6]);
  // Mods tune it: no points per check-in and no streak bonus still count the streak. maxStatLevel takes 1 to 200.
  for (const patch of [{ checkinPoints: 4 }, { streakBonus: "yes" }, { maxStatLevel: 0 }, { maxStatLevel: 2.5 }]) {
    const key = Object.keys(patch)[0];
    assert.equal((await r.cfg(patch)).body.error, "invalid_config_" + key, key);
  }
  assert.equal((await r.cfg({ checkinPoints: 0, streakBonus: false })).status, 200);
  await r.devLive(true, "s8");
  assert.equal(await say("u1", "alice"), "@alice checked in, 2 streams in a row!", "no points, none to spend");
  // Long streaks give more at each milestone: +2 at 60 and +3 at 100.
  assert.equal((await r.cfg({ streakBonus: true })).status, 200);
  r.sql("UPDATE profiles SET streak = 59 WHERE user_id = 'u1'");
  await r.devLive(true, "s9");
  const sixty = "@alice checked in, 60 streams in a row! +2 points with a streak bonus.";
  assert.equal(await say("u1", "alice"), sixty);
  r.sql("UPDATE profiles SET streak = 99 WHERE user_id = 'u1'");
  await r.devLive(true, "s10");
  const hundred = "@alice checked in, 100 streams in a row! +3 points with a streak bonus, 2 points to spend at ";
  assert.equal(await say("u1", "alice"), `${hundred}${SITE}#upgrades`, "the link ends the line");
  assert.equal((await r.cfg({ maxStatLevel: 24 })).status, 200);
  assert.equal((await r.profile("u1")).upgrades.maxLevel, 24);
});

test("dollars: paid once per finished duel and hidden until the stream shows it; mod gifts; !wallet; !give and its limits", async (t) => {
  const tw = fakeTwitch(t);
  const r = await benchRoom({ ...DEV, ...tw.env }, { quick: true });
  // The bot's replies share one 30 s window (18 lines); this test sends more than that, so each command starts a fresh window.
  const quiet = () => {
    r.botReplies = [];
  };
  await r.saveAll("alice", "bob", "cara");
  const give = (target: string, amount?: string, [id, login] = ["u3", "cara"]) => (
    quiet(),
    r.reply(id, login, "give", target, amount === undefined ? {} : { amount })
  );
  const dollars = () =>
    Object.fromEntries(r.sql("SELECT username, dollars FROM profiles").map((x) => [x.username, x.dollars]));
  await r.reply("u1", "alice", "challenge", "bob");
  await r.reply("u2", "bob", "accept");
  const duel = r.completed();
  const [win, lose] = duel.winnerId === "u1" ? ["alice", "bob"] : ["bob", "alice"];
  const winId = win === "alice" ? "u1" : "u2";
  const paid = dollars();
  assert.deepEqual([paid[win], paid[lose], duel.paid], [5, 3, true], "paid in the same transaction as the result");
  // Until the stream has shown the fight, !wallet and the website show the old balance.
  const wallet = await r.reply("u1", "alice", "wallet");
  assert.equal(wallet, "@alice: $0 PixFray dollars, 0 upgrade points, 0-stream streak.");
  assert.equal((await r.profile("u1")).dollars, 0);
  const point = { stats: { power: 1, guard: 0, luck: 0 } };
  const early = (await r.save(winId, win, point)).body.error;
  assert.equal(early, "invalid_upgrades", "a save cannot spend (or reveal) a win the stream has not shown");
  const clock = t.mock.method(Date, "now", () => duel.revealAt + 1);
  assert.equal((await r.save(winId, win, point)).body.profile.stats.power, 1, "the point is spendable once shown");
  assert.equal(
    await r.reply(winId, win, "wallet"),
    `@${win}: $5 PixFray dollars (#1 richest here), 1 upgrade point, 0-stream streak.`,
  );
  r.advance("nesszerra", { type: "tick" }, Date.now());
  assert.deepEqual([dollars()[win], dollars()[lose]], [5, 3], "never paid twice");
  const loseId = winId === "u1" ? "u2" : "u1";
  assert.match(
    await r.reply(loseId, lose, "wallet"),
    /^@\w+: \$3 PixFray dollars \(#2 richest here\), /,
    "the loser is second",
  );
  clock.mock.restore();
  // A website save and a rank reset keep dollars.
  assert.equal((await r.save("u3", "cara")).body.profile.dollars, 0);
  const gift = (username: string, amount: number) => r.admin("giftDollars", { username, amount }, { actorName: "Mod" });
  const g = (await gift("@Cara", 50)).body;
  assert.deepEqual([g.ok, g.username, g.amount, g.dollars], [true, "cara", 50, 50]);
  for (const n of [0, 10_001]) assert.equal((await gift("cara", n)).body.error, "invalid_amount", `${n}`);
  assert.equal((await gift("nobody", 5)).status, 404);
  assert.equal((await gift("cara", -80)).body.dollars, 0, "taking back never goes below 0");
  await gift("cara", 50);
  assert.match((await r.logs("command"))[0].message, /^Mod gift 50 -> cara$/);
  await r.admin("resetRank", { userId: "u3" });
  assert.equal((await r.save("u3", "cara")).body.profile.dollars, 50, "a rank reset and a save keep dollars");
  // !give: usage, targets and the live check come first.
  assert.equal(await give("alice"), "Give who, and how much? Type !give @name 10, or !give @name all");
  assert.equal(await give("nobody", "5"), noRival("nobody"));
  assert.equal(await give("cara", "5"), "@cara, you can't give dollars to yourself!");
  assert.equal(await give("alice", "5", ["u9", "zed"]), noFighter("zed"));
  await r.devLive(false);
  assert.equal(await give("alice", "5"), "Giving opens while nesszerra is live. See you next stream!");
  await r.devLive(true, "s1");
  assert.equal(await give("alice", "5"), "@cara, finish 5 duels before giving dollars. You have 0 so far.");
  r.sql("UPDATE profiles SET wins = 3, losses = 2 WHERE user_id = 'u3'");
  assert.equal(await give("alice", "60"), "@cara, you only have $50.");
  const before = dollars().alice;
  assert.equal(await give("alice", "$30"), "@cara gave $30 to @alice. You have $20 left.");
  assert.deepEqual([dollars().cara, dollars().alice], [20, before + 30]);
  await gift("cara", 200);
  // No limit per stream: $220 in one stream, then "all" gives the rest.
  assert.equal(await give("alice", "190"), "@cara gave $190 to @alice. You have $30 left.");
  assert.equal(await give("alice", "ALL"), "@cara gave $30 to @alice. You have $0 left.");
  assert.equal(await give("alice", "all"), "@cara, you only have $0.", "nothing left to give");
  await gift("cara", 150);
  await r.devLive(true, "s2");
  const fresh = await give("bob", "10");
  assert.equal(fresh, "@cara gave $10 to @bob. You have $140 left.");
  const log = await r.logs("command");
  assert.deepEqual([log[0].context.reason, log[0].context.amount], ["given", 10]);
  // The dev chat (test site) answers like the bot would, once the room is off real chat (it refuses one that is on).
  await r.disconnect();
  const dev = async (text: string) => (quiet(), (await r.devChat("u3", "cara", text)).body.reply);
  assert.equal(
    await dev("!wallet"),
    "@cara: $140 PixFray dollars (#2 richest here), 3 upgrade points, 0-stream streak.",
  );
  assert.equal(await dev("!pay @bob 5"), "@cara gave $5 to @bob. You have $135 left.");
  // A wallet at the $1,000,000 cap: a gift that wouldn't fit is refused, and nobody loses dollars.
  await r.devLive(true, "s3");
  r.sql("UPDATE profiles SET dollars = 999990 WHERE user_id = 'u2'");
  assert.equal(await dev("!pay @bob 20"), "@bob can hold only $10 more.");
  assert.deepEqual([dollars().cara, dollars().bob], [135, 999990]);
  assert.equal(await dev("!pay @bob 10"), "@cara gave $10 to @bob. You have $125 left.");
  assert.equal(await dev("!pay @bob 1"), "@bob already holds the most dollars a fighter can.");
  await r.connectChat("sub-bot");
  // Mods tune it or turn !give off; payouts follow the config.
  assert.equal((await r.cfg({ winDollars: 101 })).body.error, "invalid_config_winDollars");
  assert.equal((await r.cfg({ giveEnabled: "no" })).body.error, "invalid_config_giveEnabled");
  assert.equal((await r.cfg({ giveEnabled: false, winDollars: 0, lossDollars: 1 })).status, 200);
  assert.equal(await give("bob", "5"), "Giving dollars is off on this channel.");
  await r.save("u4", "dan"); // alice and bob's duel is still hidden from chat
  await r.reply("u3", "cara", "challenge", "dan");
  await r.reply("u4", "dan", "accept");
  const second = must(r.state().duels.findLast((d) => d.status === "completed"));
  assert.deepEqual(Object.values(must(second.payout)), [1], "no win payout at 0; the loser gets 1");
});

test("a duel uses a live answer up to 5 minutes old at once and refreshes it behind; an offline or older one waits", async (t) => {
  const fake = helixRoom(t, true);
  const r = fake.r as BotRoom;
  r.lookupAccount = async () => 1; // old accounts: only the stream lookup is held below
  await r.connectChat("sub-bot");
  await r.saveAll("alice", "bob");
  await Promise.all(r.ctx.waited.splice(0));
  const live = { id: "s1", startedAt: 1 };
  const answer = (id: string) => Response.json({ data: [{ id, type: "live", started_at: "2026-10-04T10:00:00Z" }] });
  const streams = () => fake.calls.filter((u) => u.includes("/helix/streams?user_login=nesszerra")).length;
  let release: (res: Response) => void = () => {};
  const held = new Promise<Response>((done) => {
    release = done;
  });
  r.liveCache = { at: Date.now() - 120_000, stream: live };
  fake.helix = () => held; // Twitch hasn't answered: a command that waited would never reply
  await r.reply("u1", "alice", "challenge", "bob");
  assert.match(await r.reply("u2", "bob", "accept"), /Fight on: alice/);
  assert.equal(r.state().duels.find((d) => d.status === "completed")?.unrated, undefined, "still a live duel");
  release(answer("s2"));
  await Promise.all(r.ctx.waited.splice(0));
  assert.equal(streams(), 1, "both commands share one refresh");
  assert.equal(r.liveCache?.stream?.id, "s2");

  r.liveCache = { at: Date.now() - 120_000, stream: live };
  fake.helix = () => new Response("down", { status: 503 });
  assert.equal((await streamNews(r, "nesszerra", "!accept", Date.now()))?.id, "s1");
  await Promise.all(r.ctx.waited.splice(0));
  assert.equal(r.liveCache?.stream?.id, "s1", "a failed refresh keeps the answer");
  assert.ok((await r.logs("warn")).some((x) => /live check failed/.test(x.message)));

  fake.helix = () => answer("s3");
  for (const [stale, why] of [
    [{ at: Date.now() - 120_000, stream: null }, "offline: a stream may have started"],
    [{ at: Date.now() - 301_000, stream: live }, "live, but over 5 minutes old"],
  ] as const) {
    r.liveCache = stale;
    assert.equal((await streamNews(r, "nesszerra", "!accept", Date.now()))?.id, "s3", why);
  }
});

test("a save-time account lookup cut off by a restart leaves the age unchecked so the next command asks again", async (t) => {
  const fake = helixRoom(t, true);
  // helixRoom returns the base room type; the bot test needs BotRoom's methods.
  const r = fake.r as BotRoom;
  fake.helix = (url) =>
    url.includes("/helix/streams")
      ? Response.json({ data: [{ id: "s1", type: "live", started_at: "2026-10-04T10:00:00Z" }] })
      : Response.json({ data: [], pagination: {} });
  // Hold the save-time lookups forever, as an isolate cut off mid-lookup would.
  const looked: string[] = [];
  r.lookupAccount = (id) => {
    looked.push(id);
    return new Promise(() => {});
  };
  await r.saveAll("alice", "bob");
  await r.connectChat("sub-bot");
  // A new isolate: the in-memory map is gone, and Twitch now answers that both accounts are 2 days old.
  r.ageLookups = undefined;
  looked.length = 0;
  r.lookupAccount = async (id) => {
    looked.push(id);
    return Date.now() - 2 * 86_400_000;
  };
  await r.reply("u1", "alice", "challenge", "bob");
  assert.match(await r.reply("u2", "bob", "accept"), /under 7 days old/);
  assert.deepEqual(looked, ["u1", "u2"], "the next commands asked again instead of trusting checked_at");
  const duel = r.state().duels.findLast((d) => d.status === "completed");
  assert.equal(duel?.unrated, "new_account");
  const rows = r.sql("SELECT wins, losses, dollars FROM profiles ORDER BY user_id");
  assert.deepEqual(
    rows.map((x) => x.wins + x.losses + x.dollars),
    [0, 0],
  );
  assert.ok(Number(must(r.sql("SELECT account_checked_at AS at FROM profiles WHERE user_id = 'u1'")[0]).at) > 0);
});

test("a late background live refresh never overwrites a newer stream answer", async (t) => {
  const fake = helixRoom(t, true);
  // helixRoom returns the base room type; the bot test needs BotRoom's methods.
  const r = fake.r as BotRoom;
  r.lookupAccount = async () => 1; // old accounts
  await r.connectChat("sub-bot");
  await r.saveAll("alice", "bob");
  await Promise.all(r.ctx.waited.splice(0));
  const live = { id: "s1", startedAt: 1 };
  const answer = (id: string) => Response.json({ data: [{ id, type: "live", started_at: "2026-10-04T10:00:00Z" }] });
  let release: (res: Response) => void = () => {};
  const held = new Promise<Response>((done) => {
    release = done;
  });
  r.liveCache = { at: Date.now() - 120_000, stream: live };
  fake.helix = (url) => (url.includes("/helix/streams") ? held : Response.json({ data: [], pagination: {} }));
  await r.reply("u1", "alice", "challenge", "bob"); // starts the stale-cache refresh, held
  // A foreground live check (!checkin) stores a newer stream answer while the refresh is still pending.
  fake.helix = (url) => (url.includes("/helix/streams") ? answer("s2") : Response.json({ data: [], pagination: {} }));
  assert.match(await r.reply("u1", "alice", "checkin"), /checked in/);
  assert.equal(r.liveCache?.stream?.id, "s2");
  release(Response.json({ data: [] })); // the late refresh says offline
  await Promise.all(r.ctx.waited.splice(0));
  assert.equal(r.liveCache?.stream?.id, "s2", "the late offline refresh did not overwrite the newer answer");
  assert.match(await r.reply("u2", "bob", "accept"), /Fight on: alice/);
  assert.equal(r.state().duels.findLast((d) => d.status === "completed")?.unrated, undefined, "still a live duel");
});

test("!checkin asks Twitch whether the channel is live, keeps the answer a minute, and says try again when Twitch fails", async (t) => {
  const fake = helixRoom(t, true);
  const { calls } = fake;
  const r = fake.r as BotRoom;
  await r.connectChat("sub-bot");
  fake.helix = () => new Response("down", { status: 503 });
  const say = (id: string, login: string) => r.reply(id, login, "checkin");
  await r.saveAll("alice", "bob");
  assert.equal(await say("u1", "alice"), "Couldn't reach Twitch to check the stream. Try again in a minute!");
  assert.equal((await r.profile("u1")).bonus, 0);
  assert.equal((await r.devLive(true)).status, 404, "no pretend streams without the dev token");
  fake.helix = () => Response.json({ data: [{ id: "4242", type: "live", started_at: "2026-10-04T10:00:00Z" }] });
  assert.ok((await say("u1", "alice")).includes("@alice checked in! +1 point"));
  assert.match(await say("u2", "bob"), /^@bob checked in/);
  const lookups = calls.filter((u) => u.includes("/helix/streams?user_login=nesszerra")).length;
  assert.equal(lookups, 3, "the failed lookup was retried once and not cached; the live answer is");
  assert.equal(must(r.sql("SELECT stream_id FROM streams")[0]).stream_id, "4242");
});
