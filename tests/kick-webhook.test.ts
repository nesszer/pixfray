// Kick webhook tests: RSA-SHA256 verification against a fake Kick public key, fast plain-line drop, dedupe, badge
// recognition and an end-to-end duel through worker.fetch + real rooms. No network leaves this file.
// Run with: node --import ./tests/register.ts --test tests/kick-webhook.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import type { TestContext } from "node:test";
import { ChannelRoom } from "../server/channel.ts";
import { forgetChannel } from "../server/channels.ts";
import { forgetKickCaches, keepKickToken } from "../server/kick.ts";
import {
  KICK_KEY_REFETCH_COOLDOWN_MS,
  KICK_WEBHOOK_PATH,
  fetchKickPublicKey,
  forgetKickWebhookCaches,
  handleKickWebhook,
  type KickWebhookDeps,
} from "../server/kick-webhook.ts";
import worker from "../server/worker.ts";
import { asEnv, asExecutionContext, must } from "./fakes.ts";
import type { Loose } from "./fakes.ts";
import { INTERNAL, SECRETS, memoryAuth, namespace, realRooms } from "./worker-fakes.ts";
import { shortWaits } from "./short-waits.ts";

shortWaits();

const NOW = 1_800_000_000_000;
const CHANNEL = "kick:demo_ch";
const PUBLIC_KEY_URL = "https://api.kick.com/public/v1/public-key";
const CHAT_URL = "https://api.kick.com/public/v1/chat";
const KICK_SECRETS = {
  ENABLED_PLATFORMS: "kick",
  KICK_CLIENT_ID: "kick-app",
  KICK_CLIENT_SECRET: "kick-secret",
  PUBLIC_ORIGIN: "https://chat.example",
};

type KeyPair = { pem: string; privateKey: KeyObject };
function keyPair(): KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { pem: publicKey.export({ type: "spki", format: "pem" }).toString(), privateKey };
}

let seq = 0;
const nextId = (prefix: string): string => prefix + "-" + ++seq;

type ChatEventOptions = {
  messageId?: string;
  broadcasterId?: number | string;
  broadcasterSlug?: string;
  senderId?: number | string;
  username?: string;
  content?: string;
  badges?: { type: string; text: string; count?: number }[];
  color?: string;
  anonymous?: boolean;
  identity?: Loose;
};
function chatEvent(o: ChatEventOptions = {}): Loose {
  const broadcasterSlug = o.broadcasterSlug ?? "demo_ch";
  const username = o.username ?? "alice-k";
  return {
    message_id: o.messageId ?? nextId("body"),
    broadcaster: {
      is_anonymous: false,
      user_id: o.broadcasterId ?? 99,
      username: broadcasterSlug,
      channel_slug: broadcasterSlug,
    },
    sender: {
      is_anonymous: o.anonymous ?? false,
      user_id: o.senderId ?? 101,
      username,
      channel_slug: username,
      identity:
        o.identity !== undefined ? o.identity : { username_color: o.color ?? "#ff4500", badges: o.badges ?? [] },
    },
    content: o.content ?? "!fray",
    created_at: new Date(NOW).toISOString(),
  };
}

type WebhookOptions = {
  body: unknown;
  privateKey: KeyObject;
  id?: string;
  subscriptionId?: string;
  timestamp?: string;
  type?: string;
  version?: string;
  signature?: string;
  omit?: string[];
  method?: string;
  path?: string;
};
function webhookRequest(o: WebhookOptions): Request {
  const raw = typeof o.body === "string" ? o.body : JSON.stringify(o.body);
  const id = o.id ?? nextId("msg");
  const timestamp = o.timestamp ?? new Date().toISOString();
  const signature =
    o.signature ??
    Buffer.from(sign("sha256", Buffer.from(id + "." + timestamp + "." + raw), o.privateKey)).toString("base64");
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Kick-Event-Message-Id": id,
    "Kick-Event-Subscription-Id": o.subscriptionId ?? "kick-sub-1",
    "Kick-Event-Signature": signature,
    "Kick-Event-Message-Timestamp": timestamp,
    "Kick-Event-Type": o.type ?? "chat.message.sent",
    "Kick-Event-Version": o.version ?? "1",
  };
  for (const name of o.omit ?? []) delete headers[name];
  return new Request("https://chat.example" + (o.path ?? KICK_WEBHOOK_PATH), {
    method: o.method ?? "POST",
    headers,
    body: raw,
  });
}

