// ChannelRoom tests: loot drops.
// Run with: node --import ./tests/register.ts --test tests/channel-loot.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { must } from "./fakes.ts";
import { realSetTimeout, shortWaits } from "./short-waits.ts";
import { MAX_DOLLARS } from "../server/room-shared.ts";
import { openLootDrop } from "../server/room-bot.ts";
import { record } from "../server/auth.ts";
import { forgetChannel } from "../server/channels.ts";
import { sqliteAuth } from "./worker-fakes.ts";
import {
  DEV,
  OWNER,
  SECRET,
  room,
  sleep,
  newBotRoom,
  botRoom,
  fakeTwitch,
  withFakePair,
  LOOT,
  lootOpenAt,
  lootRolls,
  lootSummaryOwed,
  LOOT_CLOSED,
  lootWindowWithRoll,
  type Extra,
} from "./channel-room.ts";

shortWaits();

test("loot: an open is stamped and its window opened at the clock's time", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  const now = Date.now();
  let calls = 0;
  let stampWhileOpening = 0;
  const later = () => {
    stampWhileOpening = Number(r.sql("SELECT opening_at FROM loot_drop WHERE id = 1")[0]!.opening_at);
    return now + 5000 * ++calls;
  };
  assert.equal(await openLootDrop(r, "nesszerra", now, [], later), "");
  assert.equal(stampWhileOpening, now + 5000, "the reservation carries the clock's time when it was taken");
  assert.equal(lootOpenAt(r), now + 10_000 + 60_000, "the 60 second window starts at the clock's time");
});

test("loot: !loot with no drop open is told so once; !drop is for the broadcaster and mods, and opens one only while live", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  assert.match(
    await r.line("u1", "alice", "!loot"),
    /^@alice, no loot drop is open right now\. Watch chat for the next one\.$/,
    "no window: told once",
  );
  assert.equal(await r.line("u1", "alice", "!loot"), "", "then silent");
  assert.equal(lootRolls(r).length, 0, "no roll");
  assert.equal(await r.line("u1", "alice", "!drop"), "Only the broadcaster or a mod can use !drop.");
  await r.devLive(false);
  assert.equal(
    await r.line("u2", "modmia", "!drop", { mod: true }),
    "A loot drop can't open while the stream is offline.",
    "offline: refused",
  );
  assert.equal(lootOpenAt(r), 0, "nothing open");
  await r.devLive(true);
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "", "the line goes out as the bot");
  assert.equal(tw.sent[0].message, "A loot drop appeared! Type !loot in the next 60 seconds before it flies away.");
  assert.ok(lootOpenAt(r) > Date.now() + 59_000 && lootOpenAt(r) <= Date.now() + 60_000, "a 60 second window");
  assert.match(
    await r.line("u2", "modmia", "!drop", { mod: true }),
    /^A loot drop is still going\. Try !drop again once it flies away\.$/,
    "one at a time",
  );
  assert.equal(lootRolls(r).length, 0, "no roll from the drop itself");
  // In a loot channel the two words are PixFray's, so a mod can't save them as commands.
  assert.equal((await r.admin("saveCommand", { name: "!drop", reply: "x" }, OWNER)).body.error, "command_name_taken");
  assert.equal((await r.admin("saveCommand", { name: "!loot", reply: "x" }, OWNER)).body.error, "command_name_taken");
});

test("loot: one roll per fighter per drop; a viewer with no fighter is told so and rolls nothing", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  await r.cfg({ lootNothingPct: 0 });
  await r.line("u2", "modmia", "!drop", { mod: true });
  assert.match(
    await r.line("u1", "alice", "!loot"),
    /^@alice grabbed (\$\d+|the .+) from the loot drop!$/,
    "the roll is answered",
  );
  assert.equal(await r.line("u1", "alice", "!loot"), "", "a second roll is silent");
  assert.deepEqual(
    lootRolls(r).map((x) => x.user_id),
    ["u1"],
    "one roll for alice",
  );
  assert.match(await r.line("u3", "bob", "!loot"), /^@bob, you have no fighter in the arena yet!/);
  assert.equal(await r.line("u3", "bob", "!loot"), "", "bob is told once");
  assert.equal(lootRolls(r).filter((x) => x.outcome !== "no_fighter").length, 1, "bob rolled nothing");
});

test("loot: the typos !loor, !lot and !lott roll like !loot, unless the channel has a custom command with that name", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  await r.cfg({ lootNothingPct: 0 });
  await r.line("u2", "modmia", "!drop", { mod: true });
  assert.match(
    await r.line("u1", "alice", "!loor"),
    /^@alice grabbed (\$\d+|the .+) from the loot drop!$/,
    "!loor rolls",
  );
  assert.equal(await r.line("u1", "alice", "!lott"), "", "!lott is a second try, so it is silent");
  assert.equal(lootRolls(r).length, 1, "one roll");
  const saved = await r.admin("saveCommand", { name: "!lot", reply: "custom lot" }, OWNER);
  assert.equal(saved.body.ok, true);
  assert.equal(await r.line("u1", "alice", "!lot"), "custom lot", "the custom command wins");
});

