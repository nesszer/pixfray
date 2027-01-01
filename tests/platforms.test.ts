// Multi-platform core tests: channel keys, user ids, feature switch, cross-platform isolation and the chat adapter.
// Run with: node --import ./tests/register.ts --test tests/platforms.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { AuthStore, access, isOwner, record } from "../server/auth.ts";
import { CHANNEL_MS, isBroadcaster } from "../server/channels.ts";
import { ChannelRoom } from "../server/channel.ts";
import { parseChannelRows } from "../server/parse.ts";
import { createInitialState, normalizeGameState } from "../server/game.ts";
import { toRoomBotMessage } from "../server/chat-adapter.ts";
import type { NormalizedChatEvent } from "../server/chat-adapter.ts";
import {
  channelPlatform,
  formatChannelKey,
  isPlatformEnabled,
  isValidChannelKey,
  parseChannelKey,
  userIdPlatform,
} from "../server/platforms.ts";
import { asEnv, fakeCtx, must } from "./fakes.ts";
import { INTERNAL, SECRETS, call, memoryAuth, namespace, signIn, status } from "./worker-fakes.ts";
import type { Loose } from "./fakes.ts";

test("channel keys: Twitch logins stay bare; other platforms are prefixed and validated", () => {
  assert.deepEqual(parseChannelKey("nesszerra"), { platform: "twitch", slug: "nesszerra", key: "nesszerra" });
  assert.deepEqual(parseChannelKey("kick:cool_streamer"), {
    platform: "kick",
    slug: "cool_streamer",
    key: "kick:cool_streamer",
  });
  assert.deepEqual(parseChannelKey("kick:cool-streamer"), {
    platform: "kick",
    slug: "cool-streamer",
    key: "kick:cool-streamer",
  });
  assert.equal(formatChannelKey("twitch", "NessZerra"), "nesszerra");
  assert.equal(formatChannelKey("kick", "Demo_Ch"), "kick:demo_ch");
  assert.equal(channelPlatform("kick:demo_ch"), "kick");
  assert.equal(channelPlatform("nesszerra"), "twitch");
  assert.equal(channelPlatform("bad/slug"), null);
  assert.equal(isValidChannelKey("kick:demo_ch"), true);
  assert.equal(isValidChannelKey("kick:ab"), false);
  for (const bad of ["", "kick:", "kick:ab", "kick:bad/slug", "youtube:demo", "kick:bad slug", "kick:bad!"])
    assert.equal(parseChannelKey(bad), null, bad);
});

test("ENABLED_PLATFORMS switches non-Twitch platforms on; Twitch is always on", () => {
  assert.equal(isPlatformEnabled(asEnv({}), "twitch"), true);
  assert.equal(isPlatformEnabled(asEnv({ ENABLED_PLATFORMS: "" }), "twitch"), true);
  assert.equal(isPlatformEnabled(asEnv({ ENABLED_PLATFORMS: "" }), "kick"), false);
  assert.equal(isPlatformEnabled(asEnv({ ENABLED_PLATFORMS: "kick" }), "kick"), true);
  assert.equal(isPlatformEnabled(asEnv({ ENABLED_PLATFORMS: "kick,other" }), "kick"), true);
  assert.equal(isPlatformEnabled(asEnv({ ENABLED_PLATFORMS: '["kick"]' }), "kick"), true);
  assert.equal(isPlatformEnabled(asEnv({ ENABLED_PLATFORMS: "not-json[" }), "kick"), false);
});

// An in-memory AuthStore and rooms that echo the body they were sent; `forwarded` lists the room calls.
function environment(extra: Record<string, unknown> = {}) {
  // entries hold whatever JSON the Worker stored; tests read them by property
  const entries = new Map<string, Loose>(),
    forwarded: { channel: string; url: string }[] = [];
  const env = asEnv({
    ...SECRETS,
    AUTH: memoryAuth(entries),
    ROOMS: namespace(async (channel, url) => {
      forwarded.push({ channel, url });
      return Response.json({ channel });
    }),
    ASSETS: { fetch: async () => Response.json([]) },
    ...extra,
  });
  return { env, entries, forwarded };
}

