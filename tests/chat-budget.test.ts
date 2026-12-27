// The room's chat command limits (server/chat-budget.ts): what is recorded, what is refused, and that a refused line
// writes nothing. Chat arrives through the room's /eventsub route, as Twitch's deliveries do.
import test from "node:test";
import assert from "node:assert/strict";
import { ChannelRoom } from "../server/channel.ts";
import { DUELS_PER_DAY } from "../server/duel-day.ts";
import { CHANNEL_PER_DAY, CHATTER_PER_HOUR, CHATTER_PER_MINUTE, MOD_RESERVE } from "../server/chat-budget.ts";
import { claimMessage, commandsToday, EVENTSUB_DEDUPE_MS } from "../server/dedupe.ts";
import { asEnv, fakeCtx, fakeSql } from "./fakes.ts";
import { roomCall } from "./worker-fakes.ts";
import { botRoom } from "./channel-room.ts";
import type { FakeState } from "./fakes.ts";

const SECRET = "test-only-internal-secret-0123456789";
const START = Date.UTC(2026, 11, 26, 12);
const roomOn = (ctx: FakeState) => new ChannelRoom(ctx, asEnv({ INTERNAL_SECRET: SECRET, CHAT_BOT: "1" }));
let sent = 0;
type Line = { user?: string; bot?: boolean; mod?: boolean; id?: string; type?: string };
const say = async (r: ChannelRoom, text: string, { user = "u1", bot = true, mod = false, id, type }: Line = {}) => {
  const messageId = id || "m" + ++sent;
  const { body } = await roomCall(r, "/eventsub?origin=https%3A%2F%2Fstaging.example", {
    method: "POST",
    secret: SECRET,
    body: {
      messageId,
      messageType: type || "notification",
      bot,
      timestamp: Date.now(),
      subscription: { id: "sub-bot", status: "enabled" },
      event: {
        broadcaster_user_id: "boss",
        broadcaster_user_login: "nesszerra",
        chatter_user_id: user,
        chatter_user_login: "name_" + user,
        chatter_user_name: "name_" + user,
        message_id: "tm-" + messageId,
        message: { text },
        mod,
      },
    },
  });
  return body;
};
const connect = (r: ChannelRoom) =>
  roomCall(r, "/chat", {
    method: "POST",
    secret: SECRET,
    body: { action: "connected", subscriptionId: "sub-bot", status: "enabled", createdAt: Date.now() },
  });
const recorded = (ctx: FakeState) =>
  ctx.storage.sql.exec("SELECT name FROM sqlite_master WHERE name='eventsub_seen'").toArray().length
    ? ctx.storage.sql.exec("SELECT id FROM eventsub_seen").toArray().length
    : 0;
// Puts the room `n` commands into the day without playing them.
const spend = (ctx: FakeState, n: number) => {
  for (let i = commandsToday(ctx.storage.sql, Date.now()); i < n; i++)
    claimMessage(ctx.storage.sql, "spent-" + i, Date.now(), Date.now());
};

test("a line that is no command writes no row, read by the bot or by the channel's own subscription", async () => {
  const ctx = fakeCtx(),
    r = roomOn(ctx);
  await connect(r);
  for (let i = 0; i < 50; i++) {
    assert.equal((await say(r, "!nonsense " + i, { user: "u" + i })).reason, "not_command");
    await say(r, "!nonsense " + i, { user: "u" + i, bot: false });
  }
  assert.equal(recorded(ctx), 0);
  assert.equal((await say(r, "!nonsense", { id: "same" })).reason, "not_command");
  assert.equal((await say(r, "!nonsense", { id: "same" })).duplicate, true, "still deduped in memory");
  await say(r, "!ranks");
  await say(r, "!accept", { bot: false });
  assert.equal(recorded(ctx), 2, "commands are still recorded");
});

