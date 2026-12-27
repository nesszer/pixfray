// Feedback (!feedback): text cleaning, storage, dedupe, limits and the Discord embed (steps 1 and 2).
// Run with: node --import ./tests/register.ts --test tests/feedback.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { ChannelRoom } from "../server/channel.ts";
import { cleanFeedback, feedbackList, pingFeedback, saveFeedback } from "../server/feedback.ts";
import type { FeedbackEntry } from "../server/feedback.ts";
import { feedbackEmbed, inertText } from "../server/discord.ts";
import type { FeedbackNotice } from "../server/discord.ts";
import { asEnv, fakeCtx } from "./fakes.ts";
import type { Loose } from "./fakes.ts";
import {
  call as apiCall,
  INTERNAL,
  memoryAuth,
  namespace,
  realRooms,
  roomCall,
  SECRETS,
  signedIn,
  signIn,
} from "./worker-fakes.ts";
import type { User } from "./worker-fakes.ts";
import { chatHelpText } from "../server/replies.ts";

const NOW = 1_800_000_000_000;

function setup(extra: Record<string, string> = {}) {
  const ctx = fakeCtx();
  const room = new ChannelRoom(ctx, asEnv({ INTERNAL_SECRET: INTERNAL, ...extra }));
  return { room, sql: ctx.storage.sql };
}

const entry = (n: number, now: number): FeedbackEntry => ({
  userId: "u" + n,
  login: "user" + n,
  text: "idea " + n,
  messageId: "m" + n + "-" + now,
});

test("cleanFeedback: keeps every word and strips invisible characters and newlines", () => {
  assert.equal(cleanFeedback("!feedback please add a team mode"), "please add a team mode");
  assert.equal(
    cleanFeedback("!feedback one\u200Btwo\u202Ethree\x07four\u{E0000}five\nsix\t seven"),
    "onetwothreefourfive six seven",
  );
  assert.equal(cleanFeedback("!feedback   spaced   out  "), "spaced out");
  assert.equal(cleanFeedback("!feedback"), "");
  assert.equal(cleanFeedback("!feedback   \u200B\n "), "");
});

test("cleanFeedback: caps at 400 code points", () => {
  const ascii = cleanFeedback("!feedback " + "a".repeat(450));
  assert.equal(ascii.length, 400);
  const emoji = cleanFeedback("!feedback " + "\u{1F600}".repeat(450));
  assert.equal([...emoji].length, 400);
});

test("saveFeedback: one per 60 s per user, refused at 59999 ms and allowed at 60000 ms", () => {
  const { room } = setup();
  assert.equal(saveFeedback(room, entry(1, NOW), NOW), "saved");
  assert.equal(saveFeedback(room, { ...entry(1, NOW + 59999), messageId: "m-next" }, NOW + 59999), "minute_limit");
  assert.equal(saveFeedback(room, { ...entry(1, NOW + 60000), messageId: "m-later" }, NOW + 60000), "saved");
  assert.equal(feedbackList(room).count, 2);
});

test("saveFeedback: 5 per UTC day then day_limit, allowed again the next UTC day", () => {
  const { room } = setup();
  const dayStart = Date.UTC(2027, 0, 1);
  for (let i = 0; i < 5; i++) {
    const at = dayStart + i * 60_001;
    assert.equal(saveFeedback(room, { ...entry(1, at), messageId: "day-" + i }, at), "saved");
  }
  const sixthAt = dayStart + 5 * 60_001;
  assert.equal(saveFeedback(room, { ...entry(1, sixthAt), messageId: "day-5" }, sixthAt), "day_limit");
  const nextDay = dayStart + 86_400_000 + 60_000;
  assert.equal(saveFeedback(room, { ...entry(1, nextDay), messageId: "day-next" }, nextDay), "saved");
});

test("saveFeedback: a redelivered message id is a duplicate", () => {
  const { room } = setup();
  assert.equal(saveFeedback(room, entry(1, NOW), NOW), "saved");
  assert.equal(
    saveFeedback(room, { userId: "u2", login: "user2", text: "other", messageId: entry(1, NOW).messageId }, NOW + 5000),
    "duplicate",
  );
  assert.equal(feedbackList(room).count, 1);
});