function webhookEnv(extra: Record<string, unknown> = {}) {
  forgetKickCaches();
  forgetKickWebhookCaches();
  return asEnv({ ...SECRETS, ...KICK_SECRETS, AUTH: memoryAuth(), ...extra });
}

function makeDeps(over: Partial<KickWebhookDeps> = {}) {
  const roomCalls: { channel: string; path: string }[] = [];
  const sent: Loose[] = [];
  const enabledCalls: string[] = [];
  const ownerCalls: string[] = [];
  const deps: KickWebhookDeps = {
    isEnabled: async (channel) => {
      enabledCalls.push(channel);
      return true;
    },
    channelOwnerId: async (channel) => {
      ownerCalls.push(channel);
      return "kick:99";
    },
    roomFetch: async (channel, path) => {
      roomCalls.push({ channel, path });
      return Response.json({ replies: ["ok"] });
    },
    origin: () => "https://chat.example",
    sendChat: (opts) => {
      sent.push(opts);
    },
    now: NOW,
    ...over,
  };
  return { deps, roomCalls, sent, enabledCalls, ownerCalls };
}

function mockPublicKey(t: TestContext, pem: string) {
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === PUBLIC_KEY_URL) return new Response(pem, { status: 200 });
    throw new Error("unexpected fetch " + url);
  });
}

function workerFixture(entries = new Map<string, Loose>()) {
  forgetKickCaches();
  forgetKickWebhookCaches();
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
  let roomCalls = 0;
  env.ROOMS = namespace((name, url, init) => {
    roomCalls++;
    return real.fetch(name, url, init);
  });
  return { env, entries, real, roomCalls: () => roomCalls };
}

async function storeToken(env: Loose, channel = CHANNEL) {
  await keepKickToken(
    env,
    channel,
    {
      access_token: "access-1",
      refresh_token: "refresh-1",
      expires_in: 3600,
      scope: "chat:write",
    },
    { userId: "kick:99", nativeId: "99", slug: "demo_ch" },
  );
}

async function connectRoom(room: ChannelRoom, channel: string, subscriptionId: string) {
  const res = await room.fetch(
    new Request("https://room/chat", {
      method: "POST",
      headers: { "X-Mini-Internal": INTERNAL, "X-Mini-Channel": channel, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "connected", subscriptionId, status: "enabled", createdAt: Date.now() }),
    }),
  );
  assert.equal(res.status, 200);
}

async function saveProfile(room: ChannelRoom, channel: string, userId: string, username: string) {
  const res = await room.fetch(
    new Request("https://room/profile", {
      method: "POST",
      headers: {
        "X-Mini-Internal": INTERNAL,
        "X-Mini-Channel": channel,
        "X-Mini-User-Id": userId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        userId,
        username,
        displayName: username,
        avatar: "player",
        color: "#123456",
        defaultAbility: "strike",
      }),
    }),
  );
  assert.equal(res.status, 200);
}

type KickPost = { auth: string | null; body: Loose };
function fakeKick(t: TestContext, pem: string, posts: KickPost[]) {
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    if (url === PUBLIC_KEY_URL) return new Response(pem, { status: 200 });
    if (url === CHAT_URL) {
      posts.push({ auth: new Headers(init.headers).get("Authorization"), body: JSON.parse(String(init.body)) });
      return Response.json({ data: { is_sent: true, message_id: "kick-sent-" + posts.length }, message: "OK" });
    }
    throw new Error("unexpected fetch " + url);
  });
}

test("Kick webhook is 404 when Kick is switched off", async (t) => {
  forgetKickCaches();
  forgetKickWebhookCaches();
  const env = asEnv({ ...SECRETS, AUTH: memoryAuth() });
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("no fetch expected");
  });
  const k = keyPair();
  const d = makeDeps();
  const res = await handleKickWebhook(webhookRequest({ body: chatEvent(), privateKey: k.privateKey }), env, d.deps);
  assert.equal(res.status, 404);
  assert.equal(d.roomCalls.length, 0);
});