test("one chatter's commands stop at the minute limit, write nothing more, and work again a minute later", async (t) => {
  let now = START;
  t.mock.method(Date, "now", () => now);
  const ctx = fakeCtx(),
    r = roomOn(ctx);
  await connect(r);
  for (let i = 0; i < CHATTER_PER_MINUTE; i++) assert.notEqual((await say(r, "!ranks")).reason, "chatter_limit");
  for (let i = 0; i < 30; i++) assert.equal((await say(r, "!ranks")).reason, "chatter_limit");
  assert.equal(recorded(ctx), CHATTER_PER_MINUTE);
  assert.notEqual((await say(r, "!ranks", { user: "u2" })).reason, "chatter_limit", "others still play");
  now += 60_000;
  assert.notEqual((await say(r, "!ranks")).reason, "chatter_limit");
});

test("one chatter's commands stop at the hour limit", async (t) => {
  let now = START,
    played = 0;
  t.mock.method(Date, "now", () => now);
  const r = roomOn(fakeCtx());
  await connect(r);
  for (let i = 0; i < CHATTER_PER_HOUR + 20; i++) {
    if ((await say(r, "!ranks")).reason !== "chatter_limit") played++;
    now += 4_000;
  }
  assert.equal(played, CHATTER_PER_HOUR);
  now = START + 3_600_000;
  assert.notEqual((await say(r, "!ranks")).reason, "chatter_limit");
});

test("a channel stops at its day limit, keeps a reserve for mods, and starts again at 00:00 UTC", async (t) => {
  let now = START;
  t.mock.method(Date, "now", () => now);
  const ctx = fakeCtx(),
    r = roomOn(ctx);
  await connect(r);
  spend(ctx, CHANNEL_PER_DAY - 1);
  assert.notEqual((await say(r, "!ranks", { user: "a" })).reason, "channel_limit");
  assert.equal((await say(r, "!ranks", { user: "b" })).reason, "channel_limit");
  assert.equal((await say(r, "!accept", { user: "b", bot: false })).reason, "channel_limit");
  assert.equal(recorded(ctx), CHANNEL_PER_DAY);
  const warnings = ctx.storage.sql.exec("SELECT message FROM error_log WHERE message LIKE '%today%limit%'").toArray();
  assert.equal(warnings.length, 1);
  assert.notEqual((await say(r, "!fray off", { user: "boss" })).reason, "channel_limit");
  assert.notEqual((await say(r, "!fray on", { user: "m", mod: true })).reason, "channel_limit");
  spend(ctx, CHANNEL_PER_DAY + MOD_RESERVE);
  assert.equal((await say(r, "!fray off", { user: "m", mod: true })).reason, "channel_limit");
  now = Date.UTC(2026, 11, 27);
  assert.notEqual((await say(r, "!ranks", { user: "b" })).reason, "channel_limit");
});

test("Twitch's own messages pass a channel at its limit", async () => {
  const ctx = fakeCtx(),
    r = roomOn(ctx);
  await connect(r);
  spend(ctx, CHANNEL_PER_DAY + MOD_RESERVE);
  assert.equal((await say(r, "", { type: "webhook_callback_verification", bot: false })).reason, "no_change");
  assert.equal((await say(r, "", { type: "revocation", bot: false })).reason, "chat_disconnected");
});

test("the day's count survives a restart and the sweep, and a duplicate doesn't add to it", () => {
  const db = fakeSql();
  // the count is kept per sql handle, so a new handle on the same tables is a restarted room
  const restart = () => new Proxy(db, { get: (_, key) => (key === "exec" ? db.exec.bind(db) : undefined) });
  let sql = restart(),
    now = START;
  for (let i = 0; i < 40; i++) {
    assert.equal(claimMessage(sql, "c" + i, now, now), true);
    assert.equal(claimMessage(sql, "c" + i, now, now), false);
    now += EVENTSUB_DEDUPE_MS / 10;
    sql = restart();
    assert.equal(commandsToday(sql, now), i + 1);
  }
  assert.ok(sql.exec("SELECT id FROM eventsub_seen").toArray().length < 40, "the sweep ran");
  now = Date.UTC(2026, 11, 27);
  assert.equal(commandsToday(sql, now), 0);
  assert.equal(commandsToday(restart(), now), 0);
});