test("saveFeedback: keeps the newest 200 rows and keeps limits and dedupe for pruned rows", () => {
  const { room, sql } = setup();
  assert.equal(saveFeedback(room, entry(1, NOW), NOW), "saved");
  for (let i = 2; i <= 205; i++) {
    assert.equal(saveFeedback(room, entry(i, NOW), NOW), "saved");
  }
  const count = Number(sql.exec("SELECT COUNT(*) AS n FROM feedback").toArray()[0]?.n ?? 0);
  assert.equal(count, 200);
  const first = sql.exec("SELECT login FROM feedback ORDER BY id ASC LIMIT 1").toArray()[0];
  assert.equal(String(first?.login), "user6"); // users 1..5 were pruned
  assert.equal(
    saveFeedback(room, { ...entry(1, NOW + 1000), messageId: "m-fresh" }, NOW + 1000),
    "minute_limit",
    "a pruned user still waits a minute",
  );
  assert.equal(saveFeedback(room, entry(1, NOW), NOW + 5000), "duplicate", "a pruned message id still dedupes");
});

test("feedbackList: newest first with all fields", () => {
  const { room } = setup();
  assert.equal(saveFeedback(room, entry(1, NOW), NOW), "saved");
  assert.equal(saveFeedback(room, entry(2, NOW + 60_000), NOW + 60_000), "saved");
  const list = feedbackList(room);
  assert.equal(list.count, 2);
  assert.deepEqual(
    list.items.map((i) => ({ login: i.login, text: i.text, messageId: i.messageId })),
    [
      { login: "user2", text: "idea 2", messageId: "m2-" + (NOW + 60_000) },
      { login: "user1", text: "idea 1", messageId: "m1-" + NOW },
    ],
  );
  assert.equal(typeof list.items[0]?.id, "number");
});

test("inertText: links, mentions and markdown print as typed", () => {
  assert.equal(
    inertText("**bold** [x](https://evil.example) <@123> @everyone"),
    "\\*\\*bold\\*\\* \\[x\\]\\(https\u200B\\://evil.example\\) \\<\\@\u200B123\\> \\@\u200Beveryone",
  );
  assert.equal(inertText("1. first"), "1\\. first");
});

test("feedbackEmbed: who on top, the escaped words as a heading, links below, gray test, held back", () => {
  const note: FeedbackNotice = { login: "nes_zerra", text: "**hi** @everyone", at: NOW, heldBack: 0, test: false };
  const links =
    "\n-# [Channel](https://www.twitch.tv/some_one) · [All feedback](https://pixfray.test/api/feedback/some_one)";
  assert.deepEqual(feedbackEmbed("https://pixfray.test", "some_one", note), {
    author: { name: "nes_zerra in some_one", url: "https://www.twitch.tv/nes_zerra" },
    description: "### \\*\\*hi\\*\\* \\@\u200Beveryone" + links,
    color: 0xc9a45c,
    timestamp: new Date(NOW).toISOString(),
  });
  const testEmbed = feedbackEmbed("https://pixfray.test", "some_one", { ...note, test: true, heldBack: 2 });
  assert.equal(testEmbed.author?.name, "TEST · nes_zerra in some_one");
  assert.equal(testEmbed.color, 0x8b8d98);
  assert.equal(testEmbed.footer?.text, "+2 more saved without a ping");
  const at120 = feedbackEmbed("https://pixfray.test", "some_one", { ...note, text: "a".repeat(120) });
  assert.equal(at120.description, "### " + "a".repeat(120) + links);
  const long = feedbackEmbed("https://pixfray.test", "some_one", { ...note, text: "a".repeat(121) });
  assert.equal(long.description, "a".repeat(121) + links, "long feedback is not one big heading");
});

