// The bot's own chat line tells the gate whether its channel grants it moderator rights (bot-lines.ts moderatedReports).
// Run with: node --import ./tests/register.ts --test tests/bot-moderated.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { eventsubSecret, handleEventsub, signEventsub } from "../server/eventsub.ts";
import type { EventsubDeps } from "../server/eventsub.ts";
import { moderatedReports, type ModeratedReport } from "../server/bot-lines.ts";
import * as channels from "../server/channels.ts";
import { isOn } from "../server/channels.ts";
import type { Reads } from "../server/request-auth.ts";
import { AuthStore } from "../server/auth.ts";
import { asEnv, fakeCtx, fakeSql, rpcOf, type FakeSql } from "./fakes.ts";
import { shortWaits } from "./short-waits.ts";
import { ORIGIN, SECRETS } from "./worker-fakes.ts";

shortWaits();

const NOW = 1_800_000_000_000;
const BUILT_IN_ID = "445610108";
const BOT_ID = "2";
const env = asEnv(SECRETS);
const store = new Map<string, unknown>();
const read: Reads = async <T>(key: string): Promise<T> => (store.get(key) ?? null) as T; // the store fake holds plain records; the caller names T for each read
let deliveries = 0;
let lines = 0;

function deps(over: Partial<EventsubDeps> = {}): EventsubDeps {
  return {
    channels: ["nesszerra"],
    roomFetch: async () => Response.json({}),
    origin: () => ORIGIN,
    isEnabled: async (login) => isOn(await channels.channelState(env, login, read)),
    channelOwnerId: (login) => channels.channelOwnerId(env, login, read),
    botUserId: async () => BOT_ID,
    now: NOW,
    ...over,
  };
}
async function signed(type: string, subType: string, condition: object, event: object): Promise<Request> {
  const raw = JSON.stringify({ subscription: { id: "sub-1", status: "enabled", condition }, event });
  const id = "moderated-" + ++deliveries,
    timestamp = new Date(NOW).toISOString();
  return new Request(ORIGIN + "/api/eventsub", {
    method: "POST",
    headers: {
      "Twitch-Eventsub-Message-Id": id,
      "Twitch-Eventsub-Message-Timestamp": timestamp,
      "Twitch-Eventsub-Message-Signature": await signEventsub(await eventsubSecret(env), id, timestamp, raw),
      "Twitch-Eventsub-Message-Type": type,
      "Twitch-Eventsub-Subscription-Type": subType,
    },
    body: raw,
  });
}
const chatEvent = (over: Record<string, unknown> = {}) => ({
  broadcaster_user_id: BUILT_IN_ID,
  broadcaster_user_login: "nesszerra",
  chatter_user_id: BOT_ID,
  chatter_user_login: "pixfray",
  chatter_user_name: "PixFray",
  color: "",
  message_id: "bot-line-" + ++lines,
  message: { text: "a bot reply" },
  badges: [{ set_id: "moderator", id: "1", info: "" }],
  ...over,
});
const sayChat = async (
  event: object,
  over: Partial<EventsubDeps> = {},
  condition: object = { broadcaster_user_id: BUILT_IN_ID },
) => handleEventsub(await signed("notification", "channel.chat.message", condition, event), env, deps(over));

// A reporter that records each report it sends.
function recorder() {
  const sent: ModeratedReport[] = [];
  const reporter = moderatedReports(
    async (report) => {
      sent.push(report);
    },
    () => NOW,
  );
  return { sent, reporter };
}

test("a moderator-badged bot line reports the channel as moderated", async () => {
  const { sent, reporter } = recorder();
  const res = await sayChat(chatEvent(), { reportBotModerated: reporter });
  assert.equal(res.status, 204);
  assert.deepEqual(sent, [{ channel: BUILT_IN_ID, moderated: true }]);
});

test("a bot line without a mod or VIP badge reports the channel as not moderated, and a changed answer is sent at once", async () => {
  const { sent, reporter } = recorder();
  await sayChat(chatEvent({ badges: [] }), { reportBotModerated: reporter });
  await sayChat(chatEvent({ badges: [{ set_id: "vip", id: "1", info: "" }] }), { reportBotModerated: reporter });
  await sayChat(chatEvent({ badges: [] }), { reportBotModerated: reporter });
  assert.deepEqual(sent, [
    { channel: BUILT_IN_ID, moderated: false },
    { channel: BUILT_IN_ID, moderated: true },
    { channel: BUILT_IN_ID, moderated: false },
  ]);
});

test("the same answer within 30 min is not reported again", async () => {
  const { sent, reporter } = recorder();
  await sayChat(chatEvent(), { reportBotModerated: reporter });
  await sayChat(chatEvent(), { reportBotModerated: reporter });
  assert.equal(sent.length, 1);
});

test("a line from another channel's Shared Chat is not reported", async () => {
  const { sent, reporter } = recorder();
  const res = await sayChat(chatEvent({ source_broadcaster_user_id: "999", source_broadcaster_user_login: "other" }), {
    reportBotModerated: reporter,
  });
  assert.equal(res.status, 204);
  assert.deepEqual(sent, []);
});

