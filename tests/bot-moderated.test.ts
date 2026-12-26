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
import { asEnv } from "./fakes.ts";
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
const sayChat = async (event: object, over: Partial<EventsubDeps> = {}) =>
  handleEventsub(
    await signed("notification", "channel.chat.message", { broadcaster_user_id: BUILT_IN_ID }, event),
    env,
    deps(over),
  );

// A reporter that records each report it sends; the fake send never fails unless a test makes it.
function recorder(fail = false) {
  const sent: ModeratedReport[] = [];
  const reporter = moderatedReports(
    async (report) => {
      if (fail) throw new Error("gate down");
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
  const failing = recorder(true);
  const res = await sayChat(chatEvent(), { reportBotModerated: failing.reporter });
  assert.equal(res.status, 204);
  const working = recorder();
  await sayChat(chatEvent(), { reportBotModerated: working.reporter });
  assert.deepEqual(working.sent, [{ channel: BUILT_IN_ID, moderated: true }]);
});