test("pingFeedback: posts one embed with no mentions and marks fake chat as a test", async (t) => {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
    return new Response(null, { status: 204 });
  });
  const ctx = fakeCtx();
  const room = new ChannelRoom(
    ctx,
    asEnv({
      INTERNAL_SECRET: INTERNAL,
      SENTRY_DISCORD_WEBHOOK: "https://discord.test/hook",
      PUBLIC_ORIGIN: "https://pixfray.test",
    }),
  );
  pingFeedback(room, "nesszerra", "https://staging.pixfray.xyz", {
    login: "user1",
    text: "hello **world**",
    at: NOW,
    test: true,
  });
  await Promise.all(ctx.waited);
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.ok(call);
  assert.equal(call.url, "https://discord.test/hook");
  assert.deepEqual(call.body.allowed_mentions, { parse: [] });
  // as: the body is the JSON sendFeedbackNotice posted, where embeds is an array of objects.
  const embeds = call.body.embeds as Record<string, unknown>[];
  assert.ok(Array.isArray(embeds) && embeds.length === 1);
  assert.deepEqual(embeds[0]?.author, { name: "TEST · user1 in nesszerra", url: "https://www.twitch.tv/user1" });
  assert.ok(String(embeds[0]?.description).includes("https://pixfray.test/api/feedback/nesszerra"));
});

test("pingFeedback: 5 a minute per channel, held rows counted on the next ping", async (t) => {
  const calls: { body: Record<string, unknown> }[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ body: JSON.parse(String(init.body)) });
    return new Response(null, { status: 204 });
  });
  const ctx = fakeCtx();
  const room = new ChannelRoom(
    ctx,
    asEnv({ INTERNAL_SECRET: INTERNAL, SENTRY_DISCORD_WEBHOOK: "https://discord.test/hook" }),
  );
  const note = { login: "user1", text: "idea", at: NOW, test: false };
  for (let i = 0; i < 5; i++) pingFeedback(room, "nesszerra", "https://staging.pixfray.xyz", { ...note, at: NOW + i });
  pingFeedback(room, "nesszerra", "https://staging.pixfray.xyz", { ...note, at: NOW + 10 });
  pingFeedback(room, "nesszerra", "https://staging.pixfray.xyz", { ...note, at: NOW + 11 });
  await Promise.all(ctx.waited);
  assert.equal(calls.length, 5);
  pingFeedback(room, "nesszerra", "https://staging.pixfray.xyz", { ...note, at: NOW + 60_000 });
  await Promise.all(ctx.waited);
  assert.equal(calls.length, 6);
  // as: the sixth posted body has the same shape, an array of embed objects.
  const embeds = calls[5]?.body.embeds as Record<string, unknown>[];
  assert.ok(JSON.stringify(embeds[0]?.footer).includes("2 more saved without a ping"));
});

test("pingFeedback: a post that fails puts its held-back count back for the next ping", async (t) => {
  let status = 500;
  const calls: { body: Record<string, unknown> }[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ body: JSON.parse(String(init.body)) });
    return new Response(null, { status });
  });
  const ctx = fakeCtx();
  const room = new ChannelRoom(
    ctx,
    asEnv({ INTERNAL_SECRET: INTERNAL, SENTRY_DISCORD_WEBHOOK: "https://discord.test/hook" }),
  );
  const note = { login: "user1", text: "idea", at: NOW, test: false };
  const ping = (at: number) => pingFeedback(room, "nesszerra", "https://staging.pixfray.xyz", { ...note, at });
  for (let i = 0; i < 5; i++) ping(NOW + i);
  ping(NOW + 10); // held back: the sixth in the minute
  ping(NOW + 60_000); // sent with the held one, and the post fails (500)
  await Promise.all(ctx.waited);
  assert.equal(calls.length, 6);
  status = 204;
  ping(NOW + 60_001); // a slot is free again, and the held count went back
  await Promise.all(ctx.waited);
  assert.equal(calls.length, 7);
  assert.match(JSON.stringify(calls[6]?.body.embeds), /1 more saved without a ping/);
});

