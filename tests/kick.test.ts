// Kick API client tests: chat formatting, bot posting, sealed token refresh races, subscriptions, live lookup and
// Kick channel pause unsubscribes. Every Kick/Twitch call is a local fake; nothing reaches the network.
// Run with: node --import ./tests/register.ts --test tests/kick.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { ChannelRoom } from "../server/channel.ts";
import { forgetChannel } from "../server/channels.ts";
import { createInitialState } from "../server/game.ts";
import { unseal } from "../server/auth.ts";
import {
  KICK_API_HOST,
  KICK_AUTH_HOST,
  KICK_CHAT_MAX_GRAPHEMES,
  KICK_CHAT_MAX_UTF8_BYTES,
  connectKickChat,
  disconnectKickChat,
  forgetKickCaches,
  keepKickToken,
  kickBotMessage,
  kickLiveStream,
  openKickBroadcaster,
  parseKickTokens,
  reconcileKickSubscription,
  sendKickChatMessage,
  type KickBroadcasterToken,
} from "../server/kick.ts";
import { asEnv, fakeCtx, must } from "./fakes.ts";
import type { Loose } from "./fakes.ts";
import { INTERNAL, SECRETS, call, memoryAuth, namespace, realRooms, signedIn } from "./worker-fakes.ts";

const CHANNEL = "kick:demo_ch";
const UUID = "123e4567-e89b-12d3-a456-426614174000";
const KICK_SECRETS = {
  ENABLED_PLATFORMS: "kick",
  KICK_CLIENT_ID: "kick-app",
  KICK_CLIENT_SECRET: "kick-secret",
  PUBLIC_ORIGIN: "https://chat.example",
};

function kickEnv(entries = new Map<string, Loose>(), extra: Record<string, unknown> = {}) {
  forgetKickCaches();
  return asEnv({ ...SECRETS, AUTH: memoryAuth(entries), ...KICK_SECRETS, ...extra });
}

async function storeToken(
  env: ReturnType<typeof kickEnv>,
  tokens: { access_token?: string; refresh_token?: string; expires_in?: number } = {},
  channel = CHANNEL,
) {
  await keepKickToken(
    env,
    channel,
    {
      access_token: tokens.access_token ?? "access-1",
      refresh_token: tokens.refresh_token ?? "refresh-1",
      expires_in: tokens.expires_in ?? 3600,
      scope: "chat:write",
    },
    { userId: "kick:99", nativeId: "99", slug: "demo_ch" },
  );
}

function enableKickChannel(entries: Map<string, Loose>, channel = CHANNEL) {
  entries.set("channel:" + channel, { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 1 });
}

function jsonBody(init: RequestInit = {}): Loose {
  if (!init.body) return null;
  const text = String(init.body);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

test("kickBotMessage collapses spaces, prefixes command lines and cuts by graphemes and UTF-8 bytes", () => {
  assert.equal(kickBotMessage("  hello   there\nnow "), "hello there now");
  assert.equal(kickBotMessage("!duel @bob"), "PixFray: !duel @bob");
  assert.equal(kickBotMessage(".say hi"), "PixFray: .say hi");
  const combining = "e\u0301".repeat(600);
  const cut = kickBotMessage(combining);
  const graphemes = Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(cut));
  assert.equal(graphemes.length, KICK_CHAT_MAX_GRAPHEMES);
  const family = "👨‍👩‍👧‍👦".repeat(120);
  const bytesCut = kickBotMessage(family);
  assert.ok(new TextEncoder().encode(bytesCut).length <= KICK_CHAT_MAX_UTF8_BYTES);
  assert.ok(bytesCut.length > 0);
  assert.ok(bytesCut.endsWith("👨‍👩‍👧‍👦"), "cuts whole grapheme clusters only");
});

test("strict Kick parsers accept numeric-string expires_in and reject bad types", () => {
  const parsed = parseKickTokens({ access_token: "a", refresh_token: "r", expires_in: "3600" });
  assert.equal(parsed.ok, true);
  if (parsed.ok) assert.equal(parsed.value.expires_in, 3600);
  const dflt = parseKickTokens({ access_token: "a" });
  assert.equal(dflt.ok, true);
  if (dflt.ok) assert.equal(dflt.value.expires_in, 3600);
  assert.equal(parseKickTokens({ access_token: "a", expires_in: "" }).ok, false);
  assert.equal(parseKickTokens({ access_token: 5 }).ok, false);
  assert.equal(parseKickTokens({ access_token: "a", scope: 3 }).ok, false);
});