test("a line from before midnight that arrives after it doesn't use up the new day, restarted or not", () => {
  const db = fakeSql(),
    midnight = Date.UTC(2026, 11, 27);
  claimMessage(db, "a", midnight - 9_000, midnight - 9_000);
  claimMessage(db, "late", midnight - 2_000, midnight + 5_000);
  claimMessage(db, "new", midnight + 6_000, midnight + 6_000);
  assert.equal(commandsToday(db, midnight + 6_000), 1);
  const restarted = { exec: db.exec.bind(db) } as typeof db; // a new handle on the same tables, all this code uses of it
  assert.equal(commandsToday(restarted, midnight + 6_000), 1);
  assert.equal(commandsToday(db, midnight - 1), 2, "a clock that steps back a day finds that day's own count");
});

test("a chatter with no id is limited too, and a clock that steps back doesn't lock anyone out", async (t) => {
  let now = START;
  t.mock.method(Date, "now", () => now);
  const r = roomOn(fakeCtx());
  await connect(r);
  for (let i = 0; i < CHATTER_PER_MINUTE; i++) await say(r, "!ranks", { user: "" });
  assert.equal((await say(r, "!ranks", { user: "" })).reason, "chatter_limit");
  now -= 3_600_000;
  assert.notEqual((await say(r, "!ranks", { user: "" })).reason, "chatter_limit");
});

// Duels a day: a duel is counted when it starts (rolls), so an open challenge costs nothing until it is accepted.
const DAY_MS = 86_400_000;
const DUEL_LIMIT_TEXT = /duels are done for today/;
const money = (r: { state: () => { players: { userId: string; dollars?: number; elo: number }[] } }) =>
  r.state().players.map((p) => [p.userId, p.dollars ?? 0, p.elo]);

test("duel limit: at 500 duels a day a new challenge, a bot fight and a rematch start nothing, change no money or Elo, and answer once per 10 minutes", async (t) => {
  let now = START;
  t.mock.method(Date, "now", () => now);
  const r = await botRoom({ BOT_LOGIN: "pixfray" }, "alice", "bob");
  const day = Math.floor(START / DAY_MS);
  r.edit((s) => {
    s.duelDay = { day, n: DUELS_PER_DAY };
  });
  const before = money(r);
  const duels = r.state().duels.length;
  assert.match(await r.line("u1", "alice", "!fight @bob"), DUEL_LIMIT_TEXT);
  assert.equal(await r.line("u1", "alice", "!fight @bob"), "", "the same room, 10 minutes later is the next reply");
  assert.equal(await r.line("u1", "alice", "!fight @pixfray"), "", "a bot fight inside the window is silent too");
  now += 10 * 60_000;
  assert.match(await r.line("u1", "alice", "!fight @pixfray"), DUEL_LIMIT_TEXT, "a bot fight answers after 10 minutes");
  assert.equal(r.state().duels.length, duels, "no duel opened or started");
  // The bot joins the arena as a fighter before a bot fight is refused; its row is the only new one.
  assert.deepEqual(
    money(r).filter(([id]) => before.some(([b]) => b === id)),
    before,
    "money and Elo unchanged on refusal",
  );
  assert.equal(r.state().duelDay?.n, DUELS_PER_DAY, "the count stays at the limit");
});

// The SQL statements that wrote rows while `run` ran.
const writesBy = async (r: { ctx: FakeState }, run: () => Promise<unknown>) => {
  const statements: string[] = [];
  const sql = r.ctx.storage.sql;
  const exec = sql.exec.bind(sql);
  // The wrapper returns the same cursor; it only records which statements wrote rows.
  const wrapped = (...args: [string, ...unknown[]]) => {
    // The spread forwards the original arguments; the cast restores the overloaded signature the fake binds.
    const cursor = exec(...(args as Parameters<typeof exec>));
    if (cursor.rowsWritten) statements.push(args[0]);
    return cursor;
  };
  // Same overloaded signature as the fake's exec, so the wrapper can replace it.
  sql.exec = wrapped as typeof sql.exec;
  try {
    await run();
  } finally {
    sql.exec = exec;
  }
  return statements;
};