test("a line from someone who is not the bot account is not reported", async () => {
  const { sent, reporter } = recorder();
  await sayChat(chatEvent({ chatter_user_id: "3" }), { reportBotModerated: reporter, botUserId: async () => BOT_ID });
  assert.deepEqual(sent, []);
});

test("a failed report keeps the webhook at 204 and is not remembered, so the next line reports again", async () => {
  const sent: ModeratedReport[] = [];
  let down = true;
  const reporter = moderatedReports(
    async (report) => {
      if (down) throw new Error("gate down");
      sent.push(report);
    },
    () => NOW,
  );
  const first = await sayChat(chatEvent(), { reportBotModerated: reporter });
  assert.equal(first.status, 204);
  assert.deepEqual(sent, []);
  down = false;
  await sayChat(chatEvent(), { reportBotModerated: reporter });
  assert.deepEqual(sent, [{ channel: BUILT_IN_ID, moderated: true }]);
});

test("a lead moderator, the broadcaster or a VIP bot line reports the channel as moderated; a subscriber alone does not", async () => {
  const cases: [string, boolean][] = [
    ["lead_moderator", true],
    ["broadcaster", true],
    ["vip", true],
    ["subscriber", false],
  ];
  for (const [set_id, moderated] of cases) {
    const { sent, reporter } = recorder();
    await sayChat(chatEvent({ badges: [{ set_id, id: "1", info: "" }] }), { reportBotModerated: reporter });
    assert.deepEqual(sent, [{ channel: BUILT_IN_ID, moderated }], set_id);
  }
});

test(
  "a reporter that never answers still leaves the webhook at 204 within the gate limit",
  { timeout: 5000 },
  async () => {
    const started = performance.now();
    const res = await sayChat(chatEvent(), {
      reportBotModerated: moderatedReports(
        () => new Promise<void>(() => {}),
        () => NOW,
      ),
    });
    assert.equal(res.status, 204);
    assert.ok(performance.now() - started < 1500, `took ${performance.now() - started} ms`);
  },
);

test("a webhook with a bad signature is refused and writes no moderated answer", async () => {
  const sql = fakeSql();
  const gate = rpcOf(new AuthStore(fakeCtx({ sql }), asEnv({ INTERNAL_SECRET: SECRETS.INTERNAL_SECRET })));
  const reportBotModerated = moderatedReports(
    (report) => gate.botModerated(report),
    () => NOW,
  );
  const original = await signed(
    "notification",
    "channel.chat.message",
    { broadcaster_user_id: BUILT_IN_ID },
    chatEvent(),
  );
  const raw = await original.text();
  const headers = new Headers(original.headers);
  headers.set("Twitch-Eventsub-Message-Signature", "sha256=" + "0".repeat(64));
  const refused = await handleEventsub(
    new Request(original.url, { method: "POST", headers, body: raw }),
    env,
    deps({ reportBotModerated }),
  );
  assert.equal(refused.status, 403);
  assert.equal(sql.exec("SELECT key FROM entries WHERE key = 'bot-moderated'").toArray().length, 0);

  const signedOk = await signed(
    "notification",
    "channel.chat.message",
    { broadcaster_user_id: BUILT_IN_ID },
    chatEvent(),
  );
  const accepted = await handleEventsub(signedOk, env, deps({ reportBotModerated }));
  assert.equal(accepted.status, 204);
  assert.equal(sql.exec("SELECT key FROM entries WHERE key = 'bot-moderated'").toArray().length, 1);
});

test("100 bot lines with the same answer in 30 min reach the store once, as one report and one write", async () => {
  const sql = fakeSql();
  const counter = { writes: 0 };
  const counted: FakeSql = {
    exec: (query, ...params) => {
      if (/^\s*(INSERT|UPDATE|DELETE|REPLACE)/i.test(query)) counter.writes++;
      return sql.exec(query, ...params);
    },
  };
  const gate = rpcOf(new AuthStore(fakeCtx({ sql: counted }), asEnv({ INTERNAL_SECRET: SECRETS.INTERNAL_SECRET })));
  counter.writes = 0;
  let reports = 0;
  const reporter = moderatedReports(
    async (report) => {
      reports++;
      await gate.botModerated(report);
    },
    () => NOW,
  );
  for (let i = 0; i < 100; i++) await sayChat(chatEvent(), { reportBotModerated: reporter });
  assert.equal(reports, 1);
  assert.equal(counter.writes, 1);
});

test("the bot's id is not read when the subscription names it, and is read once per webhook when it does not", async () => {
  let reads = 0;
  const countingBotId = async () => {
    reads++;
    return BOT_ID;
  };
  const viewer = () => chatEvent({ chatter_user_id: "3", chatter_user_login: "viewer", badges: [] });
  for (let i = 0; i < 100; i++)
    await sayChat(viewer(), { botUserId: countingBotId }, { broadcaster_user_id: BUILT_IN_ID, user_id: BOT_ID });
  const named = reads;
  reads = 0;
  for (let i = 0; i < 100; i++) await sayChat(viewer(), { botUserId: countingBotId });
  assert.equal(named, 0);
  assert.equal(reads, 100);
});