test("dev-chat (test site) with no chat subscription: every command answers in the JSON, once, and nothing goes to Twitch", async (t) => {
  const tw = fakeTwitch(t);
  const off = newBotRoom({ ...tw.env, ...LOOT });
  assert.equal((await off.devChat("u1", "alice", "!loot")).status, 404, "production (no dev token): no fake chat");
  const r = newBotRoom({ ...DEV, ...tw.env, ...LOOT });
  r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
  await r.saveAll("alice", "bob");
  // The bot account and channel a real bot command saved earlier (staging has them): fake chat posts as neither and keeps them.
  r.sql(
    "INSERT INTO bot_reminder (id, broadcaster_id, bot_id, origin) VALUES (1, 'owner1', 'u9', 'https://staging.example')",
  );
  const reminder = r.sql("SELECT broadcaster_id, bot_id, origin FROM bot_reminder");
  await r.devLive(true, "s1");
  await r.cfg({ lootNothingPct: 0 });
  assert.equal(r.state().chat.subscriptionId, "", "no chat subscription");
  const say = async (id: string, login: string, text: string, mod = false) =>
    (await r.devChat(id, login, text, mod ? { mod } : {})).body;
  assert.match((await say("u1", "alice", "!fray")).reply, /^@alice, .*the fray/);
  assert.match(r.state().chat.subscriptionId, /^local-dev-/, "the room got a local subscription");
  assert.equal(r.state().chat.connected, true);
  const shown = r.publicState(r.state()).chat;
  assert.deepEqual([shown.bot, shown.local], [false, true], "public state: a local subscription, not the bot");
  // !drop: mods only; it opens the window and its line comes back instead of going to Twitch.
  assert.equal((await say("u3", "cara", "!drop")).reply, "Only the broadcaster or a mod can use !drop.");
  const drop = await say("u3", "cara", "!drop", true);
  assert.deepEqual(
    [drop.reason, drop.reply],
    ["loot_opened", "A loot drop appeared! Type !loot in the next 60 seconds before it flies away."],
  );
  assert.ok(lootOpenAt(r) > Date.now(), "the window is open");
  assert.match((await say("u1", "alice", "!loot")).reply, /^@alice grabbed (\$\d+|the .+) from the loot drop!$/);
  assert.equal((await say("u1", "alice", "!lott")).reply, "", "a typo is a second roll: silent");
  assert.match((await say("u2", "bob", "!loor")).reply, /^@bob grabbed /);
  assert.match((await say("u3", "cara", "!fray debug", true)).reply, /^PixFray debug: chat connected/);
  assert.match(
    (await say("u9", "pixbot", "!fray debug")).reply,
    /^PixFray debug: /,
    "the saved bot account is the bot",
  );
  // A custom command from the admin page.
  assert.equal((await r.admin("saveCommand", { name: "sens", reply: "0.14 3600dpi" }, OWNER)).body.ok, true);
  assert.equal((await say("u1", "alice", "!sens")).reply, "0.14 3600dpi");
  // !give pays once, on either path: the quick form, and a line with extra words (read as the bot reads it).
  r.sql("UPDATE profiles SET wins = 3, losses = 2, dollars = 50 WHERE user_id = 'u1'");
  const dollars = () => r.sql("SELECT dollars FROM profiles ORDER BY user_id").map((p) => p.dollars);
  const [, bob] = dollars();
  assert.equal((await say("u1", "alice", "!give @bob 10")).reply, "@alice gave $10 to @bob. You have $40 left.");
  assert.equal((await say("u1", "alice", "!give @bob 5 thanks")).reply, "@alice gave $5 to @bob. You have $35 left.");
  assert.deepEqual(dollars(), [35, bob + 15]);
  // A duel plays without real chat.
  await say("u1", "alice", "!fight @bob");
  assert.equal((await say("u2", "bob", "!accept")).reason, "quick_duel");
  // The window closes and the duel's result is due: the alarm posts neither.
  r.sql("UPDATE loot_drop SET closes_at = ? WHERE id = 1", Date.now() - 1);
  r.edit((s) => s.duels.forEach((d) => (d.revealAt = Date.now() - 1000)));
  await r.alarm();
  assert.equal(lootOpenAt(r), 0, "the window closed");
  const logged = (await r.logs("command")).some((l) => /^fake chat loot summary \(not posted\): ./.test(l.message));
  assert.ok(logged, "the summary went to the room log");
  assert.equal(r.sql("SELECT summary FROM loot_drop WHERE id = 1")[0]!.summary, null, "no summary owed to chat");
  assert.deepEqual(tw.sent, [], "no Helix chat message");
  assert.deepEqual(
    r.sql("SELECT broadcaster_id, bot_id, origin FROM bot_reminder"),
    reminder,
    "the saved bot is unchanged",
  );
});

test("dev-chat on real Twitch chat (connected or pending): 409 real_chat_connected, nothing changes, nothing posts", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
  const live = r.live();
  for (const status of ["enabled", "webhook_callback_verification_pending"]) {
    await r.connectChat("sub-" + status, status);
    r.flushLive();
    const [before, sent] = [r.state(), live.sent.length];
    for (const line of ["!fight @bob", "hello there"]) {
      const { status: code, body } = await r.devChat("u1", "alice", line);
      assert.deepEqual([code, body.reason], [409, "real_chat_connected"], status + ": " + line);
    }
    r.flushLive();
    assert.deepEqual(r.state(), before, status + ": no duel, presence or local subscription");
    assert.equal(live.sent.length, sent, status + ": no snapshot");
    assert.equal(r.publicState(r.state()).chat.local, false, status + ": public state shows real chat");
  }
  assert.deepEqual(tw.sent, [], "no Helix chat message");
});

test("dev-chat after real chat was revoked runs on a local subscription; a real one connected later skips its results", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
  await r.say("u1", "alice", "!ranks"); // the room learns the bot account (bot_reminder)
  await r.devLive(true, "s1");
  await r.post("/chat", { action: "disconnected", reason: "authorization_revoked" });
  assert.deepEqual([r.state().chat.subscriptionId, r.state().chat.status], ["", "authorization_revoked"]);
  await r.devChat("u1", "alice", "!fight @bob");
  assert.equal((await r.devChat("u2", "bob", "!accept")).body.reason, "quick_duel");
  assert.match(r.state().chat.subscriptionId, /^local-dev-/);
  // The fake duel is revealed only after the connect (its replay and the stream delay still run).
  const later = Date.now() + 30_000;
  r.edit((s) => s.duels.forEach((d) => (d.revealAt = later)));
  assert.equal(r.dueResults(r.state(), later + 1).length, 0, "a local subscription posts nothing");
  await r.connectChat("sub-new");
  assert.equal(r.botSource(r.state()), true);
  assert.equal(r.dueResults(r.state(), later + 1).length, 0, "the fake duel's result is never announced");
  // A real duel settled after the connect, with a shorter replay, is revealed before the fake one: it is announced.
  const fake = must(r.state().duels[0]);
  r.edit((s) => s.duels.push({ ...fake, id: "real-1", endedAt: Date.now() + 1000, revealAt: later - 10_000 }));
  assert.deepEqual(
    r.dueResults(r.state(), later + 1).map((d) => d.id),
    ["real-1"],
    "only the real duel is due",
  );
  t.mock.method(Date, "now", () => later + 1);
  await r.alarm();
  assert.equal(tw.sent.length, 1, "the real duel's result is said");
  await r.alarm();
  assert.equal(tw.sent.length, 1, "said once; the fake one never");
});

