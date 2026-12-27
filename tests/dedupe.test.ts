// Durable EventSub dedupe (server/dedupe.ts, ChannelRoom.eventsub): a message id that Twitch delivers twice plays once,
// even when the second delivery lands on a fresh room instance (a new isolate sharing the same Durable Object storage),
// and even when the Worker's own timestamp check still accepts that second delivery (server/eventsub.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { ChannelRoom } from "../server/channel.ts";
import {
  claimMessage,
  commandsToday,
  releaseMessage,
  EVENTSUB_CLOCK_MARGIN_MS,
  EVENTSUB_DEDUPE_MS,
  EVENTSUB_MAX_AGE_MS,
  EVENTSUB_MAX_SKEW_MS,
} from "../server/dedupe.ts";
import { isObject } from "../server/parse.ts";
import { eventsubSecret, handleEventsub, signEventsub } from "../server/eventsub.ts";
import { asEnv, fakeCtx, fakeSql } from "./fakes.ts";
import { ORIGIN, roomCall, SECRETS } from "./worker-fakes.ts";
import type { FakeState, Loose } from "./fakes.ts";

const SECRET = "test-only-internal-secret-0123456789";
type DeliverOptions = { id?: string; login?: string; bot?: boolean; timestamp?: number };

// A room over `ctx`; calling again with the same ctx is a restart / another isolate on the same storage.
const roomOn = (ctx: FakeState) => new ChannelRoom(ctx, asEnv({ INTERNAL_SECRET: SECRET, CHAT_BOT: "1" }));
const post = (r: ChannelRoom, path: string, body: unknown, userId?: string) =>
  roomCall(r, path, { method: "POST", body, secret: SECRET, ...(userId ? { userId } : {}) });
/** Twitch delivering chat message `messageId` (a bot-read channel by default). */
const deliver = (
  r: ChannelRoom,
  messageId: string,
  text: string,
  { id = "u1", login = "alice", bot = true, timestamp = Date.now() }: DeliverOptions = {},
) =>
  post(r, "/eventsub?origin=" + encodeURIComponent("https://staging.example"), {
    messageId,
    messageType: "notification",
    bot,
    timestamp,
    subscription: { id: "sub-bot", status: "enabled" },
    event: {
      broadcaster_user_login: "nesszerra",
      chatter_user_id: id,
      chatter_user_login: login,
      chatter_user_name: login,
      message_id: "tm-" + messageId,
      message: { text },
    },
  });
const connect = (r: ChannelRoom) =>
  post(r, "/chat", { action: "connected", subscriptionId: "sub-bot", status: "enabled", createdAt: Date.now() });
const profile = (r: ChannelRoom, userId: string, name: string) =>
  post(
    r,
    "/profile",
    { userId, username: name, displayName: name, avatar: "player", color: "#123456", defaultAbility: "strike" },
    userId,
  );
const rows = (ctx: FakeState) =>
  ctx.storage.sql
    .exec("SELECT id FROM eventsub_seen ORDER BY id")
    .toArray()
    .map((r) => r.id);
const rowsOf = (sql: ReturnType<typeof fakeSql>) =>
  sql
    .exec("SELECT id FROM eventsub_seen ORDER BY id")
    .toArray()
    .map((r) => r.id);
/** Whether the room's answer is its duplicate reply `{ok:true, duplicate:true}` (ChannelRoom.eventsub). The clone
 *  keeps the body for server/eventsub.ts, which reads the same response for the bot's reply lines. */
const wasDuplicate = async (r: Response): Promise<boolean> => {
  const body: unknown = await r.clone().json();
  return isObject(body) && body.duplicate === true;
};

test("claimMessage(): new ids are claimed once and expire only past every redelivery the Worker accepts", () => {
  const sql = fakeSql(),
    T = 1_000_000;
  assert.equal(
    EVENTSUB_DEDUPE_MS,
    EVENTSUB_MAX_AGE_MS + EVENTSUB_CLOCK_MARGIN_MS,
    "the window is the Worker's age limit plus a stated margin, not a number of its own",
  );
  assert.ok(
    EVENTSUB_CLOCK_MARGIN_MS >= EVENTSUB_MAX_SKEW_MS,
    "the margin is at least the future-skew limit, so a first delivery stamped ahead of the room still fits",
  );
  assert.equal(claimMessage(sql, "a", T, T), true);
  assert.equal(claimMessage(sql, "a", T, T + 1), false, "a redelivery");
  assert.equal(claimMessage(sql, "b", T + 1, T + 1), true, "another message");
  assert.equal(
    claimMessage(sql, "a", T, T + EVENTSUB_DEDUPE_MS),
    false,
    "the last redelivery its timestamp still allows",
  );
  assert.equal(
    claimMessage(sql, "a", T, T + EVENTSUB_DEDUPE_MS + 1),
    true,
    "forgotten past it (server/eventsub.ts refuses such an old message by its timestamp anyway)",
  );
  releaseMessage(sql, "b");
  assert.equal(claimMessage(sql, "b", T + 2, T + 2), true, "a released id may be claimed again");
});

