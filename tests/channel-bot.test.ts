// ChannelRoom tests: the chat bot's commands and lines.
// Run with: node --import ./tests/register.ts --test tests/channel-bot.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { defaultConfig } from "../server/game.ts";
import { botMessage } from "../server/eventsub.ts";
import { readCounts } from "../server/tracker.ts";
import { asEnv, fakeCtx, must } from "./fakes.ts";
import { shortWaits } from "./short-waits.ts";
import {
  SECRET,
  DEV,
  OWNER,
  TestRoom,
  chatter,
  room,
  sleep,
  benchRoom,
  botRoom,
  fakeTwitch,
  RESULT_LINE,
  type Extra,
} from "./channel-room.ts";

shortWaits();

test("chat bot: commands by the channel names get a reply; chat, other commands and other subscriptions get none", async () => {
  const r = await botRoom({}, "alice", "bob");
  assert.match(await r.line("u1", "alice", "!fray"), /staging\.example\/\?channel=nesszerra/);
  assert.equal(await r.line("u1", "alice", "!discord"), "", "another bot's command");
  const old = await r.line("u1", "alice", "!fray", { sub: "sub-old" });
  assert.equal(old, "", "a subscription the room no longer uses");
  assert.match(await r.line("u1", "alice", "!challenge @bob"), /bob/);
  await r.say("u2", "bob", "!ACCEPT");
  const settled = r.state().duels.some((d) => d.status === "completed");
  assert.ok(settled, "a quick duel through the bot");
  // Command replies stop BOT_RESERVED_LINES (4) short of the 18-line cap; 3 were sent above.
  const replies = [];
  for (let i = 0; i < 20; i++) replies.push(await r.line("u1", "alice", "!ranks"));
  assert.equal(replies.filter(Boolean).length, 11);
});

test("chat bot: a notification confirms a pending subscription", async () => {
  const r = room({ CHAT_BOT: "1" }, { quick: true });
  await r.connectChat("sub-bot", "webhook_callback_verification_pending");
  // A delivery without a bot id, subscription status or origin.
  const event = { ...chatter("u1", "alice"), message_id: "x1", message: { text: "!ranks" } };
  const delivery = { messageId: "p1", messageType: "notification", bot: true, timestamp: Date.now() };
  const reply = (await r.post("/eventsub", { ...delivery, subscription: { id: "sub-bot" }, event })).body.reply;
  assert.ok(reply);
  assert.equal(r.state().chat.connected, true);
});

test("style dollars: buy hats, cosmetics and build slots before dollars, never pets; !give can't move them; private like dollars", async () => {
  const r = await benchRoom(DEV, { quick: true });
  await r.saveAll("alice", "bob");
  const style = (userId: string, amount: number) => r.post("/dev-style", { userId, amount });
  const buy = async (kind: string, id = "") => {
    const { status, body } = await r.shop("u1", kind, id);
    return [status, body.error || body.reason, body.price, body.dollars, body.styleDollars];
  };
  assert.equal((await style("u9", 100)).status, 404, "no fighter, no style dollars");
  assert.equal((await style("u1", 100)).body.styleDollars, 100);
  assert.deepEqual(await buy("pet", "fox"), [409, "not_enough", 60, 0, 100], "style dollars never buy a pet");
  assert.deepEqual(await buy("hat", "wizard"), [200, "bought", 9, 0, 91]);
  assert.deepEqual(await buy("trail", "flames"), [200, "bought", 40, 0, 51]);
  assert.deepEqual(await buy("slot"), [409, "not_enough", 60, 0, 51], "$51 style is $9 short of a slot");
  await r.admin("giftDollars", { username: "alice", amount: 20 });
  assert.deepEqual(await buy("slot"), [200, "bought", 60, 11, 0], "style dollars first, then $9 of dollars");
  assert.deepEqual(await buy("pet", "fox"), [409, "not_enough", 60, 11, 0]);
  assert.equal((await style("u1", 30)).body.styleDollars, 30);
  const profile = await r.profile("u1");
  assert.deepEqual([profile.dollars, profile.styleDollars], [11, 30]);
  const wallet = await r.reply("u1", "alice", "wallet");
  assert.equal(
    wallet,
    "@alice: $11 PixFray dollars (#1 richest here), $30 style dollars, 0 upgrade points, 0-stream streak.",
  );
  assert.equal(await r.reply("u2", "bob", "wallet"), "@bob: $0 PixFray dollars, 0 upgrade points, 0-stream streak.");
  const balances = (await r.board()).map((p) => ["dollars", "styleDollars"].filter((k) => k in p));
  assert.deepEqual(balances, [[], []], "the public board shows neither balance");
  assert.equal((await r.board(true)).find((p) => p.userId === "u1").dollars, 11, "mods see dollars");
  const modStyle = (await r.board(true)).map((p) => ["styleDollars"].filter((k) => k in p));
  assert.deepEqual(modStyle, [[], []], "the board never sends styleDollars");
  // !give (and !pay) move dollars only: $11 is all alice can give, and her style dollars stay.
  await r.devLive(true, "s1");
  r.sql("UPDATE profiles SET wins = 3, losses = 2 WHERE user_id = 'u1'");
  assert.equal(await r.reply("u1", "alice", "give", "bob", { amount: "20" }), "@alice, you only have $11.");
  const given = await r.reply("u1", "alice", "give", "bob", { amount: "11" });
  assert.equal(given, "@alice gave $11 to @bob. You have $0 left.");
  const rows = r.sql("SELECT username, dollars, style_dollars FROM profiles ORDER BY username");
  const settled = rows.flatMap((x) => [x.username, x.dollars, x.style_dollars]);
  assert.deepEqual(settled, ["alice", 0, 30, "bob", 11, 0]);
  assert.equal((await style("u1", -1000)).body.styleDollars, 0, "taking style dollars back stops at 0");
});