test("sendKickChatMessage posts as a bot, validates reply UUIDs and never sends broadcaster_user_id", async (t) => {
  const entries = new Map<string, Loose>();
  const env = kickEnv(entries);
  await storeToken(env);
  const seen: { url: URL; method: string; headers: Headers; body: Loose }[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    seen.push({ url, method: init.method || "GET", headers: new Headers(init.headers), body: jsonBody(init) });
    if (url.href === KICK_API_HOST + "/public/v1/chat")
      return Response.json({ data: { is_sent: true, message_id: "m1" }, message: "OK" });
    throw new Error("unexpected fetch " + url);
  });
  const sent = await sendKickChatMessage(env, {
    channel: CHANNEL,
    broadcasterId: "kick:99",
    senderId: "kick:1",
    message: "  hello   world ",
    replyTo: UUID,
  });
  assert.deepEqual(sent, { sent: true, reason: "" });
  assert.equal(seen.length, 1);
  const first = must(seen[0]);
  assert.equal(first.method, "POST");
  assert.equal(first.headers.get("Authorization"), "Bearer access-1");
  assert.deepEqual(first.body, { content: "hello world", type: "bot", reply_to_message_id: UUID });
  assert.equal("broadcaster_user_id" in first.body, false);
  seen.length = 0;
  await sendKickChatMessage(env, {
    channel: CHANNEL,
    broadcasterId: "kick:99",
    senderId: "kick:1",
    message: "no reply",
    replyTo: "not-a-uuid",
  });
  const second = must(seen[0]);
  assert.deepEqual(second.body, { content: "no reply", type: "bot" });
  assert.equal("reply_to_message_id" in second.body, false);
});

test("sendKickChatMessage returns broadcaster_not_connected without a stored Kick token", async (t) => {
  const env = kickEnv();
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("no fetch expected");
  });
  assert.deepEqual(
    await sendKickChatMessage(env, {
      channel: CHANNEL,
      broadcasterId: "kick:99",
      senderId: "kick:1",
      message: "hi",
    }),
    { sent: false, reason: "broadcaster_not_connected" },
  );
});

test("sendKickChatMessage retries 429 twice and respects a short Retry-After", async (t) => {
  const env = kickEnv();
  await storeToken(env);
  let posts = 0;
  const sleeps: number[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.href !== KICK_API_HOST + "/public/v1/chat") throw new Error("unexpected fetch " + url);
    posts += 1;
    if (posts === 1) return new Response("", { status: 429, headers: { "Retry-After": "2" } });
    if (posts === 2) return new Response("", { status: 429 });
    return Response.json({ data: { is_sent: true, message_id: "m1" } });
  });
  const sent = await sendKickChatMessage(env, {
    channel: CHANNEL,
    broadcasterId: "kick:99",
    senderId: "kick:1",
    message: "retry me",
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  assert.deepEqual(sent, { sent: true, reason: "" });
  assert.equal(posts, 3);
  assert.deepEqual(sleeps, [2000, 2200]);
});

test("sendKickChatMessage refreshes once on 401 and retries with the new token", async (t) => {
  const entries = new Map<string, Loose>();
  const env = kickEnv(entries);
  await storeToken(env);
  const tokenBodies: URLSearchParams[] = [];
  const authSeen: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.href === KICK_AUTH_HOST + "/oauth/token") {
      const body = new URLSearchParams(String(init.body));
      tokenBodies.push(body);
      return Response.json({
        access_token: "access-2",
        refresh_token: "refresh-2",
        expires_in: "3600",
        token_type: "Bearer",
        scope: "chat:write",
      });
    }
    if (url.href === KICK_API_HOST + "/public/v1/chat") {
      const auth = new Headers(init.headers).get("Authorization") || "";
      authSeen.push(auth);
      if (auth === "Bearer access-1") return new Response("", { status: 401 });
      if (auth === "Bearer access-2") return Response.json({ data: { is_sent: true, message_id: "m2" } });
    }
    throw new Error("unexpected fetch " + url);
  });
  const sent = await sendKickChatMessage(env, {
    channel: CHANNEL,
    broadcasterId: "kick:99",
    senderId: "kick:1",
    message: "after refresh",
  });
  assert.deepEqual(sent, { sent: true, reason: "" });
  assert.deepEqual(authSeen, ["Bearer access-1", "Bearer access-2"]);
  assert.equal(tokenBodies.length, 1);
  const body = must(tokenBodies[0]);
  assert.equal(body.get("grant_type"), "refresh_token");
  assert.equal(body.get("refresh_token"), "refresh-1");
  assert.equal(body.get("client_id"), "kick-app");
  assert.equal(body.get("client_secret"), "kick-secret");
  const stored = await unseal<KickBroadcasterToken>(env, must(entries.get("broadcaster:" + CHANNEL)));
  assert.equal(stored.access_token, "access-2");
  assert.equal(stored.refresh_token, "refresh-2");
});

