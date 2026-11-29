// Sentry mode, step 1 (server/sentry.ts): who chats in a sentry channel, and on how many of its live streams. Counts
// only, never message text. Run with: node --import ./tests/register.ts --test tests/sentry.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { ChannelRoom } from "../server/channel.ts";
import { eventsubSecret, handleEventsub, signEventsub } from "../server/eventsub.ts";
import { parseSentryChat } from "../server/parse.ts";
import { recordSentryChat, sentryChannels } from "../server/sentry.ts";
import { asEnv, asExecutionContext, fakeCtx } from "./fakes.ts";
import type { Loose } from "./fakes.ts";
import {
  call as apiCall,
  INTERNAL,
  memoryAuth,
  namespace,
  ORIGIN,
  realRooms,
  roomCall,
  SECRETS,
  signedIn,
  signIn,
} from "./worker-fakes.ts";
import type { User } from "./worker-fakes.ts";

const NOW = 1_800_000_000_000;
const DEV = "x".repeat(40);
const SENTRY = JSON.stringify(["nesszerra"]);
const env = asEnv(SECRETS);

/** A room on fresh SQLite, with the test-site dev tools (so /dev-live works) and the sentry list. */
function setup(extra: Record<string, string> = {}) {
  const ctx = fakeCtx();
  const room = new ChannelRoom(
    ctx,
    asEnv({ INTERNAL_SECRET: INTERNAL, DEV_TOOLS_TOKEN: DEV, SENTRY_CHANNELS: SENTRY, ...extra }),
  );
  return { room, sql: ctx.storage.sql };
}
type Setup = ReturnType<typeof setup>;
const call = (room: ChannelRoom, path: string, body?: unknown) =>
  roomCall(room, path, { method: body === undefined ? "GET" : "POST", body });
const devLive = (room: ChannelRoom, live: boolean, streamId = "") =>
  call(room, "/dev-live", live ? { live, streamId } : { live });
let lines = 0;
/** A chat line as the Worker forwards it to /sentry/chat (ids and login only). */
const say = (room: ChannelRoom, userId: string, login: string, messageId = "line-" + ++lines) =>
  call(room, "/sentry/chat", { messageId, userId, login });
const rows = ({ sql }: Setup) => sql.exec("SELECT * FROM sentry_chatters ORDER BY user_id").toArray() as Loose[];

test("sentry channels: a JSON list of logins, lowercased; anything else records nothing", () => {
  assert.deepEqual(sentryChannels({ SENTRY_CHANNELS: '["MiolaFFF","nesszerra"]' }), ["miolafff", "nesszerra"]);
  assert.deepEqual(sentryChannels({ SENTRY_CHANNELS: "not json" }), []);
  assert.deepEqual(sentryChannels({ SENTRY_CHANNELS: '{"a":1}' }), []);
  assert.deepEqual(sentryChannels({ SENTRY_CHANNELS: '["bad name!", 3, "ok_1"]' }), ["ok_1"]);
  assert.deepEqual(sentryChannels({}), []);
});

test("sentry route: the body is ids and a login, and message text is not read", () => {
  const ok = parseSentryChat({ messageId: "m1", userId: "2", login: "viewer", text: "a secret line" });
  assert.deepEqual(ok, { ok: true, value: { messageId: "m1", userId: "2", login: "viewer" } });
  assert.equal(parseSentryChat({ messageId: "m1", userId: "", login: "viewer" }).ok, false);
  assert.equal(parseSentryChat({ messageId: "m1", userId: "2" }).ok, false);
});

test("sentry room: a line counts only on a listed channel and only while the channel is live", async () => {
  const other = setup({ SENTRY_CHANNELS: '["miolafff"]' });
  await devLive(other.room, true, "s1");
  assert.equal((await say(other.room, "1", "alice")).body.recorded, false, "nesszerra is not on this list");
  assert.deepEqual(rows(other), []);

  const s = setup();
  assert.equal((await say(s.room, "1", "alice")).body.recorded, false, "no live stream: nothing counted");
  await devLive(s.room, true, "s1");
  assert.equal((await say(s.room, "1", "alice")).body.recorded, true);
  await devLive(s.room, false);
  assert.equal((await say(s.room, "2", "bob")).body.recorded, false, "pretend offline: nothing counted");
  await devLive(s.room, true, "s1");
  assert.equal((await say(s.room, "3", "carol")).body.recorded, true, "live again");
  assert.deepEqual(
    rows(s).map((r) => r.login),
    ["alice", "carol"],
  );
});