test("chat bot: text commands from the admin page answer in chat, with counters, cooldowns and protected names", async () => {
  const r = await botRoom({});
  const admin = (action: string, payload: Extra) => r.admin(action, payload, OWNER);
  const save = (name: string, reply: string) => admin("saveCommand", { name, reply });
  assert.equal((await save("sens", "0.14 3600dpi")).body.ok, true);
  const saved = await save("!NT", "Nesszerra has tried $(count nt) times!");
  assert.deepEqual(saved.body.botCommands.counters, [{ name: "nt", value: 0 }], "a new counter starts at 0");
  assert.equal((await admin("setCounter", { name: "nt", value: 1 })).body.ok, true);
  assert.equal(await r.line("u1", "alice", "!sens"), "0.14 3600dpi");
  assert.equal(await r.line("u1", "alice", "!nt"), "Nesszerra has tried 2 times!");
  assert.equal(await r.line("u2", "bob", "!nt"), "", "global cooldown");
  assert.equal(await r.line("u1", "alice", "sens"), "", "needs the !");
  must(r.commandCooldowns).clear();
  assert.equal(await r.line("u2", "bob", "!NT now"), "Nesszerra has tried 3 times!");
  await save("hug", "${user} hugs ${touser} (${getcount nt})");
  assert.equal(await r.line("u1", "alice", "!hug @bob"), "alice hugs bob (3)");
  assert.equal((await r.say("u1", "alice", "!unknown")).reason, "not_command");
  // Names PixFray uses, and bad input, are refused.
  const taken = ["fray", "!give", "pay", "fight", "challenge", "accept"];
  for (const [name, reply, error] of [
    ...taken.map((name): [string, string, string] => [name, "x", "command_name_taken"]),
    ["a b", "x", "invalid_command_name"],
    ["x", "  ", "empty_command_reply"],
    ["sens", "dup", "command_exists"],
  ] satisfies [string, string, string][])
    assert.equal((await save(name, reply)).body.error, error, name);
  assert.equal((await admin("setCounter", { name: "nt", value: -1 })).body.error, "invalid_counter_value");
  // Edit with a rename, then delete; the admin page sees the list.
  assert.equal((await admin("saveCommand", { name: "sensitivity", reply: "0.15", oldName: "!sens" })).body.ok, true);
  const names = (await r.adminView()).botCommands.commands.map((c: { name: string }) => c.name);
  assert.deepEqual(names, ["!hug", "!nt", "!sensitivity"]);
  must(r.commandCooldowns).clear();
  assert.equal(await r.line("u1", "alice", "!sens"), "");
  assert.equal((await admin("deleteCommand", { name: "hug" })).body.botCommands.commands.length, 2);
  // A reply the cap would drop doesn't count or start the cooldown.
  must(r.commandCooldowns).clear();
  r.botReplies = Array(14).fill(Date.now());
  assert.equal((await r.say("u1", "alice", "!nt")).reason, "reply_limit");
  r.botReplies = [];
  assert.equal(await r.line("u1", "alice", "!nt"), "Nesszerra has tried 4 times!");
  // A reply that can outgrow a chat line saves with a warning and is cut at a word break.
  assert.equal(saved.body.warning, undefined);
  const long = (await save("long", "${user} ".repeat(10) + "x".repeat(300))).body;
  assert.deepEqual([long.ok, long.warning, long.longest, long.max], [true, "reply_may_be_cut", 560, 480]);
  const cut = await r.line("u3", "abcdefghijklmnopqrstuvwxy", "!long");
  assert.ok(cut.length <= 480 && cut.endsWith("abcdefghijklmnopqrstuvwxy…"), cut);
});

test("chat bot status: heard, sent and dropped replies, held-back replies and !fray debug for mods", async () => {
  const r = await botRoom({}, "alice");
  r.edit((s) => (s.config.reminderMin = 0)); // new channels start with the reminder on; this test checks it off
  const status = async () => (await r.adminView()).botStatus;
  assert.deepEqual((({ heardAt, sent, failed }) => [heardAt, sent, failed])(await status()), [0, 0, 0]);
  await r.say("u1", "alice", "!ranks");
  await r.post("/bot-sent", { results: [{ sent: true, reason: "" }] });
  await r.post("/bot-sent", { results: [{ sent: false, reason: "msg_duplicate" }] });
  const s = await status();
  assert.equal(s.heard, "alice !ranks");
  assert.ok(s.heardAt > 0 && s.sentAt > 0 && s.failedAt >= s.sentAt);
  const dup = "the same line twice within 30 s (msg_duplicate)";
  assert.deepEqual([s.sent, s.failed, s.failedReason, s.failedText], [1, 1, "msg_duplicate", dup]);
  assert.match((await r.logs("warn"))[0].message, /^bot reply dropped: the same line twice/);
  // !fray debug: broadcaster, mods and the bot get the status line; viewers get a no
  const line = await r.line("u2", "modmia", "!fray debug", { mod: true });
  const debug =
    /^PixFray debug: chat connected · last command alice !ranks \d+ s · replies 1 sent, 1 dropped \(last drop \d+ s: the same line twice within 30 s \(msg_duplicate\)\) · \d+\/18 replies in 30 s · reminder off$/;
  assert.match(line, debug);
  assert.match(await r.line("u1", "alice", "!fray debug"), /only the broadcaster or a mod/);
  // An old subscription's line, and the reply cap, are held back, noted and logged.
  const event = { chatter_user_id: "u1", chatter_user_login: "alice", message_id: "o1", message: { text: "!ranks" } };
  const old = { messageId: "old1", messageType: "notification", bot: true, botId: "u9", timestamp: Date.now() };
  await r.post("/eventsub", { ...old, subscription: { id: "sub-old" }, event });
  assert.equal((await status()).heldReason, "unknown_subscription");
  for (let i = 0; i < 20; i++) await r.say("u1", "alice", "!ranks");
  assert.equal((await status()).heldReason, "reply_limit");
  const warns = (await r.logs("warn")).map((x) => x.message);
  const held = (reason: string) => warns.filter((m) => m === "bot reply held back: " + reason).length;
  assert.equal(held("unknown_subscription"), 1);
  assert.equal(held("reply_limit"), 1, "once a minute per reason");
});