// --- !feedback through the room's chat path (bot EventSub deliveries and the dev tools' fake chat) ---
const BOT_ORIGIN = "https://staging.example";
const countFeedback = (ctx: ReturnType<typeof fakeCtx>) =>
  Number(ctx.storage.sql.exec("SELECT COUNT(*) AS n FROM feedback").toArray()[0]?.n ?? 0);
const texts = (ctx: ReturnType<typeof fakeCtx>) =>
  ctx.storage.sql
    .exec("SELECT text FROM feedback ORDER BY id")
    .toArray()
    .map((r) => String(r.text));

/** A room with CHAT_BOT=1 and the bot's EventSub subscription connected (no live stream, no saved fighters). */
async function chatSetup(extra: Record<string, string> = {}) {
  const ctx = fakeCtx();
  const room = new ChannelRoom(ctx, asEnv({ INTERNAL_SECRET: INTERNAL, CHAT_BOT: "1", ...extra }));
  await roomCall(room, "/chat", {
    method: "POST",
    body: { action: "connected", subscriptionId: "sub-bot", status: "enabled", createdAt: Date.now() },
  });
  return { room, ctx, sql: ctx.storage.sql };
}

let deliveries = 0;
/** One Twitch chat line delivered to the bot, as the Worker forwards it to POST /eventsub. */
async function chatLine(
  room: ChannelRoom,
  {
    id = "u1",
    login = "alice",
    text,
    messageId,
    delivery = "delivery-" + ++deliveries,
  }: { id?: string; login?: string; text: string; messageId?: string; delivery?: string },
) {
  return roomCall(room, "/eventsub?origin=" + encodeURIComponent(BOT_ORIGIN), {
    method: "POST",
    body: {
      messageId: delivery,
      messageType: "notification",
      bot: true,
      botId: "u9",
      timestamp: Date.now(),
      subscription: { id: "sub-bot", status: "enabled" },
      event: {
        broadcaster_user_id: "owner1",
        broadcaster_user_login: "nesszerra",
        chatter_user_id: id,
        chatter_user_login: login,
        chatter_user_name: login,
        message_id: messageId ?? "tm-" + delivery,
        message: { text },
        mod: false,
      },
    },
  });
}

test("chat !feedback: saves the full text for any viewer, offline and with no fighter; !SUGGEST is a hidden alias", async () => {
  const { room, ctx } = await chatSetup();
  const one = await chatLine(room, { text: "!feedback please add a team mode with friends" });
  assert.equal(one.status, 200);
  assert.equal(one.body.reply, "@alice thanks, your feedback was saved for the PixFray owner.");
  assert.ok(!one.body.reply.includes("team mode"), "the reply never repeats the text");
  const two = await chatLine(room, { id: "u2", login: "bob", text: "!SUGGEST another idea with many words" });
  assert.equal(two.body.reply, "@bob thanks, your feedback was saved for the PixFray owner.");
  assert.deepEqual(texts(ctx), ["please add a team mode with friends", "another idea with many words"]);
  assert.equal(room.readState("nesszerra").players.length, 0, "no saved fighter needed");
});

test("chat !feedback: empty text gets one usage line and saves nothing", async () => {
  const { room, ctx } = await chatSetup();
  const r = await chatLine(room, { text: "!feedback   " });
  assert.equal(r.body.reply, "@alice type !feedback <your idea or request> to send it to the PixFray owner.");
  assert.equal(countFeedback(ctx), 0);
});

test("chat !feedback: the same message id under a new delivery id saves and pings once", async (t) => {
  const calls: Loose[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string | URL | Request, init: RequestInit = {}) => {
    calls.push(JSON.parse(String(init.body)));
    return new Response(null, { status: 204 });
  });
  const { room, ctx } = await chatSetup({ SENTRY_DISCORD_WEBHOOK: "https://discord.test/hook" });
  const first = await chatLine(room, { text: "!feedback same message", messageId: "tw-same" });
  assert.match(String(first.body.reply), /thanks/);
  await Promise.all(ctx.waited);
  const again = await chatLine(room, { text: "!feedback same message", messageId: "tw-same" });
  assert.deepEqual(again.body, { ok: true, reason: "duplicate", reply: "" });
  await Promise.all(ctx.waited);
  assert.equal(countFeedback(ctx), 1);
  assert.equal(calls.length, 1, "the duplicate does not ping again");
});