test("sentry room: streams_seen goes up once per new stream, messages on every counted line", async () => {
  const s = setup();
  await devLive(s.room, true, "s1");
  await say(s.room, "1", "alice");
  await say(s.room, "1", "alice");
  await say(s.room, "2", "bob");
  await devLive(s.room, true, "s2");
  await say(s.room, "1", "alice");
  await say(s.room, "2", "bob");
  const [alice, bob] = rows(s);
  assert.equal(alice!.streams_seen, 2);
  assert.equal(alice!.messages, 3);
  assert.equal(alice!.last_stream_id, "dev-s2"); // the dev tools prefix stream ids with "dev-"
  assert.equal(bob!.streams_seen, 2);
  assert.equal(bob!.messages, 2);
  assert.ok(Number(alice!.last_seen_at) >= Number(alice!.first_seen_at));
});

test("sentry room: a redelivered line counts once", async () => {
  const s = setup();
  await devLive(s.room, true, "s1");
  assert.equal((await say(s.room, "1", "alice", "same-id")).body.recorded, true);
  assert.equal((await say(s.room, "1", "alice", "same-id")).body.recorded, false);
  assert.equal(rows(s)[0]!.messages, 1);
});

test("sentry: a plain line on a bot channel is counted, gets no reply, and never reaches the room's command path", async () => {
  const recorded: Loose[] = [],
    sent: Loose[] = [],
    paths: string[] = [];
  const res = await handleEventsub(
    await signedChat(chatEvent({ message: { text: "hello there" } }), { broadcaster_user_id: "100", user_id: "bot1" }),
    env,
    deps({ recorded, sent, paths }),
  );
  assert.equal(res.status, 204);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0]!.userId, "2");
  assert.deepEqual(sent, []);
  assert.deepEqual(paths, []);
});

test("sentry: a command on a bot channel is counted and still answered", async () => {
  const recorded: Loose[] = [],
    sent: Loose[] = [],
    paths: string[] = [];
  const res = await handleEventsub(
    await signedChat(chatEvent({ message: { text: "!ping" } }), { broadcaster_user_id: "100", user_id: "bot1" }),
    env,
    deps({ recorded, sent, paths, botReply: { replies: ["pong"] } }),
  );
  assert.equal(res.status, 204);
  assert.equal(recorded.length, 1);
  assert.deepEqual(sent[0]!.messages, ["pong"]);
  assert.equal(paths.length, 1);
});

test("sentry: a recorder that throws leaves the command's reply unchanged", async () => {
  const recorded: Loose[] = [],
    sent: Loose[] = [],
    paths: string[] = [];
  const res = await handleEventsub(
    await signedChat(chatEvent({ message: { text: "!ping" } }), { broadcaster_user_id: "100", user_id: "bot1" }),
    env,
    deps({
      recorded,
      sent,
      paths,
      botReply: { replies: ["pong"] },
      recordChat: () => {
        throw new Error("boom");
      },
    }),
  );
  assert.equal(res.status, 204);
  assert.deepEqual(sent[0]!.messages, ["pong"]);
});

test("sentry: Shared Chat lines from another channel are skipped, the channel's own are counted", async () => {
  const recorded: Loose[] = [];
  await handleEventsub(
    await signedChat(chatEvent({ source_broadcaster_user_id: "555", message_id: "shared" }), {
      broadcaster_user_id: "100",
    }),
    env,
    deps({ recorded }),
  );
  assert.equal(recorded.length, 0);
  await handleEventsub(
    await signedChat(chatEvent({ source_broadcaster_user_id: "100", message_id: "own" }), {
      broadcaster_user_id: "100",
    }),
    env,
    deps({ recorded }),
  );
  assert.equal(recorded.length, 1);
});

test("sentry: a channel off the sentry list, or not built in, records nothing", async () => {
  const recorded: Loose[] = [];
  await handleEventsub(
    await signedChat(chatEvent(), { broadcaster_user_id: "100" }),
    env,
    deps({ recorded, sentry: [] }),
  );
  await handleEventsub(
    await signedChat(chatEvent({ broadcaster_user_id: "300", broadcaster_user_login: "elsewhere" }), {
      broadcaster_user_id: "300",
    }),
    env,
    deps({ recorded }),
  );
  assert.equal(recorded.length, 0);
});