test("chat bot: !fray off / !fray on (broadcaster or mod) silences the whole bot; the admin page toggles it too", async () => {
  const r = await botRoom({}, "alice", "bob");
  assert.match(
    await r.line("u1", "alice", "!fray off"),
    /join the fray|back to the fray/,
    "a viewer gets the help line",
  );
  assert.equal(r.state().config.botEnabled, true);
  assert.match(await r.line("u2", "modmia", "!fray off", { mod: true }), /^PixFray bot is off: .*!fray on\.$/);
  const s = r.state();
  assert.equal(s.config.botEnabled, false);
  assert.deepEqual(r.dueResults(s, Date.now()), [], "no result lines while off");
  for (const text of ["!fray", "!challenge @bob", "!ranks", "!fray debug", "!fray on"])
    assert.equal(await r.line("u1", "alice", text), "", "silent for " + text);
  assert.equal(r.state().duels.length, s.duels.length, "no duel started");
  const now = r.state();
  assert.equal(r.reminderDue({ ...now, config: { ...now.config, reminderMin: 30 } }), 0, "no reminder while off");
  assert.match(await r.line("u2", "modmia", "!fray off", { mod: true }), /is off/, "off again just says so");
  const on = await r.line("owner1", "nesszerra", "!fray on");
  assert.match(on, /^PixFray bot is on\. Type !fray to play\.$/, "the broadcaster turns it back on");
  assert.match(await r.line("u1", "alice", "!challenge @bob"), /bob/);
  // the admin page's Rules switch is the same setting
  const cfg = (patch: Extra) => r.admin("config", { patch }, OWNER);
  assert.equal((await cfg({ botEnabled: false })).body.ok, true);
  assert.equal(await r.line("u2", "bob", "!fight"), "");
  assert.equal((await cfg({ botEnabled: "no" })).body.reason, "invalid_config_botEnabled");
  assert.equal((await cfg({ botEnabled: true })).body.ok, true);
  assert.notEqual(await r.line("u2", "bob", "!ranks"), "");
});

test("chat bot reminder: off at 0; on, it posts the !fray line as the bot each interval, only while live", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice");
  await r.say("u1", "alice", "!ranks"); // the room learns the bot (u9) and the channel (owner1)
  r.edit((s) => (s.config.reminderMin = 0));
  assert.equal(r.reminderDue(r.state()), 0, "off at 0");
  r.edit((s) => (s.config.reminderMin = 30));
  const due = r.reminderDue(r.state());
  assert.ok(due > Date.now() + 29 * 60000 && due <= Date.now() + 30 * 60000, "first one a full interval out");
  await r.scheduleAlarm(r.state());
  assert.ok(must(r.ctx.storage.alarm) <= due);
  // Offline: nothing posted, and it waits another interval.
  await r.devLive(false);
  await r.postReminder("nesszerra", due);
  assert.equal(tw.sent.length, 0);
  assert.equal(r.reminderDue(r.state(), due), due + 30 * 60000);
  // Live: one line from the bot in the channel, with this channel's names and link.
  await r.devLive(true);
  await r.postReminder("nesszerra", due + 30 * 60000);
  assert.equal(tw.sent.length, 1);
  assert.equal(readCounts(r)[0]?.counts.fray_reply, undefined, "the timed reminder is not a !fray reply");
  assert.deepEqual([tw.sent[0].broadcaster_id, tw.sent[0].sender_id], ["owner1", "u9"]);
  const reminder =
    /^The arena is open! Make your fighter and join the fray: https:\/\/staging\.example\/\?channel=nesszerra$/;
  assert.match(tw.sent[0].message, reminder);
  await r.postReminder("nesszerra", due + 30 * 60000 + 1000);
  assert.equal(tw.sent.length, 1, "not again until the next interval");
  // Duels paused: the line doesn't say the arena is open.
  r.edit((s) => (s.config.enabled = false));
  await r.postReminder("nesszerra", due + 60 * 60000);
  assert.equal(tw.sent[1].message, "Make your fighter and join the fray: https://staging.example/?channel=nesszerra");
  // Turned off, or the bot disconnected: nothing due.
  r.edit((s) => (s.config.reminderMin = 0));
  assert.equal(r.reminderDue(r.state()), 0);
});

test("stats: fray_reply counts !fray help replies that went out, not !fray on/off/debug or held-back lines", async () => {
  const r = await botRoom({}, "alice");
  r.edit((s) => (s.config.reminderMin = 0));
  assert.match(await r.line("u1", "alice", "!fray"), /back to the fray/);
  assert.equal(readCounts(r)[0]?.counts.fray_reply, 1);
  await r.line("u1", "alice", "!fray");
  await r.line("u2", "modmia", "!fray debug", { mod: true });
  await r.line("u2", "modmia", "!fray off", { mod: true });
  await r.line("u2", "modmia", "!fray on", { mod: true });
  assert.equal(readCounts(r)[0]?.counts.fray_reply, 2, "only the two help replies counted");
  // Fill the command share of the 30 s cap; a !fray reply the cap holds back isn't counted.
  for (let i = 0; i < 20; i++) await r.line("u1", "alice", "!ranks");
  assert.equal(await r.line("u1", "alice", "!fray"), "");
  assert.equal(readCounts(r)[0]?.counts.fray_reply, 2, "a reply the cap held back isn't a reply");
});