for (const format of ["json", "pem"] as const) {
  test("a good signature is accepted with Kick's " + format + " public key answer", async (t) => {
    const k = keyPair();
    const env = webhookEnv();
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url !== PUBLIC_KEY_URL) throw new Error("unexpected fetch " + url);
      return format === "json"
        ? Response.json({ data: { public_key: k.pem }, message: "OK" })
        : new Response(k.pem, { status: 200 });
    });
    const d = makeDeps();
    const res = await handleKickWebhook(
      webhookRequest({
        body: chatEvent({ content: "!fray" }),
        privateKey: k.privateKey,
        timestamp: new Date(NOW).toISOString(),
      }),
      env,
      d.deps,
    );
    assert.equal(res.status, 204);
    assert.equal(d.roomCalls.length, 1);
    assert.equal(d.roomCalls[0]?.channel, CHANNEL);
  });
}

test("public key fetch retries once with the app token when Kick answers 401", async (t) => {
  const k = keyPair();
  const env = webhookEnv();
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    if (url === PUBLIC_KEY_URL) {
      const auth = new Headers(init.headers).get("Authorization") || "";
      seen.push(auth);
      if (!auth) return new Response("", { status: 401 });
      return new Response(k.pem, { status: 200 });
    }
    if (url === "https://id.kick.com/oauth/token") return Response.json({ access_token: "app-1", expires_in: 3600 });
    throw new Error("unexpected fetch " + url);
  });
  const key = await fetchKickPublicKey(env);
  assert.ok(key);
  assert.deepEqual(seen, ["", "Bearer app-1"]);
});

test("bad signatures, tampered bodies, malformed base64 and missing headers are refused without room calls", async (t) => {
  const k = keyPair();
  const other = keyPair();
  const env = webhookEnv();
  mockPublicKey(t, k.pem);
  const d = makeDeps();
  const ts = new Date(NOW).toISOString();
  const badSig = await handleKickWebhook(
    webhookRequest({ body: chatEvent(), privateKey: other.privateKey, timestamp: ts }),
    env,
    d.deps,
  );
  assert.equal(badSig.status, 403);
  const raw = JSON.stringify(chatEvent());
  const id = nextId("tamper");
  const sig = Buffer.from(sign("sha256", Buffer.from(id + "." + ts + "." + raw), k.privateKey)).toString("base64");
  const tampered = await handleKickWebhook(
    webhookRequest({
      body: raw.replace("!fray", "!fray "),
      privateKey: k.privateKey,
      id,
      timestamp: ts,
      signature: sig,
    }),
    env,
    d.deps,
  );
  assert.equal(tampered.status, 403);
  const malformed = await handleKickWebhook(
    webhookRequest({ body: chatEvent(), privateKey: k.privateKey, timestamp: ts, signature: "not base64!!!" }),
    env,
    d.deps,
  );
  assert.equal(malformed.status, 403);
  const missing = await handleKickWebhook(
    webhookRequest({ body: chatEvent(), privateKey: k.privateKey, timestamp: ts, omit: ["Kick-Event-Message-Id"] }),
    env,
    d.deps,
  );
  assert.equal(missing.status, 400);
  const tooLong = await handleKickWebhook(
    webhookRequest({ body: chatEvent(), privateKey: k.privateKey, timestamp: ts, id: "x".repeat(101) }),
    env,
    d.deps,
  );
  assert.equal(tooLong.status, 400);
  assert.equal(d.roomCalls.length, 0);
  assert.equal(d.sent.length, 0);
});

test("stale and future-skewed timestamps are refused with no room calls", async (t) => {
  const k = keyPair();
  const env = webhookEnv();
  mockPublicKey(t, k.pem);
  const d = makeDeps();
  const old = new Date(NOW - 11 * 60_000).toISOString();
  const oldRes = await handleKickWebhook(
    webhookRequest({ body: chatEvent(), privateKey: k.privateKey, timestamp: old }),
    env,
    d.deps,
  );
  assert.equal(oldRes.status, 403);
  const ahead = new Date(NOW + 61_000).toISOString();
  const aheadRes = await handleKickWebhook(
    webhookRequest({ body: chatEvent(), privateKey: k.privateKey, timestamp: ahead }),
    env,
    d.deps,
  );
  assert.equal(aheadRes.status, 403);
  assert.equal(d.roomCalls.length, 0);
  assert.equal(d.sent.length, 0);
});