test("sentry through the Worker: a live line is counted in its room after the 204, and the table stays out of the state and exports", async () => {
  const rooms = realRooms({ DEV_TOOLS_TOKEN: DEV, SENTRY_CHANNELS: SENTRY });
  const room = rooms.room("nesszerra");
  await roomCall(room, "/dev-live", { method: "POST", body: { live: true, streamId: "s1" } });
  const workerEnv = asEnv({ ...SECRETS, ROOMS: namespace(rooms.fetch), DEV_TOOLS_TOKEN: DEV, SENTRY_CHANNELS: SENTRY });
  const waits: Promise<unknown>[] = [];
  const ctx = asExecutionContext({ waitUntil: (p: Promise<unknown>) => void waits.push(p) });
  const res = await worker.fetch(
    await signedChat(
      chatEvent({ message: { text: "secret words" }, message_id: "w1" }),
      { broadcaster_user_id: "100" },
      Date.now(),
    ),
    workerEnv,
    ctx,
  );
  assert.equal(res.status, 204);
  await Promise.all(waits);
  const sql = (room.ctx as unknown as { storage: { sql: SqlStorage } }).storage.sql;
  const stored = sql.exec("SELECT * FROM sentry_chatters").toArray() as Loose[];
  assert.equal(stored.length, 1);
  assert.equal(stored[0]!.login, "viewer");
  assert.equal(stored[0]!.messages, 1);
  assert.ok(!JSON.stringify(stored).includes("secret words"), "no message text in the table");

  const state = await roomCall(room, "/state", {});
  assert.ok(!JSON.stringify(state.body).includes("sentry"), "the game state doesn't name the table");
  assert.ok(!JSON.stringify(state.body).includes("viewer"), "the game state holds no chatter");
  const exported = await roomCall(room, "/export", {});
  assert.equal("sentry_chatters" in (exported.body as object), false, "GET /export is named tables only");
  const dev = await roomCall(room, "/dev/export", {});
  assert.ok(!JSON.stringify(dev.body).includes("sentry"), "the developer export (and so the backups) skip the table");
});

// --- helpers for the eventsub tests ---

let deliveries = 0;
/** A verified EventSub chat notification, signed the way Twitch signs it. */
async function signedChat(event: object, condition: object, at = NOW) {
  const raw = JSON.stringify({ subscription: { id: "sub-1", status: "enabled", condition }, event });
  const id = "chat-" + ++deliveries,
    timestamp = new Date(at).toISOString();
  return new Request(ORIGIN + "/api/eventsub", {
    method: "POST",
    headers: {
      "Twitch-Eventsub-Message-Id": id,
      "Twitch-Eventsub-Message-Timestamp": timestamp,
      "Twitch-Eventsub-Message-Signature": await signEventsub(await eventsubSecret(env), id, timestamp, raw),
      "Twitch-Eventsub-Message-Type": "notification",
      "Twitch-Eventsub-Subscription-Type": "channel.chat.message",
    },
    body: raw,
  });
}
const chatEvent = (over: Record<string, unknown> = {}) => ({
  broadcaster_user_id: "100",
  broadcaster_user_login: "nesszerra",
  chatter_user_id: "2",
  chatter_user_login: "viewer",
  chatter_user_name: "Viewer",
  color: "",
  message_id: "msg-" + ++deliveries,
  message: { text: "hello" },
  badges: [],
  ...over,
});
type Calls = {
  recorded?: Loose[];
  sent?: Loose[];
  paths?: string[];
  botReply?: object;
  sentry?: string[];
  recordChat?: () => void;
};
/** handleEventsub's deps for a room of the test channel: the room answers botReply (or nothing) to each line. */
function deps({ recorded = [], sent = [], paths = [], botReply, sentry = ["nesszerra"], recordChat }: Calls) {
  return {
    channels: ["nesszerra"],
    roomFetch: async (channel: string, path: string) => {
      paths.push(channel + " " + path);
      return new Response(JSON.stringify(botReply ?? {}), { headers: { "content-type": "application/json" } });
    },
    origin: () => ORIGIN,
    sentry,
    recordChat: (line: Loose) => {
      recorded.push(line);
      recordChat?.();
    },
    sendChat: (args: Loose) => {
      sent.push(args);
    },
    now: NOW,
  };
}