test("stats: new_chatter_fighter counts a first-time fighter saved on a chatter's first stream only", async () => {
  const r = room({}, { quick: true });
  const sentry = (id: string, login: string, streams: number) =>
    r.sql(
      "INSERT INTO sentry_chatters (user_id, login, first_seen_at, last_seen_at, streams_seen, last_stream_id, messages) VALUES (?, ?, 1, 1, ?, 's1', 1)",
      id,
      login,
      streams,
    );
  sentry("u1", "alice", 1);
  sentry("u2", "bob", 2);
  assert.equal((await r.save("u1", "alice")).status, 200);
  assert.equal(readCounts(r)[0]?.counts.new_chatter_fighter, 1);
  await r.save("u1", "alice", { displayName: "Alice" }); // an edit, not a first-time fighter
  await r.save("u2", "bob"); // a chatter back on a later stream
  await r.save("u3", "cara"); // never chatted: no sentry row
  assert.equal(readCounts(r)[0]?.counts.new_chatter_fighter, 1, "only the first-stream first-time save counted");
});

test('chat bot: an unanswered challenge gets a "challenge expired" line, from the alarm or the next command, once', async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  const expire = () =>
    r.edit((s) => {
      for (const d of s.duels) if (d.status === "pending") d.expiresAt = Date.now() - 1;
    });
  // The alarm notices it: the bot posts the line itself, and it counts as a sent reply.
  assert.match(await r.line("u1", "alice", "!challenge @bob"), /alice challenges @bob/);
  expire();
  await r.alarm();
  const expired = "Challenge expired: @bob didn't answer alice within 60 s. alice, try again with !fight @bob";
  const posted = tw.sent.map((m) => [m.sender_id, m.message]);
  assert.deepEqual(posted, [["u9", expired]]);
  assert.equal((await r.adminView()).botStatus.sent, 1);
  await r.alarm();
  assert.equal(tw.sent.length, 1, "said once");
  // A later command notices it first: the line comes before that command's reply, and the alarm doesn't repeat it.
  await r.say("u1", "alice", "!challenge @bob");
  expire();
  const late = await r.say("u2", "bob", "!accept");
  assert.match(late.replies[0], /^Challenge expired: @bob didn't answer alice/);
  assert.match(late.replies[1], /nobody has challenged you yet/);
  await r.alarm();
  assert.equal(tw.sent.length, 1);
});

test("chat bot: after the stream has played a duel, the bot says who won, the Elo change and the pay, once", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  await r.say("u1", "alice", "!challenge @bob");
  assert.match((await r.say("u2", "bob", "!accept")).replies.join(" "), /Watch the stream for the winner/);
  const duel = r.completed();
  assert.ok(duel.revealAt > Date.now());
  await r.scheduleAlarm(r.state());
  assert.ok(must(r.ctx.storage.alarm) <= duel.revealAt + 1, "the alarm wakes for the reveal");
  await r.alarm();
  assert.equal(tw.sent.length, 0, "nothing before the stream has shown it");
  r.edit((s) => (must(s.duels.find((d) => d.id === duel.id)).revealAt = Date.now() - 1));
  await r.alarm();
  const [w, l] = duel.winnerId === "u1" ? ["alice", "bob"] : ["bob", "alice"];
  assert.equal(tw.sent.length, 1);
  // the default pay: $5 for the win, $3 for the loss
  const elo = (who: string, sign: string, pay: number) => `${who} \\d+ Elo \\(${sign}\\d+, \\+\\$${pay}\\)`;
  // the opening names both fighters and the duel's moment ("came back", "in one blow", ...)
  const result = `^(?:Upset! )?${w} [^!]*${l}[^!]*! ${elo(w, "\\+", 5)}, ${elo(l, "-", 3)}\\.$`;
  assert.match(tw.sent[0].message, new RegExp(result));
  await r.alarm();
  assert.equal(tw.sent.length, 1, "said once");
});

test("chat bot: a result line survives a full reply cap, a Twitch outage, a missed alarm and an alarm error", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob", "cara");
  const reveal = () =>
    r.edit((s) => {
      for (const d of s.duels) if ((d.revealAt ?? 0) > Date.now()) d.revealAt = Date.now() - 1;
    });
  const duel = async ({ shown = true } = {}) => {
    await r.say("u1", "alice", "!challenge @bob");
    await r.say("u2", "bob", "!accept");
    r.rested();
    if (shown) reveal();
  };
  const results = () => tw.sent.filter((m) => RESULT_LINE.test(m.message)).length;
  // A viewer spamming commands fills only the command share of the cap; the result still goes out.
  await duel({ shown: false });
  for (let i = 0; i < 20; i++) await r.say("u3", "cara", "!ranks");
  assert.equal(r.botStatus().heldReason, "reply_limit", "commands hit their share of the cap");
  reveal();
  await r.alarm();
  assert.equal(results(), 1, "the reserved lines carry the result");
  // Twitch down: the line stays due and the alarm comes back within seconds, then it goes out once.
  r.botReplies = [];
  tw.down = true;
  await duel();
  await r.alarm();
  assert.equal(results(), 1);
  assert.ok(must(r.ctx.storage.alarm) <= Date.now() + 5000, "retried soon");
  tw.down = false;
  await r.alarm();
  assert.equal(results(), 2);
  await r.alarm();
  assert.equal(results(), 2, "once");
  // The alarm never ran: the next command posts the result before its own reply.
  await duel();
  const before = tw.sent.length;
  await r.say("u1", "alice", "!ranks"); // cara has used up her commands for this minute (server/chat-budget.ts)
  assert.equal(results(), 3);
  assert.match(tw.sent[before].message, RESULT_LINE);
  // An error inside the alarm is logged and the next alarm is still set.
  const real = r.postReminder;
  r.postReminder = async () => {
    throw new Error("boom");
  };
  await duel();
  r.ctx.storage.alarm = null;
  await r.alarm();
  r.postReminder = real;
  assert.equal(results(), 4, "results go out before the failing step");
  assert.match((await r.logs("room"))[0].message, /^boom$/);
  assert.ok(r.ctx.storage.alarm, "the alarm is set again");
});

