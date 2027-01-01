// Platform chat-adapter tests: the Twitch wrapper, non-Twitch adapter routing without Twitch calls, and platform rules.
// Run with: node --import ./tests/register.ts --test tests/chat-adapter.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { ChannelRoom } from "../server/channel.ts";
import {
  getChatAdapter,
  registerChatAdapter,
  toRoomBotMessage,
  type ChatAdapter,
  type NormalizedChatEvent,
} from "../server/chat-adapter.ts";
import { chatAction } from "../server/chat-source.ts";
import { forgetAppToken } from "../server/eventsub.ts";
import { parseGameCommand } from "../server/game.ts";
import { PLATFORM_CAPS, isValidPlatformLogin } from "../server/platforms.ts";
import { chatTarget } from "../server/replies.ts";
import { sendAsBot } from "../server/room-bot.ts";
import { currentStream } from "../server/room-economy.ts";
import { asEnv, fakeCtx, type Loose } from "./fakes.ts";
import { INTERNAL, SECRETS, memoryAuth } from "./worker-fakes.ts";

const jsonHeaders = { "Content-Type": "application/json" };
const roomHeaders = (channel: string, userId?: string) => ({
  "X-Mini-Internal": INTERNAL,
  "X-Mini-Channel": channel,
  ...jsonHeaders,
  ...(userId ? { "X-Mini-User-Id": userId } : {}),
});

function callRoom(room: ChannelRoom, channel: string, path: string, method: string, body?: unknown, userId?: string) {
  return room
    .fetch(
      new Request("https://room" + path, {
        method,
        headers: roomHeaders(channel, userId),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
    )
    .then(async (res) => ({ status: res.status, body: await res.json<Loose>() }));
}

async function connectRoom(room: ChannelRoom, channel: string, subscriptionId: string) {
  const r = await callRoom(room, channel, "/chat", "POST", {
    action: "connected",
    subscriptionId,
    status: "enabled",
    createdAt: Date.now(),
  });
  assert.equal(r.status, 200);
}

test("the Twitch adapter calls the existing Helix paths", async (t) => {
  forgetAppToken();
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (url.startsWith("https://id.twitch.tv/oauth2/token"))
      return Response.json({ access_token: "tok", expires_in: 3600 });
    if (url.includes("/helix/chat/messages")) return Response.json({ data: [{ is_sent: true }] });
    if (url.includes("/helix/streams"))
      return Response.json({
        data: [{ id: "stream-1", type: "live", started_at: "2026-01-01T00:00:00Z" }],
      });
    if (url.includes("/helix/eventsub/subscriptions")) return Response.json({ data: [] });
    if (url.includes("/helix/users?id=")) return Response.json({ data: [{ created_at: "2020-01-01T00:00:00Z" }] });
    if (url.includes("/helix/users?login=")) return Response.json({ data: [{ id: "42" }] });
    throw new Error("unexpected fetch " + url);
  });
  const env = asEnv({ ...SECRETS, AUTH: memoryAuth() });
  const twitch = getChatAdapter("twitch");
  assert.ok(twitch.sendChat && twitch.checkSubscription && twitch.liveStream && twitch.accountCreatedAt);
  assert.deepEqual(
    await twitch.sendChat(env, {
      channel: "nesszerra",
      broadcasterId: "1",
      senderId: "9",
      message: "hello",
      system: true,
    }),
    { sent: true, reason: "" },
  );
  assert.equal(await twitch.checkSubscription(env, "nesszerra", "sub-1"), "missing");
  assert.deepEqual(await twitch.liveStream(env, "nesszerra"), {
    id: "stream-1",
    startedAt: Date.parse("2026-01-01T00:00:00Z"),
  });
  assert.equal(await twitch.accountCreatedAt(env, "42"), Date.parse("2020-01-01T00:00:00Z"));
  assert.equal(await twitch.channelUserId?.(env, "nesszerra"), "42");
  assert.ok(urls.some((u) => u.includes("/helix/chat/messages")));
  assert.ok(urls.some((u) => u.includes("/helix/eventsub/subscriptions")));
  assert.ok(urls.some((u) => u.includes("/helix/streams?user_login=nesszerra")));
  assert.ok(urls.some((u) => u.includes("/helix/users?id=42")));
  assert.ok(urls.some((u) => u.includes("/helix/users?login=nesszerra")));
  forgetAppToken();
});