test("chat !feedback: per-minute and daily limits answer politely and save nothing", async () => {
  const { room, ctx } = await chatSetup();
  await chatLine(room, { id: "u1", login: "alice", text: "!feedback first idea" });
  const minute = await chatLine(room, { id: "u1", login: "alice", text: "!feedback second idea" });
  assert.equal(minute.body.reply, "@alice one !feedback a minute, please try again shortly.");
  assert.equal(countFeedback(ctx), 1);
  const at = Date.now();
  for (let i = 0; i < 5; i++)
    ctx.storage.sql.exec("INSERT INTO feedback_uses (message_id, user_id, at) VALUES (?, ?, ?)", "day-" + i, "u2", at);
  const day = await chatLine(room, { id: "u2", login: "bob", text: "!feedback sixth idea" });
  assert.equal(day.body.reply, "@bob that is 5 today, thank you! You can send more after midnight UTC.");
  assert.equal(countFeedback(ctx), 1);
});

test("chat !feedback: rows are still saved when the bot's reply cap is full", async () => {
  const { room, ctx } = await chatSetup();
  room.botReplies = Array.from({ length: 30 }, () => Date.now());
  const r = await chatLine(room, { text: "!feedback saved under a full reply cap" });
  assert.equal(r.body.reason, "reply_limit");
  assert.equal(r.body.reply, "");
  assert.deepEqual(texts(ctx), ["saved under a full reply cap"]);
});

test("chat !feedback: a custom !suggest or !feedback wins; new !feedback is taken", async () => {
  const { room, ctx } = await chatSetup();
  const admin = (action: string, payload: Record<string, unknown>) =>
    roomCall(room, "/admin", {
      method: "POST",
      body: { actorId: "mod1", actorName: "nesszerra", actorRole: "broadcaster", action, payload },
    });
  const taken = await admin("saveCommand", { name: "!feedback", reply: "x" });
  assert.equal(taken.body.error, "command_name_taken");
  const saved = await admin("saveCommand", { name: "!suggest", reply: "my custom suggest" });
  assert.equal(saved.body.ok, true);
  const custom = await chatLine(room, { text: "!suggest hello" });
  assert.equal(custom.body.reply, "my custom suggest");
  assert.equal(countFeedback(ctx), 0);
  // A !feedback row saved directly into bot_commands (older data) wins over the built-in command too.
  ctx.storage.sql.exec(
    "INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES (?, ?, ?, ?)",
    "!feedback",
    "my custom feedback",
    Date.now(),
    "mod1",
  );
  const direct = await chatLine(room, { id: "u2", login: "bob", text: "!feedback hello" });
  assert.equal(direct.body.reply, "my custom feedback");
  assert.equal(countFeedback(ctx), 0);
});

test("chat !feedback: a failed webhook leaves the row and reply unchanged, and the text is never logged", async (t) => {
  const logged: string[] = [];
  const record = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  };
  t.mock.method(console, "warn", record);
  t.mock.method(console, "log", record);
  t.mock.method(console, "error", record);
  let mode: "500" | "throw" = "500";
  t.mock.method(globalThis, "fetch", async () => {
    if (mode === "throw") throw new TypeError("fetch failed");
    return new Response("boom", { status: 500 });
  });
  const { room, ctx } = await chatSetup({ SENTRY_DISCORD_WEBHOOK: "https://discord.test/hook" });
  const secret = "uniquefeedbacktextneverlogged";
  const first = await chatLine(room, { text: "!feedback " + secret });
  assert.equal(first.body.reply, "@alice thanks, your feedback was saved for the PixFray owner.");
  await Promise.all(ctx.waited);
  mode = "throw";
  const second = await chatLine(room, { id: "u2", login: "bob", text: "!feedback thrown webhook text" });
  assert.equal(second.body.reply, "@bob thanks, your feedback was saved for the PixFray owner.");
  await Promise.all(ctx.waited);
  assert.deepEqual(texts(ctx), [secret, "thrown webhook text"]);
  assert.ok(!logged.join("\n").includes(secret), "message text is never logged");
});