// The counterexamples a model of the two windows produced, before the fix: for a message first delivered at T and
// stamped `skew` ms in that delivery's future, a redelivery at these delays was both accepted by the Worker's
// timestamp check and forgotten by the dedupe, so the command played twice.
// skew 0 -> 600000; skew 30000 -> 600000, 600001; skew 60000 -> 600000, 600001, 659999, 660000.
test("no redelivery the Worker still forwards reaches a forgotten id", () => {
  for (const skew of [0, 30_000, EVENTSUB_MAX_SKEW_MS]) {
    for (const delay of [600_000, 600_001, 659_999, 660_000, 660_001]) {
      const sql = fakeSql(),
        T = 2_000_000_000,
        // the message's own stamp, which both deliveries carry: server/eventsub.ts forwards `at` from the header
        stamp = T + skew,
        // server/eventsub.ts: `now - at > EVENTSUB_MAX_AGE_MS || at - now > EVENTSUB_MAX_SKEW_MS` refuses
        forwarded = delay - skew <= EVENTSUB_MAX_AGE_MS && skew - delay <= EVENTSUB_MAX_SKEW_MS,
        at = `skew ${skew}, redelivery ${delay} ms after the first delivery`;
      assert.equal(claimMessage(sql, "m", stamp, T), true, "the first delivery claims the id");
      const replay = claimMessage(sql, "m", stamp, T + delay);
      if (forwarded) assert.equal(replay, false, `${at}: the Worker forwards it, so the room must still know the id`);
      // the window does end, or a busy channel's table would grow forever; it may only end where the Worker refuses
      if (delay - skew > EVENTSUB_DEDUPE_MS) {
        assert.equal(replay, true, `${at}: forgotten past the window`);
        assert.equal(forwarded, false, `${at}: forgotten only where its timestamp is refused`);
      }
    }
  }
});

// The row stores the message's own stamp, not the room's arrival time. Only a stamp ahead of the room's clock tells
// the two apart: stored at arrival, the row dies EVENTSUB_MAX_AGE_MS after the delivery arrived - exactly where the
// Worker stops accepting the message - so any hop delay replays it. Writing `now` instead of `at` in claimMessage's
// INSERT fails this test and no other in the suite.
test("claimMessage(): a row ages from the message's stamp, not from the room's arrival", () => {
  const sql = fakeSql(),
    T = 3_000_000_000;
  // the first delivery is stamped the skew limit ahead of the room's clock, which server/eventsub.ts takes
  assert.equal(claimMessage(sql, "m", T, T - EVENTSUB_MAX_SKEW_MS), true, "the first delivery claims the id");
  assert.equal(
    claimMessage(sql, "m", T, T + EVENTSUB_MAX_AGE_MS + 1_000),
    false,
    "a redelivery the Worker still takes, later than arrival + the age limit but inside stamp + the window",
  );
  assert.equal(
    claimMessage(sql, "m", T, T + EVENTSUB_DEDUPE_MS + 1),
    true,
    "and it still ends one margin after the Worker's limit, so the table stays bounded",
  );
});

test("claimMessage(): expired rows are swept so the table stays small", () => {
  const sql = fakeSql(),
    T = 5_000_000;
  for (let i = 0; i < 20; i++) claimMessage(sql, "old" + i, T, T);
  claimMessage(sql, "new", T + EVENTSUB_DEDUPE_MS + 120_000, T + EVENTSUB_DEDUPE_MS + 120_000);
  const ids = sql
    .exec("SELECT id FROM eventsub_seen")
    .toArray()
    .map((r) => r.id);
  assert.deepEqual(ids, ["new"]);
});

// The sweep and the takeover agree on where the window ends: `<`, not `<=`. A row sitting exactly on the boundary
// survives the DELETE and is still a duplicate; one millisecond later it is gone from both.
test("the sweep keeps a row up to the boundary the takeover forgets it", () => {
  const sql = fakeSql(),
    T = 7_000_000,
    W = EVENTSUB_DEDUPE_MS;
  assert.equal(claimMessage(sql, "a", T, T), true, "the first delivery, stamped T");
  // this claim is > SWEEP_MS after the last one, so it sweeps with the same boundary it takes over on
  assert.equal(claimMessage(sql, "b", T + W, T + W), true, "a second message, at the far end of the window");
  assert.deepEqual(rowsOf(sql), ["a", "b"], "the sweep left the boundary row alone");
  assert.equal(claimMessage(sql, "a", T, T + W), false, "a redelivery exactly at the boundary is still a duplicate");
  assert.equal(claimMessage(sql, "a", T, T + W + 1), true, "one ms past it both the sweep and the takeover forget it");
});