test("concurrent refreshes in one isolate share one token POST", async (t) => {
  const entries = new Map<string, Loose>();
  const env = kickEnv(entries);
  await storeToken(env, { expires_in: -10 });
  let tokenPosts = 0;
  let chatPosts = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.href === KICK_AUTH_HOST + "/oauth/token") {
      tokenPosts += 1;
      return Response.json({ access_token: "access-2", refresh_token: "refresh-2", expires_in: 3600 });
    }
    if (url.href === KICK_API_HOST + "/public/v1/chat") {
      chatPosts += 1;
      return Response.json({ data: { is_sent: true, message_id: "m" + chatPosts } });
    }
    throw new Error("unexpected fetch " + url);
  });
  const line = { channel: CHANNEL, broadcasterId: "kick:99", senderId: "kick:1", message: "race" };
  const results = await Promise.all([sendKickChatMessage(env, line), sendKickChatMessage(env, line)]);
  assert.deepEqual(results, [
    { sent: true, reason: "" },
    { sent: true, reason: "" },
  ]);
  assert.equal(tokenPosts, 1);
  assert.equal(chatPosts, 2);
});

test("a second isolate that gets 400 adopts the rotated refresh token from AuthStore", async (t) => {
  const entries = new Map<string, Loose>();
  const env = kickEnv(entries);
  await storeToken(env, { expires_in: -10 });
  const handleA = must(await openKickBroadcaster(env, CHANNEL));
  const handleB = must(await openKickBroadcaster(env, CHANNEL));
  let tokenPosts = 0;
  let firstRefresh = true;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.href === KICK_AUTH_HOST + "/oauth/token") {
      tokenPosts += 1;
      const body = new URLSearchParams(String(init.body));
      if (body.get("refresh_token") === "refresh-1" && firstRefresh) {
        firstRefresh = false;
        return Response.json({ access_token: "access-2", refresh_token: "refresh-2", expires_in: 3600 });
      }
      return Response.json({ error: "Invalid request" }, { status: 400 });
    }
    if (url.href === KICK_API_HOST + "/public/v1/chat") {
      const auth = new Headers(init.headers).get("Authorization");
      if (auth === "Bearer access-2") return Response.json({ data: { is_sent: true, message_id: "m" } });
      return new Response("", { status: 401 });
    }
    throw new Error("unexpected fetch " + url);
  });
  const post = (handle: typeof handleA) =>
    handle.call("/public/v1/chat", { method: "POST", body: JSON.stringify({ content: "hi", type: "bot" }) });
  const first = await post(handleA);
  assert.equal(first.status, 200);
  const second = await post(handleB);
  assert.equal(second.status, 200);
  assert.equal(tokenPosts, 2);
  const stored = await unseal<KickBroadcasterToken>(env, must(entries.get("broadcaster:" + CHANNEL)));
  assert.equal(stored.access_token, "access-2");
  assert.equal(stored.refresh_token, "refresh-2");
});

test("connectKickChat creates a subscription with the broadcaster token", async (t) => {
  const env = kickEnv();
  await storeToken(env);
  const seen: { url: URL; method: string; auth: string | null; body: Loose }[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method || "GET";
    seen.push({ url, method, auth: new Headers(init.headers).get("Authorization"), body: jsonBody(init) });
    if (url.pathname === "/public/v1/events/subscriptions" && method === "GET") return Response.json({ data: [] });
    if (url.pathname === "/public/v1/events/subscriptions" && method === "POST")
      return Response.json({ data: [{ name: "chat.message.sent", version: 1, subscription_id: "sub-1" }] });
    throw new Error("unexpected fetch " + url);
  });
  const sub = await connectKickChat(env, {
    channel: CHANNEL,
    broadcasterId: "kick:99",
    origin: "https://chat.example",
    url: new URL("https://chat.example/admin"),
  });
  assert.equal(sub.subscriptionId, "sub-1");
  assert.equal(sub.status, "enabled");
  const get = must(seen.find((s) => s.method === "GET"));
  assert.equal(get.url.searchParams.get("broadcaster_user_id"), "99");
  assert.equal(get.auth, "Bearer access-1");
  const post = must(seen.find((s) => s.method === "POST"));
  assert.deepEqual(post.body, { events: [{ name: "chat.message.sent", version: 1 }], method: "webhook" });
  assert.equal("broadcaster_user_id" in post.body, false);
});

