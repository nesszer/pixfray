// Chat and redemptions must reach the room of the channel's own Twitch account (server/channels.ts channelOwnerId).
// A login that moved to another account can't send its chat into the old account's room. Run with:
// node --import ./tests/register.ts --test tests/eventsub-owner.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { eventsubSecret, handleEventsub, signEventsub } from "../server/eventsub.ts";
import type { EventsubDeps } from "../server/eventsub.ts";
import * as channels from "../server/channels.ts";
import { isOn } from "../server/channels.ts";
import { REDEMPTION_TYPE } from "../server/points.ts";
import type { Reads } from "../server/request-auth.ts";
import { asEnv } from "./fakes.ts";
import { shortWaits } from "./short-waits.ts";
import { builtinIds, ORIGIN, SECRETS } from "./worker-fakes.ts";

shortWaits();

const NOW = 1_800_000_000_000;
const BUILT_IN_ID = "445610108";
const env = asEnv(SECRETS);
const store = new Map<string, unknown>();
const reads: string[] = [];
const paths: string[] = [];
const read: Reads = async <T>(key: string): Promise<T> => {
  reads.push(key);
  return (store.get(key) ?? null) as T; // the store fake holds plain records; the caller names T for each read
};
let deliveries = 0;
let lines = 0;

function reset(): void {
  channels.forgetChannel();
  store.clear();
  reads.length = 0;
  paths.length = 0;
}
function deps(over: Partial<EventsubDeps> = {}): EventsubDeps {
  return {
    channels: ["nesszerra"],
    roomFetch: async (channel, path) => {
      paths.push(channel + " " + path);
      return Response.json({});
    },
    origin: () => ORIGIN,
    isEnabled: async (login) => isOn(await channels.channelState(env, login, read)),
    channelOwnerId: (login) => channels.channelOwnerId(env, login, read),
    now: NOW,
    ...over,
  };
}
async function signed(type: string, subType: string, condition: object, event: object): Promise<Request> {
  const raw = JSON.stringify({ subscription: { id: "sub-1", status: "enabled", condition }, event });
  const id = "owner-" + ++deliveries,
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
  chatter_user_id: "2",
  chatter_user_login: "viewer",
  chatter_user_name: "Viewer",
  color: "",
  message_id: "line-" + ++lines,
  message: { text: "hello" },
  badges: [],
  ...over,
});
const sayChat = async (event: object, over: Partial<EventsubDeps> = {}) =>
  handleEventsub(
    await signed("notification", "channel.chat.message", { broadcaster_user_id: BUILT_IN_ID }, event),
    env,
    deps(over),
  );
const redemption = (broadcasterId: string, login: string) => ({
  id: "red-" + ++lines,
  broadcaster_user_id: broadcasterId,
  broadcaster_user_login: login,
  user_id: "5",
  user_login: "viewer",
  user_name: "Viewer",
  reward: { id: "rw1", title: "Fight", cost: 10 },
  status: "unfulfilled",
});
const redeem = async (event: object) =>
  handleEventsub(
    await signed("notification", REDEMPTION_TYPE, { broadcaster_user_id: "7", reward_id: "rw1" }, event),
    env,
    deps(),
  );
const setRecord = (login: string, id: string) => store.set("channel:" + login, { id, login, enabledAt: NOW });

test("a chat line whose broadcaster id is not the built-in channel's id is dropped, with one warning", async (t) => {
  reset();
  builtinIds(t, { nesszerra: BUILT_IN_ID });
  const warn = t.mock.method(console, "warn", () => {});
  const first = await sayChat(chatEvent({ broadcaster_user_id: "999" }));
  const second = await sayChat(chatEvent({ broadcaster_user_id: "999" }));
  assert.equal(first.status, 204);
  assert.equal(second.status, 204);
  assert.deepEqual(paths, [], "the room must not see a line from another account");
  assert.equal(warn.mock.callCount(), 1, "one warning per channel, not per line");
});

test("chat from the channel's own Twitch id is routed, for a built-in and a signed-up channel", async (t) => {
  reset();
  builtinIds(t, { nesszerra: BUILT_IN_ID });
  await sayChat(chatEvent());
  assert.deepEqual(paths, ["nesszerra /eventsub"]);
  reset();
  setRecord("alice", "7");
  await sayChat(chatEvent({ broadcaster_user_login: "alice", broadcaster_user_id: "7" }), { channels: [] });
  assert.deepEqual(paths, ["alice /eventsub"]);
});

test("a signed-up channel's chat is dropped for another account's id", async () => {
  reset();
  setRecord("alice", "7");
  await sayChat(chatEvent({ broadcaster_user_login: "alice", broadcaster_user_id: "8" }), { channels: [] });
  assert.deepEqual(paths, []);
});

test("a record without an id keeps today's routing", async () => {
  reset();
  setRecord("alice", "");
  await sayChat(chatEvent({ broadcaster_user_login: "alice", broadcaster_user_id: "8" }), { channels: [] });
  assert.equal(paths.length, 1);
});

test("shared chat is routed by the broadcaster id the channel is signed up with", async (t) => {
  reset();
  builtinIds(t, { nesszerra: BUILT_IN_ID });
  await sayChat(chatEvent({ source_broadcaster_user_id: "9", source_broadcaster_user_login: "othercast" }));
  assert.deepEqual(paths, ["nesszerra /eventsub"]);
});

test("a renamed streamer keeps routing; the account that took the old login is dropped", async () => {
  reset();
  setRecord("newname", "7");
  setRecord("oldname", "7");
  await sayChat(chatEvent({ broadcaster_user_login: "newname", broadcaster_user_id: "7" }), { channels: [] });
  assert.deepEqual(paths, ["newname /eventsub"]);
  paths.length = 0;
  await sayChat(chatEvent({ broadcaster_user_login: "oldname", broadcaster_user_id: "8" }), { channels: [] });
  assert.deepEqual(paths, []);
});

test("channel point redemptions are dropped for another account's id and routed for the channel's own", async () => {
  reset();
  setRecord("alice", "7");
  await redeem(redemption("8", "alice"));
  assert.deepEqual(paths, []);
  await redeem(redemption("7", "alice"));
  assert.deepEqual(paths, ["alice /points/redeem"]);
});

test("chat lines read the store once a minute per channel, owner check included", async (t) => {
  reset();
  setRecord("alice", "7");
  const aliceLine = () => chatEvent({ broadcaster_user_login: "alice", broadcaster_user_id: "7" });
  await sayChat(aliceLine(), { channels: [] });
  await sayChat(aliceLine(), { channels: [] });
  await sayChat(aliceLine(), { channels: [] });
  assert.deepEqual(reads, ["channel:alice"]);
  reset();
  builtinIds(t, { nesszerra: BUILT_IN_ID });
  await sayChat(chatEvent());
  await sayChat(chatEvent());
  assert.deepEqual(reads, [], "a built-in channel reads no record");
});