test("chat bot: reconnecting real chat without fake chat still announces a duel that just finished", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  await r.say("u1", "alice", "!challenge @bob");
  await r.say("u2", "bob", "!accept");
  const duel = r.completed();
  await r.disconnect();
  await r.connectChat();
  r.edit((s) => (must(s.duels.find((d) => d.id === duel.id)).revealAt = Date.now() - 1));
  assert.equal(r.dueResults(r.state(), Date.now()).length, 1, "the result is still due after the reconnect");
  await r.alarm();
  assert.equal(tw.sent.length, 1, "the bot says the result");
});

test("dev-chat: a fake challenge still open when real chat connects is cancelled, so it never expires into real chat", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
  await r.say("u1", "alice", "!ranks"); // the room learns the bot account (bot_reminder)
  await r.post("/chat", { action: "disconnected", reason: "authorization_revoked" });
  assert.match((await r.devChat("u1", "alice", "!fight @bob")).body.reply, /alice challenges @bob/);
  assert.match(r.state().chat.subscriptionId, /^local-dev-/);
  await r.connectChat("sub-bot");
  assert.deepEqual(
    r.state().duels.map((d) => [d.status, d.cancelReason]),
    [["cancelled", "chat_disconnected"]],
    "the fake challenge is cancelled at the connect",
  );
  r.edit((s) => s.duels.forEach((d) => (d.expiresAt = Date.now() - 1)));
  await r.alarm();
  assert.deepEqual(tw.sent, [], "no challenge expired line in real chat");
  // A real challenge on the real subscription still expires with its line.
  await r.line("u1", "alice", "!challenge @bob");
  r.edit((s) => s.duels.forEach((d) => d.status === "pending" && (d.expiresAt = Date.now() - 1)));
  await r.alarm();
  assert.equal(tw.sent.length, 1, "a real challenge's expiry is still said");
});

test("loot: the window's close posts one summary naming the winners; a later !loot is told once", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice", "bob");
  await r.devLive(true);
  await r.line("u7", "modmia", "!drop", { mod: true });
  await r.cfg({ lootNothingPct: 0 });
  t.mock.method(Math, "random", () => 0); // the roll pays $3
  assert.equal(await r.line("u1", "alice", "!loot"), "@alice grabbed $3 from the loot drop!");
  await r.postLoot("nesszerra", lootOpenAt(r));
  assert.equal(tw.sent.length, 2, "the open line, then one summary");
  assert.match(tw.sent[1].message, /^The loot drop flew away\. @alice got \$3\. Back in about \d+ min\.$/);
  assert.equal(lootOpenAt(r), 0, "closed");
  assert.match(
    await r.line("u2", "bob", "!loot"),
    /^@bob, no loot drop is open right now\. Watch chat for the next one\.$/,
    "after the close: told once",
  );
  assert.equal(await r.line("u2", "bob", "!loot"), "", "then silent");
  assert.match(
    await r.line("u1", "alice", "!loot"),
    /^@alice, no loot drop is open right now\./,
    "alice rolled, and is told once too",
  );
  assert.equal(await r.line("u1", "alice", "!loot"), "", "then silent");
  // The next drop opens: everyone may be told again after it.
  await r.line("u7", "modmia", "!drop", { mod: true });
  assert.equal(r.sql("SELECT user_id FROM loot_closed").length, 0, "emptied at the open");
  assert.match(await r.line("u2", "bob", "!loot"), /^@bob grabbed /, "bob rolls in the new drop");
});

test("loot overlay: the open, each paying grab and the close reach open overlays, and the snapshot carries an open drop", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  const live = r.live();
  const shown = () => live.sent.filter((m) => m.type === "loot");
  const closed = { type: "loot", openedAt: 0, closesAt: 0, grabs: [] };
  assert.deepEqual((await r.call("/state")).body.loot, { openedAt: 0, closesAt: 0, grabs: [] }, "no drop open");
  await r.devLive(true);
  await r.cfg({ lootNothingPct: 0 });
  await r.line("u7", "modmia", "!drop", { mod: true });
  const opened = shown().at(-1);
  assert.equal(shown().length, 1, "the open");
  assert.ok(opened.openedAt <= Date.now() && opened.closesAt === opened.openedAt + 60_000, "a 60 s window");
  assert.deepEqual(opened.grabs, []);
  t.mock.method(Math, "random", () => 0); // the roll pays $3
  await r.line("u1", "alice", "!loot");
  assert.deepEqual(shown().at(-1).grabs, [{ userId: "u1", login: "alice", prize: "$3" }], "alice's grab");
  await r.line("u3", "bob", "!loot"); // no fighter: told so in chat, nothing on the overlay
  await r.line("u1", "alice", "!loot"); // a second roll: silent
  assert.equal(shown().length, 2, "only a paying grab is sent");
  const state = (await r.call("/state")).body.loot;
  assert.deepEqual([state.closesAt, state.grabs.length], [opened.closesAt, 1], "a reloaded overlay sees the open drop");
  await r.postLoot("nesszerra", lootOpenAt(r));
  assert.deepEqual(shown().at(-1), closed, "the close");
  // Off: a drop still runs in chat, and overlays show nothing.
  assert.equal((await r.admin("config", { patch: { lootOverlay: false } }, OWNER)).body.ok, true);
  await r.line("u7", "modmia", "!drop", { mod: true });
  assert.ok(lootOpenAt(r) > Date.now(), "the drop opened");
  assert.deepEqual(shown().at(-1), closed, "the overlay is told nothing is open");
  assert.equal(
    (await r.admin("config", { patch: { lootOverlay: "yes" } }, OWNER)).body.reason,
    "invalid_config_lootOverlay",
  );
});