test("chat bot: a queued fight's turn opens after the result line, and its call line follows", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob", "cara");
  assert.match(await r.line("u1", "alice", "!challenge @bob"), /^alice challenges @bob!/);
  assert.equal(
    await r.line("u3", "cara", "!challenge @bob"),
    "cara is in line to fight bob. The challenge goes out when the arena is ready (held 2 min). !decline leaves the line.",
  );
  assert.match((await r.say("u2", "bob", "!accept")).reply, /^Fight on:/);
  await r.alarm();
  assert.equal(tw.sent.length, 0, "nothing while the result is hidden and the fight waits in line");
  r.edit((s) => {
    for (const d of s.duels) if (d.revealAt !== undefined) d.revealAt = Date.now() - 1;
    for (const p of s.players) if (p.respawnAt > 0) p.respawnAt = Date.now() - 1;
  });
  await r.alarm();
  assert.equal(tw.sent.length, 2);
  assert.match(tw.sent[0].message, RESULT_LINE);
  assert.equal(
    tw.sent[1].message,
    "@bob, cara's fight is up! Type !accept to fight or !decline to back out within 60 s.",
  );
  await r.alarm();
  assert.equal(tw.sent.length, 2, "said once");
});

test("chat bot: a fight that runs out of time in line is said once, and leaving the line says nothing more", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob", "cara");
  const expire = () =>
    r.edit((s) => {
      for (const d of s.duels) d.expiresAt = Date.now() + 60_000;
      for (const e of s.queue) e.expiresAt = Date.now() - 1;
    });
  const LINE = "@cara, your fight with alice timed out after 2 min in line. Try again with !fight @alice";
  await r.line("u1", "alice", "!challenge @bob");
  assert.match(await r.line("u3", "cara", "!challenge @alice"), /^cara is in line/);
  const wake = must(r.state().queue[0]).expiresAt;
  r.edit((s) => {
    for (const d of s.duels) d.expiresAt = Date.now() + 600_000;
  });
  await r.alarm();
  assert.equal(tw.sent.length, 0, "nothing while it waits");
  assert.ok(must(r.ctx.storage.alarm) <= wake, "the alarm is set for the 2 minutes");
  expire();
  await r.alarm();
  await r.alarm();
  assert.deepEqual(
    tw.sent.map((m) => m.message),
    [LINE],
    "said once",
  );
  // !decline takes it out of the line, so no timeout line follows
  assert.match(await r.line("u3", "cara", "!challenge @alice"), /^cara is in line/);
  assert.equal(await r.line("u3", "cara", "!decline"), "cara is out of the fight line.");
  expire();
  await r.alarm();
  assert.equal(tw.sent.length, 1);
});

test("chat bot: a page read that notices a timeout first leaves its line to the alarm, said once", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob", "cara");
  const texts = () => tw.sent.map((m) => m.message);
  await r.line("u1", "alice", "!challenge @bob");
  await r.line("u3", "cara", "!challenge @alice");
  r.edit((s) => {
    for (const e of s.queue) e.expiresAt = Date.now() - 1;
  });
  await r.call("/state");
  assert.equal(r.state().queue.length, 0, "the read dropped the entry");
  assert.deepEqual(texts(), []);
  assert.ok(must(r.ctx.storage.alarm) <= Date.now() + 1000, "the alarm is set for now");
  await r.alarm();
  assert.match(must(texts()[0]), /^@cara, your fight with alice timed out/);
  // the same for a challenge that ran out
  r.edit((s) => {
    for (const d of s.duels) d.expiresAt = Date.now() - 1;
  });
  await r.call("/state");
  await r.alarm();
  assert.equal(tw.sent.length, 2);
  assert.match(must(texts()[1]), /^Challenge expired: @bob didn't answer alice/);
  await r.alarm();
  assert.equal(tw.sent.length, 2, "each said once");
  assert.equal(r.unsaidSince, undefined);
  assert.ok((r.ctx.storage.alarm ?? Infinity) > Date.now() + 1000, "no alarm loop");
});

test("chat bot: the reply cap holds a queued turn, and the alarm retries it soon", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob", "cara");
  await r.line("u1", "alice", "!challenge @bob");
  await r.line("u3", "cara", "!challenge @bob");
  await r.line("u2", "bob", "!decline");
  r.botReplies = Array(13).fill(Date.now());
  await r.alarm();
  assert.equal(r.state().duels.filter((d) => d.status === "pending").length, 0, "no challenge opened under the cap");
  assert.equal(tw.sent.length, 0, "no call line under the cap");
  assert.ok(must(r.ctx.storage.alarm) >= Date.now() + 4000, "the turn retries in 5 s");
  r.advance("nesszerra", { type: "tick" }, Date.now());
  assert.equal(r.state().duels.filter((d) => d.status === "pending").length, 0, "a plain tick opens nothing");
  r.botReplies = [];
  await r.alarm();
  assert.equal(tw.sent.length, 1);
  assert.equal(
    tw.sent[0].message,
    "@bob, cara's fight is up! Type !accept to fight or !decline to back out within 60 s.",
  );
  await r.alarm();
  assert.equal(tw.sent.length, 1, "said once");
});

