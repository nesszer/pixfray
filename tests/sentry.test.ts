// Sentry mode, step 1 (server/sentry.ts): who chats in a sentry channel, and on how many of its live streams. Counts
// only, never message text. Run with: node --import ./tests/register.ts --test tests/sentry.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { ChannelRoom } from "../server/channel.ts";
import { eventsubSecret, handleEventsub, signEventsub } from "../server/eventsub.ts";
import { parseSentryChat, parseSentrySettings, parseSentrySettingsAction } from "../server/parse.ts";
import { recordSentryChat, sentryChannels, sentrySettings } from "../server/sentry.ts";
import type { SentryFeatures } from "../server/sentry-rules.ts";
import { asEnv, asExecutionContext, fakeCtx } from "./fakes.ts";
import type { Loose } from "./fakes.ts";
import { shortWaits } from "./short-waits.ts";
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
  builtinIds,
} from "./worker-fakes.ts";
import type { User } from "./worker-fakes.ts";
import type { DiscordEmbed } from "../server/discord.ts";

shortWaits();

const NOW = 1_800_000_000_000;
const DEV = "x".repeat(40);
const SENTRY = JSON.stringify({ channels: ["nesszerra"] });
const OWNER_ID = "42";
const env = asEnv(SECRETS);

/** A room on fresh SQLite, with the test-site dev tools (so /dev-live works) and the sentry list. */
function setup(extra: Record<string, string> = {}) {
  const ctx = fakeCtx();
  const room = new ChannelRoom(
    ctx,
    asEnv({ INTERNAL_SECRET: INTERNAL, DEV_TOOLS_TOKEN: DEV, SENTRY_CONFIG: SENTRY, ...extra }),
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
  assert.deepEqual(sentryChannels({ SENTRY_CONFIG: '{"channels":["MiolaFFF","nesszerra"]}' }), [
    "miolafff",
    "nesszerra",
  ]);
  assert.deepEqual(sentryChannels({ SENTRY_CONFIG: "not json" }), []);
  assert.deepEqual(sentryChannels({ SENTRY_CONFIG: '{"a":1}' }), []);
  assert.deepEqual(sentryChannels({ SENTRY_CONFIG: '{"channels":["bad name!", 3, "ok_1"]}' }), ["ok_1"]);
  assert.deepEqual(sentryChannels({}), []);
});

test("sentry config: the owner's view says whether the secret's own limits are in use", async () => {
  const custom = async (levels?: unknown) => {
    const { room } = setup({ SENTRY_CONFIG: JSON.stringify({ channels: ["nesszerra"], levels }) });
    return (await call(room, "/sentry")).body.customLevels;
  };
  assert.equal(await custom(), false);
  assert.equal(await custom({ 3: { emotes: 12 } }), true);
  assert.equal(await custom({ 3: { emotes: "12" } }), false, "a mistake falls back to the defaults");
});

test("sentry route: the body is ids and a login, and message text is not read", () => {
  const ok = parseSentryChat({ messageId: "m1", userId: "2", login: "viewer", text: "a secret line" });
  assert.deepEqual(ok, { ok: true, value: { messageId: "m1", userId: "2", login: "viewer" } });
  assert.equal(parseSentryChat({ messageId: "m1", userId: "", login: "viewer" }).ok, false);
  assert.equal(parseSentryChat({ messageId: "m1", userId: "2" }).ok, false);
});