test("loot overlay: loot=delta sockets get only new grabs; old sockets and snapshots still get the full list", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice", "cara");
  const old = r.live();
  const delta = r.live(true);
  const oldShown = () => old.sent.filter((m) => m.type === "loot");
  const deltaShown = () => delta.sent.filter((m) => m.type === "loot");
  await r.devLive(true);
  await r.cfg({ lootNothingPct: 0 });
  await r.line("u7", "modmia", "!drop", { mod: true });
  assert.equal(deltaShown().at(-1).delta, undefined, "the open is a full frame");
  assert.deepEqual(deltaShown().at(-1).grabs, [], "no grabs yet");
  t.mock.method(Math, "random", () => 0); // every roll pays $3
  await r.line("u1", "alice", "!loot");
  assert.deepEqual(deltaShown().at(-1), {
    ...deltaShown().at(-1),
    delta: true,
    grabs: [{ userId: "u1", login: "alice", prize: "$3" }],
  });
  await r.line("u3", "cara", "!loot");
  assert.deepEqual(deltaShown().at(-1).grabs, [{ userId: "u3", login: "cara", prize: "$3" }], "only cara's new grab");
  assert.equal(deltaShown().at(-1).delta, true, "marked as a delta");
  assert.deepEqual(
    oldShown()
      .at(-1)
      .grabs.map((g: { userId: string }) => g.userId),
    ["u1", "u3"],
    "an old socket still gets every grab",
  );
  assert.equal(oldShown().at(-1).delta, undefined, "and no delta marker");
  assert.deepEqual(
    r.publicState(r.state()).loot.grabs.map((g) => g.userId),
    ["u1", "u3"],
    "a reconnect snapshot carries both grabs",
  );
  await r.postLoot("nesszerra", lootOpenAt(r));
  assert.deepEqual(
    deltaShown().at(-1),
    { type: "loot", openedAt: 0, closesAt: 0, grabs: [] },
    "the close is a full frame",
  );
});

test("loot overlay: /api/live?loot=delta opts the socket into delta pushes", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await withFakePair(() =>
    r.fetch(
      new Request("https://room/live?loot=delta", {
        headers: { Upgrade: "websocket", "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" },
      }),
    ),
  );
  const att = (r.ctx.sockets.at(-1) as { att?: unknown } | undefined)?.att; // as: fakeSocket keeps its attachment in att
  assert.deepEqual(att, { kind: "live", channel: "nesszerra", overlay: false, lootDelta: true });
});

test("loot: a viewer with no fighter is told once per drop, and leaves nothing in the summary", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  assert.match(await r.line("u3", "bob", "!loot"), /^@bob, you have no fighter/, "the first !loot is answered");
  assert.equal(await r.line("u3", "bob", "!loot"), "", "the second is silent");
  await r.postLoot("nesszerra", lootOpenAt(r));
  assert.equal(tw.sent.length, 2, "the open line, then the unclaimed line");
  assert.match(tw.sent[1].message, /^Nobody grabbed the loot drop and it flew away\. Back in about \d+ min\.$/);
  assert.equal(lootOpenAt(r), 0, "closed");
});

test("loot: a Twitch account under 7 days old gets no roll and is told why once", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  await r.cfg({ lootNothingPct: 0 });
  await r.line("u2", "modmia", "!drop", { mod: true });
  r.ctx.storage.sql.exec("UPDATE profiles SET account_created_at = ? WHERE user_id = ?", Date.now() - 86_400_000, "u1");
  assert.equal(await r.line("u1", "alice", "!loot"), "@alice, Twitch accounts under 7 days old can't claim loot yet.");
  assert.equal(await r.line("u1", "alice", "!loot"), "", "told once");
  assert.deepEqual(
    lootRolls(r).map((x) => x.outcome),
    ["new_account"],
    "no roll",
  );
  r.ctx.storage.sql.exec(
    "UPDATE profiles SET account_created_at = ? WHERE user_id = ?",
    Date.now() - 30 * 86_400_000,
    "u1",
  );
  r.ctx.storage.sql.exec("DELETE FROM loot_roll"); // as the next drop's open empties it
  assert.match(await r.line("u1", "alice", "!loot"), /^@alice grabbed /, "a month old: rolls");
  assert.deepEqual(
    lootRolls(r).map((x) => x.user_id),
    ["u1"],
    "a month old: rolls",
  );
});

test("loot: a new account's !loot rolls nothing even before its age is known", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT, TWITCH_CLIENT_ID: "cid" }, "alice");
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  r.lookupAccount = async () => Date.now() - 86_400_000;
  assert.match(await r.line("u1", "alice", "!loot"), /under 7 days old/, "a day old: told why");
  assert.deepEqual(
    lootRolls(r).map((x) => x.outcome),
    ["new_account"],
    "no roll",
  );
  assert.ok(
    Number(r.sql("SELECT account_created_at FROM profiles WHERE user_id = 'u1'")[0]!.account_created_at) > 0,
    "the age was looked up",
  );
});

test("loot: a mod's !drop opens right after any drop, and never moves or replaces the automatic one", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  const nextAt = () => Number(r.sql("SELECT next_at FROM loot_drop WHERE id = 1")[0]!.next_at);
  await r.say("u1", "alice", "!ranks"); // the room learns the bot and the channel, as the timed-drop test does
  await r.devLive(true);
  await r.scheduleAlarm(r.state());
  const due = nextAt();
  // Two manual drops back to back: no wait between them.
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "", "the first opens");
  await r.postLoot("nesszerra", lootOpenAt(r));
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "", "the second opens at once");
  assert.equal(nextAt(), due, "the automatic drop stays when it was due");
  // The automatic drop falls due while the second is open: it waits for the close instead of being skipped.
  const closes = lootOpenAt(r);
  r.ctx.storage.sql.exec("UPDATE loot_drop SET next_at = ? WHERE id = 1", closes - 1000);
  await r.postLoot("nesszerra", closes - 1000);
  assert.equal(lootOpenAt(r), closes, "the open window is untouched");
  assert.equal(nextAt(), closes + 15_000, "due again just after the close");
  await r.postLoot("nesszerra", closes);
  assert.equal(lootOpenAt(r), 0, "closed and summed");
  const lines = tw.sent.length;
  await r.postLoot("nesszerra", nextAt());
  assert.equal(tw.sent.length, lines + 1);
  assert.match(tw.sent.at(-1)!.message, /^A loot drop appeared!/, "then the automatic drop opens");
  // And straight after an automatic drop a mod can open one too.
  await r.postLoot("nesszerra", lootOpenAt(r));
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "", "no wait after an automatic drop");
});