test("a rotated public key refetches once and the cooldown blocks a fetch storm", async (t) => {
  const k1 = keyPair();
  const k2 = keyPair();
  const env = webhookEnv();
  let current = k1.pem;
  let fetches = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === PUBLIC_KEY_URL) {
      fetches++;
      return new Response(current, { status: 200 });
    }
    throw new Error("unexpected fetch " + url);
  });
  const roomCalls: string[] = [];
  const depsFor = (now: number): KickWebhookDeps => ({
    isEnabled: async () => true,
    channelOwnerId: async () => "kick:99",
    roomFetch: async (channel, path) => {
      roomCalls.push(channel + " " + path);
      return Response.json({});
    },
    origin: () => "https://chat.example",
    now,
  });
  const ts = new Date(NOW).toISOString();
  const first = await handleKickWebhook(
    webhookRequest({ body: chatEvent(), privateKey: k1.privateKey, timestamp: ts }),
    env,
    depsFor(NOW),
  );
  assert.equal(first.status, 204);
  assert.equal(fetches, 1);
  current = k2.pem;
  const rotated = await handleKickWebhook(
    webhookRequest({ body: chatEvent(), privateKey: k2.privateKey, timestamp: ts }),
    env,
    depsFor(NOW + 1000),
  );
  assert.equal(rotated.status, 204);
  assert.equal(fetches, 2);
  const forged = await handleKickWebhook(
    webhookRequest({ body: chatEvent(), privateKey: k1.privateKey, timestamp: ts }),
    env,
    depsFor(NOW + 1000 + KICK_KEY_REFETCH_COOLDOWN_MS - 1),
  );
  assert.equal(forged.status, 403);
  assert.equal(fetches, 2, "an invalid signature inside the cooldown must not refetch the key");
  assert.equal(roomCalls.length, 2);
});

test("a plain chat line is acknowledged with zero AuthStore, KV or room calls", async (t) => {
  const k = keyPair();
  forgetKickCaches();
  forgetKickWebhookCaches();
  forgetChannel();
  const entries = new Map<string, Loose>();
  entries.set("channel:" + CHANNEL, { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 1 });
  const base = {
    ...SECRETS,
    ...KICK_SECRETS,
    OWNER_TWITCH_ID: "1",
    ASSETS: { fetch: async () => new Response("ok") },
  };
  const authBase = memoryAuth(entries);
  let authCalls = 0;
  const auth = {
    idFromName: (name: string) => authBase.idFromName(name),
    get: (name: string) => {
      authCalls++;
      return authBase.get(name);
    },
  };
  let kvCalls = 0;
  const kv = {
    get: async () => {
      kvCalls++;
      return null;
    },
    put: async () => {
      kvCalls++;
    },
    delete: async () => {
      kvCalls++;
    },
    list: async () => {
      kvCalls++;
      return { keys: [], list_complete: true };
    },
  };
  let roomCalls = 0;
  const real = realRooms({ ...base, AUTH: authBase });
  const rooms = namespace((name, url, init) => {
    roomCalls++;
    return real.fetch(name, url, init);
  });
  const env = asEnv({ ...base, AUTH: auth, REGISTRY: kv, ROOMS: rooms });
  mockPublicKey(t, k.pem);
  const req = webhookRequest({
    body: chatEvent({ content: "gg nice play", senderId: 101, username: "alice-k" }),
    privateKey: k.privateKey,
    timestamp: new Date().toISOString(),
  });
  const res = await worker.fetch(req, env);
  assert.equal(res.status, 204);
  assert.equal(authCalls, 0, "AuthStore was read for a plain chat line");
  assert.equal(kvCalls, 0, "KV was read for a plain chat line");
  assert.equal(roomCalls, 0, "a room was woken for a plain chat line");
});

test("repeated message ids dedupe in-isolate and across a simulated isolate restart", async (t) => {
  const k = keyPair();
  const entries = new Map<string, Loose>();
  entries.set("channel:" + CHANNEL, { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 1 });
  const f = workerFixture(entries);
  await storeToken(f.env);
  const room = f.real.room(CHANNEL);
  await connectRoom(room, CHANNEL, "kick-sub-1");
  const posts: KickPost[] = [];
  fakeKick(t, k.pem, posts);
  const waits: Promise<unknown>[] = [];
  const ctx = asExecutionContext({
    waitUntil: (p) => {
      waits.push(p);
    },
  });
  const timestamp = new Date().toISOString();
  const make = (headerId: string) =>
    webhookRequest({
      body: chatEvent({ messageId: "dup-body-1", senderId: 101, username: "alice-k", content: "!fray" }),
      privateKey: k.privateKey,
      id: headerId,
      timestamp,
      subscriptionId: "kick-sub-1",
    });
  assert.equal((await worker.fetch(make("dup-msg-1"), f.env, ctx)).status, 204);
  await Promise.all(waits.splice(0));
  assert.equal(posts.length, 1);
  const before = f.roomCalls();
  assert.equal((await worker.fetch(make("dup-msg-2"), f.env, ctx)).status, 204);
  assert.equal(f.roomCalls(), before, "same-isolate duplicate must not call the room");
  assert.equal(posts.length, 1);
  forgetKickWebhookCaches();
  assert.equal((await worker.fetch(make("dup-msg-3"), f.env, ctx)).status, 204);
  await Promise.all(waits.splice(0));
  assert.equal(posts.length, 1, "the room's durable dedupe suppresses the duplicate after a restart");
});