test("chat !feedback: fake chat saves and marks its Discord embed as a test", async (t) => {
  const calls: Loose[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string | URL | Request, init: RequestInit = {}) => {
    calls.push(JSON.parse(String(init.body)));
    return new Response(null, { status: 204 });
  });
  const ctx = fakeCtx();
  const room = new ChannelRoom(
    ctx,
    asEnv({
      INTERNAL_SECRET: INTERNAL,
      DEV_TOOLS_TOKEN: "x".repeat(40),
      SENTRY_DISCORD_WEBHOOK: "https://discord.test/hook",
    }),
  );
  const r = await roomCall(room, "/dev-chat", {
    method: "POST",
    body: { userId: "u1", username: "alice", displayName: "alice", text: "!feedback fake chat idea" },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.reply, "@alice thanks, your feedback was saved for the PixFray owner.");
  await Promise.all(ctx.waited);
  assert.deepEqual(texts(ctx), ["fake chat idea"]);
  assert.equal(calls.length, 1);
  const embeds = calls[0]?.embeds;
  assert.equal(embeds[0]?.author?.name, "TEST · alice in nesszerra");
});

test("pingFeedback: no webhook, a 500 and a thrown fetch never throw", async (t) => {
  t.mock.method(console, "warn", () => {});
  let mode: "500" | "throw" = "500";
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    if (mode === "throw") throw new TypeError("fetch failed");
    return new Response("boom", { status: 500 });
  });
  const noHook = fakeCtx();
  const noHookRoom = new ChannelRoom(noHook, asEnv({ INTERNAL_SECRET: INTERNAL }));
  pingFeedback(noHookRoom, "nesszerra", "https://staging.pixfray.xyz", {
    login: "user1",
    text: "idea",
    at: NOW,
    test: false,
  });
  await Promise.all(noHook.waited);
  assert.equal(calls, 0, "no webhook never fetches");
  const failCtx = fakeCtx();
  const failRoom = new ChannelRoom(
    failCtx,
    asEnv({ INTERNAL_SECRET: INTERNAL, SENTRY_DISCORD_WEBHOOK: "https://discord.test/hook" }),
  );
  pingFeedback(failRoom, "nesszerra", "https://staging.pixfray.xyz", {
    login: "user1",
    text: "idea",
    at: NOW,
    test: false,
  });
  await Promise.all(failCtx.waited);
  assert.equal(calls, 1);
  mode = "throw";
  pingFeedback(failRoom, "nesszerra", "https://staging.pixfray.xyz", {
    login: "user1",
    text: "idea",
    at: NOW + 60_000,
    test: false,
  });
  await Promise.all(failCtx.waited);
  assert.equal(calls, 2);
});

// --- !fray help line names !feedback, keeps the link last and stays within the chat line cap ---
test("chatHelpText: !fray mentions !feedback, keeps the link last and fits the reply cap", () => {
  const channel = "a".repeat(25);
  const line = chatHelpText({ origin: "https://staging.pixfray.xyz", channel, loot: true });
  assert.ok(line.includes("!feedback"), line);
  assert.ok(line.length <= 380, `line is ${line.length} chars`);
  assert.match(line, new RegExp(` Gear up at https://staging\\.pixfray\\.xyz/\\?channel=${channel}$`));
});

// --- the owner API: GET /api/feedback/<channel> ---

const MOD: User = { id: "3", login: "modder", displayName: "Modder" };
const DEV = "x".repeat(40);
function apiFixture(extra: Record<string, string> = {}) {
  const entries = new Map<string, Loose>();
  const real = realRooms();
  const env = asEnv({
    ...SECRETS,
    AUTH: memoryAuth(entries),
    ROOMS: namespace(real.fetch),
    ...extra,
  });
  return { env, entries, real };
}