test("loot: the retired !drop wait is dropped from a saved config and skipped in an old one", async () => {
  const r = room({ ...LOOT });
  await r.saveAll("alice");
  const out = await r.admin("config", { patch: { lootDropWaitMin: 20, lootWindowSec: 90 } }, OWNER);
  assert.equal(out.body.ok, true, "an old version or an open old page still saves");
  assert.equal(r.state().config.lootWindowSec, 90);
  assert.equal("lootDropWaitMin" in r.state().config, false);
});

test("loot: the log credits the dollars a wallet gained, after the MAX_DOLLARS cap", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  r.ctx.storage.sql.exec("UPDATE profiles SET dollars = ? WHERE user_id = ?", MAX_DOLLARS - 1, "u1");
  await r.cfg({ lootNothingPct: 0 });
  t.mock.method(Math, "random", () => 0); // the roll pays $3
  await r.line("u1", "alice", "!loot");
  const logged = (await r.logs("command")).filter((x) => x.context.action === "loot");
  assert.equal(logged.length, 1);
  assert.equal(logged[0]!.context.dollars, 1, "one dollar fit under the cap, not the $3 rolled");
  assert.equal(r.sql("SELECT dollars FROM profiles WHERE user_id = 'u1'")[0]!.dollars, MAX_DOLLARS);
});

test("loot: the broadcaster's own !loot rolls with lootStreamerLuck (100 by default); viewers' rolls don't", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.save("owner1", "nesszerra");
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  // 0.7 lands in $3-8 at even odds, and in $10-25 once that band starts at 4800 (luck 100).
  t.mock.method(Math, "random", () => 0.7);
  assert.match(await r.line("u1", "alice", "!loot"), /^@alice grabbed \$7 from/);
  assert.match(await r.line("owner1", "nesszerra", "!loot"), /^@nesszerra grabbed \$21 from/);
  const luck = (await r.logs("command")).filter((x) => x.context.action === "loot").map((x) => x.context.luck);
  assert.deepEqual(luck, [100, undefined], "logged on the broadcaster's roll only");
  const cfg = (v: unknown) => r.admin("config", { patch: { lootStreamerLuck: v } }, OWNER);
  for (const v of [-1, 101, 2.5])
    assert.equal((await cfg(v)).body.reason, "invalid_config_lootStreamerLuck", String(v));
  for (const v of [0, 100]) assert.equal((await cfg(v)).body.ok, true, String(v));
});

test("loot: a loot-only item is never sold; a loot drop gives it, and then it can be worn", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  const titles = (await r.call("/shop")).body.items.title;
  const listed = (id: string) => titles.find((x: { id: string }) => x.id === id);
  assert.deepEqual(listed("grab"), { id: "grab", label: "Lucky Grab", loot: true, price: null });
  assert.deepEqual(listed("legend"), { id: "legend", label: "Legend", price: 15 });
  await r.admin("giftDollars", { username: "alice", amount: 500 });
  const refused = await r.shop("u1", "title", "grab");
  assert.deepEqual([refused.status, refused.body.error], [400, "loot_only"]);
  for (const [kind, id] of [
    ["accessory", "wings"],
    ["trail", "coins"],
    ["effect", "chest"],
    ["recolor", "rainbow"],
  ])
    assert.equal((await r.shop("u1", kind!, id!)).body.error, "loot_only", id);
  assert.equal((await r.shop("u1", "petcolor", "rainbow")).body.error, "unknown_item", "Rainbow is no pet color");
  assert.equal((await r.save("u1", "alice", { title: "grab" })).body.error, "item_locked");
  await r.devLive(true);
  await r.line("u7", "modmia", "!drop", { mod: true });
  t.mock.method(Math, "random", () => 0.9675); // the loot-only band (9650 to 9699), then its last item
  assert.equal(
    await r.line("u1", "alice", "!loot"),
    '@alice grabbed the loot-only "Lucky Grab" title from the loot drop!',
  );
  assert.equal((await r.save("u1", "alice", { title: "grab" })).body.profile.title, "grab");
  assert.equal((await r.shop("u1", "title", "grab")).body.error, "loot_only", "owned or not, never sold");
  await r.postLoot("nesszerra", lootOpenAt(r));
  assert.match(tw.sent[1].message, /^The loot drop flew away\. @alice got the loot-only "Lucky Grab" title\./);
});

test("loot: an offline channel's idle loot timer leaves no alarm log rows; one that opens a drop is traced", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.say("u1", "alice", "!ranks");
  await r.scheduleAlarm(r.state());
  const alarmLog = () =>
    r.sql("SELECT message FROM error_log WHERE source = 'alarm' ORDER BY id").map((x) => String(x.message));
  const due = () => r.sql("UPDATE loot_drop SET next_at = ? WHERE id = 1", Date.now() - 1);
  await r.devLive(false);
  due();
  const before = alarmLog().length;
  await r.alarm();
  assert.deepEqual(alarmLog().slice(before), [], "offline: nothing stored");
  assert.ok(Number(r.sql("SELECT next_at FROM loot_drop WHERE id = 1")[0]!.next_at) > Date.now(), "the timer moved on");
  await r.devLive(true);
  due();
  await r.alarm();
  assert.equal(tw.sent.length, 1, "live: the drop opened");
  assert.ok(alarmLog().includes("ran loot"), alarmLog().join(" | "));
});

test("loot: every !loot that pays nothing is logged with why", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.line("u1", "alice", "!loot");
  await r.line("u1", "alice", "!loot");
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  await r.line("u3", "nobody", "!loot");
  await r.line("u3", "nobody", "!loot");
  const outcomes = (await r.logs("command"))
    .filter((x) => x.context.action === "loot")
    .map((x) => x.message)
    .reverse();
  assert.deepEqual(outcomes, [
    "alice loot -> closed",
    "alice loot -> closed_again",
    "nobody loot -> no_fighter",
    "nobody loot -> already_rolled",
  ]);
});