test("chat bot: !fight challenges, !accept accepts, and a bare !fight never accepts", async () => {
  const r = await botRoom({}, "alice", "bob");
  assert.match(await r.line("u1", "alice", "!fight @bob"), /^alice challenges @bob! @bob, type !accept to fight/);
  assert.equal(
    await r.line("u2", "bob", "!fight"),
    "@bob, type !accept to fight alice or !decline to back out.",
    "a bare !fight with a challenge to bob names the answer",
  );
  assert.equal(
    r.state().duels.filter((d) => d.status === "pending").length,
    1,
    "the bare !fight leaves the challenge open",
  );
  assert.match(await r.line("u2", "bob", "!ACCEPT"), /^Fight on: alice \(\d+\) vs bob \(\d+\)!/);
});

test("chat bot: a bare !fight with no challenge to the viewer keeps the name prompt", async () => {
  const r = await botRoom({}, "alice", "bob");
  assert.equal(await r.line("u2", "bob", "!fight"), "Challenge who? Name your rival: !fight @name");
  assert.match(await r.line("u1", "alice", "!fight @bob"), /^alice challenges @bob!/);
  // alice challenged bob, so the open challenge is from alice, not to her
  assert.equal(await r.line("u1", "alice", "!fight"), "Challenge who? Name your rival: !fight @name");
});

test("chat bot, botCompact on: short !fight, !accept, result, !wallet, !daily, !fray and reminder lines", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  await r.devLive(true, "s1");
  assert.equal((await r.cfg({ botCompact: true })).body.ok, true);
  assert.equal(await r.line("u1", "alice", "!fight @bob"), "@bob, alice wants a fight: !accept or !decline (60 s)");
  assert.equal(await r.line("u2", "bob", "!accept"), "Fight on: alice vs bob!");
  const duel = r.completed();
  await r.scheduleAlarm(r.state());
  r.edit((s) => (must(s.duels.find((d) => d.id === duel.id)).revealAt = Date.now() - 1));
  await r.alarm();
  const [w, l] = duel.winnerId === "u1" ? ["alice", "bob"] : ["bob", "alice"];
  assert.equal(tw.sent.length, 1);
  assert.match(tw.sent[0].message, new RegExp("^" + w + " beat " + l + "! \\+\\d+ Elo, \\+\\$5$"));
  assert.match(
    await r.line("u1", "alice", "!wallet"),
    /^@alice: \$\d+(, \$\d+ style)?, \d+ points?, \d+-stream streak$/,
  );
  assert.equal(await r.line("u1", "alice", "!daily"), "@alice checked in! +1 point");
  const site = "https://staging.example/?channel=nesszerra";
  assert.equal(await r.line("u1", "alice", "!fray"), `@alice, your fighter: ${site}`);
  assert.equal(await r.line("u7", "newbie", "!fray"), `@newbie, join the fray: ${site}`);
  r.edit((s) => (s.config.reminderMin = 30));
  const due = r.reminderDue(r.state());
  const sent = tw.sent.length;
  await r.postReminder("nesszerra", due);
  assert.deepEqual(
    tw.sent.slice(sent).map((m) => m.message),
    [`Join the fray: ${site}`],
  );
});

test("new channels start at 15 and 30 min and keep them; a room first visited before that stays at 30 and 0", async () => {
  const timers = (r: TestRoom) => [r.state().config.lootEveryMin, r.state().config.reminderMin];
  const fresh = new TestRoom(fakeCtx(), asEnv({ INTERNAL_SECRET: SECRET }));
  await fresh.adminView(); // writes config_history, but no game_state row
  fresh.stateCache = undefined;
  assert.deepEqual(timers(fresh), [15, 30]);
  const old = new TestRoom(fakeCtx(), asEnv({ INTERNAL_SECRET: SECRET }));
  old.sql(
    "INSERT INTO config_history (version, config, actor_id, actor_name, at, note) VALUES (1, ?, 'system', '', 1, 'initial')",
    JSON.stringify({ ...defaultConfig(), botCompact: undefined }),
  );
  assert.deepEqual(timers(old), [30, 0]);
});

test("chat bot, botCompact on: the expired challenge line is short", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  assert.equal((await r.cfg({ botCompact: true })).body.ok, true);
  assert.equal(await r.line("u1", "alice", "!fight @bob"), "@bob, alice wants a fight: !accept or !decline (60 s)");
  r.edit((s) => {
    for (const d of s.duels) if (d.status === "pending") d.expiresAt = Date.now() - 1;
  });
  await r.alarm();
  assert.deepEqual(
    tw.sent.map((m) => m.message),
    ["@bob didn't answer alice in 60 s."],
  );
});

test("chat bot: !challenge and !duel are hidden aliases; !top is a legacy hint and a custom row wins", async () => {
  const r = await botRoom({}, "alice", "bob");
  assert.match(await r.line("u1", "alice", "!challenge @bob"), /^alice challenges @bob!/);
  assert.equal(
    await r.line("u2", "bob", "!duel"),
    "@bob, type !accept to fight alice or !decline to back out.",
    "a bare !duel with a challenge to bob names the answer",
  );
  assert.match(await r.line("u2", "bob", "!accept"), /^Fight on: alice \(\d+\) vs bob \(\d+\)!/);
  assert.match(await r.line("u1", "alice", "!top"), /^Use !ranks instead of !top\. Top \d: /);
  assert.equal(await r.line("u1", "alice", "!elo @bob,"), "!elo is retired. Use !ranks for the leaderboard.");
  // A saved custom !top row wins over the legacy word.
  r.sql(
    "INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES (?, ?, ?, ?)",
    "!top",
    "custom top",
    1,
    "mod",
  );
  assert.equal(await r.line("u1", "alice", "!top"), "custom top");
});

