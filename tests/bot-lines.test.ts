import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { AuthStore, authStub } from "../server/auth.ts";
import type { Env } from "../server/env.ts";
import { botLineFits, type BotLine } from "../server/bot-lines.ts";
import { sendChatMessage } from "../server/eventsub.ts";
import { sendAsBot } from "../server/room-bot.ts";
import { asEnv, fakeCtx } from "./fakes.ts";
import { SECRETS, sqliteAuth } from "./worker-fakes.ts";

// The bot account shares one Twitch allowance of 20 chat lines per 30 s across all channels. The gate keeps 18 of them.
const NOW = 1800000000000;
const CHAT = "/helix/chat/messages";

type ChatReply = { status: number; drop?: string; remaining?: string };

// App-token requests and chat POSTs, answered in order; the last reply repeats. Returns the call log.
function stubChat(t: TestContext, replies: ChatReply[]): string[] {
  const calls: string[] = [];
  let answered = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.host === "id.twitch.tv") {
      calls.push("token");
      return Response.json({
        access_token: "tok-" + calls.length,
        expires_in: 5000,
        refresh_token: "br-renewed",
        scope: [],
      });
    }
    calls.push(url.pathname);
    // The list always has at least one reply, so the index is never past the end.
    const reply = replies[Math.min(answered, replies.length - 1)]!;
    answered++;
    const headers = reply.remaining === undefined ? {} : { "Ratelimit-Remaining": reply.remaining };
    const data = [
      { is_sent: reply.drop === undefined, drop_reason: reply.drop === undefined ? null : { code: reply.drop } },
    ];
    return new Response(JSON.stringify({ data }), { status: reply.status, headers });
  });
  return calls;
}

// Date.now for this test only, moved by hand through the returned object.
function clock(t: TestContext) {
  const now = { ms: NOW };
  t.mock.method(Date, "now", () => now.ms);
  return now;
}

const noSleep = async () => {};

const send = (env: Env, message: string, broadcasterId = "1", system = false) =>
  sendChatMessage(env, { broadcasterId, senderId: "9", message, system, sleep: noSleep });

// Asks the gate for one line; true when the line may go to Twitch.
const allowed = async (AUTH: object, channel: string, system = false): Promise<boolean> =>
  (await authStub(asEnv({ AUTH }), "bot-lines").botLine({ channel, system })).ok;

/** Starts the gate 31 s earlier, so the lines it assumes after a restart have left the window. */
async function warm(now: { ms: number }, AUTH: object) {
  now.ms -= 31000;
  await allowed(AUTH, "warm");
  now.ms += 31000;
}

const countPosts = (calls: string[]) => calls.filter((c) => c === CHAT).length;

test("bot lines: a 19th line in one 30 s window is held back before Twitch sees it", async (t) => {
  clock(t);
  const calls = stubChat(t, [{ status: 200 }]);
  const env = asEnv({ ...SECRETS, AUTH: sqliteAuth().AUTH });
  const results: Awaited<ReturnType<typeof send>>[] = [];
  for (let i = 0; i < 19; i++) results.push(await send(env, "line " + i, i % 2 === 0 ? "1" : "2"));
  assert.ok(countPosts(calls) <= 18, "chat POSTs: " + countPosts(calls));
  for (const r of results) if (!r.sent) assert.equal(r.reason, "bot_busy");
});

test("bot lines: the account budget is 18 in 30 s, system lines included", async (t) => {
  const now = clock(t);
  const { AUTH } = sqliteAuth();
  await warm(now, AUTH);
  for (let i = 0; i < 18; i++) assert.equal(await allowed(AUTH, "1", true), true, "system line " + i);
  assert.equal(await allowed(AUTH, "1", true), false, "19th system line");
  assert.equal(await allowed(AUTH, "2"), false, "viewer line after 18");
});

test("bot lines: one channel gets 14 lines, then the 15th is refused", async (t) => {
  const now = clock(t);
  const { AUTH } = sqliteAuth();
  await warm(now, AUTH);
  for (let i = 0; i < 14; i++) assert.equal(await allowed(AUTH, "1"), true, "line " + i);
  assert.equal(await allowed(AUTH, "1"), false, "15th line from the same channel");
});

test("bot lines: other channels get 3 lines each above 14, up to 17 in total", async (t) => {
  const now = clock(t);
  const { AUTH } = sqliteAuth();
  await warm(now, AUTH);
  for (let i = 0; i < 14; i++) assert.equal(await allowed(AUTH, "1"), true, "ch1 line " + i);
  for (let i = 0; i < 3; i++) assert.equal(await allowed(AUTH, "2"), true, "ch2 line " + i);
  assert.equal(await allowed(AUTH, "2"), false, "ch2 fourth line");
  assert.equal(await allowed(AUTH, "3"), false, "ch3 line at total 17");
});