test("loot: a roll that finds nothing answers once, pays nothing, shows as empty on the overlay and isn't named in the summary", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  const live = r.live();
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  const dollars = () => must(r.sql("SELECT dollars FROM profiles WHERE user_id = 'u1'")[0]).dollars;
  const before = dollars();
  t.mock.method(Math, "random", () => 0.1); // n = 1000, inside the default 25% nothing band
  assert.equal(await r.line("u1", "alice", "!loot"), "@alice opened the chest and found... nothing!");
  assert.equal(await r.line("u1", "alice", "!loot"), "", "the second !loot is silent");
  assert.equal(dollars(), before, "pays nothing");
  assert.deepEqual(
    live.sent.filter((m) => m.type === "loot").at(-1).grabs,
    [{ userId: "u1", login: "alice", prize: "nothing" }],
    "an empty grab on the overlay",
  );
  const outcomes = (await r.logs("command")).filter((x) => x.context.action === "loot").map((x) => x.message);
  assert.ok(outcomes.includes("alice loot -> nothing"), outcomes.join(" | "));
  await r.postLoot("nesszerra", lootOpenAt(r));
  assert.match(
    tw.sent[1].message,
    /^The loot drop flew away\. Everyone who opened the chest found nothing\./,
    "not named",
  );
});

test("loot: a window that is already past its close can't loop the alarm", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.say("u1", "alice", "!ranks");
  await r.devLive(true);
  r.ctx.storage.sql.exec("UPDATE loot_drop SET closes_at = ? WHERE id = 1", Date.now() - 1000);
  await r.alarm();
  assert.equal(lootOpenAt(r), 0, "closed once");
  assert.ok(!r.ctx.storage.alarm || r.ctx.storage.alarm > Date.now() + 60_000, "no alarm stuck in the past");
});

test("loot: a shorter interval moves the next automatic drop in at once", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.say("u1", "alice", "!ranks");
  assert.equal((await r.admin("config", { patch: { lootEveryMin: 240 } }, OWNER)).body.ok, true);
  r.ctx.storage.sql.exec("UPDATE loot_drop SET next_at = 0 WHERE id = 1"); // as if the 4-hour timer had been set first
  await r.scheduleAlarm(r.state());
  const far = Number(r.sql("SELECT next_at FROM loot_drop WHERE id = 1")[0]!.next_at);
  assert.ok(far > Date.now() + 239 * 60000, "due in 4 hours");
  assert.equal((await r.admin("config", { patch: { lootEveryMin: 10 } }, OWNER)).body.ok, true);
  await r.scheduleAlarm(r.state());
  const near = Number(r.sql("SELECT next_at FROM loot_drop WHERE id = 1")[0]!.next_at);
  assert.ok(near <= Date.now() + 10 * 60000, "due within 10 minutes, not after the old 4 hours");
});

test("loot: the admin sets the interval (0 or 10 to 240 minutes), the window (10 to 300 seconds) and the owned payouts ($1 to $500)", async () => {
  const r = room({ ...LOOT });
  await r.saveAll("alice");
  const cfg = (patch: Extra) => r.admin("config", { patch }, OWNER);
  assert.equal((await cfg({ lootEveryMin: 5 })).body.reason, "invalid_config_lootEveryMin");
  for (const v of [0, 10, 240]) assert.equal((await cfg({ lootEveryMin: v })).body.ok, true, "every " + v);
  assert.equal((await cfg({ lootWindowSec: 9 })).body.reason, "invalid_config_lootWindowSec");
  for (const v of [10, 300]) assert.equal((await cfg({ lootWindowSec: v })).body.ok, true, "window " + v);
  for (const key of ["lootOwnedCommon", "lootOwnedRare"]) {
    for (const v of [0, 501])
      assert.equal((await cfg({ [key]: v })).body.reason, "invalid_config_" + key, key + " " + v);
    for (const v of [1, 500]) assert.equal((await cfg({ [key]: v })).body.ok, true, key + " " + v);
  }
  assert.equal((await cfg({ lootNothingPct: -1 })).body.reason, "invalid_config_lootNothingPct");
  assert.equal((await cfg({ lootNothingPct: 101 })).body.reason, "invalid_config_lootNothingPct");
  assert.equal((await cfg({ lootNothingPct: 2.5 })).body.reason, "invalid_config_lootNothingPct");
  for (const v of [0, 25, 100]) assert.equal((await cfg({ lootNothingPct: v })).body.ok, true, "nothing " + v);
});

test("loot: without LOOT_CHANNELS the room runs no drops", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env }, "alice");
  await r.devLive(true);
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "", "not a command here");
  assert.equal(await r.line("u1", "alice", "!loot"), "");
  assert.equal(lootOpenAt(r), 0);
  assert.equal(lootRolls(r).length, 0);
  // Outside the loot channels the words are free: a mod can save !drop, and it answers as a custom command.
  assert.equal((await r.admin("saveCommand", { name: "!drop", reply: "dropped" }, OWNER)).body.ok, true);
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "dropped");
});

test("loot: a !drop whose line Twitch refuses opens no window; the next !drop can open one", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  tw.down = true;
  assert.match(await r.line("u2", "modmia", "!drop", { mod: true }), /^The loot drop didn't open/, "refused");
  assert.equal(lootOpenAt(r), 0, "no window without its line");
  tw.down = false;
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "", "the line goes out as the bot");
  assert.ok(lootOpenAt(r) > Date.now(), "the window opens once the line is sent");
});

test("loot: a !drop wakes the alarm at its close, and that alarm posts the summary", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  const start = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  await r.cfg({ lootNothingPct: 0 });
  await r.line("u2", "modmia", "!drop", { mod: true }); // no scheduleAlarm by hand
  assert.equal(lootOpenAt(r), start + 60_000);
  assert.equal(r.ctx.storage.alarm, start + 60_000, "the alarm wakes at the close");
  await r.line("u1", "alice", "!loot");
  t.mock.timers.tick(60_000);
  await r.alarm();
  assert.equal(tw.sent.length, 2, "the open line, then the summary");
  assert.match(tw.sent[1].message, /^The loot drop flew away\./);
  assert.equal(lootOpenAt(r), 0, "closed");
});

