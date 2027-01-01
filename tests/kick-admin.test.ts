// Kick mod page, Stream setup and owner page API tests. Every Kick call is a local fake; nothing reaches the network.
// Run with: node --import ./tests/register.ts --test tests/kick-admin.test.ts
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { forgetChannel } from "../server/channels.ts";
import { KICK_API_HOST, KICK_AUTH_HOST, forgetKickCaches, keepKickToken } from "../server/kick.ts";
import { asEnv, must } from "./fakes.ts";
import type { Loose } from "./fakes.ts";
import {
  INTERNAL,
  ORIGIN,
  SECRETS,
  call,
  memoryAuth,
  namespace,
  realRooms,
  req,
  signIn,
  signedIn,
} from "./worker-fakes.ts";

const CHANNEL = "kick:demo_ch";
const KICK_SECRETS = {
  ENABLED_PLATFORMS: "kick",
  KICK_CLIENT_ID: "kick-app",
  KICK_CLIENT_SECRET: "kick-secret",
  PUBLIC_ORIGIN: ORIGIN,
};
const KICK_BROADCASTER = { id: "kick:99", login: "demo_ch", displayName: "demo_ch", platform: "kick" };
const KICK_VIEWER = { id: "kick:101", login: "viewer", displayName: "Viewer", platform: "kick" };
const TWITCH_VIEWER = { id: "2", login: "viewer", displayName: "Viewer" };
const KICK_USER = "kick-viewer-" + "a".repeat(18);

function fixture(entries = new Map<string, Loose>()) {
  forgetKickCaches();
  forgetChannel();
  const base = {
    ...SECRETS,
    AUTH: memoryAuth(entries),
    ...KICK_SECRETS,
    OWNER_TWITCH_ID: "1",
    ASSETS: { fetch: async () => new Response("ok") },
  };
  const env = asEnv(base);
  const real = realRooms(base);
  env.ROOMS = namespace((name, url, init) => real.fetch(name, url, init));
  return { env, entries, real };
}
type Fixture = ReturnType<typeof fixture>;

function enableKick(entries: Map<string, Loose>, extra: Loose = {}) {
  entries.set("channel:" + CHANNEL, { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 1, ...extra });
}

async function storeToken(env: Fixture["env"]) {
  await keepKickToken(
    env,
    CHANNEL,
    { access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600, scope: "chat:write" },
    { userId: "kick:99", nativeId: "99", slug: "demo_ch" },
  );
}

function kickApi(t: TestContext) {
  const calls: { created: number; deleted: string[] } = { created: 0, deleted: [] };
  const subs: Loose[] = [];
  let seq = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method || "GET";
    if (url.host === "id.kick.com" && url.pathname === "/oauth/token" && method === "POST")
      return Response.json({ access_token: "app-token", expires_in: 3600 });
    if (url.host === "api.kick.com" && url.pathname === "/public/v1/events/subscriptions") {
      if (method === "GET") return Response.json({ data: subs });
      if (method === "POST") {
        calls.created += 1;
        const id = "sub-" + ++seq;
        subs.push({
          id,
          event: "chat.message.sent",
          version: 1,
          method: "webhook",
          broadcaster_user_id: 99,
          created_at: new Date().toISOString(),
        });
        return Response.json({ data: [{ name: "chat.message.sent", version: 1, subscription_id: id }] });
      }
      if (method === "DELETE") {
        const id = url.searchParams.get("id") || "";
        calls.deleted.push(id);
        const at = subs.findIndex((s) => s.id === id);
        if (at >= 0) subs.splice(at, 1);
        return new Response(null, { status: 204 });
      }
    }
    throw new Error("unexpected fetch " + method + " " + url.href + " " + KICK_AUTH_HOST + KICK_API_HOST);
  });
  return calls;
}

test("GET /api/admin/kick:demo_ch is Kick broadcaster and Twitch owner only", async () => {
  const f = fixture();
  enableKick(f.entries);
  const broadcaster = await signIn(f.env, KICK_BROADCASTER);
  const owner = await signedIn(f, true);
  const kickViewer = await signIn(f.env, KICK_VIEWER);
  const twitchViewer = await signIn(f.env, TWITCH_VIEWER);
  const view = await call(f.env, "/api/admin/" + CHANNEL, "GET", undefined, broadcaster);
  assert.equal(view.status, 200, JSON.stringify(view.body));
  assert.equal(view.body.platform, "kick");
  assert.equal(view.body.points, null);
  assert.deepEqual(view.body.chatBot, { login: "PixFray", debug: false });
  assert.equal(view.body.modsReady, false);
  assert.equal(view.body.modsLapsed, false);
  const own = await call(f.env, "/api/admin/" + CHANNEL, "GET", undefined, owner);
  assert.equal(own.status, 200);
  assert.equal(own.body.platform, "kick");
  assert.equal((await call(f.env, "/api/admin/" + CHANNEL, "GET", undefined, kickViewer)).status, 403);
  assert.equal((await call(f.env, "/api/admin/" + CHANNEL, "GET", undefined, twitchViewer)).status, 403);
});