test("bot lines: a refused line is not counted against the window", async (t) => {
  const now = clock(t);
  const { AUTH } = sqliteAuth();
  await warm(now, AUTH);
  for (let i = 0; i < 14; i++) assert.equal(await allowed(AUTH, "1"), true, "ch1 line " + i);
  assert.equal(await allowed(AUTH, "1"), false, "ch1 15th line");
  for (let i = 0; i < 2; i++) assert.equal(await allowed(AUTH, "2"), true, "ch2 line " + i);
  assert.equal(await allowed(AUTH, "3"), true, "ch3 line: the refused line must not count");
});

test("bot lines: 30 s later the budget is free again", async (t) => {
  const now = clock(t);
  const { AUTH } = sqliteAuth();
  await warm(now, AUTH);
  for (let i = 0; i < 18; i++) assert.equal(await allowed(AUTH, "1", true), true, "system line " + i);
  assert.equal(await allowed(AUTH, "1"), false, "viewer line inside the window");
  now.ms += 30001;
  assert.equal(await allowed(AUTH, "1"), true, "viewer line after 30 s");
});

test("bot lines: the window is read back after the gate object restarts", async (t) => {
  const now = clock(t);
  const fake = sqliteAuth();
  await warm(now, fake.AUTH);
  for (let i = 0; i < 14; i++) assert.equal(await allowed(fake.AUTH, "1"), true, "line " + i);
  // A new handle on the same rows: the gate keeps its window in memory per handle.
  const rows = fake.ctx.storage.sql;
  const restarted = new AuthStore(
    fakeCtx({ sql: { exec: (query, ...params) => rows.exec(query, ...params) } }),
    asEnv({ INTERNAL_SECRET: SECRETS.INTERNAL_SECRET }),
  );
  assert.equal((await restarted.botLine({ channel: "1", system: false })).ok, false, "15th line after restart");
});

test("bot lines: a viewer line waits while the 18 slots are taken", async (t) => {
  const now = clock(t);
  const calls = stubChat(t, [{ status: 200 }]);
  const fake = sqliteAuth();
  await warm(now, fake.AUTH);
  for (let i = 0; i < 18; i++) assert.equal(await allowed(fake.AUTH, "1", true), true, "system line " + i);
  const result = await send(asEnv({ ...SECRETS, AUTH: fake.AUTH }), "viewer line");
  assert.deepEqual(result, { sent: false, reason: "bot_busy" });
  assert.equal(countPosts(calls), 0);
});

test("bot lines: a duplicate re-post takes its own slot", async (t) => {
  const now = clock(t);
  const calls = stubChat(t, [{ status: 200, drop: "msg_duplicate" }, { status: 200 }]);
  const fake = sqliteAuth();
  await warm(now, fake.AUTH);
  for (let i = 0; i < 12; i++) assert.equal(await allowed(fake.AUTH, "1"), true, "line " + i);
  const result = await send(asEnv({ ...SECRETS, AUTH: fake.AUTH }), "unique duplicate line");
  assert.deepEqual(result, { sent: true, reason: "" });
  assert.equal(countPosts(calls), 2);
  assert.equal(await allowed(fake.AUTH, "1"), false, "line after the re-post");
});

test("bot lines: a 429 retry of the same line takes no extra slot", async (t) => {
  const now = clock(t);
  const calls = stubChat(t, [{ status: 429, remaining: "0" }, { status: 200 }]);
  const fake = sqliteAuth();
  await warm(now, fake.AUTH);
  for (let i = 0; i < 17; i++) assert.equal(await allowed(fake.AUTH, "1", true), true, "system line " + i);
  const result = await send(asEnv({ ...SECRETS, AUTH: fake.AUTH }), "room line", "1", true);
  assert.deepEqual(result, { sent: true, reason: "" });
  assert.equal(countPosts(calls), 2);
});

test("bot lines: with the gate unreachable, the line is sent anyway and a warning is logged", async (t) => {
  clock(t);
  const calls = stubChat(t, [{ status: 200 }]);
  const warn = t.mock.method(console, "warn", () => {});
  const base = sqliteAuth().AUTH;
  const down = {
    fetch: async () => {
      throw new Error("gate down");
    },
    botLine: async () => {
      throw new Error("gate down");
    },
  };
  // A stand-in binding: only the gate's object is down, token storage still works.
  const AUTH = { idFromName: base.idFromName, get: (name: string) => (name === "bot-lines" ? down : base.get(name)) };
  const result = await send(asEnv({ ...SECRETS, AUTH }), "line while the gate is down");
  assert.deepEqual(result, { sent: true, reason: "" });
  assert.equal(countPosts(calls), 1);
  assert.equal(warn.mock.callCount(), 1);
});

