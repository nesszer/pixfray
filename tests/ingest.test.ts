// Open Ingest / Local Bridge Webhook tests: signed requests, room replies, refusals, dedupe and the admin secret action.
// Run with: node --import ./tests/register.ts --test tests/ingest.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { forgetChannel } from "../server/channels.ts";
import { INTERNAL_HEADER } from "../server/internal-key.ts";
import {
  forgetIngestDedupe,
  handleIngest,
  ingestSecretAction,
  issueIngestSecret,
  parseIngestPayload,
  readIngestSecret,
  rotateIngestSecret,
  signIngestRequest,
} from "../server/ingest.ts";
import { asEnv } from "./fakes.ts";
import type { Loose } from "./fakes.ts";
import { INTERNAL, ORIGIN, OWNER, SECRETS, call, memoryAuth, namespace, realRooms, signIn } from "./worker-fakes.ts";
import type { Env } from "../server/env.ts";

const CHANNEL = "kick:demo_ch";
const NOW_SEC = () => Math.floor(Date.now() / 1000);

function baseEnv(entries: Map<string, Loose>, extra: Record<string, unknown> = {}): Env {
  return asEnv({
    ...SECRETS,
    ENABLED_PLATFORMS: "kick",
    AUTH: memoryAuth(entries),
    ROOMS: namespace(async () => Response.json({})),
    ASSETS: { fetch: async () => Response.json([]) },
    ...extra,
  });
}

function withChannel(entries: Map<string, Loose>): void {
  entries.set("channel:" + CHANNEL, { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 1 });
}

function signedRequest(
  channel: string,
  secret: string,
  payload: unknown,
  opts: { timestamp?: string | number; raw?: string; signature?: string } = {},
): Request {
  const raw = opts.raw ?? JSON.stringify(payload);
  const ts = String(opts.timestamp ?? NOW_SEC());
  return new Request(ORIGIN + "/api/ingest/" + channel, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-PixFray-Timestamp": ts,
      "X-PixFray-Signature": opts.signature ?? "",
    },
    body: raw,
  });
}

async function signedPost(
  env: Env,
  channel: string,
  secret: string,
  payload: unknown,
  opts: { timestamp?: string | number; raw?: string; signature?: string } = {},
): Promise<{ status: number; body: Loose }> {
  const raw = opts.raw ?? JSON.stringify(payload);
  const ts = String(opts.timestamp ?? NOW_SEC());
  const signature = opts.signature ?? (await signIngestRequest(secret, ts, raw));
  const request = new Request(ORIGIN + "/api/ingest/" + channel, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-PixFray-Timestamp": ts,
      "X-PixFray-Signature": signature,
    },
    body: raw,
  });
  const response = await (await import("../server/worker.ts")).default.fetch(request, env);
  return { status: response.status, body: await response.json<Loose>().catch(() => null) };
}

function payload(over: Record<string, unknown> = {}): Loose {
  return {
    platform: "youtube",
    messageId: "m-" + Math.random().toString(36).slice(2),
    user: { id: "u1", login: "alice", displayName: "Alice", color: "#ff0000" },
    text: "!fray",
    ...over,
  };
}