test("POST /api/admin/kick:demo_ch connects, disconnects, pauses and resumes Kick chat", async (t) => {
  const f = fixture();
  enableKick(f.entries);
  await storeToken(f.env);
  const calls = kickApi(t);
  const cookie = await signIn(f.env, KICK_BROADCASTER);
  const room = f.real.room(CHANNEL);
  const post = (body: Loose) => call(f.env, "/api/admin/" + CHANNEL, "POST", body, cookie);

  const connected = await post({ action: "connectChat" });
  assert.equal(connected.status, 200, JSON.stringify(connected.body));
  assert.equal(room.readState(CHANNEL).chat.connected, true);
  assert.equal(room.readState(CHANNEL).chat.subscriptionId, "sub-1");

  const disconnected = await post({ action: "disconnectChat" });
  assert.equal(disconnected.status, 200, JSON.stringify(disconnected.body));
  assert.equal(room.readState(CHANNEL).chat.connected, false);
  assert.deepEqual(calls.deleted, ["sub-1"]);

  const reconnected = await post({ action: "connectChat" });
  assert.equal(reconnected.status, 200, JSON.stringify(reconnected.body));
  assert.equal(room.readState(CHANNEL).chat.subscriptionId, "sub-2");

  const paused = await post({ action: "pauseChannel" });
  assert.equal(paused.status, 200, JSON.stringify(paused.body));
  assert.equal(room.readState(CHANNEL).chat.connected, false);
  assert.deepEqual(calls.deleted, ["sub-1", "sub-2"]);
  assert.ok(must(f.entries.get("channel:" + CHANNEL)).pausedAt);

  const resumed = await post({ action: "resumeChannel" });
  assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
  assert.equal(room.readState(CHANNEL).chat.connected, true);
  assert.equal(room.readState(CHANNEL).chat.subscriptionId, "sub-3");
  assert.equal(f.entries.get("channel:" + CHANNEL)?.pausedAt, undefined);
});

test("giftDollars accepts a hyphenated 30-character Kick username", async () => {
  const f = fixture();
  enableKick(f.entries);
  const cookie = await signIn(f.env, KICK_BROADCASTER);
  const saved = await f.real.room(CHANNEL).fetch(
    new Request("https://room/profile", {
      method: "POST",
      headers: {
        "X-Mini-Internal": INTERNAL,
        "X-Mini-Channel": CHANNEL,
        "X-Mini-User-Id": "kick:555",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        userId: "kick:555",
        username: KICK_USER,
        displayName: "Kick Viewer",
        avatar: "player",
        color: "#4FA3FF",
        defaultAbility: "strike",
      }),
    }),
  );
  assert.equal(saved.status, 200, await saved.text());
  const gift = await call(
    f.env,
    "/api/admin/" + CHANNEL,
    "POST",
    { action: "giftDollars", payload: { username: KICK_USER, amount: 5 } },
    cookie,
  );
  assert.equal(gift.status, 200, JSON.stringify(gift.body));
  assert.equal(gift.body.username, KICK_USER);
  assert.equal(gift.body.dollars, 5);
});

test("/api/dev/channels pauses, resumes and approves a Kick channel", async () => {
  const f = fixture();
  enableKick(f.entries);
  const owner = await signedIn(f, true);
  const action = (name: string) => call(f.env, "/api/dev/channels", "POST", { action: name, login: CHANNEL }, owner);
  const paused = await action("pause");
  assert.equal(paused.status, 200, JSON.stringify(paused.body));
  assert.ok(paused.body.channels.find((c: Loose) => c.key === CHANNEL)?.pausedAt);
  const resumed = await action("resume");
  assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
  assert.equal(resumed.body.channels.find((c: Loose) => c.key === CHANNEL)?.pausedAt, 0);

  enableKick(f.entries, {
    pausedAt: Date.now(),
    pausedBy: "owner",
    review: { reasons: ["kick_no_subscribers"], at: Date.now() },
  });
  forgetChannel(CHANNEL);
  const approved = await action("resume");
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const row = approved.body.channels.find((c: Loose) => c.key === CHANNEL);
  assert.ok(row);
  assert.equal(row.review, undefined);
  assert.equal(row.pausedAt, 0);
});

test("/api/dev/export gives a Kick channel a sanitized filename", async () => {
  const f = fixture();
  enableKick(f.entries);
  const owner = await signedIn(f, true);
  const res = await worker.fetch(req("/api/dev/export?channel=" + CHANNEL, "GET", undefined, owner), f.env);
  assert.equal(res.status, 200);
  const disposition = must(res.headers.get("Content-Disposition"));
  assert.match(disposition, /filename="mini-chat-kick-demo_ch-\d{4}-\d{2}-\d{2}\.json"/);
  assert.equal(disposition.includes("kick:"), false);
  const body = await res.json<Loose>();
  assert.equal(body.channel, CHANNEL);
});

test("/api/dev/diagnostics keeps its first three worker keys and exposes Kick flags", async (t) => {
  const f = fixture();
  enableKick(f.entries);
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("offline");
  });
  const owner = await signedIn(f, true);
  const res = await call(f.env, "/api/dev/diagnostics", "GET", undefined, owner);
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body.worker).slice(0, 3), ["version", "twitchConfigured", "productionEnabled"]);
  assert.equal(res.body.worker.kickEnabled, true);
  assert.equal(res.body.worker.kickConfigured, true);
});