const linesFor = (channel: string, n: number): BotLine[] => Array.from({ length: n }, () => ({ time: NOW, channel }));

// A gate object whose botLine never answers; every other AUTH call goes to the real stand-in.
const hungGateAuth = () => {
  const base = sqliteAuth().AUTH;
  const hung = { botLine: () => new Promise<never>(() => {}) };
  return { idFromName: base.idFromName, get: (name: string) => (name === "bot-lines" ? hung : base.get(name)) };
};

const reportModerated = (AUTH: object, channel: string, moderated: boolean) =>
  authStub(asEnv({ AUTH }), "bot-lines").botModerated({ channel, moderated });

test("bot lines: a gate that never answers is treated as unreachable after 2 s", { timeout: 5000 }, async (t) => {
  clock(t);
  const calls = stubChat(t, [{ status: 200 }]);
  const warn = t.mock.method(console, "warn", () => {});
  const result = await send(asEnv({ ...SECRETS, AUTH: hungGateAuth() }), "line while the gate hangs");
  assert.deepEqual(result, { sent: true, reason: "" });
  assert.equal(countPosts(calls), 1);
  assert.equal(warn.mock.callCount(), 1);
});

test("bot lines: sendAsBot with a hung gate posts after the 2 s limit and warns", { timeout: 5000 }, async (t) => {
  clock(t);
  const calls = stubChat(t, [{ status: 200 }]);
  const warn = t.mock.method(console, "warn", () => {});
  // sendAsBot reads only room.env; this minimal cast stands in for a ChannelRoom.
  const room = { env: asEnv({ ...SECRETS, AUTH: hungGateAuth() }) } as unknown as Parameters<typeof sendAsBot>[0];
  const { out, failed } = await sendAsBot(room, { broadcaster_id: "1", bot_id: "9", origin: "" }, "room line");
  assert.deepEqual(out, { sent: true, reason: "" });
  assert.equal(failed, false);
  assert.equal(countPosts(calls), 1);
  assert.equal(warn.mock.callCount(), 1);
});

test("bot lines: a moderated channel fits to 75 lines, then only with under 3 own lines, and is refused at 95", () => {
  assert.equal(botLineFits(linesFor("4", 74), "1", false, true), true, "moderated at total 74");
  assert.equal(botLineFits(linesFor("4", 75), "1", false, true), true, "moderated at total 75, no own lines");
  assert.equal(
    botLineFits([...linesFor("1", 3), ...linesFor("4", 72)], "1", false, true),
    false,
    "moderated at 75 with 3 own",
  );
  assert.equal(
    botLineFits([...linesFor("1", 2), ...linesFor("4", 92)], "1", false, true),
    true,
    "moderated at 94 with 2 own",
  );
  assert.equal(botLineFits(linesFor("4", 95), "1", false, true), false, "moderated at total 95");
  assert.equal(
    botLineFits([...linesFor("1", 3), ...linesFor("4", 72)], "1", true, true),
    false,
    "moderated system line at 75 with 3 own",
  );
});

test("bot lines: an unmoderated channel still stops at 17 lines in total", () => {
  assert.equal(botLineFits(linesFor("4", 17), "1", false, false), false, "viewer line at total 17");
});

test("bot lines: a moderated report holds until 2 h later, then the unknown answer uses the 14 rule", async (t) => {
  const now = clock(t);
  const { AUTH } = sqliteAuth();
  await warm(now, AUTH);
  await reportModerated(AUTH, "1", true);
  for (let i = 0; i < 75; i++) assert.equal(await allowed(AUTH, "1"), true, "moderated line " + i);
  assert.equal(await allowed(AUTH, "1"), false, "76th line from the moderated channel");
  now.ms += 2 * 60 * 60 * 1000 + 1;
  for (let i = 0; i < 14; i++) assert.equal(await allowed(AUTH, "1"), true, "unknown-answer line " + i);
  assert.equal(await allowed(AUTH, "1"), false, "15th line after the report expired");
});

test("bot lines: a moderated channel's lines count in the account total", async (t) => {
  clock(t);
  const { AUTH } = sqliteAuth();
  await reportModerated(AUTH, "1", true);
  for (let i = 0; i < 17; i++) assert.equal(await allowed(AUTH, "1"), true, "moderated line " + i);
  assert.equal(await allowed(AUTH, "2"), false, "unmoderated line at total 17");
});