test("sentry room: a line counts only on a listed channel and only while the channel is live", async () => {
  const other = setup({ SENTRY_CONFIG: '{"channels":["miolafff"]}' });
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

test("sentry through the Worker: a live line is counted in its room after the 204, and the table stays out of the state and exports", async (t) => {
  builtinIds(t, { nesszerra: "100" });
  const rooms = realRooms({ DEV_TOOLS_TOKEN: DEV, SENTRY_CONFIG: SENTRY });
  const room = rooms.room("nesszerra");
  await roomCall(room, "/dev-live", { method: "POST", body: { live: true, streamId: "s1" } });
  const workerEnv = asEnv({ ...SECRETS, ROOMS: namespace(rooms.fetch), DEV_TOOLS_TOKEN: DEV, SENTRY_CONFIG: SENTRY });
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
  commands?: Loose[];
  ownerId?: string;
};
/** handleEventsub's deps for a room of the test channel: the room answers botReply (or nothing) to each line. */
function deps({
  recorded = [],
  sent = [],
  paths = [],
  botReply,
  sentry = ["nesszerra"],
  recordChat,
  commands = [],
  ownerId = OWNER_ID,
}: Calls) {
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
    sentryOwnerId: async () => ownerId,
    sentryCommand: (cmd: Loose) => {
      commands.push(cmd);
    },
    now: NOW,
  };
}

// --- the owner API: GET and POST /api/sentry/<channel> ---

const MOD: User = { id: "3", login: "modder", displayName: "Modder" };
/** The Worker over in-memory auth and real rooms (the rooms have the test-site dev tools, so a live stream can be set). */
function apiFixture(extra: Record<string, string> = {}) {
  const entries = new Map<string, Loose>();
  const real = realRooms({ DEV_TOOLS_TOKEN: DEV, SENTRY_CONFIG: SENTRY });
  const env = asEnv({
    ...SECRETS,
    AUTH: memoryAuth(entries),
    ROOMS: namespace(real.fetch),
    SENTRY_CONFIG: SENTRY,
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

test("sentry API: the test site's dev token is nobody here, so it can't read the chatter list", async () => {
  const f = apiFixture({ DEV_TOOLS_TOKEN: DEV });
  await signedIn(f, true); // the owner record exists, but the token doesn't resolve to it on /api/sentry/
  const r = await apiCall(f.env, "/api/sentry/nesszerra", "GET", undefined, undefined, {
    Authorization: "Bearer " + DEV,
  });
  assert.equal(r.status, 401);
  assert.equal(r.body.reason, "sign_in_required");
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

// --- sentry step 2: the rules, and the Discord pings (server/sentry-rules.ts, server/discord.ts) ---

const HOOK = "https://discord.test/hook";
const DAY = 86_400_000;
type WebCall = { url: string; body: string };
/** A fake fetch: the Discord webhook answers discord; Twitch's token and users calls answer for an account made at createdAt. */
function webFake({ discord = 204, createdAt = Date.now() - 3 * DAY }: { discord?: number; createdAt?: number } = {}) {
  const calls: WebCall[] = [];
  const fake = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, body: typeof init?.body === "string" ? init.body : "" });
    if (url === HOOK) return new Response("", { status: discord });
    if (url.startsWith("https://id.twitch.tv/")) return Response.json({ access_token: "app-token", expires_in: 3600 });
    if (url.startsWith("https://api.twitch.tv/helix/users"))
      return Response.json({ data: [{ created_at: new Date(createdAt).toISOString() }] });
    return new Response("not routed", { status: 404 });
  };
  return {
    calls,
    fetch: fake as typeof globalThis.fetch,
    discordCalls: () => calls.filter((c) => c.url === HOOK),
  };
}
const feat = (over: Partial<SentryFeatures> = {}): SentryFeatures => ({
  link: false,
  letters: 0,
  upper: 0,
  emotes: 0,
  mentions: 0,
  hash: "00000001",
  badge: "",
  ...over,
});
/** A line as the Worker forwards it with the rule features. */
const sayWith = (room: ChannelRoom, userId: string, login: string, features: object, messageId = "line-" + ++lines) =>
  call(room, "/sentry/chat", { messageId, userId, login, features });
/** Three recorded streams, so the behaviour rules run on a cold-start-free record. */
const warmUp = (room: ChannelRoom) => {
  for (const id of ["w1", "w2", "w3"])
    room.ctx.storage.sql.exec("INSERT OR IGNORE INTO sentry_streams (stream_id, first_seen_at) VALUES (?, 0)", id);
};
const pingRows = (s: Setup) => Number(s.sql.exec("SELECT COUNT(*) AS n FROM sentry_pings").toArray()[0]!.n);
/** The i-th webhook post's one embed. */
const discordEmbed = (web: ReturnType<typeof webFake>, i: number) => {
  const body = JSON.parse(web.discordCalls()[i]!.body);
  assert.equal(body.embeds.length, 1);
  return body.embeds[0] as DiscordEmbed;
};
const field = (e: DiscordEmbed, name: string) => e.fields?.find((f) => f.name === name)?.value;

test("sentry rules: a new account's link trips rules, and one owner ping goes out through /sentry/chat", async (t) => {
  const web = webFake({ createdAt: Date.now() - 3 * DAY });
  t.mock.method(globalThis, "fetch", web.fetch);
  const s = setup({ SENTRY_DISCORD_WEBHOOK: HOOK, TWITCH_CLIENT_ID: "test-app", TWITCH_CLIENT_SECRET: "test-secret" });
  (s.room.env as Loose).AUTH = memoryAuth(new Map());
  await devLive(s.room, true, "s1");
  warmUp(s.room);
  const r = await sayWith(s.room, "9", "newbie", feat({ link: true }));
  assert.equal(r.body.recorded, true);
  assert.equal(web.discordCalls().length, 1);
  const e = discordEmbed(web, 0);
  assert.equal(e.title, "newbie");
  assert.equal(
    e.description,
    "**New account** · **Early link**\n[Sentry record](https://pixfray.xyz/api/sentry/nesszerra)",
  );
  assert.deepEqual(
    [field(e, "Channel"), field(e, "Account"), field(e, "In chat")],
    ["nesszerra", "3 days old", "First time"],
  );
  assert.equal(e.footer?.text, "PixFray Sentry · level 3");
  assert.deepEqual(JSON.parse(web.discordCalls()[0]!.body).allowed_mentions, { parse: [] });
  assert.equal(pingRows(s), 1);
});

test("sentry rules: on a cold record a caps line from an unknown-age account pings only once the third stream is recorded", async (t) => {
  const web = webFake();
  t.mock.method(globalThis, "fetch", web.fetch);
  const s = setup({ SENTRY_DISCORD_WEBHOOK: HOOK });
  for (const id of ["c1", "c2"]) {
    await devLive(s.room, true, id);
    await sayWith(s.room, "5", "loud", feat({ letters: 30, upper: 30 }));
    assert.equal(pingRows(s), 0, "cold on stream " + id);
  }
  await devLive(s.room, true, "c3");
  await sayWith(s.room, "5", "loud", feat({ letters: 30, upper: 30 }));
  assert.equal(pingRows(s), 1, "warm once the current stream is the third");
  assert.equal(web.discordCalls().length, 1);
});

test("sentry rules: a room uses the limits in the SENTRY_CONFIG secret", async (t) => {
  const web = webFake();
  t.mock.method(globalThis, "fetch", web.fetch);
  const config = { channels: ["nesszerra"], levels: { 3: { capsLetters: 40 } } };
  const s = setup({ SENTRY_DISCORD_WEBHOOK: HOOK, SENTRY_CONFIG: JSON.stringify(config) });
  await devLive(s.room, true, "s1");
  warmUp(s.room);
  await sayWith(s.room, "2", "alice", feat({ letters: 30, upper: 30 }));
  assert.equal(pingRows(s), 0, "30 capital letters trip the default, not the secret's 40");
  await sayWith(s.room, "2", "alice", feat({ letters: 40, upper: 40 }));
  assert.equal(pingRows(s), 1);
});

test("sentry pings: one ping per chatter per stream", async (t) => {
  const web = webFake();
  t.mock.method(globalThis, "fetch", web.fetch);
  const s = setup({ SENTRY_DISCORD_WEBHOOK: HOOK });
  await devLive(s.room, true, "s1");
  warmUp(s.room);
  await sayWith(s.room, "2", "alice", feat({ letters: 30, upper: 30 }));
  await sayWith(s.room, "2", "alice", feat({ letters: 30, upper: 30 }));
  assert.equal(web.discordCalls().length, 1, "the second trip on the same stream is not pinged");
  assert.equal(pingRows(s), 1);
  await devLive(s.room, true, "s2");
  await sayWith(s.room, "2", "alice", feat({ letters: 30, upper: 30 }));
  assert.equal(web.discordCalls().length, 2, "a new stream pings again");
  assert.equal(pingRows(s), 2);
  assert.ok(discordEmbed(web, 1).description?.includes("**Caps wall**"));
});

test("sentry pings: a sixth ping in a minute is held back, and the next ping that goes out says so", async (t) => {
  const web = webFake();
  t.mock.method(globalThis, "fetch", web.fetch);
  const s = setup({ SENTRY_DISCORD_WEBHOOK: HOOK });
  await devLive(s.room, true, "s1");
  warmUp(s.room);
  const trip = (i: number, now: number) =>
    recordSentryChat(
      s.room,
      "nesszerra",
      { messageId: "m" + i, userId: String(100 + i), login: "user" + i, features: feat({ letters: 30, upper: 30 }) },
      now,
    );
  for (let i = 1; i <= 6; i++) assert.equal(await trip(i, NOW), true);
  assert.equal(web.discordCalls().length, 5, "five pings a minute");
  assert.equal(pingRows(s), 6, "the held-back chatter's row is still written");
  assert.equal(await trip(7, NOW + 61_000), true);
  assert.equal(web.discordCalls().length, 6);
  assert.equal(field(discordEmbed(web, 5), "Held back"), "1 more ping in the last minute");
  assert.equal(field(discordEmbed(web, 4), "Held back"), undefined);
  assert.equal(pingRows(s), 7);
});

test("sentry pings: with no webhook the row is still written and Discord is never fetched", async (t) => {
  const web = webFake();
  t.mock.method(globalThis, "fetch", web.fetch);
  const s = setup();
  await devLive(s.room, true, "s1");
  warmUp(s.room);
  assert.equal(
    await recordSentryChat(
      s.room,
      "nesszerra",
      { messageId: "x", userId: "2", login: "alice", features: feat({ letters: 30, upper: 30 }) },
      NOW,
    ),
    true,
  );
  assert.equal(pingRows(s), 1);
  assert.equal(web.calls.length, 0, "no fetch at all: no webhook and no Twitch lookup");
});

test("sentry pings: a Discord 500 leaves the line counted and the reply path unchanged", async (t) => {
  const web = webFake({ discord: 500 });
  t.mock.method(globalThis, "fetch", web.fetch);
  const s = setup({ SENTRY_DISCORD_WEBHOOK: HOOK });
  await devLive(s.room, true, "s1");
  warmUp(s.room);
  const r = await sayWith(s.room, "2", "alice", feat({ letters: 30, upper: 30 }));
  assert.equal(r.status, 200);
  assert.equal(r.body.recorded, true);
  assert.equal(web.discordCalls().length, 1);
  assert.equal(rows(s)[0]!.messages, 1);
  assert.equal(pingRows(s), 1);
});

test("sentry features: parseSentryChat keeps the checked fields, drops text, and drops a features object that is off its range", () => {
  const r = parseSentryChat({
    messageId: "m1",
    userId: "2",
    login: "viewer",
    text: "a secret line",
    features: { ...feat({ emotes: 3, hash: "0a1b2c3d", badge: "sub", link: true }), text: "a secret line", extra: 1 },
  });
  assert.deepEqual(r, {
    ok: true,
    value: {
      messageId: "m1",
      userId: "2",
      login: "viewer",
      features: { link: true, letters: 0, upper: 0, emotes: 3, mentions: 0, hash: "0a1b2c3d", badge: "sub" },
    },
  });
  assert.ok(!JSON.stringify(r).includes("secret"));
  for (const bad of [
    // deliberately invalid values: the parser drops the whole features object
    { emotes: 501 },
    { emotes: -1 },
    { mentions: 1.5 },
    { hash: "XYZ" },
    { hash: "0a1b2c3d0" },
    { badge: "owner" },
    { link: "yes" },
    { letters: 501 },
    { letters: 1.5 },
    { upper: -1 },
    { upper: 1 },
    { letters: 10, upper: 11 },
  ]) {
    const out = parseSentryChat({ messageId: "m1", userId: "2", login: "viewer", features: { ...feat(), ...bad } });
    assert.equal(out.ok, true);
    assert.equal("features" in out.value!, false, JSON.stringify(bad));
  }
  assert.equal(
    "features" in parseSentryChat({ messageId: "m1", userId: "2", login: "v", features: "nope" }).value!,
    false,
  );
});

test("sentry: the features come from the raw event (badge, letters, emotes, mentions), and the recorder receives them", async () => {
  const recorded: Loose[] = [];
  await handleEventsub(
    await signedChat(
      chatEvent({
        message: {
          text: "HELLO FRIENDS FROM THE CHANNEL",
          fragments: [
            { type: "emote", text: "Kappa" },
            { type: "mention", text: "@bob" },
          ],
        },
        badges: [{ set_id: "moderator" }],
      }),
      { broadcaster_user_id: "100" },
    ),
    env,
    deps({ recorded }),
  );
  assert.equal(recorded.length, 1);
  const f = recorded[0]!.features as Loose;
  assert.equal(f.badge, "mod");
  assert.equal(f.letters, 26);
  assert.equal(f.upper, 26);
  assert.equal(f.emotes, 1);
  assert.equal(f.mentions, 1);
  assert.equal(f.link, false);
  assert.match(String(f.hash), /^[0-9a-f]{8}$/);
});

test("sentry API: the owner sees the pings newest first, and forget removes that chatter's pings", async () => {
  const f = apiFixture();
  const owner = await signedIn(f, true);
  const room = f.real.room("nesszerra");
  await devLive(room, true, "s1");
  warmUp(room);
  await recordSentryChat(
    room,
    "nesszerra",
    { messageId: "p1", userId: "2", login: "alice", features: feat({ letters: 30, upper: 30 }) },
    NOW,
  );
  await recordSentryChat(
    room,
    "nesszerra",
    { messageId: "p2", userId: "3", login: "bob", features: feat({ letters: 30, upper: 30 }) },
    NOW + 1000,
  );
  const r = await apiCall(f.env, "/api/sentry/nesszerra", "GET", undefined, owner);
  assert.deepEqual(
    r.body.pings.map((p: Loose) => p.login),
    ["bob", "alice"],
  );
  assert.deepEqual(r.body.pings[0], { login: "bob", rules: ["caps_wall"], at: NOW + 1000, streamId: "dev-s1" });
  await apiCall(f.env, "/api/sentry/nesszerra", "POST", { action: "forget", login: "Alice" }, owner);
  const after = await apiCall(f.env, "/api/sentry/nesszerra", "GET", undefined, owner);
  assert.deepEqual(
    after.body.pings.map((p: Loose) => p.login),
    ["bob"],
  );
});

test("sentry through the Worker: the /sentry/chat body carries the features and no message text", async (t) => {
  builtinIds(t, { nesszerra: "100" });
  const rooms = realRooms({ DEV_TOOLS_TOKEN: DEV, SENTRY_CONFIG: SENTRY });
  await roomCall(rooms.room("nesszerra"), "/dev-live", { method: "POST", body: { live: true, streamId: "s1" } });
  const bodies: string[] = [];
  const ns = namespace((name, url, init) => {
    if (url.includes("/sentry/chat")) bodies.push(String((init as Loose).body));
    return rooms.fetch(name, url, init);
  });
  const workerEnv = asEnv({ ...SECRETS, ROOMS: ns, DEV_TOOLS_TOKEN: DEV, SENTRY_CONFIG: SENTRY });
  const waits: Promise<unknown>[] = [];
  const ctx = asExecutionContext({ waitUntil: (p: Promise<unknown>) => void waits.push(p) });
  const res = await worker.fetch(
    await signedChat(
      chatEvent({ message: { text: "SECRET WORDS ARE ALL CAPS HERE OK" }, message_id: "w2" }),
      {
        broadcaster_user_id: "100",
      },
      Date.now(),
    ),
    workerEnv,
    ctx,
  );
  assert.equal(res.status, 204);
  await Promise.all(waits);
  assert.equal(bodies.length, 1);
  assert.ok(!bodies[0]!.includes("SECRET"), "the text never leaves the Worker");
  const sent = JSON.parse(bodies[0]!) as Loose;
  assert.equal("text" in sent, false);
  assert.equal(sent.features.letters, 27);
  assert.equal(sent.features.upper, 27);
  assert.deepEqual(Object.keys(sent.features).sort(), [
    "badge",
    "emotes",
    "hash",
    "letters",
    "link",
    "mentions",
    "upper",
  ]);
});

test("sentry rules: the same line three times in a minute trips repeat_spam, and the ping lists it", async (t) => {
  const web = webFake();
  t.mock.method(globalThis, "fetch", web.fetch);
  const s = setup({ SENTRY_DISCORD_WEBHOOK: HOOK });
  await devLive(s.room, true, "s1");
  warmUp(s.room);
  const same = (i: number, now: number) =>
    recordSentryChat(
      s.room,
      "nesszerra",
      { messageId: "rep" + i, userId: "5", login: "spammer", features: feat({ hash: "abcdef01" }) },
      now,
    );
  await same(1, NOW);
  await same(2, NOW + 1000);
  assert.equal(web.discordCalls().length, 0, "two repeats are not enough");
  await same(3, NOW + 2000);
  assert.equal(web.discordCalls().length, 1);
  const e = discordEmbed(web, 0);
  assert.equal(e.title, "spammer");
  assert.ok(e.description?.startsWith("**Repeat spam**\n"), e.description);
  assert.equal(field(e, "In chat"), "Seen on 1 stream");
});

test("sentry rules: a returning chatter's ping counts the stream it is on", async (t) => {
  const web = webFake();
  t.mock.method(globalThis, "fetch", web.fetch);
  const s = setup({ SENTRY_DISCORD_WEBHOOK: HOOK });
  await devLive(s.room, true, "s1");
  warmUp(s.room);
  await sayWith(s.room, "2", "alice", feat({ letters: 30, upper: 30 }));
  await devLive(s.room, true, "s2");
  await sayWith(s.room, "2", "alice", feat({ letters: 30, upper: 30 }));
  assert.equal(web.discordCalls().length, 2);
  assert.equal(field(discordEmbed(web, 1), "In chat"), "Seen on 2 streams");
});

test("sentry rules: a mod's line runs no rules and no account lookup", async (t) => {
  const web = webFake();
  t.mock.method(globalThis, "fetch", web.fetch);
  const s = setup({ SENTRY_DISCORD_WEBHOOK: HOOK, TWITCH_CLIENT_ID: "test-app", TWITCH_CLIENT_SECRET: "test-secret" });
  (s.room.env as Loose).AUTH = memoryAuth(new Map());
  await devLive(s.room, true, "s1");
  warmUp(s.room);
  await sayWith(s.room, "7", "themod", feat({ letters: 30, upper: 30, badge: "mod", link: true }));
  assert.equal(web.discordCalls().length, 0);
  assert.equal(web.calls.length, 0, "no Twitch lookup for an exempt chatter");
  assert.equal(pingRows(s), 0);
});

// --- sentry settings and the !sentry command (unit B) ---

test("sentry settings: the defaults are on at level 3, and the owner view shows them", async () => {
  const s = setup();
  assert.deepEqual(sentrySettings(s.room), { enabled: true, level: 3 });
  const view = await call(s.room, "/sentry");
  assert.deepEqual(view.body.settings, { enabled: true, level: 3 });
  const set = await call(s.room, "/sentry/settings", { enabled: false, level: 4, by: "nesszerra" });
  assert.deepEqual(set.body, { ok: true, enabled: false, level: 4 });
  const status = await call(s.room, "/sentry/settings", { by: "nesszerra" });
  assert.deepEqual(status.body, { ok: true, enabled: false, level: 4 });
  assert.deepEqual(sentrySettings(s.room), { enabled: false, level: 4 });
});

test("sentry settings: off records no line and pings nothing; back on counts again", async (t) => {
  const web = webFake();
  t.mock.method(globalThis, "fetch", web.fetch);
  const s = setup({ SENTRY_DISCORD_WEBHOOK: HOOK, TWITCH_CLIENT_ID: "test-app", TWITCH_CLIENT_SECRET: "test-secret" });
  (s.room.env as Loose).AUTH = memoryAuth(new Map());
  await devLive(s.room, true, "s1");
  warmUp(s.room);
  await call(s.room, "/sentry/settings", { enabled: false, by: "nesszerra" });
  const off = await sayWith(s.room, "9", "newbie", feat({ link: true }));
  assert.equal(off.body.recorded, false);
  assert.equal(rows(s).length, 0);
  assert.equal(pingRows(s), 0);
  assert.equal(web.discordCalls().length, 0);
  await call(s.room, "/sentry/settings", { enabled: true, by: "nesszerra" });
  const on = await sayWith(s.room, "9", "newbie", feat({ link: true }));
  assert.equal(on.body.recorded, true);
  assert.equal(rows(s).length, 1);
  assert.equal(pingRows(s), 1);
  assert.equal(web.discordCalls().length, 1);
});

test("sentry settings: the stored level is the one the rules use", async (t) => {
  const web = webFake({ createdAt: Date.now() - 1000 * DAY });
  t.mock.method(globalThis, "fetch", web.fetch);
  const s = setup({ SENTRY_DISCORD_WEBHOOK: HOOK });
  await devLive(s.room, true, "s1");
  warmUp(s.room);
  // 15 letters, 12 of them upper (80%): caps_wall trips at level 5 (12 letters, 70%), not at level 3 (20 letters)
  await sayWith(s.room, "5", "shouter", feat({ hash: "0000000a" }));
  await sayWith(s.room, "5", "shouter", feat({ letters: 15, upper: 12, hash: "0000000b" }));
  assert.equal(web.discordCalls().length, 0, "level 3: the caps line trips nothing");
  await call(s.room, "/sentry/settings", { level: 5, by: "nesszerra" });
  await sayWith(s.room, "5", "shouter", feat({ letters: 15, upper: 12, hash: "0000000c" }));
  assert.equal(web.discordCalls().length, 1, "level 5: the same kind of line pings");
  assert.ok(discordEmbed(web, 0).description?.includes("**Caps wall**"), discordEmbed(web, 0).description);
  assert.ok(!discordEmbed(web, 0).description?.includes("Repeat spam"), discordEmbed(web, 0).description);
});

/** One chat line from chatter through handleEventsub with the command deps; answers what the command handler got. */
async function commandFor(text: string, chatter: { id: string; login: string }, over: Record<string, unknown> = {}) {
  const commands: Loose[] = [];
  const recorded: Loose[] = [];
  const res = await handleEventsub(
    await signedChat(
      chatEvent({ chatter_user_id: chatter.id, chatter_user_login: chatter.login, message: { text }, ...over }),
      { broadcaster_user_id: "100" },
    ),
    env,
    deps({ recorded, commands }),
  );
  assert.equal(res.status, 204);
  // every command carries the chat message's id and Twitch timestamp for the room's dedupe; the tests below check the rest
  const parsed = commands.map(({ messageId, at, ...cmd }) => {
    assert.match(messageId, /^msg-\d+$/);
    assert.equal(at, NOW);
    return cmd;
  });
  return { commands: parsed, recorded };
}
const BROADCASTER = { id: "100", login: "nesszerra" };
const OWNER = { id: OWNER_ID, login: "owner" };
const VIEWER = { id: "2", login: "viewer" };

test("sentry command: the broadcaster's and the owner's !sentry off reach the handler as enabled false", async () => {
  for (const who of [BROADCASTER, OWNER]) {
    const { commands } = await commandFor("!sentry off", who);
    assert.deepEqual(commands, [{ channel: "nesszerra", by: who.login, enabled: false }]);
  }
});

test("sentry command: on, level N and a bare N set the value; a bare !sentry asks the status", async () => {
  assert.deepEqual((await commandFor("!SENTRY On", BROADCASTER)).commands, [
    { channel: "nesszerra", by: "nesszerra", enabled: true },
  ]);
  assert.deepEqual((await commandFor("!sentry level 4", OWNER)).commands, [
    { channel: "nesszerra", by: "owner", level: 4 },
  ]);
  assert.deepEqual((await commandFor("!sentry 4", BROADCASTER)).commands, [
    { channel: "nesszerra", by: "nesszerra", level: 4 },
  ]);
  assert.deepEqual((await commandFor("!sentry", BROADCASTER)).commands, [{ channel: "nesszerra", by: "nesszerra" }]);
});

test("sentry command: a bad level or word gets usage, and the message text never reaches the handler", async () => {
  for (const text of ["!sentry level 9", "!sentry banana", "!sentry level", "!sentry 0", "!sentry on now"]) {
    const { commands } = await commandFor(text, BROADCASTER);
    assert.deepEqual(commands, [{ channel: "nesszerra", by: "nesszerra", usage: true }], text);
  }
  const { commands } = await commandFor("!sentry banana", BROADCASTER);
  assert.ok(!JSON.stringify(commands).includes("banana"), "no text in the command");
});

test("sentry command: a viewer's !sentry off calls nothing, and the line is still recorded", async () => {
  const { commands, recorded } = await commandFor("!sentry off", VIEWER);
  assert.deepEqual(commands, []);
  assert.equal(recorded.length, 1);
});

test("sentry command: Shared Chat lines and PixFray's own bot lines call nothing", async () => {
  const shared = await commandFor("!sentry off", BROADCASTER, { source_broadcaster_user_id: "555" });
  assert.deepEqual(shared.commands, []);
  const commands: Loose[] = [];
  const res = await handleEventsub(
    await signedChat(
      chatEvent({ chatter_user_id: "bot1", chatter_user_login: "pixfray", message: { text: "!sentry off" } }),
      { broadcaster_user_id: "100", user_id: "bot1" },
    ),
    env,
    deps({ commands }),
  );
  assert.equal(res.status, 204);
  assert.deepEqual(commands, []);
});

test("sentry command through the Worker: off then on changes the room, is answered on Discord, and works while off", async (t) => {
  builtinIds(t, { nesszerra: "100" });
  const web = webFake();
  t.mock.method(globalThis, "fetch", web.fetch);
  const rooms = realRooms({ DEV_TOOLS_TOKEN: DEV, SENTRY_CONFIG: SENTRY });
  const room = rooms.room("nesszerra");
  await roomCall(room, "/dev-live", { method: "POST", body: { live: true, streamId: "s1" } });
  const workerEnv = asEnv({
    ...SECRETS,
    ROOMS: namespace(rooms.fetch),
    DEV_TOOLS_TOKEN: DEV,
    SENTRY_CONFIG: SENTRY,
    SENTRY_DISCORD_WEBHOOK: HOOK,
    OWNER_TWITCH_ID: OWNER_ID,
  });
  const waits: Promise<unknown>[] = [];
  const ctx = asExecutionContext({ waitUntil: (p: Promise<unknown>) => void waits.push(p) });
  const send = async (text: string, messageId: string) => {
    const res = await worker.fetch(
      await signedChat(
        chatEvent({ message: { text }, message_id: messageId, chatter_user_id: OWNER_ID, chatter_user_login: "owner" }),
        { broadcaster_user_id: "100" },
        Date.now(),
      ),
      workerEnv,
      ctx,
    );
    assert.equal(res.status, 204);
    await Promise.all(waits.splice(0));
  };
  await send("!sentry off", "cmd-1");
  assert.equal((await roomCall(room, "/sentry", { method: "GET" })).body.settings.enabled, false);
  await send("!sentry on", "cmd-2");
  assert.equal((await roomCall(room, "/sentry", { method: "GET" })).body.settings.enabled, true);
  assert.deepEqual(
    [0, 1].map((i) => [discordEmbed(web, i).title, discordEmbed(web, i).footer?.text]),
    [
      ["Sentry off in nesszerra", "Set by owner · PixFray Sentry"],
      ["Sentry on in nesszerra", "Set by owner · PixFray Sentry"],
    ],
  );
});

test("sentry command through the Worker: a redelivery runs nothing again, even after a newer command or a room restart", async (t) => {
  builtinIds(t, { nesszerra: "100" });
  const web = webFake();
  t.mock.method(globalThis, "fetch", web.fetch);
  const rooms = realRooms({ DEV_TOOLS_TOKEN: DEV, SENTRY_CONFIG: SENTRY });
  let oldRoom = false; // 0.27.2's room reads no query, so dropping it stands in for that version
  const workerEnv = asEnv({
    ...SECRETS,
    // !: split always gives at least one part
    ROOMS: namespace((name, url, init) => rooms.fetch(name, oldRoom ? url.split("?")[0]! : url, init)),
    DEV_TOOLS_TOKEN: DEV,
    SENTRY_CONFIG: SENTRY,
    SENTRY_DISCORD_WEBHOOK: HOOK,
    OWNER_TWITCH_ID: OWNER_ID,
  });
  const at = Date.now();
  const deliver = async (...lines: [text: string, messageId: string][]) => {
    const waits: Promise<unknown>[] = [];
    const ctx = asExecutionContext({ waitUntil: (p: Promise<unknown>) => void waits.push(p) });
    for (const [text, messageId] of lines) {
      const event = chatEvent({
        message: { text },
        message_id: messageId,
        chatter_user_id: OWNER_ID,
        chatter_user_login: "owner",
      });
      // signedChat gives each delivery its own EventSub id: two subscriptions can carry one chat message
      const res = await worker.fetch(await signedChat(event, { broadcaster_user_id: "100" }, at), workerEnv, ctx);
      assert.equal(res.status, 204);
    }
    await Promise.all(waits);
  };
  const enabled = () => sentrySettings(rooms.room("nesszerra")).enabled;
  await deliver(["!sentry off", "dup-1"], ["!sentry off", "dup-1"]);
  assert.equal(enabled(), false);
  assert.equal(web.discordCalls().length, 1, "two deliveries at once are answered once");
  await deliver(["!sentry on", "dup-2"]);
  await deliver(["!sentry off", "dup-1"]);
  assert.equal(enabled(), true, "a late !sentry off doesn't undo the newer !sentry on");
  rooms.rooms.set("nesszerra", new ChannelRoom(rooms.room("nesszerra").ctx, rooms.room("nesszerra").env));
  await deliver(["!sentry off", "dup-1"]);
  assert.equal(enabled(), true, "nor after the room restarted");
  await deliver(["!sentry banana", "dup-3"], ["!sentry banana", "dup-3"]);
  await deliver(["!sentry", "dup-4"], ["!sentry", "dup-4"]);
  assert.equal(web.discordCalls().length, 4, "the usage and status answers go out once each");
  await deliver(["!sentry off", "dup-5"]);
  assert.equal(enabled(), false, "a new message still runs");
  oldRoom = true;
  await deliver(["!sentry on", "dup-6"]);
  assert.equal(enabled(), true, "a room on the previous version still takes the command during a rollout");
});

test("sentry settings: a change that fails to save gives its message id back, so the retry runs", async (t) => {
  const room = realRooms({ SENTRY_CONFIG: SENTRY }).room("nesszerra");
  const off = () =>
    roomCall(room, "/sentry/settings?message=m-1&at=" + Date.now(), {
      method: "POST",
      body: { enabled: false, by: "owner" },
    });
  const { sql } = room.ctx.storage;
  const exec = sql.exec.bind(sql);
  const broken = t.mock.method(sql, "exec", ((query: string, ...args: SqlStorageValue[]) => {
    if (query.startsWith("INSERT INTO sentry_settings")) throw new Error("disk full");
    return exec(query, ...args);
    // as: a wrapper can't restate exec's generic row type
  }) as typeof sql.exec);
  assert.equal((await off()).status, 500);
  broken.mock.restore();
  const retry = await off();
  assert.equal(retry.body.duplicate, undefined);
  assert.equal(retry.body.enabled, false);
  assert.equal((await off()).body.duplicate, true);
});

test("sentry settings parser: enabled and level are checked, by is required, and extra keys are refused", () => {
  assert.deepEqual(parseSentrySettings({ enabled: false, level: 5, by: "nesszerra" }), {
    ok: true,
    value: { enabled: false, level: 5, by: "nesszerra" },
  });
  assert.deepEqual(parseSentrySettings({ by: "nesszerra" }), { ok: true, value: { by: "nesszerra" } });
  for (const level of [0, 6, 2.5, "3", null]) {
    assert.equal(parseSentrySettings({ level, by: "nesszerra" }).ok, false, String(level));
  }
  assert.equal(parseSentrySettings({ enabled: "yes", by: "nesszerra" }).ok, false);
  assert.equal(parseSentrySettings({ enabled: 1, by: "nesszerra" }).ok, false);
  assert.equal(parseSentrySettings({ enabled: true, by: "nesszerra", text: "hi" }).ok, false);
  assert.equal(parseSentrySettings({ enabled: true }).ok, false, "by is required");
  assert.deepEqual(parseSentrySettingsAction({ action: "settings", enabled: true }), {
    ok: true,
    value: { enabled: true },
  });
  assert.equal(parseSentrySettingsAction({ action: "settings", level: 3, by: "x" }).ok, false);
  assert.equal(parseSentrySettingsAction({ action: "forget", login: "alice" }).ok, false);
});

test("sentry API: the owner's settings action changes the room, GET shows it, and a mod or a bad level is refused", async () => {
  const f = apiFixture();
  const owner = await signedIn(f, true);
  await devLive(f.real.room("nesszerra"), true, "s1");
  const mod = await signIn(f.env, MOD);
  const asMod = await apiCall(f.env, "/api/sentry/nesszerra", "POST", { action: "settings", enabled: false }, mod);
  assert.equal(asMod.status, 403);
  const off = await apiCall(
    f.env,
    "/api/sentry/nesszerra",
    "POST",
    { action: "settings", enabled: false, level: 4 },
    owner,
  );
  assert.equal(off.status, 200);
  assert.deepEqual(off.body, { ok: true, enabled: false, level: 4 });
  const view = await apiCall(f.env, "/api/sentry/nesszerra", "GET", undefined, owner);
  assert.deepEqual(view.body.settings, { enabled: false, level: 4 });
  const bad = await apiCall(f.env, "/api/sentry/nesszerra", "POST", { action: "settings", level: 6 }, owner);
  assert.equal(bad.status, 400);
});