test("different header ids with the same body message_id call the room once", async (t) => {
  const k = keyPair();
  const env = webhookEnv();
  mockPublicKey(t, k.pem);
  const d = makeDeps();
  const timestamp = new Date(NOW).toISOString();
  const body = chatEvent({ messageId: "shared-body-1", content: "!fray" });
  const first = await handleKickWebhook(
    webhookRequest({ body, privateKey: k.privateKey, id: "header-a", timestamp }),
    env,
    d.deps,
  );
  assert.equal(first.status, 204);
  const second = await handleKickWebhook(
    webhookRequest({ body, privateKey: k.privateKey, id: "header-b", timestamp }),
    env,
    d.deps,
  );
  assert.equal(second.status, 204);
  assert.equal(d.roomCalls.length, 1, "the same body message_id from another header id is a duplicate");
});

test("command lines with a missing, non-string, empty or overlong body message_id are dropped with 204", async (t) => {
  const k = keyPair();
  const env = webhookEnv();
  mockPublicKey(t, k.pem);
  const d = makeDeps();
  const timestamp = new Date(NOW).toISOString();
  const variants: Loose[] = [];
  const missing = chatEvent({ content: "!fray" });
  delete missing.message_id;
  variants.push(
    missing,
    { ...chatEvent({ content: "!fray" }), message_id: 123 },
    chatEvent({ messageId: "" }),
    chatEvent({ messageId: "x".repeat(101) }),
  );
  for (const body of variants) {
    const res = await handleKickWebhook(webhookRequest({ body, privateKey: k.privateKey, timestamp }), env, d.deps);
    assert.equal(res.status, 204);
  }
  assert.equal(d.roomCalls.length, 0);
});

test("after an isolate restart a duplicate with another header id still makes one duel", async (t) => {
  const k = keyPair();
  const entries = new Map<string, Loose>();
  entries.set("channel:" + CHANNEL, { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 1 });
  const f = workerFixture(entries);
  await storeToken(f.env);
  const room = f.real.room(CHANNEL);
  await connectRoom(room, CHANNEL, "kick-sub-1");
  await saveProfile(room, CHANNEL, "kick:101", "alice-k");
  await saveProfile(room, CHANNEL, "kick:102", "bob-k");
  const posts: KickPost[] = [];
  fakeKick(t, k.pem, posts);
  const waits: Promise<unknown>[] = [];
  const ctx = asExecutionContext({
    waitUntil: (p) => {
      waits.push(p);
    },
  });
  const timestamp = new Date().toISOString();
  const body = chatEvent({
    messageId: "duel-dup-body-1",
    senderId: 101,
    username: "alice-k",
    content: "!fight @bob-k",
  });
  const deliver = (id: string) =>
    worker.fetch(
      webhookRequest({ body, privateKey: k.privateKey, id, timestamp, subscriptionId: "kick-sub-1" }),
      f.env,
      ctx,
    );
  assert.equal((await deliver("duel-header-a")).status, 204);
  await Promise.all(waits.splice(0));
  forgetKickWebhookCaches();
  assert.equal((await deliver("duel-header-b")).status, 204);
  await Promise.all(waits.splice(0));
  const state = room.readState(CHANNEL);
  assert.equal(state.duels.length, 1, "the room's durable dedupe uses the body message_id");
});