test("feedback API: the owner gets rows newest first", async () => {
  const f = apiFixture();
  saveFeedback(f.real.room("nesszerra"), { userId: "u1", login: "alice", text: "first idea", messageId: "api-1" }, NOW);
  saveFeedback(
    f.real.room("nesszerra"),
    { userId: "u2", login: "bob", text: "second idea", messageId: "api-2" },
    NOW + 1,
  );
  const r = await apiCall(f.env, "/api/feedback/nesszerra", "GET", undefined, await signedIn(f, true));
  assert.equal(r.status, 200);
  assert.equal(r.body.count, 2);
  assert.deepEqual(
    r.body.items.map((x: Loose) => x.login),
    ["bob", "alice"],
  );
  assert.equal(r.body.items[0].text, "second idea");
  assert.equal(r.body.items[1].messageId, "api-1");
});

test("feedback API: any registered channel works, including a paused one", async () => {
  const f = apiFixture();
  f.entries.set("channel:somelogin", { id: "5", login: "somelogin", enabledAt: 1 });
  f.entries.set("channel:pausedlogin", { id: "6", login: "pausedlogin", enabledAt: 1, pausedAt: 2 });
  saveFeedback(f.real.room("somelogin"), { userId: "u1", login: "alice", text: "idea", messageId: "api-3" }, NOW);
  const owner = await signedIn(f, true);
  const on = await apiCall(f.env, "/api/feedback/somelogin", "GET", undefined, owner);
  assert.equal(on.status, 200);
  assert.equal(on.body.count, 1);
  assert.equal(f.real.rooms.has("somelogin"), true);
  const paused = await apiCall(f.env, "/api/feedback/pausedlogin", "GET", undefined, owner);
  assert.equal(paused.status, 200);
  assert.equal(paused.body.count, 0);
  assert.equal(f.real.rooms.has("pausedlogin"), true);
});

test("feedback API: a mod gets 403, a signed-out visitor 401 and the dev token 401", async () => {
  const f = apiFixture();
  saveFeedback(f.real.room("nesszerra"), { userId: "u1", login: "alice", text: "idea", messageId: "api-4" }, NOW);
  const anon = await apiCall(f.env, "/api/feedback/nesszerra", "GET");
  assert.equal(anon.status, 401);
  assert.equal(anon.body.reason, "sign_in_required");
  const mod = await signIn(f.env, MOD);
  const asMod = await apiCall(f.env, "/api/feedback/nesszerra", "GET", undefined, mod);
  assert.equal(asMod.status, 403);
  assert.equal(asMod.body.reason, "owner_only");
  const d = apiFixture({ DEV_TOOLS_TOKEN: DEV });
  await signedIn(d, true);
  const asDev = await apiCall(d.env, "/api/feedback/nesszerra", "GET", undefined, undefined, {
    Authorization: "Bearer " + DEV,
  });
  assert.equal(asDev.status, 401);
  assert.equal(asDev.body.reason, "sign_in_required");
  const owner = await signedIn(f, true);
  const left = await apiCall(f.env, "/api/feedback/nesszerra", "GET", undefined, owner);
  assert.equal(left.body.count, 1, "the refused reads leave the row in place");
});

test("feedback API: an unregistered channel is 404 and no room is made for it", async () => {
  const f = apiFixture();
  const r = await apiCall(f.env, "/api/feedback/ghostlogin", "GET", undefined, await signedIn(f, true));
  assert.equal(r.status, 404);
  assert.equal(r.body.error, "Not found");
  assert.equal(f.real.rooms.has("ghostlogin"), false);
});

test("feedback API: a POST by the owner gets 405", async () => {
  const f = apiFixture();
  const r = await apiCall(f.env, "/api/feedback/nesszerra", "POST", {}, await signedIn(f, true));
  assert.equal(r.status, 405);
  assert.equal(r.body.error, "Use GET");
});