test("connectKickChat uses the app token when no broadcaster token exists and sends numeric broadcaster_user_id", async (t) => {
  const entries = new Map<string, Loose>();
  const env = kickEnv(entries);
  const seen: { url: URL; method: string; auth: string | null; body: Loose }[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method || "GET";
    seen.push({ url, method, auth: new Headers(init.headers).get("Authorization"), body: jsonBody(init) });
    if (url.href === KICK_AUTH_HOST + "/oauth/token") return Response.json({ access_token: "app-1", expires_in: 3600 });
    if (url.pathname === "/public/v1/events/subscriptions" && method === "GET") return Response.json({ data: [] });
    if (url.pathname === "/public/v1/events/subscriptions" && method === "POST")
      return Response.json({ data: [{ name: "chat.message.sent", version: 1, subscription_id: "app-sub" }] });
    throw new Error("unexpected fetch " + url);
  });
  const sub = await connectKickChat(env, {
    channel: CHANNEL,
    broadcasterId: "kick:99",
    origin: "https://chat.example",
    url: new URL("https://chat.example/admin"),
  });
  assert.equal(sub.subscriptionId, "app-sub");
  assert.ok(entries.get("app-token:kick"), "the app token is sealed in AuthStore");
  const post = must(seen.find((s) => s.method === "POST" && s.url.pathname === "/public/v1/events/subscriptions"));
  assert.equal(post.auth, "Bearer app-1");
  assert.deepEqual(post.body, {
    events: [{ name: "chat.message.sent", version: 1 }],
    method: "webhook",
    broadcaster_user_id: 99,
  });
});

test("connectKickChat reuses an existing subscription and deletes duplicates", async (t) => {
  const env = kickEnv();
  await storeToken(env);
  const deletes: string[] = [];
  let posts = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method || "GET";
    if (url.pathname === "/public/v1/events/subscriptions" && method === "GET")
      return Response.json({
        data: [
          {
            id: "keep",
            event: "chat.message.sent",
            version: 1,
            method: "webhook",
            broadcaster_user_id: 99,
            created_at: "2026-01-01T00:00:00Z",
          },
          { id: "dupe", event: "chat.message.sent", version: 1, method: "webhook", broadcaster_user_id: 99 },
          { id: "other", event: "channel.followed", version: 1, method: "webhook", broadcaster_user_id: 99 },
        ],
      });
    if (url.pathname === "/public/v1/events/subscriptions" && method === "DELETE") {
      deletes.push(url.searchParams.get("id") || "");
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/public/v1/events/subscriptions" && method === "POST") {
      posts += 1;
      return Response.json({ data: [] });
    }
    throw new Error("unexpected fetch " + url);
  });
  const sub = await connectKickChat(env, {
    channel: CHANNEL,
    broadcasterId: "kick:99",
    origin: "https://chat.example",
    url: new URL("https://chat.example/admin"),
  });
  assert.equal(sub.subscriptionId, "keep");
  assert.equal(sub.createdAt, Date.parse("2026-01-01T00:00:00Z"));
  assert.deepEqual(deletes, ["dupe"]);
  assert.equal(posts, 0);
});

test("disconnectKickChat deletes the subscription, accepts 404 and skips local ids", async (t) => {
  const env = kickEnv();
  await storeToken(env);
  const seen: { url: URL; method: string; auth: string | null }[] = [];
  let answer = 204;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    seen.push({ url, method: init.method || "GET", auth: new Headers(init.headers).get("Authorization") });
    return new Response(null, { status: answer });
  });
  const url = new URL("https://chat.example/admin");
  await disconnectKickChat(env, { channel: CHANNEL, subscriptionId: "sub-1", url });
  assert.equal(seen.length, 1);
  const first = must(seen[0]);
  assert.equal(first.method, "DELETE");
  assert.equal(first.url.searchParams.get("id"), "sub-1");
  assert.equal(first.auth, "Bearer access-1");
  answer = 404;
  await disconnectKickChat(env, { channel: CHANNEL, subscriptionId: "sub-2", url });
  assert.equal(seen.length, 2);
  seen.length = 0;
  await disconnectKickChat(env, { channel: CHANNEL, subscriptionId: "local-kick-abc", url });
  await disconnectKickChat(env, { channel: CHANNEL, subscriptionId: "", url });
  assert.equal(seen.length, 0);
});