test("Kick moderator and broadcaster badges can toggle the bot; a normal viewer cannot", async (t) => {
  const k = keyPair();
  const entries = new Map<string, Loose>();
  entries.set("channel:" + CHANNEL, { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 1 });
  const f = workerFixture(entries);
  const room = f.real.room(CHANNEL);
  await connectRoom(room, CHANNEL, "kick-sub-1");
  mockPublicKey(t, k.pem);
  const say = async (body: Loose) => {
    const res = await worker.fetch(
      webhookRequest({
        body,
        privateKey: k.privateKey,
        timestamp: new Date().toISOString(),
        subscriptionId: "kick-sub-1",
      }),
      f.env,
    );
    assert.equal(res.status, 204);
  };
  await say(chatEvent({ senderId: 101, username: "viewer", content: "!fray off" }));
  assert.equal(room.readState(CHANNEL).config.botEnabled, true, "a viewer cannot turn the bot off");
  await say(
    chatEvent({
      senderId: 102,
      username: "moddy",
      content: "!fray off",
      badges: [{ type: "moderator", text: "Moderator" }],
    }),
  );
  assert.equal(room.readState(CHANNEL).config.botEnabled, false, "a Kick moderator can turn the bot off");
  await say(chatEvent({ senderId: 99, username: "demo_ch", content: "!fray on" }));
  assert.equal(room.readState(CHANNEL).config.botEnabled, true, "the broadcaster can turn the bot on");
  await say(chatEvent({ senderId: 99, username: "demo_ch", content: "!fray off" }));
  assert.equal(room.readState(CHANNEL).config.botEnabled, false);
  await say(
    chatEvent({
      senderId: 102,
      username: "moddy",
      content: "!fray on",
      badges: [{ type: "moderator", text: "Moderator" }],
    }),
  );
  assert.equal(room.readState(CHANNEL).config.botEnabled, true, "a Kick moderator can turn the bot on");
});

test("a paused Kick channel ignores signed webhooks with no room calls", async (t) => {
  const k = keyPair();
  const entries = new Map<string, Loose>();
  entries.set("channel:" + CHANNEL, {
    id: "kick:99",
    login: "demo_ch",
    platform: "kick",
    enabledAt: 1,
    pausedAt: 2,
    pausedBy: "owner",
  });
  const f = workerFixture(entries);
  mockPublicKey(t, k.pem);
  const res = await worker.fetch(
    webhookRequest({
      body: chatEvent({ content: "!fray" }),
      privateKey: k.privateKey,
      timestamp: new Date().toISOString(),
      subscriptionId: "kick-sub-1",
    }),
    f.env,
  );
  assert.equal(res.status, 204);
  assert.equal(f.roomCalls(), 0);
});

test("end-to-end duel over signed Kick webhooks settles and posts bot replies as the sealed streamer", async (t) => {
  const k = keyPair();
  const entries = new Map<string, Loose>();
  entries.set("channel:" + CHANNEL, { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 1 });
  const f = workerFixture(entries);
  await storeToken(f.env);
  const room = f.real.room(CHANNEL);
  await connectRoom(room, CHANNEL, "kick-sub-1");
  await saveProfile(room, CHANNEL, "kick:101", "alice-k");
  await saveProfile(room, CHANNEL, "kick:102", "bob-k");
  const posts: KickPost[] = [];
  fakeKick(t, k.pem, posts);
  const waits: Promise<unknown>[] = [];
  const ctx = asExecutionContext({
    waitUntil: (p) => {
      waits.push(p);
    },
  });
  const fight = await worker.fetch(
    webhookRequest({
      body: chatEvent({ messageId: "duel-body-1", senderId: 101, username: "alice-k", content: "!fight @bob-k" }),
      privateKey: k.privateKey,
      id: "duel-msg-1",
      timestamp: new Date().toISOString(),
      subscriptionId: "kick-sub-1",
    }),
    f.env,
    ctx,
  );
  assert.equal(fight.status, 204);
  const accept = await worker.fetch(
    webhookRequest({
      body: chatEvent({ messageId: "duel-body-2", senderId: 102, username: "bob-k", content: "!accept" }),
      privateKey: k.privateKey,
      id: "duel-msg-2",
      timestamp: new Date().toISOString(),
      subscriptionId: "kick-sub-1",
    }),
    f.env,
    ctx,
  );
  assert.equal(accept.status, 204);
  await Promise.all(waits);
  const state = room.readState(CHANNEL);
  assert.ok(state.duels.some((d) => d.status === "completed"));
  assert.ok(posts.length >= 1, "the room's replies reached Kick chat");
  for (const post of posts) {
    assert.equal(post.auth, "Bearer access-1");
    assert.equal(post.body.type, "bot");
    assert.ok(String(post.body.content || "").length > 0);
  }
  const ids = must(room.readState(CHANNEL))
    .players.map((p) => p.userId)
    .sort();
  assert.deepEqual(ids, ["kick:101", "kick:102"]);
});