test("duel limit: a refused bot fight or challenge writes no profile or duel rows", async (t) => {
  let now = START;
  t.mock.method(Date, "now", () => now);
  const r = await botRoom({ BOT_LOGIN: "pixfray" }, "alice", "bob");
  r.edit((s) => {
    s.duelDay = { day: Math.floor(START / DAY_MS), n: DUELS_PER_DAY };
  });
  await connect(r);
  const players = r.state().players.length;
  now += 10 * 60_000;
  const botFight = await writesBy(r, () => r.line("u1", "alice", "!fight @pixfray"));
  now += 10 * 60_000;
  const challenge = await writesBy(r, () => r.line("u1", "alice", "!fight @bob"));
  assert.equal(r.state().players.length, players, "the bot did not join the arena");
  assert.equal(r.state().duels.length, 0, "no duel row");
  assert.equal(
    [...botFight, ...challenge].filter((sql) => /INTO profiles|UPDATE profiles|duels/.test(sql)).length,
    0,
    "a refused bot fight or challenge writes no profile or duel row",
  );
});

test("duel limit: a rematch at 500 duels starts nothing", async (t) => {
  let now = START;
  t.mock.method(Date, "now", () => now);
  const r = await botRoom({ BOT_LOGIN: "pixfray" }, "alice", "bob");
  await r.line("u1", "alice", "!fight @pixfray");
  now += 3 * 60_000;
  r.edit((s) => {
    s.duelDay = { day: Math.floor(START / DAY_MS), n: DUELS_PER_DAY };
  });
  const duels = r.state().duels.length;
  const before = money(r);
  assert.match(await r.line("u1", "alice", "!rematch"), /^$|duels are done/);
  assert.equal(r.state().duels.length, duels, "no duel opened");
  assert.deepEqual(money(r), before, "money and Elo unchanged");
});

test("duel limit: a challenge opened under the limit is counted only when accepted, and the accept is allowed past the limit", async (t) => {
  const now = START;
  t.mock.method(Date, "now", () => now);
  const r = await botRoom({}, "alice", "bob", "cara", "dan");
  const day = Math.floor(START / DAY_MS);
  r.edit((s) => {
    s.duelDay = { day, n: DUELS_PER_DAY - 1 };
  });
  assert.match(await r.line("u1", "alice", "!fight @bob"), /bob/, "a challenge is not counted yet");
  assert.equal(r.state().duelDay?.n, DUELS_PER_DAY - 1);
  await r.say("u2", "bob", "!accept");
  assert.equal(r.state().duelDay?.n, DUELS_PER_DAY, "the accept starts the duel and counts it");
  assert.match(
    await r.line("u3", "cara", "!fight @dan"),
    /^$|duels are done/,
    "a new challenge is refused at the limit",
  );
});

test("duel limit: the count survives a restart on the same storage", async (t) => {
  const now = START;
  t.mock.method(Date, "now", () => now);
  const r = await botRoom({}, "alice", "bob");
  await r.line("u1", "alice", "!fight @bob");
  await r.say("u2", "bob", "!accept");
  const day = Math.floor(START / DAY_MS);
  assert.deepEqual(r.state().duelDay, { day, n: 1 });
  const again = roomOn(r.ctx);
  assert.deepEqual(again.readState("nesszerra").duelDay, { day, n: 1 }, "a new room reads the same count");
});