// --- the owner API: GET and POST /api/sentry/<channel> ---

const MOD: User = { id: "3", login: "modder", displayName: "Modder" };
/** The Worker over in-memory auth and real rooms (the rooms have the test-site dev tools, so a live stream can be set). */
function apiFixture(extra: Record<string, string> = {}) {
  const entries = new Map<string, Loose>();
  const real = realRooms({ DEV_TOOLS_TOKEN: DEV, SENTRY_CHANNELS: SENTRY });
  const env = asEnv({
    ...SECRETS,
    AUTH: memoryAuth(entries),
    ROOMS: namespace(real.fetch),
    SENTRY_CHANNELS: SENTRY,
    ...extra,
  });
  return { env, entries, real };
}
/** Counts one line for login on the live stream at time at (the owner view sorts by last_seen_at). */
async function seed(real: ReturnType<typeof realRooms>, login: string, userId: string, at: number) {
  await recordSentryChat(
    real.room("nesszerra"),
    "nesszerra",
    { messageId: "seed-" + login + "-" + at, userId, login },
    at,
  );
}

test("sentry API: the owner gets the chatters newest first, with counts and no message text", async () => {
  const f = apiFixture();
  await devLive(f.real.room("nesszerra"), true, "s1");
  await seed(f.real, "alice", "2", NOW);
  await seed(f.real, "bob", "3", NOW + 1000);
  await seed(f.real, "alice", "2", NOW + 2000);
  const r = await apiCall(f.env, "/api/sentry/nesszerra", "GET", undefined, await signedIn(f, true));
  assert.equal(r.status, 200);
  assert.equal(r.body.count, 2);
  assert.deepEqual(
    r.body.chatters.map((c: Loose) => c.login),
    ["alice", "bob"],
  );
  assert.deepEqual(r.body.chatters[0], {
    login: "alice",
    firstSeenAt: NOW,
    lastSeenAt: NOW + 2000,
    streamsSeen: 1,
    messages: 2,
  });
  assert.deepEqual(Object.keys(r.body.chatters[0]).sort(), [
    "firstSeenAt",
    "lastSeenAt",
    "login",
    "messages",
    "streamsSeen",
  ]);
});

test("sentry API: a mod (signed in, not the owner) and an anonymous visitor are refused on GET and POST, and the row stays", async () => {
  const f = apiFixture();
  await devLive(f.real.room("nesszerra"), true, "s1");
  await seed(f.real, "alice", "2", NOW);
  const mod = await signIn(f.env, MOD);
  const anon = await apiCall(f.env, "/api/sentry/nesszerra", "GET");
  assert.equal(anon.status, 401);
  assert.equal(anon.body.reason, "sign_in_required");
  const asMod = await apiCall(f.env, "/api/sentry/nesszerra", "GET", undefined, mod);
  assert.equal(asMod.status, 403);
  assert.equal(asMod.body.reason, "owner_only");
  const modForget = await apiCall(f.env, "/api/sentry/nesszerra", "POST", { action: "forget", login: "alice" }, mod);
  assert.equal(modForget.status, 403);
  const anonForget = await apiCall(f.env, "/api/sentry/nesszerra", "POST", { action: "forget", login: "alice" });
  assert.equal(anonForget.status, 401);
  const left = await apiCall(f.env, "/api/sentry/nesszerra", "GET", undefined, await signedIn(f, true));
  assert.deepEqual(
    left.body.chatters.map((c: Loose) => c.login),
    ["alice"],
  );
});