test("a non-Twitch room routes through its adapter and makes no Twitch calls", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("no Twitch call expected");
  });
  const defaultKick = getChatAdapter("kick");
  const calls: { op: string; channel?: string; userId?: string; message?: string; subscriptionId?: string }[] = [];
  const fake: ChatAdapter = {
    platform: "kick",
    caps: { ...PLATFORM_CAPS.kick, accountAge: true },
    sendChat: async (_env, line) => {
      calls.push({ op: "sendChat", channel: line.channel, message: line.message });
      return { sent: true, reason: "" };
    },
    checkSubscription: async (_env, channel, subscriptionId) => {
      calls.push({ op: "checkSubscription", channel, subscriptionId });
      return "enabled";
    },
    liveStream: async (_env, channel) => {
      calls.push({ op: "liveStream", channel });
      return { id: "kick-stream-1", startedAt: 123 };
    },
    accountCreatedAt: async (_env, userId) => {
      calls.push({ op: "accountCreatedAt", userId });
      return 456;
    },
  };
  registerChatAdapter(fake);
  try {
    const channel = "kick:demo_ch";
    const room = new ChannelRoom(fakeCtx(), asEnv({ INTERNAL_SECRET: INTERNAL }));
    await connectRoom(room, channel, "kick-sub-1");
    const sent = await sendAsBot(
      room,
      { broadcaster_id: "kick:99", bot_id: "kick:5", origin: "" },
      "hello from the bot",
      channel,
    );
    assert.deepEqual(sent, { out: { sent: true, reason: "" }, failed: false });
    assert.equal(await room.lookupAccount("kick:101"), 456);
    assert.deepEqual(await currentStream(room, channel, Date.now()), { id: "kick-stream-1", startedAt: 123 });
    const state = room.readState(channel);
    room.writeState({ ...state, chat: { ...state.chat, checkedAt: 1 } });
    await room.runAlarm();
    assert.deepEqual(
      calls.find((c) => c.op === "sendChat"),
      { op: "sendChat", channel, message: "hello from the bot" },
    );
    assert.deepEqual(
      calls.find((c) => c.op === "accountCreatedAt"),
      { op: "accountCreatedAt", userId: "kick:101" },
    );
    assert.deepEqual(
      calls.find((c) => c.op === "liveStream"),
      { op: "liveStream", channel },
    );
    assert.deepEqual(
      calls.find((c) => c.op === "checkSubscription"),
      { op: "checkSubscription", channel, subscriptionId: "kick-sub-1" },
    );
  } finally {
    registerChatAdapter(defaultKick);
  }
});

test("non-Twitch without an adapter degrades safely and refuses Twitch-only actions", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("no Twitch call expected");
  });
  const defaultKick = getChatAdapter("kick");
  registerChatAdapter({ platform: "kick", caps: PLATFORM_CAPS.kick });
  try {
    const channel = "kick:demo_ch";
    const room = new ChannelRoom(fakeCtx(), asEnv({ INTERNAL_SECRET: INTERNAL }));
    await connectRoom(room, channel, "kick-sub-1");
    const sent = await sendAsBot(room, { broadcaster_id: "kick:99", bot_id: "kick:5", origin: "" }, "hello", channel);
    assert.deepEqual(sent, { out: { sent: false, reason: "platform_unsupported" }, failed: true });
    assert.equal(await currentStream(room, channel, Date.now()), null);
    assert.equal(await room.lookupAccount("kick:101"), 0);
    await room.runAlarm();
    const env = asEnv({
      ...SECRETS,
      AUTH: memoryAuth(),
      ENABLED_PLATFORMS: "kick",
      KICK_CLIENT_ID: "kick-app",
      KICK_CLIENT_SECRET: "kick-secret",
    });
    const roomCall: Parameters<typeof chatAction>[0] = async (_request, _env, _channel, path) =>
      Response.json(path === "/chat" ? { subscriptionId: "", state: "", message: "" } : {});
    const url = new URL("https://test.example/admin/?channel=" + channel);
    await assert.rejects(
      chatAction(roomCall, env, url, channel, "connectChat"),
      /Chat connect is not available for kick channels yet/,
    );
    await assert.rejects(
      chatAction(roomCall, env, url, channel, "disconnectChat"),
      /Chat disconnect is not available for kick channels yet/,
    );
  } finally {
    registerChatAdapter(defaultKick);
  }
});