// The same two windows seen from the outside: a byte-identical signed redelivery at the oldest timestamp the Worker
// takes still reaches the room, and the room runs the command once.
test("a signed redelivery at the exact age limit is answered as a duplicate, one past it is refused", async (t) => {
  const ctx = fakeCtx(),
    room = roomOn(ctx),
    env = asEnv(SECRETS),
    sent: Loose[] = [],
    // whether each room call answered {ok:true, duplicate:true}
    duplicate: boolean[] = [],
    at = Date.now(); // Twitch's own timestamp, the same in both deliveries
  // The room reads Date.now() for its own clock, so the test moves it along with the Worker's `now`. Frozen at the
  // real instant, the redelivery below reaches the room a few milliseconds after the first one and the window is
  // never tested - which is why this test passed before the fix.
  let roomNow = at;
  t.mock.method(Date, "now", () => roomNow);
  await profile(room, "u1", "alice");
  await connect(room);
  const raw = JSON.stringify({
    subscription: { id: "sub-bot", status: "enabled", condition: { broadcaster_user_id: "55", user_id: "bot1" } },
    event: {
      broadcaster_user_id: "55",
      broadcaster_user_login: "nesszerra",
      chatter_user_id: "u1",
      chatter_user_login: "alice",
      chatter_user_name: "alice",
      message_id: "twitch-1",
      message: { text: "!ranks" },
      badges: [],
    },
  });
  const timestamp = new Date(at).toISOString();
  const request = async () =>
    new Request(ORIGIN + "/api/eventsub", {
      method: "POST",
      headers: {
        "Twitch-Eventsub-Message-Id": "evt-1",
        "Twitch-Eventsub-Message-Timestamp": timestamp,
        "Twitch-Eventsub-Message-Signature": await signEventsub(await eventsubSecret(env), "evt-1", timestamp, raw),
        "Twitch-Eventsub-Message-Type": "notification",
        "Twitch-Eventsub-Subscription-Type": "channel.chat.message",
      },
      body: raw,
    });
  const deliver = async (now: number) => {
    roomNow = now;
    return handleEventsub(await request(), env, {
      channels: ["nesszerra"],
      origin: () => ORIGIN,
      roomFetch: async (channel, _path, init) => {
        // the body is the only thing that reaches the room: server/eventsub.ts hands it to postJson (deps typed as
        // RequestInit, so the cast names where the message came from rather than what the checker needs)
        const r = await room.eventsub(channel, JSON.parse(String((init as RequestInit)?.body)), ORIGIN);
        duplicate.push(await wasDuplicate(r));
        return r;
      },
      sendChat: (args) => sent.push(args),
      now,
    });
  };
  assert.equal((await deliver(at)).status, 204);
  assert.equal(sent.length, 1, "the first delivery answers in chat");
  assert.equal(duplicate[0], false, "and the room ran it");
  // the oldest redelivery server/eventsub.ts takes, with the room's clock one age limit past the first claim
  assert.equal((await deliver(at + EVENTSUB_MAX_AGE_MS)).status, 204, "the oldest acceptable timestamp still arrives");
  assert.equal(duplicate[1], true, "and the room knew the id: it answered duplicate, it did not run the command");
  assert.equal(sent.length, 1, "and the room played the command once");
  assert.equal((await deliver(at + EVENTSUB_MAX_AGE_MS + 1)).status, 403, "one ms older the Worker refuses it");
  assert.equal((await deliver(at - EVENTSUB_MAX_SKEW_MS - 1)).status, 403, "a timestamp past the skew limit too");
  assert.equal(sent.length, 1, "no third bot line");
});

test("a command delivered twice, the second time to a fresh room instance, runs once", async () => {
  const ctx = fakeCtx(),
    first = roomOn(ctx);
  await profile(first, "u1", "alice");
  await connect(first);
  const one = await deliver(first, "msg-1", "!ranks");
  assert.equal(one.status, 200);
  assert.ok(one.body.reply, "the bot answers the first delivery");
  assert.notEqual(one.body.duplicate, true);
  const again = await deliver(first, "msg-1", "!ranks");
  assert.deepEqual(again.body, { ok: true, duplicate: true }, "same instance");
  const fresh = roomOn(ctx); // a restarted room: its in-memory Map is empty
  const second = await deliver(fresh, "msg-1", "!ranks");
  assert.deepEqual(second.body, { ok: true, duplicate: true }, "fresh instance on the same storage");
  // Loose: the deepEqual above narrowed body to its expected shape; reply is the field this line proves absent
  assert.equal((second.body as Loose).reply, undefined, "no second bot reply");
  const other = await deliver(fresh, "msg-2", "!ranks");
  assert.ok(other.body.reply, "a different message id still plays");
  assert.deepEqual(rows(ctx), ["msg-1", "msg-2"]);
});