test("a disabled platform is refused while Twitch keeps working", async () => {
  const f = environment();
  f.entries.set("channel:kick:demo_ch", { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 1 });
  const off = await call(f.env, "/api/state/kick:demo_ch", "GET");
  assert.deepEqual([off.status, off.body.off], [403, "not_enabled"]);
  assert.equal(f.forwarded.length, 0);
  const on = await call(f.env, "/api/state/nesszerra", "GET");
  assert.equal(on.status, 200);
  assert.equal(f.forwarded.length, 1);
});

test("cross-platform sessions never manage or write another platform's channel", async (t) => {
  const f = environment({ ENABLED_PLATFORMS: "kick" });
  f.entries.set("owner:nesszerra", { id: "1" });
  f.entries.set("channel:kick:demo_ch", { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 1 });
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("no Twitch call expected");
  });
  // A Kick session that reuses the owner's login and Twitch id is nobody on Twitch.
  const kickLikeOwner = { id: "kick:445610108", login: "nesszerra", displayName: "nesszerra" };
  assert.equal(await isOwner(f.env, kickLikeOwner), false);
  assert.equal(await isBroadcaster(f.env, kickLikeOwner, "nesszerra"), false);
  const twitchCookie = await signIn(f.env, { id: "2", login: "demo_ch", displayName: "demo_ch" });
  const accessTwitch = await call(f.env, "/api/access/kick:demo_ch", "GET", undefined, twitchCookie);
  assert.equal(accessTwitch.status, 200);
  assert.deepEqual(
    [accessTwitch.body.owner, accessTwitch.body.moderator, accessTwitch.body.canManage],
    [false, false, false],
  );
  const write = await call(
    f.env,
    "/api/profile/kick:demo_ch",
    "POST",
    { avatar: "player", color: "#ffffff", defaultAbility: "strike" },
    twitchCookie,
  );
  assert.equal(write.status, 403);
  assert.equal(f.forwarded.length, 0);
  // The Kick broadcaster manages their own channel; a Kick viewer is refused without any Twitch call.
  const kickCookie = await signIn(f.env, { id: "kick:99", login: "demo_ch", displayName: "demo_ch" });
  const accessKick = await call(f.env, "/api/access/kick:demo_ch", "GET", undefined, kickCookie);
  assert.deepEqual(
    [accessKick.body.owner, accessKick.body.broadcaster, accessKick.body.moderator, accessKick.body.canManage],
    [false, true, false, true],
  );
  const viewer = { id: "kick:101", login: "viewer", displayName: "viewer" };
  const viewerAccess = await access(f.env, viewer, "kick:demo_ch");
  assert.deepEqual([viewerAccess.moderator, viewerAccess.canManage], [false, false]);
  // The Twitch site owner still manages a Kick channel.
  const owner = { id: "1", login: "nesszerra", displayName: "nesszerra" };
  assert.equal(await isOwner(f.env, owner), true);
  const ownerAccess = await access(f.env, owner, "kick:demo_ch");
  assert.deepEqual([ownerAccess.owner, ownerAccess.canManage], [true, true]);
  const ownerCookie = await signIn(f.env, owner);
  const paused = await call(f.env, "/api/admin/kick:demo_ch", "POST", { action: "pauseChannel" }, ownerCookie);
  assert.deepEqual([paused.status, paused.body.channelState], [200, "paused"]);
});