test("sentry API: the owner forgets a chatter by login (any case); the next read no longer shows the row", async () => {
  const f = apiFixture();
  const owner = await signedIn(f, true);
  await devLive(f.real.room("nesszerra"), true, "s1");
  await seed(f.real, "alice", "2", NOW);
  await seed(f.real, "bob", "3", NOW + 1000);
  const bad = await apiCall(f.env, "/api/sentry/nesszerra", "POST", { action: "delete", login: "bob" }, owner);
  assert.equal(bad.status, 400);
  const badName = await apiCall(
    f.env,
    "/api/sentry/nesszerra",
    "POST",
    { action: "forget", login: "bad name!" },
    owner,
  );
  assert.equal(badName.status, 400);
  const forgot = await apiCall(f.env, "/api/sentry/nesszerra", "POST", { action: "forget", login: "Alice" }, owner);
  assert.equal(forgot.status, 200);
  assert.equal(forgot.body.ok, true);
  assert.equal(forgot.body.deleted, 1);
  const unknown = await apiCall(f.env, "/api/sentry/nesszerra", "POST", { action: "forget", login: "nobody" }, owner);
  assert.equal(unknown.status, 200);
  assert.equal(unknown.body.deleted, 0, "an unknown login removes nothing and says so");
  const after = await apiCall(f.env, "/api/sentry/nesszerra", "GET", undefined, owner);
  assert.equal(after.body.count, 1);
  assert.deepEqual(
    after.body.chatters.map((c: Loose) => c.login),
    ["bob"],
  );
});

test("sentry API: a channel off the sentry list is 404, and no room is made for it", async () => {
  const f = apiFixture();
  const r = await apiCall(f.env, "/api/sentry/miolafff", "GET", undefined, await signedIn(f, true));
  assert.equal(r.status, 404);
  assert.equal(f.real.rooms.has("miolafff"), false);
});

test("sentry API: the test site's dev token passes as the owner, as it does on /api/dev/", async () => {
  const f = apiFixture({ DEV_TOOLS_TOKEN: DEV });
  await signedIn(f, true); // the owner record the dev token resolves to
  const r = await apiCall(f.env, "/api/sentry/nesszerra", "GET", undefined, undefined, {
    Authorization: "Bearer " + DEV,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.count, 0);
});

test("sentry: two deliveries of one line at the same time count once", async () => {
  const s = setup();
  await devLive(s.room, true, "s1");
  const line = { messageId: "twice", userId: "2", login: "alice" };
  const counted = await Promise.all([
    recordSentryChat(s.room, "nesszerra", line, NOW),
    recordSentryChat(s.room, "nesszerra", line, NOW),
  ]);
  assert.deepEqual(counted.sort(), [false, true]);
  assert.equal(rows(s)[0].messages, 1);
});

test("sentry: after Twitch fails to say whether the channel is live, lines wait a minute instead of each asking again", async (t) => {
  const s = setup({ DEV_TOOLS_TOKEN: "", TWITCH_CLIENT_ID: "test-app", TWITCH_CLIENT_SECRET: "test-secret" });
  (s.room.env as Loose).AUTH = memoryAuth(new Map()); // no saved app token, so each lookup starts at Twitch
  let asked = 0;
  t.mock.method(globalThis, "fetch", async () => {
    asked++;
    throw new Error("twitch down");
  });
  const line = (id: string) => ({ messageId: id, userId: "2", login: "alice" });
  assert.equal(await recordSentryChat(s.room, "nesszerra", line("a"), NOW), false);
  const first = asked;
  assert.ok(first > 0, "the first line asks Twitch");
  assert.equal(await recordSentryChat(s.room, "nesszerra", line("b"), NOW + 30_000), false);
  assert.equal(asked, first, "a line within the minute doesn't ask again");
  assert.equal(await recordSentryChat(s.room, "nesszerra", line("a"), NOW + 61_000), false);
  assert.ok(asked > first, "after the minute Twitch is asked again, and the uncounted line can still count");
  assert.equal(rows(s).length, 0);
});

test("sentry: PixFray's own bot replies are not counted, other accounts' lines are", async () => {
  const recorded: Loose[] = [];
  const bot = { broadcaster_user_id: "100", user_id: "bot1" };
  await handleEventsub(
    await signedChat(
      chatEvent({ chatter_user_id: "bot1", chatter_user_login: "pixfray", message: { text: "Viewer wins!" } }),
      bot,
    ),
    env,
    deps({ recorded }),
  );
  assert.equal(recorded.length, 0);
  await handleEventsub(
    await signedChat(
      chatEvent({ chatter_user_id: "77", chatter_user_login: "otherbot", message: { text: "hi" } }),
      bot,
    ),
    env,
    deps({ recorded }),
  );
  assert.deepEqual(
    recorded.map((r) => r.login),
    ["otherbot"],
  );
});