test("!checkin does not count a win the stream has not shown yet", async () => {
  const r = await botRoom(DEV, "alice", "bob");
  await r.devLive(true, "s1");
  await r.say("u1", "alice", "!challenge @bob");
  await r.say("u2", "bob", "!accept");
  const d = r.completed();
  assert.ok(d.revealAt > Date.now());
  const [id, login] = d.winnerId === "u1" ? ["u1", "alice"] : ["u2", "bob"];
  assert.match(await r.line(id, login, "!checkin"), / 1 point to spend /, "the hidden win is not counted");
});

test("debug bot: a challenge aimed at the bot is fought back, !fray spar challenges you; off without BOT_DEBUG", async () => {
  const r = await botRoom({ BOT_DEBUG: "1" }, "alice", "pixbot");
  await r.devLive(false);
  const fought = await r.say("u1", "alice", "!challenge @pixbot");
  assert.equal(fought.replies.length, 2);
  assert.match(fought.replies[0], /alice challenges @pixbot/);
  assert.match(fought.replies[1], /Fight on: alice vs pixbot/);
  assert.ok(r.state().duels.some((d) => d.status === "completed" && d.a === "u1" && d.b === "u9"));
  await sleep(10);
  r.rested();
  r.edit((s) => s.duels.forEach((d) => (d.revealAt = 0)));
  const spar = await r.say("u1", "alice", "!fray spar");
  assert.deepEqual(spar.replies.length, 1);
  assert.match(spar.reply, /pixbot challenges @alice/);
  assert.ok(r.state().duels.some((d) => d.status === "pending" && d.a === "u9" && d.b === "u1"));
  assert.match(await r.line("u9", "pixbot", "!fray spar"), /can't spar with itself/);

  const plain = await botRoom({ BOT_LOGIN: "pixbot" }, "alice", "pixbot");
  // Without BOT_DEBUG the bot account is a fixed fighter: a challenge on it is an unrated quick duel. It is still refused as a wallet.
  const once = await plain.say("u1", "alice", "!challenge @pixbot");
  assert.match(once.reply, /^Fight on: alice vs PixFray bot! /);
  assert.deepEqual(
    plain.state().duels.map((d) => [d.status, d.unrated]),
    [["completed", "bot"]],
    "one unrated bot fight",
  );
  assert.match(await plain.line("u1", "alice", "!fray spar"), /back to the fray/, "spar is just the help reply");
});

test("chat bot: !fight on the bot is an instant unrated quick duel, logged as quick_duel, and writes no profile for the bot", async () => {
  const r = await botRoom({ BOT_LOGIN: "pixfray" }, "alice");
  const fought = await r.say("u1", "alice", "!fight @pixfray");
  assert.equal(
    fought.reply,
    "Fight on: alice vs PixFray bot! Watch the stream for the winner. Just for fun (PixFray bot): no Elo or dollars.",
  );
  const [command] = await r.logs("command");
  assert.equal(command?.context.reason, "quick_duel");
  assert.equal(r.state().duels.find((d) => d.status === "completed")?.unrated, "bot");
  assert.deepEqual(r.sql("SELECT user_id FROM profiles WHERE user_id = 'u9'"), [], "the bot has no profile row");
  assert.ok(
    !(await r.logs("warn")).some((l) => /not saved/.test(l.message)),
    "no profile-not-saved warning after the bot fight",
  );
  const dollars = r.sql("SELECT dollars FROM profiles WHERE user_id = 'u1'");
  assert.equal(dollars.length, 1, "the viewer has a saved profile to pay from");
  const give = await r.line("u1", "alice", "!give @pixfray 5");
  assert.equal(give, "The bot doesn't take dollars. Give them to a rival!");
  assert.deepEqual(r.sql("SELECT dollars FROM profiles WHERE user_id = 'u1'"), dollars, "nothing paid to the bot");
  assert.deepEqual(r.sql("SELECT user_id FROM profiles WHERE user_id = 'u9'"), [], "still no bot profile row");
});

test("debug bot on the real login: !fight @pixfray is one bot fight, the saved bot row is left alone, and !fray spar still works", async () => {
  const r = await botRoom({ BOT_DEBUG: "1", BOT_LOGIN: "pixfray" }, "alice", "pixfray");
  await r.devLive(false);
  const before = r.sql("SELECT elo, wins, losses FROM profiles WHERE user_id = 'u9'");
  const fought = await r.say("u1", "alice", "!fight @pixfray");
  assert.match(fought.reply, /^Fight on: alice vs /);
  assert.equal(r.state().duels.filter((d) => d.status === "completed").length, 1, "one fight");
  assert.deepEqual(r.sql("SELECT elo, wins, losses FROM profiles WHERE user_id = 'u9'"), before, "bot row unchanged");
  await sleep(10);
  r.rested();
  r.edit((s) => s.duels.forEach((d) => (d.revealAt = 0)));
  const spar = await r.say("u1", "alice", "!fray spar");
  assert.match(spar.reply, /pixfray challenges @alice/);
});

test("debug bot: the real bot login (pixfray, a known chat bot) still plays every e2e step on the test site", async (t) => {
  const r = await botRoom({ BOT_DEBUG: "1" }, "alice", "bob", "pixfray");
  await r.devLive(false);
  const run = await r.say("u1", "alice", "!fray e2e", { mod: true });
  assert.match(run.replies[0], /^PixFray e2e, pixfray vs alice: 14 of 14 steps passed\.$/);
  // Outside the bot's own commands, a chat line from pixfray is still ignored.
  const open = () => r.state().duels.filter((d) => d.status === "pending").length;
  const before = open();
  const realNow = Date.now;
  t.mock.method(Date, "now", () => realNow() + 60_000); // past the reveal of the run's last fight
  await r.say("u9", "pixfray", "!challenge @bob");
  assert.equal(open(), before, "pixfray's own typed !challenge opens no duel");
});

test("debug bot: !fray e2e plays every command once against the asker and posts which steps passed", async () => {
  const r = await botRoom({ BOT_DEBUG: "1" }, "alice", "pixbot");
  await r.devLive(false);
  assert.match(await r.line("u1", "alice", "!fray e2e"), /only the broadcaster or a mod/);
  const run = await r.say("u1", "alice", "!fray e2e", { mod: true });
  assert.match(run.replies[0], /^PixFray e2e, pixbot vs alice: 14 of 14 steps passed\.$/);
  const detail = run.replies.slice(1).join(" · ");
  assert.doesNotMatch(detail, /FAIL/);
  assert.match(detail, /daily ok \(not_live\)/);
  assert.match(detail, /accept by alice ok \(quick_duel\)/);
  assert.ok(run.replies.every((line: string) => line.length <= 480));
  const open = r.state().duels.filter((d) => d.status === "pending" || d.status === "active");
  assert.equal(open.length, 0, "the run leaves no open duel");
  // Right after, the pair is still in its cooldown: the run stops at the first challenge and says so.
  const again = await r.say("u1", "alice", "!fray e2e", { mod: true });
  assert.match(again.replies[0], /stopped early/);
  assert.match(again.replies.slice(1).join(" "), /FAIL fight @alice/);
  // The bot account names an opponent; nobody needs a fighter it doesn't have.
  for (const [id, login, text, reply] of [
    ["u9", "pixbot", "!fray e2e", /name the opponent/],
    ["u9", "pixbot", "!fray e2e @nobody", /@nobody has no saved fighter/],
    ["owner1", "nesszerra", "!fray e2e", /@nesszerra has no saved fighter/],
  ] satisfies [string, string, string, RegExp][])
    assert.match(await r.line(id, login, text), reply, login + " " + text);
});

test("!checkin test mode: answers while offline with what a check-in would give, saves nothing, ends by itself, and steps aside when live", async (t) => {
  const r = await benchRoom(DEV, { quick: true });
  const say = (id: string, login: string) => r.reply(id, login, "checkin");
  const test = (on: boolean) => r.post("/checkin-test", { on, by: "ModMia" });
  const checkinTest = async () => (await r.adminView()).checkinTest;
  await r.save("u1", "alice");
  await r.devLive(true, "s1");
  assert.match(await say("u1", "alice"), /^@alice checked in! \+1 point/);
  await r.devLive(false);
  assert.equal(await checkinTest(), null);
  const on = (await test(true)).body.checkinTest;
  assert.equal(on.by, "ModMia");
  assert.ok(on.until > Date.now() + 14 * 60_000 && on.until <= Date.now() + 15 * 60_000);
  assert.deepEqual(await checkinTest(), on);
  const before = await r.profile("u1");
  const reply = "[Test, not saved] @alice would check in, 2 streams in a row! +1 point, 2 points to spend.";
  assert.equal(await say("u1", "alice"), reply, "the next stream continues the streak");
  assert.equal(await say("u1", "alice"), reply, "repeatable: nothing was saved");
  const after = await r.profile("u1");
  assert.deepEqual([after.bonus, after.checkins, after.streak], [before.bonus, before.checkins, before.streak]);
  assert.equal(must(r.sql("SELECT COUNT(*) AS n FROM streams")[0]).n, 1, "no stream row for a test");
  assert.match(await say("u2", "bob"), /no fighter/, "a viewer without a fighter still hears how to get one");
  // live wins over test mode: a real check-in, saved
  await r.devLive(true, "s2");
  assert.match(await say("u1", "alice"), /^@alice checked in, 2 streams in a row! \+1 point/);
  await r.devLive(false);
  assert.equal((await test(false)).body.checkinTest, null);
  const closed = "Check-ins open while nesszerra is live. See you next stream!";
  assert.equal(await say("u1", "alice"), closed);
  // it switches itself off after 15 minutes
  await test(true);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 15 * 60_000 + 1);
  assert.equal(await say("u1", "alice"), closed);
  assert.equal(await checkinTest(), null);
});