test("channel registry lists Twitch and prefixed rows and skips a malformed platform", async () => {
  const store = new AuthStore(fakeCtx(), asEnv({ INTERNAL_SECRET: INTERNAL }));
  const until = Date.now() + CHANNEL_MS;
  await store.write("channel:newstreamer", { id: "2", login: "newstreamer", enabledAt: 1 }, until);
  await store.write("channel:kick:demo_ch", { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 2 }, until);
  assert.deepEqual(
    store
      .list("channel:")
      .map((r) => r.key)
      .sort(),
    ["channel:kick:demo_ch", "channel:newstreamer"],
  );
  const parsed = parseChannelRows([
    { key: "channel:kick:demo_ch", value: { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 2 } },
    { key: "channel:bad", value: { id: "3", login: "bad", platform: "nope", enabledAt: 3 } },
    { key: "channel:newstreamer", value: { id: "2", login: "newstreamer", enabledAt: 1 } },
  ]);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(
    parsed.value.rows.map((r) => r.key),
    ["channel:kick:demo_ch", "channel:newstreamer"],
  );
  assert.deepEqual(parsed.value.skipped, ["channel:bad"]);
});

test("a normalized Kick chat event runs a duel in its own room with no Twitch calls", async (t) => {
  let fetches = 0;
  t.mock.method(globalThis, "fetch", async () => {
    fetches += 1;
    throw new Error("no Twitch call expected");
  });
  const channel = "kick:demo_ch";
  const room = new ChannelRoom(
    fakeCtx(),
    asEnv({ INTERNAL_SECRET: INTERNAL, TWITCH_CLIENT_ID: "cid", TWITCH_CLIENT_SECRET: "secret" }),
  );
  const callRoom = async (path: string, method: string, body?: unknown, userId?: string) => {
    const headers: Record<string, string> = {
      "X-Mini-Internal": INTERNAL,
      "X-Mini-Channel": channel,
      "Content-Type": "application/json",
    };
    if (userId) headers["X-Mini-User-Id"] = userId;
    const res = await room.fetch(
      new Request("https://room" + path, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
    );
    return { status: res.status, body: await res.json<Loose>() };
  };
  const connected = await callRoom("/chat", "POST", {
    action: "connected",
    subscriptionId: "kick-sub-1",
    status: "enabled",
    createdAt: Date.now(),
  });
  assert.equal(connected.status, 200);
  for (const [id, login] of [
    ["kick:101", "alice"],
    ["kick:102", "bob"],
  ]) {
    const saved = await callRoom(
      "/profile",
      "POST",
      { userId: id, username: login, displayName: login, avatar: "player", color: "#123456", defaultAbility: "strike" },
      id,
    );
    assert.equal(saved.status, 200);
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
  assert.equal((await say("kick:101", "alice", "!challenge @bob")).status, 200);
  assert.equal((await say("kick:102", "bob", "!accept")).status, 200);
  let state = room.readState(channel);
  if (!state.duels.some((d) => d.status === "completed")) {
    assert.equal((await say("kick:101", "alice", "!heavy")).status, 200);
    state = room.readState(channel);
  }
  assert.ok(state.duels.some((d) => d.status === "completed"));
  const ids = state.players.map((p) => p.userId).sort();
  assert.deepEqual(ids, ["kick:101", "kick:102"]);
  const rows = room.ctx.storage.sql
    .exec<{ user_id: string }>("SELECT user_id FROM profiles ORDER BY user_id")
    .toArray()
    .map((r) => r.user_id);
  assert.deepEqual(rows, ["kick:101", "kick:102"]);
  // The same-name Twitch room has its own, empty state.
  const twitchRoom = new ChannelRoom(fakeCtx(), asEnv({ INTERNAL_SECRET: INTERNAL }));
  const twitchState = twitchRoom.readState("demo_ch");
  assert.deepEqual([twitchState.players.length, twitchState.duels.length], [0, 0]);
  // Non-Twitch rooms make no Twitch Helix account-age checks; Kick checks its own subscription through its adapter.
  assert.equal(await room.lookupAccount("kick:101"), 0);
  assert.equal(userIdPlatform("yt:u1"), null);
  assert.equal(await room.lookupAccount("yt:u1"), 0, "an unknown bridge prefix never asks Twitch");
  assert.equal(
    room.alarmDue(state, Date.now()).some((d) => d.why === "chat_check"),
    true,
  );
  assert.equal(fetches, 0, "a Kick room never calls Twitch");
});

test("long Kick channel keys survive game-state normalization, and encoded channel paths route", async () => {
  const long = "kick:" + "a".repeat(21);
  assert.equal(createInitialState(long).channel, long);
  assert.equal(normalizeGameState({ channel: long }).channel, long);
  const f = environment({ ENABLED_PLATFORMS: "kick" });
  f.entries.set("channel:" + long, { id: "kick:99", login: "a".repeat(21), platform: "kick", enabledAt: 1 });
  const encoded = await call(f.env, "/api/state/" + encodeURIComponent(long), "GET");
  assert.equal(encoded.status, 200);
  assert.equal(f.forwarded.at(-1)?.channel, long);
  const malformed = await call(f.env, "/api/state/kick%ZZdemo", "GET");
  assert.equal(malformed.status, 404);
});

test("Kick usernames longer than 25 characters are saved and can be duel targets", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("no Twitch call expected");
  });
  const channel = "kick:demo_ch";
  const room = new ChannelRoom(fakeCtx(), asEnv({ INTERNAL_SECRET: INTERNAL }));
  const callRoom = async (path: string, method: string, body?: unknown, userId?: string) => {
    const headers: Record<string, string> = {
      "X-Mini-Internal": INTERNAL,
      "X-Mini-Channel": channel,
      "Content-Type": "application/json",
    };
    if (userId) headers["X-Mini-User-Id"] = userId;
    const res = await room.fetch(
      new Request("https://room" + path, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
    );
    return { status: res.status, body: await res.json<Loose>() };
  };
  await callRoom("/chat", "POST", {
    action: "connected",
    subscriptionId: "kick-sub-long",
    status: "enabled",
    createdAt: Date.now(),
  });
  const long = "a".repeat(30);
  for (const [id, login] of [
    ["kick:101", long],
    ["kick:102", "bob"],
  ]) {
    const saved = await callRoom(
      "/profile",
      "POST",
      { userId: id, username: login, displayName: login, avatar: "player", color: "#123456", defaultAbility: "strike" },
      id,
    );
    assert.equal(saved.status, 200);
  }
  let n = 0;
  const say = (id: string, username: string, text: string) => {
    n += 1;
    const ev: NormalizedChatEvent = {
      platform: "kick",
      channelKey: channel,
      subscriptionId: "kick-sub-long",
      messageId: "kl" + n,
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
  assert.equal((await say("kick:102", "bob", "!challenge @" + long)).status, 200);
  assert.equal((await say("kick:101", long, "!accept")).status, 200);
  const state = room.readState(channel);
  assert.ok(state.players.some((p) => p.userId === "kick:101" && p.username === long));
  assert.ok(state.duels.some((d) => d.status === "completed"));
});

test("a Twitch session cannot save a profile on a Kick channel through record helpers", async () => {
  const f = environment({ ENABLED_PLATFORMS: "kick" });
  f.entries.set("channel:kick:demo_ch", { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 1 });
  const cookie = await signIn(f.env, { id: "2", login: "viewer", displayName: "viewer" });
  const r = await status(
    f.env,
    "/api/profile/kick:demo_ch",
    "POST",
    { avatar: "player", color: "#ffffff", defaultAbility: "strike" },
    cookie,
  );
  assert.equal(r, 403);
  assert.equal(f.forwarded.length, 0);
  // Sanity: the same session can still read the Kick channel's public state.
  const stateRes = await call(f.env, "/api/state/kick:demo_ch", "GET");
  assert.equal(stateRes.status, 200);
  assert.equal(f.forwarded.at(-1)?.channel, "kick:demo_ch");
  // and record() accepts the prefixed platform key.
  await record(f.env, "bot:kick", { ok: true }, Date.now() + 1000);
  assert.deepEqual(await record(f.env, "bot:kick"), { ok: true });
  assert.equal(must(f.entries.get("channel:kick:demo_ch")).platform, "kick");
});