test("a duel command redelivered after a restart does not challenge twice", async () => {
  const ctx = fakeCtx(),
    first = roomOn(ctx);
  await profile(first, "u1", "alice");
  await profile(first, "u2", "bob");
  await connect(first);
  await deliver(first, "j1", "!fray");
  await deliver(first, "j2", "!fray", { id: "u2", login: "bob" });
  assert.match((await deliver(first, "c1", "!challenge @bob")).body.reply, /bob/);
  const state = () =>
    ctx.storage.sql
      .exec("SELECT document FROM game_state")
      .toArray()
      .map((r) => r.document)
      .join();
  const before = state();
  const replay = await deliver(roomOn(ctx), "c1", "!challenge @bob");
  assert.deepEqual(replay.body, { ok: true, duplicate: true });
  assert.equal(state(), before, "the game did not change");
});

test("plain chat lines are not written to storage; only commands are", async () => {
  const ctx = fakeCtx(),
    r = roomOn(ctx);
  await connect(r);
  for (let i = 0; i < 5; i++)
    assert.equal((await deliver(r, "chat-" + i, "hello everyone", { bot: false })).status, 200);
  const tables = ctx.storage.sql.exec("SELECT name FROM sqlite_master WHERE name='eventsub_seen'").toArray();
  assert.deepEqual(tables, [], "no table, no writes");
  const again = await deliver(r, "chat-0", "hello everyone", { bot: false });
  assert.deepEqual(again.body, { ok: true, duplicate: true }, "still deduped in memory");
  await deliver(r, "cmd-1", "!ranks");
  assert.deepEqual(rows(ctx), ["cmd-1"]);
});

// The in-memory layer for plain lines ages from the same value (server/channel.ts, seenMessages). Changing
// `this.seenMessages.set(id, at)` to `now` fails this test and no other.
test("a plain chat line stamped ahead of the room stays a duplicate to the oldest redelivery the Worker takes", async (t) => {
  const ctx = fakeCtx(),
    r = roomOn(ctx),
    T = Date.now();
  let roomNow = T - EVENTSUB_MAX_SKEW_MS; // the room's clock lags the stamp by the skew limit the Worker allows
  t.mock.method(Date, "now", () => roomNow);
  await connect(r);
  assert.equal((await deliver(r, "line-1", "hello there", { bot: false, timestamp: T })).status, 200);
  assert.deepEqual(
    ctx.storage.sql.exec("SELECT name FROM sqlite_master WHERE name='eventsub_seen'").toArray(),
    [],
    "a plain line is deduped in memory only",
  );
  roomNow = T + EVENTSUB_MAX_AGE_MS + 1_000;
  assert.deepEqual(
    (await deliver(r, "line-1", "hello there", { bot: false, timestamp: T })).body,
    { ok: true, duplicate: true },
    "remembered from the stamp: arrival + the age limit has passed, stamp + the window has not",
  );
});

test("a message that failed before it was handled is not taken for a duplicate when Twitch retries it", async () => {
  const ctx = fakeCtx(),
    r = roomOn(ctx);
  await connect(r);
  const real = r.handleEventsub;
  let fail = true;
  r.handleEventsub = async function (...args) {
    if (fail) throw new Error("storage hiccup");
    return real.apply(this, args);
  };
  const failed = await deliver(r, "retry-1", "!ranks").catch((error) => ({ status: 500, error }));
  assert.ok(failed.status >= 500, "the Worker sees a failure and Twitch retries: " + failed.status);
  assert.deepEqual(rows(ctx), [], "the claim was released");
  fail = false;
  const retry = await deliver(roomOn(ctx), "retry-1", "!ranks");
  assert.ok(retry.body.reply, "the retry plays");
  assert.notEqual(retry.body.duplicate, true);
});

test("releasing a message gives its command back to today's count, and only when it was counted today", () => {
  const sql = fakeSql();
  const T = Date.UTC(2026, 11, 27, 12);
  claimMessage(sql, "rel-1", T, T);
  assert.equal(commandsToday(sql, T), 1);
  releaseMessage(sql, "rel-1");
  assert.equal(commandsToday(sql, T), 0, "the redelivered command is counted once, not twice");
  claimMessage(sql, "rel-2", T - 2 * 86_400_000, T);
  releaseMessage(sql, "rel-2");
  assert.equal(commandsToday(sql, T), 0);
});