test("duel limit: resets at UTC midnight", async (t) => {
  let now = START;
  t.mock.method(Date, "now", () => now);
  const r = await botRoom({}, "alice", "bob");
  const day = Math.floor(START / DAY_MS);
  r.edit((s) => {
    s.duelDay = { day, n: DUELS_PER_DAY };
  });
  now = Date.UTC(2026, 11, 27, 0, 0, 5);
  const reply = await r.line("u1", "alice", "!fight @bob");
  assert.doesNotMatch(reply, DUEL_LIMIT_TEXT);
  assert.match(reply, /bob/);
});

test("duel limit: a duel already running finishes after the limit is reached", async (t) => {
  const now = START;
  t.mock.method(Date, "now", () => now);
  const r = await botRoom({}, "alice", "bob");
  await r.line("u1", "alice", "!fight @bob");
  await r.say("u2", "bob", "!accept");
  r.edit((s) => {
    s.duelDay = { day: Math.floor(START / DAY_MS), n: DUELS_PER_DAY };
  });
  assert.doesNotMatch(await r.line("u1", "alice", "!attack"), DUEL_LIMIT_TEXT, "a running duel keeps playing");
  assert.equal(r.state().duelDay?.n, DUELS_PER_DAY, "moves do not count as duels");
});

test("duel limit: other commands still work at the limit", async (t) => {
  const now = START;
  t.mock.method(Date, "now", () => now);
  const r = await botRoom({}, "alice", "bob");
  r.edit((s) => {
    s.duelDay = { day: Math.floor(START / DAY_MS), n: DUELS_PER_DAY };
  });
  assert.match(await r.line("u1", "alice", "!ranks"), /./);
  assert.doesNotMatch(await r.line("u1", "alice", "!wallet"), DUEL_LIMIT_TEXT);
});

test("duel limit: a state saved before the counter existed still runs duels", async (t) => {
  const now = START;
  t.mock.method(Date, "now", () => now);
  const r = await botRoom({}, "alice", "bob");
  r.edit((s) => {
    delete s.duelDay;
  });
  await r.line("u1", "alice", "!fight @bob");
  await r.say("u2", "bob", "!accept");
  assert.equal(r.state().duels.filter((d) => d.status === "completed").length, 1);
  assert.equal(r.state().duelDay?.n, 1);
});

test("duel limit: the most past the limit is the open challenges (at most maxDuels - 1 extra)", async (t) => {
  const now = START;
  t.mock.method(Date, "now", () => now);
  const names = ["alice", "bob", "cara", "dan"] as const;
  const ids = ["u1", "u2", "u3", "u4"] as const;
  const r = await botRoom({}, ...names);
  r.edit((s) => {
    s.duelDay = { day: Math.floor(START / DAY_MS), n: DUELS_PER_DAY - 1 };
  });
  await r.line(ids[0], names[0], "!fight @bob");
  await r.line(ids[2], names[2], "!fight @dan");
  await r.say(ids[1], names[1], "!accept");
  await r.say(ids[3], names[3], "!accept");
  assert.equal(
    r.state().duelDay?.n,
    DUELS_PER_DAY + 1,
    "two challenges opened at 499 are both accepted: the overshoot is 1 here",
  );
});

test("duel limit: a bot fight on the channel's own subscription (no botId) starts nothing at 500 duels, and neither does !rematch", async (t) => {
  let now = START;
  t.mock.method(Date, "now", () => now);
  const r = await botRoom({ BOT_LOGIN: "pixfray" }, "alice", "bob");
  await r.line("u1", "alice", "!fight @pixfray");
  now += 10 * 60_000;
  r.edit((s) => {
    s.duelDay = { day: Math.floor(START / DAY_MS), n: DUELS_PER_DAY };
  });
  const duels = r.state().duels.length;
  const before = money(r);
  for (const text of ["!fight @pixfray", "!rematch"]) {
    // The delivery names no bot account (no botId), as the channel's own subscription sends it.
    await r.post("/eventsub?origin=" + encodeURIComponent(r.botOrigin), {
      messageId: "nobot-" + text,
      messageType: "notification",
      bot: true,
      timestamp: Date.now(),
      subscription: { id: "sub-bot", status: "enabled" },
      event: {
        broadcaster_user_id: "owner1",
        broadcaster_user_login: "nesszerra",
        chatter_user_id: "u1",
        chatter_user_login: "alice",
        chatter_user_name: "alice",
        message_id: "nb-" + text,
        message: { text },
        mod: false,
      },
    });
  }
  assert.equal(r.state().duels.length, duels, "no duel opened");
  assert.equal(r.state().duelDay?.n, DUELS_PER_DAY, "the count stays at the limit");
  assert.deepEqual(money(r), before, "money and Elo unchanged");
});