test("connectKickChat returns local-kick in local test mode", async (t) => {
  const env = kickEnv(new Map(), { MINI_LOCAL_TEST: "1", PUBLIC_ORIGIN: "http://127.0.0.1:5173" });
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("no fetch expected");
  });
  const sub = await connectKickChat(env, {
    channel: CHANNEL,
    broadcasterId: "kick:99",
    origin: "http://127.0.0.1:5173",
    url: new URL("http://127.0.0.1:5173/admin"),
  });
  assert.match(sub.subscriptionId, /^local-kick-[0-9a-f]+$/);
  assert.equal(sub.status, "enabled");
});

function kickRoom(entries: Map<string, Loose>) {
  const env = kickEnv(entries);
  return { env, room: new ChannelRoom(fakeCtx(), env) };
}

function setRoomChat(room: ChannelRoom, channel: string, subscriptionId: string) {
  const state = createInitialState(channel);
  state.chat = {
    ...state.chat,
    connected: true,
    status: "enabled",
    subscriptionId,
    createdAt: 1,
    checkedAt: 1,
  };
  room.writeState(state);
}

test("reconcileKickSubscription reports healthy, adopted and missing subscriptions", async (t) => {
  const entries = new Map<string, Loose>();
  enableKickChannel(entries);
  const env = kickEnv(entries);
  await storeToken(env);
  let list: Loose[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (
      url.pathname === "/public/v1/events/subscriptions" &&
      (url.searchParams.get("broadcaster_user_id") || "") === "99"
    )
      return Response.json({ data: list });
    throw new Error("unexpected fetch " + url);
  });
  list = [{ id: "sub-1", event: "chat.message.sent", version: 1, method: "webhook", broadcaster_user_id: 99 }];
  assert.deepEqual(await reconcileKickSubscription(env, CHANNEL, "sub-1"), { status: "enabled" });
  assert.deepEqual(await reconcileKickSubscription(env, CHANNEL, "old-sub"), {
    status: "enabled",
    subscriptionId: "sub-1",
  });
  entries.set("channel:" + CHANNEL, {
    id: "kick:99",
    login: "demo_ch",
    platform: "kick",
    enabledAt: 1,
    pausedAt: 2,
  });
  forgetChannel(CHANNEL);
  list = [];
  assert.deepEqual(await reconcileKickSubscription(env, CHANNEL, "old-sub"), { status: "missing" });
});

test("reconcileKickSubscription resubscribes a dropped Kick subscription and the room stores the new id", async (t) => {
  const entries = new Map<string, Loose>();
  enableKickChannel(entries);
  const { env, room } = kickRoom(entries);
  await storeToken(env);
  let created = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method || "GET";
    if (url.pathname === "/public/v1/events/subscriptions" && method === "GET") return Response.json({ data: [] });
    if (url.pathname === "/public/v1/events/subscriptions" && method === "POST") {
      created += 1;
      return Response.json({ data: [{ name: "chat.message.sent", version: 1, subscription_id: "new-sub" }] });
    }
    throw new Error("unexpected fetch " + url);
  });
  setRoomChat(room, CHANNEL, "old-sub");
  await room.runAlarm();
  assert.equal(created, 1);
  const state = room.readState(CHANNEL);
  assert.equal(state.chat.connected, true);
  assert.equal(state.chat.subscriptionId, "new-sub");
  assert.equal(state.chat.status, "enabled");
});

test("reconcileKickSubscription disconnects a dropped subscription when Kick refuses with 401", async (t) => {
  const entries = new Map<string, Loose>();
  enableKickChannel(entries);
  const { env, room } = kickRoom(entries);
  await storeToken(env);
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method || "GET";
    if (url.href === KICK_AUTH_HOST + "/oauth/token")
      return Response.json({ error: "Invalid refresh token" }, { status: 400 });
    if (url.pathname === "/public/v1/events/subscriptions" && method === "GET") return Response.json({ data: [] });
    if (url.pathname === "/public/v1/events/subscriptions" && method === "POST")
      return new Response("", { status: 401 });
    throw new Error("unexpected fetch " + url);
  });
  setRoomChat(room, CHANNEL, "old-sub");
  await room.runAlarm();
  const state = room.readState(CHANNEL);
  assert.equal(state.chat.connected, false);
  assert.equal(state.chat.subscriptionId, "");
  assert.equal(state.chat.revokedReason, "authorization_revoked");
});