async function saveRoomProfile(
  rooms: ReturnType<typeof realRooms>,
  channel: string,
  userId: string,
  username: string,
): Promise<void> {
  const response = await rooms.room(channel).fetch(
    new Request("https://room/profile", {
      method: "POST",
      headers: {
        [INTERNAL_HEADER]: INTERNAL,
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
  assert.equal(response.status, 200);
}

test("a signed bridge request runs a duel in the channel room and returns the bot replies", async (t) => {
  forgetIngestDedupe();
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("no Twitch call expected");
  });
  const entries = new Map<string, Loose>();
  withChannel(entries);
  const rooms = realRooms({ AUTH_SECRET: SECRETS.AUTH_SECRET });
  const env = baseEnv(entries, { ROOMS: namespace(rooms.fetch) });
  const secret = await issueIngestSecret(env, CHANNEL);
  await saveRoomProfile(rooms, CHANNEL, "yt:u1", "alice");
  await saveRoomProfile(rooms, CHANNEL, "yt:u2", "bob");
  const first = await signedPost(
    env,
    CHANNEL,
    secret,
    payload({ messageId: "duel-1", user: { id: "u1", login: "alice", displayName: "Alice" }, text: "!fight @bob" }),
  );
  assert.equal(first.status, 200);
  assert.equal(first.body.ok, true);
  assert.equal(first.body.accepted, true);
  assert.match(first.body.reply, /Alice challenges @bob|alice challenges @bob/i);
  const second = await signedPost(
    env,
    CHANNEL,
    secret,
    payload({
      messageId: "duel-2",
      user: { id: "u2", login: "bob", displayName: "Bob" },
      text: "!accept",
    }),
  );
  assert.equal(second.status, 200);
  assert.equal(second.body.accepted, true);
  assert.ok(Array.isArray(second.body.replies) && second.body.replies.length >= 1);
  const state = rooms.room(CHANNEL).readState(CHANNEL);
  assert.ok(state.duels.some((d) => d.status === "completed"));
  assert.deepEqual(state.players.map((p) => p.userId).sort(), ["yt:u1", "yt:u2"]);
});

test("a room on a real Twitch subscription refuses local bridge chat, so nothing is posted to Twitch", async (t) => {
  forgetIngestDedupe();
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("no Twitch call expected");
  });
  const entries = new Map<string, Loose>();
  withChannel(entries);
  const rooms = realRooms({ AUTH_SECRET: SECRETS.AUTH_SECRET });
  const env = baseEnv(entries, { ROOMS: namespace(rooms.fetch) });
  const secret = await issueIngestSecret(env, CHANNEL);
  const room = rooms.room(CHANNEL);
  const connected = await room.fetch(
    new Request("https://room/chat", {
      method: "POST",
      headers: {
        [INTERNAL_HEADER]: INTERNAL,
        "X-Mini-Channel": CHANNEL,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        action: "connected",
        subscriptionId: "tw-sub-1",
        status: "enabled",
        createdAt: Date.now(),
      }),
    }),
  );
  assert.equal(connected.status, 200);
  const res = await signedPost(
    env,
    CHANNEL,
    secret,
    payload({ messageId: "real-chat-1", user: { id: "u1", login: "alice", displayName: "Alice" }, text: "!fray" }),
  );
  assert.equal(res.status, 409);
  assert.equal(room.readState(CHANNEL).chat.subscriptionId, "tw-sub-1");
});

test("ingest dedupe keeps the same messageId apart across channels", async () => {
  forgetIngestDedupe();
  const entries = new Map<string, Loose>();
  withChannel(entries);
  entries.set("channel:kick", { id: "5", login: "kick", enabledAt: 1 });
  const forwarded: string[] = [];
  const env = baseEnv(entries, {
    ROOMS: namespace(async (channel) => {
      forwarded.push(channel);
      return Response.json({ ok: true, reply: "ok", replies: ["ok"] });
    }),
  });
  const twSecret = await issueIngestSecret(env, "kick");
  const kickSecret = await issueIngestSecret(env, CHANNEL);
  const tw = await signedPost(env, "kick", twSecret, payload({ messageId: "demo_ch:1", text: "!fray" }));
  const kick = await signedPost(env, CHANNEL, kickSecret, payload({ messageId: "1", text: "!fray" }));
  assert.equal(tw.status, 200);
  assert.equal(kick.status, 200);
  assert.deepEqual(forwarded, ["kick", CHANNEL]);
});