test("the bot's chat line is cut to 480 characters without leaving half an emoji", () => {
  const line = botMessage("a".repeat(479) + "\u{1F600} more");
  assert.equal(line, "a".repeat(479));
  assert.equal(line.isWellFormed(), true);
});

test("chat bot: a made-up oldName cannot push custom commands past the 50 cap", async () => {
  const r = await botRoom({});
  const admin = (action: string, payload: Extra) => r.admin(action, payload, OWNER);
  for (let i = 0; i < 50; i++) {
    const saved = await admin("saveCommand", { name: "!c" + i, reply: "reply " + i });
    assert.equal(saved.body.ok, true, "command " + i + " saved");
  }
  const over = await admin("saveCommand", { name: "!over", reply: "x" });
  assert.equal(over.body.error, "too_many_commands");
  const fakeRename = await admin("saveCommand", { name: "!over", reply: "x", oldName: "!nope" });
  assert.equal(fakeRename.body.error, "too_many_commands", "a made-up oldName does not free a slot");
  const rows = r.sql("SELECT COUNT(*) AS n FROM bot_commands")[0];
  assert.equal(rows.n, 50, "still 50 rows");
  const realRename = await admin("saveCommand", { name: "!c50", reply: "renamed", oldName: "!c0" });
  assert.equal(realRename.body.ok, true, "a real rename still works at the cap");
  const after = r.sql("SELECT COUNT(*) AS n FROM bot_commands")[0];
  assert.equal(after.n, 50);
});