test("loot: a window that closes with the bot off posts no summary", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  await r.cfg({ lootNothingPct: 0 });
  await r.line("u2", "modmia", "!drop", { mod: true });
  await r.line("u1", "alice", "!loot");
  r.edit((s) => (s.config.botEnabled = false));
  await r.postLoot("nesszerra", lootOpenAt(r));
  assert.equal(tw.sent.length, 1, "only the open line went out");
  assert.equal(lootOpenAt(r), 0, "closed");
});

test("loot: a summary Twitch refuses stays pending and holds the next drop", async (t) => {
  const tw = fakeTwitch(t);
  const { r, close } = await lootWindowWithRoll(tw);
  tw.down = true;
  await r.postLoot("nesszerra", close);
  assert.equal(tw.sent.length, 1, "only the open line went out");
  assert.match(String(lootSummaryOwed(r)), LOOT_CLOSED, "the summary is kept");
  assert.match(
    await r.line("u2", "modmia", "!drop", { mod: true }),
    /^A loot drop is still going\. Try !drop again once it flies away\.$/,
    "a new drop waits",
  );
});

test("loot: a summary Twitch keeps refusing is dropped after 3 minutes, with a warning", async (t) => {
  const tw = fakeTwitch(t);
  const { r, close } = await lootWindowWithRoll(tw);
  tw.down = true;
  await r.postLoot("nesszerra", close);
  for (let at = close + 15_000; at < close + 180_000; at += 15_000) {
    await r.postLoot("nesszerra", at);
    assert.notEqual(lootSummaryOwed(r), null, "still owed at +" + (at - close) / 1000 + " s");
  }
  await r.postLoot("nesszerra", close + 180_000);
  assert.equal(lootSummaryOwed(r), null, "given up at 3 minutes");
  assert.equal((await r.logs("warn")).filter((x) => /loot summary dropped/.test(x.message)).length, 1, "one warning");
  assert.equal(tw.sent.length, 1, "only the open line went out");
});

test("loot: a summary and the next automatic open line in one alarm go out about a second apart", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.say("u1", "alice", "!ranks"); // the room learns the bot (u9) and the channel (owner1)
  await r.devLive(true);
  await r.cfg({ lootNothingPct: 0 });
  await r.line("u2", "modmia", "!drop", { mod: true });
  await r.line("u1", "alice", "!loot");
  const close = lootOpenAt(r);
  r.ctx.storage.sql.exec("UPDATE loot_drop SET next_at = ? WHERE id = 1", close); // the automatic drop is due now
  // Each wait the room asks for, and how many lines had gone out when it ended; a long one is cut to 20 ms.
  const waits: [number, number][] = [];
  t.mock.method(globalThis, "setTimeout", (run: () => void, ms = 0) =>
    realSetTimeout(
      () => {
        waits.push([ms, tw.sent.length]);
        run();
      },
      ms >= 500 ? 20 : ms,
    ),
  );
  await r.postLoot("nesszerra", close);
  assert.ok(
    waits.some(([ms, sent]) => ms >= 1000 && sent === 2),
    "a second between the summary and the open line",
  );
  assert.equal(tw.sent.length, 3, "the first open line, the summary, the next open line");
  assert.match(tw.sent[1].message, LOOT_CLOSED);
  assert.match(tw.sent[1].message, / Back in about 1 min\.$/, "the next drop is due now");
  assert.match(tw.sent[2].message, /^A loot drop appeared!/);
});

test("loot: two !drops at once open one window; the second is refused while the first's line is in flight", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  const replies = await Promise.all([
    r.line("u2", "modmia", "!drop", { mod: true }),
    r.line("u3", "modbo", "!drop", { mod: true }),
  ]);
  assert.equal(replies.filter((x) => x === "").length, 1, "one drop opened");
  assert.equal(replies.filter((x) => x.startsWith("A loot drop is still going")).length, 1, "the other was refused");
  assert.equal(tw.sent.length, 1, "one open line");
});

test("loot: a reservation left over from a restart (over 30 seconds old) doesn't block the next drop", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  r.ctx.storage.sql.exec("UPDATE loot_drop SET opening_at = ? WHERE id = 1", Date.now() - 31_000);
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "", "opens");
  assert.ok(lootOpenAt(r) > Date.now(), "the window is open");
});

test("loot: a refused summary is retried by the alarm itself, 15 seconds on, until Twitch takes it", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  const start = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  await r.cfg({ lootNothingPct: 0 });
  await r.line("u2", "modmia", "!drop", { mod: true });
  await r.line("u1", "alice", "!loot");
  const close = lootOpenAt(r);
  t.mock.timers.tick(close - start);
  tw.down = true;
  await r.alarm();
  assert.equal(r.ctx.storage.alarm, close + 15_000, "the alarm wakes 15 seconds on to retry");
  tw.down = false;
  t.mock.timers.tick(15_000);
  await r.alarm();
  assert.equal(tw.sent.length, 2, "the retry sends the summary");
  assert.match(tw.sent[1].message, LOOT_CLOSED);
  assert.equal(lootSummaryOwed(r), null, "sent, so nothing is owed");
});

test("loot: a drop whose line was still in flight when a later open took the reservation opens no window", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  let release: () => void = () => {};
  tw.hold = new Promise<void>((done) => (release = done));
  const first = r.line("u2", "modmia", "!drop", { mod: true });
  for (let i = 0; i < 400 && tw.waiting === 0; i++) await new Promise((done) => setTimeout(done, 5));
  assert.equal(tw.waiting, 1, "the first open's line is with Twitch");
  const later = Date.now() + 1;
  r.ctx.storage.sql.exec("UPDATE loot_drop SET opening_at = ? WHERE id = 1", later);
  release();
  assert.match(
    await first,
    /^A loot drop is still going\. Try !drop again once it flies away\.$/,
    "the first is refused",
  );
  assert.equal(lootOpenAt(r), 0, "no window from the first open");
  assert.equal(
    Number(r.sql("SELECT opening_at FROM loot_drop WHERE id = 1")[0]!.opening_at),
    later,
    "the later reservation stands",
  );
});