test("signed requests are refused for signature, timestamp, payload, size, off channel, disabled platform and missing secret", async () => {
  forgetIngestDedupe();
  const entries = new Map<string, Loose>();
  withChannel(entries);
  const forwarded: { channel: string; url: string }[] = [];
  const env = baseEnv(entries, {
    ROOMS: namespace(async (channel, url) => {
      forwarded.push({ channel, url });
      return Response.json({ ok: true, reply: "ok", replies: ["ok"] });
    }),
  });
  const secret = await issueIngestSecret(env, CHANNEL);
  const good = payload({ messageId: "refusal-good", text: "!fray" });

  const badSig = await signedPost(env, CHANNEL, secret, good, { signature: "sha256=" + "0".repeat(64) });
  assert.equal(badSig.status, 401);
  assert.equal(badSig.body.reason, "invalid_signature");

  const missingTs = signedRequest(CHANNEL, secret, good, { timestamp: "", signature: "" });
  const missingTsRes = await (await import("../server/worker.ts")).default.fetch(missingTs, env);
  assert.equal(missingTsRes.status, 401);

  const old = await signedPost(env, CHANNEL, secret, good, { timestamp: NOW_SEC() - 301 });
  assert.equal(old.status, 401);
  assert.equal(old.body.reason, "stale_timestamp");

  const future = await signedPost(env, CHANNEL, secret, good, { timestamp: NOW_SEC() + 301 });
  assert.equal(future.status, 401);

  const wrongSecret = await signedPost(env, CHANNEL, "a".repeat(64), good);
  assert.equal(wrongSecret.status, 401);
  assert.equal(wrongSecret.body.reason, "invalid_signature");

  const malformed = await signedPost(env, CHANNEL, secret, { messageId: "bad", user: { id: "u1" }, text: "!fray" });
  assert.equal(malformed.status, 400);

  const oversized = await signedPost(env, CHANNEL, secret, good, {
    raw: JSON.stringify({ ...good, text: "x".repeat(5000) }),
  });
  assert.equal(oversized.status, 413);

  const nonCommand = await signedPost(env, CHANNEL, secret, payload({ messageId: "plain-1", text: "hello there" }));
  assert.equal(nonCommand.status, 200);
  assert.equal(nonCommand.body.accepted, false);
  assert.equal(nonCommand.body.reason, "not_command");

  const repeated = await signedPost(env, CHANNEL, secret, payload({ messageId: "dup-1", text: "!fray" }));
  assert.equal(repeated.status, 200);
  assert.equal(forwarded.length, 1);
  const again = await signedPost(env, CHANNEL, secret, payload({ messageId: "dup-1", text: "!fray" }));
  assert.equal(again.status, 409);
  assert.equal(again.body.reason, "duplicate");
  assert.equal(forwarded.length, 1, "duplicate never calls the room");

  // A paused channel and a disabled platform are refused before any room call.
  entries.set("channel:" + CHANNEL, { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 1, pausedAt: 2 });
  forgetChannel();
  const paused = await signedPost(env, CHANNEL, secret, payload({ messageId: "paused-1", text: "!fray" }));
  assert.equal(paused.status, 403);
  entries.set("channel:" + CHANNEL, { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 1 });
  forgetChannel();
  const disabledEnv = baseEnv(entries, { ENABLED_PLATFORMS: "" });
  const disabled = await signedPost(disabledEnv, CHANNEL, secret, payload({ messageId: "disabled-1", text: "!fray" }));
  assert.equal(disabled.status, 403);
  assert.equal(forwarded.length, 1, "only the one accepted command reached the room");

  // Missing secret (a channel with no ingest record) is refused without touching the room.
  const noSecretEntries = new Map<string, Loose>();
  withChannel(noSecretEntries);
  const noSecretEnv = baseEnv(noSecretEntries, {
    ROOMS: namespace(async (channel, url) => {
      forwarded.push({ channel, url });
      return Response.json({});
    }),
  });
  const noSecret = await signedPost(noSecretEnv, CHANNEL, secret, payload({ messageId: "nosecret-1", text: "!fray" }));
  assert.equal(noSecret.status, 401);
  assert.equal(noSecret.body.reason, "ingest_not_configured");
  assert.equal(forwarded.length, 1);

  // Direct helper check: a valid signature verifies, and the secret is stored sealed, not plaintext.
  const stored = JSON.stringify(entries.get("ingest:" + CHANNEL));
  assert.equal(stored.includes(secret), false);
  assert.equal(await readIngestSecret(env, CHANNEL), secret);
});

test("payload validation normalizes user ids by platform and rejects Twitch/Kick collisions", () => {
  const yt = parseIngestPayload({
    platform: "youtube",
    messageId: "p1",
    user: { id: "abc123", login: "Alice.Name", displayName: "Alice" },
    text: "!fray",
  });
  assert.equal(yt.ok, true);
  if (!yt.ok) return;
  assert.equal(yt.value.user.id, "yt:abc123");
  assert.equal(yt.value.user.login, "alice_name");
  const br = parseIngestPayload({
    messageId: "p2",
    user: { id: "bob", login: "bob" },
    text: "!fray",
  });
  assert.equal(br.ok, true);
  if (br.ok) assert.equal(br.value.user.id, "bridge:bob");
  const collision = parseIngestPayload({
    platform: "youtube",
    messageId: "p3",
    user: { id: "kick:123", login: "bad" },
    text: "!fray",
  });
  assert.equal(collision.ok, false);
  assert.equal(
    parseIngestPayload({ platform: "youtube", messageId: "p4", user: { id: "u", login: "a" }, text: "x".repeat(513) })
      .ok,
    false,
  );
});