test("duel limit: at 500 duels a fight with a busy fighter says the limit, not that it is in line", async (t) => {
  let now = START;
  t.mock.method(Date, "now", () => now);
  const r = await botRoom({}, "alice", "bob", "cara");
  await r.line("u3", "cara", "!fight @bob");
  r.edit((s) => {
    s.duelDay = { day: Math.floor(START / DAY_MS), n: DUELS_PER_DAY };
  });
  assert.match(await r.line("u1", "alice", "!fight @bob"), DUEL_LIMIT_TEXT);
  assert.equal(r.state().queue.length, 0, "nothing waits in line for a day that is full");
});

test("duel limit: a fight already in line ends quietly when the limit is reached", async (t) => {
  let now = START;
  t.mock.method(Date, "now", () => now);
  const r = await botRoom({}, "alice", "bob", "cara");
  r.edit((s) => {
    s.config.quickDuel = true;
  });
  await r.line("u3", "cara", "!fight @bob");
  await r.line("u1", "alice", "!fight @bob");
  assert.equal(r.state().queue.length, 1, "alice waits in line behind cara's challenge");
  r.edit((s) => {
    s.duelDay = { day: Math.floor(START / DAY_MS), n: DUELS_PER_DAY };
  });
  // Only game events run the queue's expiry (!ranks is a read), so dan's fight line does it.
  now += 1_000;
  await r.line("u4", "dan", "!fight @bob");
  assert.equal(r.state().queue.length, 0, "the queued fight is dropped");
  assert.equal(r.state().duels.filter((d) => d.a === "u1" && d.status === "pending").length, 0);
});

test("duel limit: !rematch at 500 duels accepts an open challenge, also when the last opponent was the bot", async (t) => {
  let now = START;
  t.mock.method(Date, "now", () => now);
  const r = await botRoom({ BOT_LOGIN: "pixfray" }, "alice", "bob");
  await r.line("u1", "alice", "!fight @pixfray");
  now += 10 * 60_000;
  await r.line("u2", "bob", "!fight @alice");
  r.edit((s) => {
    s.duelDay = { day: Math.floor(START / DAY_MS), n: DUELS_PER_DAY };
  });
  const reply = await r.line("u1", "alice", "!rematch");
  assert.doesNotMatch(reply, DUEL_LIMIT_TEXT);
  assert.equal(r.state().duels.filter((d) => d.status === "pending").length, 0, "bob's open challenge was accepted");
});

test("duel limit: the limit's reply goes out at most once per 10 minutes even when the room sleeps between lines", async (t) => {
  let now = START;
  t.mock.method(Date, "now", () => now);
  const seeded = await botRoom({}, "alice", "bob");
  seeded.edit((s) => {
    s.duelDay = { day: Math.floor(START / DAY_MS), n: DUELS_PER_DAY };
  });
  const ctx = seeded.ctx;
  const replies: string[] = [];
  for (let i = 0; i < 20; i++) {
    now += 25_000;
    // A new room object on the same storage each time: the room slept and woke between lines.
    const body = await say(roomOn(ctx), "!fight @bob", { user: "u1" });
    if (DUEL_LIMIT_TEXT.test(String(body.reply ?? ""))) replies.push(String(body.reply));
  }
  assert.equal(replies.length, 1, "one limit line over 500 seconds, not one per wake-up");
});