test("loot: an automatic open after a slow summary send still holds its reservation against a !drop", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  const start = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  await r.line("u2", "modmia", "!drop", { mod: true });
  await r.line("u1", "alice", "!loot");
  const close = lootOpenAt(r);
  t.mock.timers.tick(close - start);
  r.botReplies = [];
  r.sql("UPDATE loot_drop SET next_at = ? WHERE id = 1", close);
  const waiting = async (n: number) => {
    for (let i = 0; i < 600 && tw.waiting < n; i++) await sleep(5);
  };
  let releaseSummary = () => {};
  let releaseOpen = () => {};
  tw.hold = new Promise<void>((done) => (releaseSummary = done));
  const alarm = r.postLoot("nesszerra", Date.now());
  await waiting(1);
  t.mock.timers.tick(31_000);
  releaseSummary();
  tw.hold = new Promise<void>((done) => (releaseOpen = done));
  await waiting(2);
  assert.equal(tw.waiting, 2, "the automatic open line is with Twitch");
  let answer: string | null = null;
  const drop = r.line("u3", "modbo", "!drop", { mod: true }).then((x) => (answer = x));
  for (let i = 0; i < 100 && answer === null && tw.waiting < 3; i++) await sleep(5);
  const sends = tw.waiting;
  releaseOpen();
  await Promise.all([alarm, drop]);
  assert.equal(sends, 2, "no second open line while the first is in flight");
  assert.match(String(answer), /^A loot drop is still going\./);
});

test("chat bot: a saved !drop still answers in a loot channel, and no drop opens", async () => {
  const r = await botRoom(LOOT, "alice");
  r.sql("INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES ('!drop', 'dropped', 1, 'owner1')");
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "dropped");
  assert.equal(lootOpenAt(r), 0, "no drop opened");
});

test("loot: a !loot saved before drops ran stays editable, and no drop opens while it answers", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  r.sql("INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES ('!loot', 'mine', 1, 'owner1')");
  const edited = await r.admin("saveCommand", { name: "!loot", oldName: "!loot", reply: "still mine" }, OWNER);
  assert.equal(edited.body.ok, true);
  assert.equal(await r.line("u1", "alice", "!loot"), "still mine");
  assert.equal(await openLootDrop(r, "nesszerra", Date.now()), "unavailable");
  assert.equal(tw.sent.length, 0);
});

test("loot: the bot turned off while Twitch is asked about the stream opens no drop", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.say("u1", "alice", "!ranks"); // the room learns the bot (u9) and the channel (owner1)
  await r.devLive(true);
  const opening = openLootDrop(r, "nesszerra", Date.now());
  r.edit((s) => (s.config.botEnabled = false));
  assert.equal(await opening, "unavailable");
  assert.equal(tw.sent.length, 0);
});

test("a channel that is turned off gets no loot drop and no reminder; turned on again, it does", async (t) => {
  const tw = fakeTwitch(t);
  const { AUTH } = sqliteAuth();
  const env = { ...tw.env, AUTH, LOOT_CHANNELS: '["*"]' };
  const r = await botRoom({ ...env }, "alice");
  await r.say("u1", "alice", "!ranks"); // the room learns the bot (u9) and the channel (owner1)
  await r.devLive(true);
  const rec = { id: "55", login: "newstreamer", enabledAt: 1 };
  const post = async (channel: object) => {
    await record(r.env, "channel:newstreamer", channel, Date.now() + 3_600_000);
    forgetChannel();
    r.sql("UPDATE bot_reminder SET next_at = 1 WHERE id = 1");
    const why = await openLootDrop(r, "newstreamer", Date.now());
    r.edit((s) => (s.config.reminderMin = 30));
    await r.postReminder("newstreamer", Date.now());
    return [why, tw.sent.length];
  };
  assert.deepEqual(await post({ ...rec, pausedAt: 5, pausedBy: "broadcaster" }), ["unavailable", 0]);
  assert.deepEqual(await post(rec), ["", 2]);
});

test("a channel turned off mid-lookup opens no drop, and one turned off while a drop is open posts no summary", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, AUTH: sqliteAuth().AUTH, LOOT_CHANNELS: '["*"]' }, "alice");
  await r.say("u1", "alice", "!ranks"); // the room learns the bot (u9) and the channel (owner1)
  await r.devLive(true);
  const turn = async (off: object) => {
    const rec = { id: "55", login: "newstreamer", enabledAt: 1, ...off };
    await record(r.env, "channel:newstreamer", rec, Date.now() + 3_600_000);
    forgetChannel();
  };
  const OFF = { pausedAt: 5, pausedBy: "broadcaster" };
  await turn({});
  r.sql("DELETE FROM dev_live"); // the stream lookup goes to Twitch, and the channel goes off before it answers
  const twitch = globalThis.fetch;
  const lookups = t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    if (String(args[0]).includes("/streams")) await turn(OFF);
    return twitch(...args);
  });
  await openLootDrop(r, "newstreamer", Date.now());
  assert.ok(lookups.mock.callCount() > 0, "Twitch was asked");
  assert.equal(tw.sent.length, 0, "no drop");
  lookups.mock.restore();
  await turn({});
  await r.devLive(true);
  assert.equal(await openLootDrop(r, "newstreamer", Date.now()), "");
  await r.line("u1", "alice", "!loot");
  await turn(OFF);
  await r.postLoot("newstreamer", lootOpenAt(r));
  assert.equal(tw.sent.length, 1, "only the open line went out");
  assert.deepEqual([lootOpenAt(r), lootSummaryOwed(r)], [0, null], "closed, with nothing owed for later");
});

test("chat bot, botCompact on: the loot open line is short", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  assert.equal((await r.cfg({ botCompact: true })).body.ok, true);
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "");
  assert.deepEqual(
    tw.sent.map((m) => m.message),
    ["Loot drop! Type !loot (60 s)"],
  );
});