test("reconcileKickSubscription keeps room chat state when Kick answers 5xx", async (t) => {
  const entries = new Map<string, Loose>();
  enableKickChannel(entries);
  const { env, room } = kickRoom(entries);
  await storeToken(env);
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === "/public/v1/events/subscriptions") return new Response("", { status: 503 });
    throw new Error("unexpected fetch " + url);
  });
  assert.equal(await reconcileKickSubscription(env, CHANNEL, "old-sub"), null);
  setRoomChat(room, CHANNEL, "old-sub");
  await room.runAlarm();
  const state = room.readState(CHANNEL);
  assert.equal(state.chat.connected, true);
  assert.equal(state.chat.subscriptionId, "old-sub");
});

test("kickLiveStream returns the active stream and retries once on 5xx", async (t) => {
  const entries = new Map<string, Loose>();
  enableKickChannel(entries);
  const env = kickEnv(entries);
  let streamCalls = 0;
  const seen: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.href === KICK_AUTH_HOST + "/oauth/token") return Response.json({ access_token: "app-1", expires_in: 3600 });
    if (url.pathname === "/public/v1/users/livestreams") {
      seen.push(url);
      streamCalls += 1;
      if (streamCalls === 1) return new Response("", { status: 502 });
      return Response.json({
        data: [
          {
            id: "stream-1",
            started_at: "2026-01-01T00:00:00Z",
            broadcaster_user: { id: 99, username: "demo_ch" },
            channel: { slug: "demo_ch" },
          },
        ],
      });
    }
    throw new Error("unexpected fetch " + url);
  });
  assert.deepEqual(await kickLiveStream(env, CHANNEL), {
    id: "stream-1",
    startedAt: Date.parse("2026-01-01T00:00:00Z"),
  });
  assert.equal(streamCalls, 2);
  assert.equal(must(seen[0]).searchParams.get("user_id"), "99");
});

function workerFixture(entries = new Map<string, Loose>()) {
  forgetKickCaches();
  forgetChannel();
  const auth = memoryAuth(entries);
  const base = {
    ...SECRETS,
    AUTH: auth,
    ...KICK_SECRETS,
    OWNER_TWITCH_ID: "1",
    ASSETS: { fetch: async () => new Response("ok") },
  };
  const env = asEnv(base);
  const real = realRooms(base);
  env.ROOMS = namespace((name, url, init) => real.fetch(name, url, init));
  return { env, entries, real };
}

async function connectRoom(room: ChannelRoom, channel: string, subscriptionId: string) {
  const res = await room.fetch(
    new Request("https://room/chat", {
      method: "POST",
      headers: {
        "X-Mini-Internal": INTERNAL,
        "X-Mini-Channel": channel,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "connected", subscriptionId, status: "enabled", createdAt: Date.now() }),
    }),
  );
  assert.equal(res.status, 200);
}

for (const route of ["admin", "dev"] as const) {
  test(
    "pausing a Kick channel via /api/" +
      (route === "admin" ? "admin pauseChannel" : "dev channels pause") +
      " unsubscribes Kick chat",
    async (t) => {
      const entries = new Map<string, Loose>();
      enableKickChannel(entries);
      const { env, real } = workerFixture(entries);
      await storeToken(env);
      const deletes: string[] = [];
      t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(String(input));
        if (
          url.host === "api.kick.com" &&
          url.pathname === "/public/v1/events/subscriptions" &&
          init.method === "DELETE"
        ) {
          deletes.push(url.searchParams.get("id") || "");
          return new Response(null, { status: 204 });
        }
        throw new Error("unexpected fetch " + url);
      });
      const room = real.room(CHANNEL);
      await connectRoom(room, CHANNEL, "kick-sub-1");
      const cookie = await signedIn({ env, entries }, true, true);
      const res =
        route === "admin"
          ? await call(env, "/api/admin/" + CHANNEL, "POST", { action: "pauseChannel" }, cookie)
          : await call(env, "/api/dev/channels", "POST", { action: "pause", login: CHANNEL }, cookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.deepEqual(deletes, ["kick-sub-1"]);
      const state = room.readState(CHANNEL);
      assert.equal(state.chat.connected, false);
      assert.equal(state.chat.subscriptionId, "");
    },
  );
}