test("admin ingestSecret is broadcaster/owner only, returns the secret once and rotating invalidates the old one", async () => {
  forgetIngestDedupe();
  const entries = new Map<string, Loose>();
  withChannel(entries);
  entries.set("channel:twitchchan", { id: "55", login: "twitchchan", enabledAt: 1 });
  entries.set("owner:nesszerra", { id: "1" });
  entries.set("mod:twitchchan:2", true);
  const forwarded: { channel: string; url: string }[] = [];
  const env = baseEnv(entries, {
    ROOMS: namespace(async (channel, url) => {
      forwarded.push({ channel, url });
      return Response.json({ ok: true, reply: "ok", replies: ["ok"] });
    }),
  });
  const broadcaster = await signIn(env, { id: "kick:99", login: "demo_ch", displayName: "demo_ch" });
  const viewer = await signIn(env, { id: "kick:101", login: "viewer", displayName: "viewer" });
  const mod = await signIn(env, { id: "2", login: "modder", displayName: "Modder" });
  const owner = await signIn(env, OWNER);

  const viewerRes = await call(env, "/api/admin/" + CHANNEL, "POST", { action: "ingestSecret" }, viewer);
  assert.equal(viewerRes.status, 403);
  const modRes = await call(env, "/api/admin/twitchchan", "POST", { action: "ingestSecret" }, mod);
  assert.equal(modRes.status, 403);
  assert.equal(modRes.body.reason, "broadcaster_only");
  assert.equal(forwarded.length, 0);

  const first = await call(env, "/api/admin/" + CHANNEL, "POST", { action: "ingestSecret" }, broadcaster);
  assert.equal(first.status, 200);
  assert.equal(first.body.ok, true);
  assert.match(first.body.webhookUrl, /\/api\/ingest\/kick:demo_ch$/);
  assert.equal(typeof first.body.secret, "string");
  assert.ok(first.body.secret.length >= 32);
  const oldSecret = String(first.body.secret);
  assert.equal(JSON.stringify(entries.get("ingest:" + CHANNEL)).includes(oldSecret), false, "stored sealed");

  // The secret is not exposed by the admin view or any GET.
  const view = await call(env, "/api/admin/" + CHANNEL, "GET", undefined, broadcaster);
  assert.equal(view.status, 200);
  assert.equal(JSON.stringify(view.body).includes(oldSecret), false);

  // The owner can issue on any channel too.
  const ownerRes = await call(env, "/api/admin/twitchchan", "POST", { action: "ingestSecret" }, owner);
  assert.equal(ownerRes.status, 200);
  assert.match(ownerRes.body.webhookUrl, /\/api\/ingest\/twitchchan$/);

  // Rotating replaces the secret; the old one stops working at once.
  const second = await call(env, "/api/admin/" + CHANNEL, "POST", { action: "ingestSecret" }, broadcaster);
  assert.equal(second.status, 200);
  const newSecret = String(second.body.secret);
  assert.notEqual(newSecret, oldSecret);
  forwarded.length = 0;
  const oldReq = await signedPost(env, CHANNEL, oldSecret, payload({ messageId: "rot-old", text: "!fray" }));
  assert.equal(oldReq.status, 401);
  assert.equal(forwarded.length, 0);
  const newReq = await signedPost(env, CHANNEL, newSecret, payload({ messageId: "rot-new", text: "!fray" }));
  assert.equal(newReq.status, 200);
  assert.equal(newReq.body.accepted, true);
  assert.equal(forwarded.length, 1);

  // Helper rotate also changes the secret.
  const rotated = await rotateIngestSecret(env, CHANNEL);
  assert.notEqual(rotated, newSecret);
  assert.equal(await readIngestSecret(env, CHANNEL), rotated);
  assert.equal((await signedPost(env, CHANNEL, newSecret, payload({ messageId: "rot-2", text: "!fray" }))).status, 401);

  // Direct handler guard: non-POST is refused.
  const getRes = await handleIngest(new Request(ORIGIN + "/api/ingest/" + CHANNEL, { method: "GET" }), env, CHANNEL, {
    roomFetch: async () => Response.json({}),
  });
  assert.equal(getRes.status, 405);

  // ingestSecretAction returns a webhook URL from PUBLIC_ORIGIN when set.
  const originEnv = baseEnv(entries, { PUBLIC_ORIGIN: "https://pixfray.example" });
  const actionRes = await ingestSecretAction(originEnv, new URL(ORIGIN + "/api/admin/" + CHANNEL), CHANNEL);
  const actionBody = await actionRes.json<Loose>();
  assert.equal(actionBody.webhookUrl, "https://pixfray.example/api/ingest/" + CHANNEL);
});