test("Kick rooms accept hyphenated names and targets; Twitch stays strict", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("no Twitch call expected");
  });
  assert.deepEqual(parseGameCommand("!challenge @cool-streamer", "kick"), {
    action: "duel",
    target: "cool-streamer",
  });
  assert.equal(parseGameCommand("!challenge @cool-streamer"), null);
  assert.equal(chatTarget("@cool-streamer", "kick"), "cool-streamer");
  assert.equal(chatTarget("@cool-streamer"), "");
  assert.equal(isValidPlatformLogin("cool-streamer", "kick"), true);
  assert.equal(isValidPlatformLogin("cool-streamer"), false);

  const channel = "kick:demo_ch";
  const room = new ChannelRoom(fakeCtx(), asEnv({ INTERNAL_SECRET: INTERNAL }));
  await connectRoom(room, channel, "kick-sub-1");
  room.advance(
    channel,
    {
      type: "admin",
      actorId: "owner1",
      actorName: "owner",
      action: "config",
      payload: { patch: { quickDuel: true } },
    },
    Date.now(),
  );
  for (const [id, login] of [
    ["kick:101", "cool-streamer"],
    ["kick:102", "other-viewer"],
  ]) {
    const saved = await callRoom(
      room,
      channel,
      "/profile",
      "POST",
      { userId: id, username: login, displayName: login, avatar: "player", color: "#123456", defaultAbility: "strike" },
      id,
    );
    assert.equal(saved.status, 200, login);
  }
  let n = 0;
  const say = (id: string, username: string, text: string) => {
    n += 1;
    const ev: NormalizedChatEvent = {
      platform: "kick",
      channelKey: channel,
      subscriptionId: "kick-sub-1",
      messageId: "km" + n,
      timestamp: Date.now(),
      broadcasterId: "kick:99",
      chatterId: id,
      username,
      displayName: username,
      color: "#ff4500",
      text,
      isBroadcaster: false,
      isMod: false,
    };
    return room.eventsub(channel, toRoomBotMessage(ev));
  };
  assert.equal((await say("kick:101", "cool-streamer", "!challenge @other-viewer")).status, 200);
  assert.equal((await say("kick:102", "other-viewer", "!accept")).status, 200);
  const state = room.readState(channel);
  assert.ok(state.duels.some((d) => d.status === "completed"));
  assert.deepEqual(state.players.map((p) => p.username).sort(), ["cool-streamer", "other-viewer"]);

  // A Twitch room refuses a hyphenated login and profile name.
  const twitchRoom = new ChannelRoom(fakeCtx(), asEnv({ INTERNAL_SECRET: INTERNAL }));
  await connectRoom(twitchRoom, "nesszerra", "tw-sub-1");
  const twitchProfile = await callRoom(
    twitchRoom,
    "nesszerra",
    "/profile",
    "POST",
    {
      userId: "u1",
      username: "cool-streamer",
      displayName: "cool-streamer",
      avatar: "player",
      color: "#123456",
      defaultAbility: "strike",
    },
    "u1",
  );
  assert.equal(twitchProfile.status, 400);
  const twitchEv: NormalizedChatEvent = {
    platform: "twitch",
    channelKey: "nesszerra",
    subscriptionId: "tw-sub-1",
    messageId: "tm1",
    timestamp: Date.now(),
    broadcasterId: "1",
    chatterId: "101",
    username: "cool-streamer",
    displayName: "cool-streamer",
    color: "#ff4500",
    text: "!challenge @bob",
    isBroadcaster: false,
    isMod: false,
  };
  assert.equal((await twitchRoom.eventsub("nesszerra", toRoomBotMessage(twitchEv))).status, 200);
  assert.deepEqual(
    [twitchRoom.readState("nesszerra").players.length, twitchRoom.readState("nesszerra").duels.length],
    [0, 0],
  );
});
