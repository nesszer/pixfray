// Worker routing, gates and validation, with in-memory AuthStore/ChannelRoom stubs.
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import site from "../site.config.js";
import worker from "../server/worker.ts";
import { EVENTSUB_DEDUPE_MS } from "../server/dedupe.ts";
import type { Env } from "../server/env.ts";
import { forgetChannel } from "../server/channels.ts";
import { edgeCached } from "../server/edge-cache.ts";
import { siteAiLimit } from "../server/ratelimit.ts";
import { forgetReports } from "../server/error-report.ts";
import {
  eventsubSecret,
  signEventsub,
  localTestMode,
  sendChatMessage,
  sendChatMessages,
  botDropText,
  eventsubPath,
  isEventsubPath,
} from "../server/eventsub.ts";
import { asEnv, asExecutionContext, must, type Loose } from "./fakes.ts";
import { makePng } from "./upload-helpers.ts";
import {
  ORIGIN,
  SECRETS,
  memoryAuth,
  namespace,
  signedIn,
  sqliteAuth,
  req,
  call,
  status,
  twitchApi,
  realRooms,
  signIn,
  builtinIds,
} from "./worker-fakes.ts";
import type { StubInit } from "./worker-fakes.ts";

type Fixture = ReturnType<typeof environment>;
type RoomFetch = (channel: string, url: string, init: StubInit) => Promise<Response>;

function environment() {
  // Loose: stored values and forwarded room calls, which the tests read by property
  const entries = new Map<string, Loose>(),
    forwarded: Loose[] = [];
  const room: RoomFetch = async (channel, url, options) => {
    const { pathname: path, search } = new URL(url);
    forwarded.push({ channel, path, search, options, body: options.body ? JSON.parse(options.body) : undefined });
    if (path === "/catalog") return Response.json([{ id: "c-robot" }]);
    if (path === "/admin" && (options.method || "GET") === "GET") return Response.json({ revision: 3, history: [] });
    return Response.json({ path });
  };
  const env = asEnv({
    ...SECRETS,
    AUTH: memoryAuth(entries),
    ROOMS: namespace(room),
    ASSETS: { fetch: async () => Response.json([{ id: "player" }]) },
  });
  /** Answers room calls with `fetch`, which may hand any call back to the default room. */
  const rooms = (fetch: (channel: string, url: string, init: StubInit, next: RoomFetch) => Promise<Response>) => {
    env.ROOMS = namespace((c, u, o) => fetch(c, u, o, room));
  };
  const st = (...args: Parameters<typeof req>) => status(env, ...args);
  const json = async (...args: Parameters<typeof req>) => (await call(env, ...args)).body;
  return { env, entries, forwarded, rooms, st, json };
}
const b64png = (w: number, h: number) => Buffer.from(makePng(w, h)).toString("base64");
const look = { avatar: "c-robot", color: "#aabbcc", defaultAbility: "heal" },
  basic = { avatar: "player", color: "#aabbcc", defaultAbility: "heal" };

test("admin dashboard data requires a mod or the owner", async () => {
  const f = environment();
  assert.equal(await f.st("/api/admin/nesszerra"), 401);
  assert.equal(await f.st("/api/admin/nesszerra", "GET", undefined, await signedIn(f)), 403);
  const r = await call(f.env, "/api/admin/nesszerra", "GET", undefined, await signedIn(f, true));
  assert.deepEqual([r.status, r.body.revision, r.body.access.canManage], [200, 3, true]);
});

test("admin actions carry the session user as actor, never a forged one", async () => {
  const f = environment(),
    cookie = await signedIn(f, true);
  assert.equal(await f.st("/api/admin/nesszerra", "POST", { actorId: "forged", action: "resetRound" }, cookie), 200);
  assert.equal(f.forwarded.at(-1).body.actorId, "1");
});

test("custom character uploads are gated; atlas reads are public", async () => {
  const f = environment();
  assert.equal(await f.st("/api/assets/nesszerra"), 401);
  assert.equal(await f.st("/api/assets/nesszerra", "POST", {}, await signedIn(f)), 403);
  const bad = await call(f.env, "/api/assets/nesszerra", "POST", {}, await signedIn(f, true));
  assert.deepEqual([bad.status, bad.body.reason], [400, "invalid_label"], "an empty upload stops in the Worker");
  assert.equal(await f.st("/api/assets/nesszerra/c-robot"), 200);
  assert.equal(f.forwarded.at(-1).path, "/asset/c-robot");
});

test("catalog merges static and custom characters; profiles may pick either", async () => {
  const f = environment(),
    cookie = await signedIn(f);
  const ids = (await f.json("/api/catalog/nesszerra")).map((x: { id: string }) => x.id);
  assert.deepEqual(ids, ["player", "c-robot"]);
  for (const [body, code] of [
    [look, 200],
    [{ ...look, avatar: "ghost" }, 400],
    [{ ...basic, color: "red" }, 400],
  ] as const)
    assert.equal(await f.st("/api/profile/nesszerra", "POST", body, cookie), code);
});

test("a saved fighter is indexed per viewer, and /others lists their look on other channels", async () => {
  const f = environment(),
    cookie = await signedIn(f);
  // Rooms: the viewer (id 2) has a fighter on miolafff and on newstreamer, none on nesszerra.
  const saved: Record<string, object> = {
    miolafff: { avatar: "cowgirl", color: "#F87171", defaultAbility: "heal", lastSeen: 100, hat: "crown" },
    newstreamer: { avatar: "dog", color: "#FBBF24", defaultAbility: "strike", lastSeen: 200 },
  };
  f.rooms(async (channel, url, options, next) => {
    const u = new URL(url);
    if (u.pathname !== "/profile" || (options.method || "GET") !== "GET") return next(channel, url, options);
    f.forwarded.push({ channel, path: "/profile" });
    return Response.json(u.searchParams.get("userId") === "2" ? saved[channel] || null : null);
  });
  f.entries.set("channel:newstreamer", { id: "77", login: "newstreamer", enabledAt: 1 });
  assert.equal(await f.st("/api/profile/nesszerra/others"), 401);
  assert.equal(await f.st("/api/profile/nesszerra/other", "GET", undefined, cookie), 404);
  assert.equal(await f.st("/api/profile/nesszerra/others", "POST", {}, cookie), 404);
  const others = async () =>
    (await f.json("/api/profile/nesszerra/others", "GET", undefined, cookie)).fighters as { channel: string }[];
  // Before any save the index is empty: only the built-in channels are checked, never this one.
  assert.deepEqual(
    await others(),
    [{ channel: "miolafff", avatar: "cowgirl", color: "#F87171", defaultAbility: "heal", lastSeen: 100 }],
    "base look only, no gear",
  );
  assert.equal(f.entries.has("fighters:2"), false);
  // A save on newstreamer puts it first in the index; then it is listed too, newest first.
  f.forwarded.length = 0;
  assert.equal(await f.st("/api/profile/newstreamer", "POST", look, cookie), 200);
  assert.deepEqual(f.entries.get("fighters:2"), { channels: ["newstreamer"] });
  assert.equal(await f.st("/api/profile/nesszerra", "POST", look, cookie), 200);
  assert.deepEqual(f.entries.get("fighters:2"), { channels: ["nesszerra", "newstreamer"] });
  const listed = (await others()).map((x) => x.channel);
  assert.deepEqual(listed, ["newstreamer", "miolafff"]);
  const asked = f.forwarded.some((x) => x.channel === "nesszerra" && x.path === "/profile" && !x.body);
  assert.ok(!asked, "this channel is not asked");
  // A channel that was turned off is skipped.
  f.entries.delete("channel:newstreamer");
  forgetChannel("newstreamer");
  const left = (await others()).map((x) => x.channel);
  assert.deepEqual(left, ["miolafff"]);
});

test("malformed and oversized bodies are rejected before reaching a room", async () => {
  const f = environment(),
    cookie = await signedIn(f);
  for (const [body, code] of [
    ["null", 400],
    ["[1]", 400],
    ["{bad", 400],
    [JSON.stringify({ avatar: "x".repeat(5000) }), 413],
  ] as const)
    assert.equal(await f.st("/api/profile/nesszerra", "POST", body, cookie), code, body.slice(0, 10));
  assert.equal(f.forwarded.length, 0);
});

test("live sockets require a WebSocket upgrade; the relay routes are gone", async () => {
  const f = environment();
  assert.equal(await f.st("/api/live/nesszerra"), 426);
  assert.equal(await f.st("/api/relay/nesszerra", "GET", undefined, undefined, { Upgrade: "websocket" }), 404);
  assert.equal(await f.st("/api/relay/code", "POST", {}, await signedIn(f, true)), 404);
  assert.equal(f.forwarded.length, 0);
});

test("another site's page can't open a live socket; this site's pages and scripts can", async () => {
  const f = environment();
  const open = (Origin?: string) =>
    f.st("/api/live/nesszerra", "GET", undefined, undefined, { Upgrade: "websocket", ...(Origin ? { Origin } : {}) });
  for (const other of ["https://evil.example", "null", ORIGIN + ".evil.example"]) assert.equal(await open(other), 403);
  assert.equal(f.forwarded.length, 0);
  for (const own of [ORIGIN, undefined]) assert.notEqual(await open(own), 403);
  assert.equal(f.forwarded.length, 2);
});

test("unknown routes and channels that are not enabled", async () => {
  const f = environment();
  assert.equal(await f.st("/api/leaderboard/somechannel"), 403);
  assert.equal(await f.st("/api/state/nesszerra", "DELETE"), 405);
});

test("an unexpected error with no execution context is still logged", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const f = environment();
  f.env.ROOMS = namespace(async () => {
    throw new Error("room down");
  });
  const r = await call(f.env, "/api/admin/nesszerra", "GET", undefined, await signedIn(f, true));
  assert.equal(r.status, 503);
  const lines = logged.mock.calls.map((c) => String(c.arguments[0]));
  assert.ok(
    lines.some((line) => line.includes('"log":"worker"') && line.includes("room down")),
    lines.join("\n") || "nothing was logged",
  );
});

// ---------- Twitch EventSub webhook ----------
const NOW = Date.parse("2026-10-01T12:00:00Z");
type Delivery = {
  type?: string;
  id?: string;
  at?: number;
  sign?: boolean;
  signature?: string;
  headers?: Record<string, string>;
  origin?: string;
  path?: string;
  ctx?: ExecutionContext;
};
async function eventsub(f: Fixture, body: unknown, options: Delivery = {}) {
  const { type = "notification", id = "msg-" + Math.random().toString(16).slice(2), at = NOW } = options;
  const raw = typeof body === "string" ? body : JSON.stringify(body),
    timestamp = new Date(at).toISOString().replace("Z", "123456Z");
  const sig =
    options.signature ??
    (options.sign === false
      ? "sha256=" + "0".repeat(64)
      : await signEventsub(await eventsubSecret(f.env), id, timestamp, raw));
  // no Origin and no cookie, like Twitch
  const request = new Request((options.origin ?? ORIGIN) + (options.path ?? "/api/eventsub"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Twitch-Eventsub-Message-Id": id,
      "Twitch-Eventsub-Message-Timestamp": timestamp,
      "Twitch-Eventsub-Message-Signature": sig,
      "Twitch-Eventsub-Message-Type": type,
      "Twitch-Eventsub-Subscription-Type": "channel.chat.message",
      "Twitch-Eventsub-Subscription-Version": "1",
      ...options.headers,
    },
    body: raw,
  });
  return worker.fetch(request, f.env, options.ctx);
}
/** A chat notification; tests add the optional fields a message can carry. */
type ChatBody = {
  subscription: { id: string; status: string; type: string; condition?: object };
  event: {
    broadcaster_user_id?: string;
    source_broadcaster_user_id?: string | null;
    broadcaster_user_login: string;
    chatter_user_id: string;
    chatter_user_login: string;
    chatter_user_name: string;
    message_id: string;
    message: { text: string; fragments?: object[] };
    color?: string;
    badges?: { set_id: string; id: string; info: string }[];
    reply?: { parent_message_body: string };
  };
};
const chatBody = (channel = "nesszerra"): ChatBody => ({
  subscription: { id: "sub-1", status: "enabled", type: "channel.chat.message" },
  event: {
    broadcaster_user_login: channel,
    chatter_user_id: "7",
    chatter_user_login: "viewer",
    chatter_user_name: "Viewer",
    message_id: "chat-1",
    message: { text: "!strike" },
    color: "#FF0000",
  },
});

test("eventsub: the secret is derived from AUTH_SECRET; signed notifications reach the room without Origin or session", async (t) => {
  t.mock.method(Date, "now", () => NOW);
  const f = environment();
  const expected = createHmac("sha256", f.env.AUTH_SECRET).update("mini-chat:eventsub:v1").digest("hex");
  assert.equal(await eventsubSecret(f.env), expected);
  assert.equal((await eventsub(f, chatBody(), { id: "n-1" })).status, 204);
  const { channel, path, body } = f.forwarded.at(-1);
  assert.deepEqual(
    [channel, path, body.messageId, body.messageType, body.subscription.id, body.timestamp],
    ["nesszerra", "/eventsub", "n-1", "notification", "sub-1", NOW],
    "nanosecond fractions are truncated to milliseconds",
  );
  assert.equal(body.event.message.text, "!strike");
  // a disabled channel is accepted (204) but never routed
  const before = f.forwarded.length;
  assert.equal((await eventsub(f, chatBody("somechannel"))).status, 204);
  assert.equal(f.forwarded.length, before);
});

test("eventsub: the private path takes signed notifications, and the old path still works", async (t) => {
  t.mock.method(Date, "now", () => NOW);
  const f = environment();
  const priv = await eventsubPath(f.env);
  assert.match(priv, /^\/api\/eventsub\/[0-9a-f]{32}$/);
  assert.equal(await isEventsubPath(f.env, priv), true);
  assert.equal(await isEventsubPath(f.env, "/api/eventsub"), true);
  assert.equal(await isEventsubPath(f.env, "/api/eventsub/x"), false);
  assert.equal((await eventsub(f, chatBody(), { id: "p-1", path: priv })).status, 204);
  assert.deepEqual([f.forwarded.at(-1).path, f.forwarded.at(-1).body.messageId], ["/eventsub", "p-1"]);
  assert.equal((await eventsub(f, chatBody(), { id: "o-1" })).status, 204);
  assert.equal(f.forwarded.at(-1).body.messageId, "o-1");
});

test("eventsub: the private path refuses what the old path refuses", async (t) => {
  t.mock.method(Date, "now", () => NOW);
  const cases: Delivery[] = [
    { sign: false },
    { id: "w-1", signature: "sha256=" + "1".repeat(64) },
    { id: "s-1", at: NOW - EVENTSUB_DEDUPE_MS - 1000 },
    { id: "f-1", at: NOW + 61_000 },
    { id: "r-1" },
    { id: "r-1" },
  ];
  // each run gets a fresh fixture, so replays and state never leak between the two paths
  const outcomes = async (pathOf: (env: Env) => Promise<string>) => {
    const f = environment();
    const path = await pathOf(f.env);
    const statuses: number[] = [];
    for (const options of cases) statuses.push((await eventsub(f, chatBody(), { ...options, path })).status);
    return statuses;
  };
  const old = await outcomes(async () => "/api/eventsub");
  const priv = await outcomes((env) => eventsubPath(env));
  assert.deepEqual(old.slice(0, 4), [403, 403, 403, 403]);
  assert.deepEqual(priv, old);
});

test("eventsub: other paths under /api/eventsub are 404, and so is a 33-character suffix", async () => {
  const f = environment();
  const priv = await eventsubPath(f.env);
  for (const path of ["/api/eventsub/x", "/api/eventsub/", priv + "0"]) {
    assert.equal((await eventsub(f, chatBody(), { path })).status, 404, path);
  }
  assert.equal(f.forwarded.length, 0);
});

test("eventsub: the private path is stable for one secret and differs for another", async () => {
  const f = environment();
  const priv = await eventsubPath(f.env);
  assert.equal(await eventsubPath(f.env), priv);
  const other = asEnv({ ...f.env, AUTH_SECRET: "another-test-auth-key" });
  assert.notEqual(await eventsubPath(other), priv);
});

test("eventsub: an error on the private path is logged and reported without the private path", async (t) => {
  t.mock.method(Date, "now", () => NOW);
  const logged: string[] = [];
  t.mock.method(console, "error", (line: string) => {
    logged.push(String(line));
  });
  const sent: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    sent.push(String(input) + " " + String(init.body));
    return new Response(null, { status: 200 });
  });
  forgetReports();
  const f = environment();
  f.env.ERROR_REPORT_DSN = "https://publickey@o1.ingest.us.sentry.io/42";
  f.env.ROOMS = namespace(async () => {
    throw new Error("room down");
  });
  const priv = await eventsubPath(f.env);
  const res = await eventsub(f, chatBody(), { id: "e-1", path: priv });
  assert.ok(res.status >= 500, "a failed room is not acknowledged, so Twitch retries");
  assert.ok(
    logged.some((line) => line.includes("room down") && line.includes('"path":"/api/eventsub"')),
    logged.join("\n"),
  );
  assert.ok(sent.length > 0, "the error was reported");
  assert.ok(!(logged.join("\n") + sent.join("\n")).includes(priv), "the private path appears in no log or report");
});

test("eventsub: bad signatures, stale or future timestamps, missing headers and oversized bodies are refused", async (t) => {
  t.mock.method(Date, "now", () => NOW);
  const f = environment();
  // a valid signature for a different body
  const other = await signEventsub(
    await eventsubSecret(f.env),
    "x",
    new Date(NOW).toISOString().replace("Z", "123456Z"),
    "{}",
  );
  for (const [options, code, why] of [
    [{ sign: false }, 403, "unsigned"],
    [{ signature: "nonsense" }, 403, "nonsense signature"],
    [{ id: "x", signature: other }, 403, "another body's signature"],
    [{ at: NOW - EVENTSUB_DEDUPE_MS - 1000 }, 403, "older than the dedupe window"],
    [{ at: NOW + 61_000 }, 403, "more than 1 minute in the future"],
    [{ at: NOW - (EVENTSUB_DEDUPE_MS - 60_000) }, 204, "inside the window"],
    [{ headers: { "Twitch-Eventsub-Message-Id": "" } }, 400, "no message id"],
  ] satisfies [Delivery, number, string][])
    assert.equal((await eventsub(f, chatBody(), options)).status, code, why);
  assert.equal((await eventsub(f, "x".repeat(64 * 1024 + 1))).status, 413);
  assert.equal((await eventsub(f, "{not json")).status, 400);
  assert.equal(f.forwarded.length, 1);
  assert.equal((await worker.fetch(new Request(ORIGIN + "/api/eventsub"), f.env)).status, 405);
});

test("eventsub: verification answers the challenge as text/plain; revocation is forwarded; unknown types are ignored", async (t) => {
  t.mock.method(Date, "now", () => NOW);
  const f = environment();
  const res = await eventsub(
    f,
    {
      challenge: "pogchamp-kappa-360noscope",
      subscription: { id: "sub-1", status: "webhook_callback_verification_pending" },
    },
    { type: "webhook_callback_verification" },
  );
  assert.equal(res.status, 200);
  assert.match(must(res.headers.get("content-type")), /^text\/plain/);
  assert.equal(await res.text(), "pogchamp-kappa-360noscope");
  assert.equal(f.forwarded.at(-1).body.messageType, "webhook_callback_verification");
  const revoked = { subscription: { id: "sub-1", status: "authorization_revoked" } };
  assert.equal((await eventsub(f, revoked, { type: "revocation" })).status, 204);
  const { body } = f.forwarded.at(-1);
  assert.deepEqual([body.messageType, body.subscription.status], ["revocation", "authorization_revoked"]);
  const n = f.forwarded.length;
  assert.equal((await eventsub(f, { subscription: {} }, { type: "something_new" })).status, 204);
  assert.equal(f.forwarded.length, n);
});

test("eventsub: a room failure is not acknowledged, so Twitch retries; a room 4xx is acknowledged", async (t) => {
  t.mock.method(Date, "now", () => NOW);
  const f = environment();
  f.rooms(async () => new Response("boom", { status: 500 }));
  assert.equal((await eventsub(f, chatBody())).status, 503);
  // a room refusing a validly signed message must not turn into a Twitch retry loop
  f.rooms(async () => Response.json({ error: "request body too large" }, { status: 400 }));
  assert.equal((await eventsub(f, chatBody())).status, 204);
});

test("eventsub: an emote-heavy message (~30 KB) is forwarded as a few hundred bytes", async (t) => {
  t.mock.method(Date, "now", () => NOW);
  const f = environment(),
    body = chatBody();
  const emote = {
    type: "emote",
    text: "Kappa",
    cheermote: null,
    emote: {
      id: "emotesv2_" + "a".repeat(32),
      emote_set_id: "0123456789",
      owner_id: "0123456789",
      format: ["static", "animated"],
    },
    mention: null,
  };
  const space = { type: "text", text: " ", cheermote: null, emote: null, mention: null };
  body.event.message = {
    text: "!strike " + "Kappa ".repeat(80),
    fragments: [...Array.from({ length: 120 }, (_, i) => (i % 2 ? space : emote)), ...Array(60).fill(emote)],
  };
  body.event.badges = Array.from({ length: 20 }, () => ({ set_id: "subscriber", id: "12", info: "12" }));
  body.event.reply = { parent_message_body: "x".repeat(500) };
  const raw = JSON.stringify(body);
  assert.ok(raw.length > 28_000 && raw.length < 64 * 1024, "body is " + raw.length + " bytes");
  assert.equal((await eventsub(f, body)).status, 204);
  const sent = f.forwarded.at(-1),
    event = sent.body.event;
  assert.ok(sent.options.body.length < 1500, "room payload is " + sent.options.body.length + " bytes");
  assert.equal(event.message.text, body.event.message.text.slice(0, 512));
  assert.equal(event.message.fragments, undefined);
  assert.deepEqual(
    [event.chatter_user_id, event.chatter_user_login, event.color, event.message_id],
    ["7", "viewer", "#FF0000", "chat-1"],
  );
});

test("eventsub: broadcaster, moderator and lead moderator badges mark the chatter as a mod; others do not", async (t) => {
  t.mock.method(Date, "now", () => NOW);
  const f = environment();
  for (const [badges, mod] of [
    [["lead_moderator", "founder"], true],
    [["moderator"], true],
    [["broadcaster"], true],
    [["vip", "subscriber"], false],
    [[], false],
  ] satisfies [string[], boolean][]) {
    const body = chatBody();
    body.event.badges = badges.map((set_id) => ({ set_id, id: "1", info: "" }));
    assert.equal((await eventsub(f, body)).status, 204);
    assert.equal(f.forwarded.at(-1).body.event.mod, mod, badges.join(",") || "no badges");
  }
});

test("eventsub: a Shared Chat message from another channel never grants mod, since its badges belong to that channel", async (t) => {
  builtinIds(t, { nesszerra: "100" });
  t.mock.method(Date, "now", () => NOW);
  const f = environment();
  const send = async (source: string | null, broadcaster: string, badges: string[]) => {
    const body = chatBody();
    body.event.broadcaster_user_id = broadcaster;
    body.event.source_broadcaster_user_id = source;
    body.event.badges = badges.map((set_id) => ({ set_id, id: "1", info: "" }));
    assert.equal((await eventsub(f, body)).status, 204);
    return f.forwarded.at(-1).body.event;
  };
  assert.equal((await send(null, "100", ["moderator"])).mod, true, "no source: the badge decides");
  assert.equal(
    (await send("100", "100", ["moderator"])).mod,
    true,
    "source equal to the broadcaster: the badge decides",
  );
  for (const badges of [["moderator"], ["lead_moderator"], ["broadcaster"]]) {
    const event = await send("200", "100", badges);
    assert.equal(event.mod, false, badges.join(",") + " from partner channel 200 is not a mod here");
    assert.equal(event.source_broadcaster_user_id, "200", "the source id is carried through slimEvent");
  }
});

// ---------- Connect chat (Helix lifecycle) ----------
function helixMock(
  t: TestContext,
  { subscriptions = [], create = 202 }: { subscriptions?: object[]; create?: number } = {},
) {
  const calls: Loose[] = []; // Loose: call records the tests read by property
  twitchApi(t, (url, init) => {
    const method = init.method || "GET";
    calls.push({ method, url, body: init.body ? JSON.parse(init.body) : undefined, auth: init.headers?.Authorization });
    if (method === "GET") return Response.json({ data: subscriptions, pagination: {} });
    if (method === "DELETE") return new Response(null, { status: 204 });
    if (create !== 202) return Response.json({ message: "missing authorization" }, { status: create });
    const data = [
      { id: "sub-new", status: "webhook_callback_verification_pending", created_at: "2026-10-01T12:00:00Z" },
    ];
    return Response.json({ data }, { status: 202 });
  });
  const deleted = () => calls.filter((c) => c.method === "DELETE").map((c) => c.url.searchParams.get("id"));
  const created = () => calls.filter((c) => c.method === "POST" && c.url.host === "api.twitch.tv");
  return { calls, deleted, created };
}
const callback = ORIGIN + "/api/eventsub";
const privateCallback = async (f: Fixture): Promise<string> => ORIGIN + (await eventsubPath(f.env));
const sub = (id: string, extra: object = {}) => ({
  id,
  status: "enabled",
  type: "channel.chat.message",
  version: "1",
  condition: { broadcaster_user_id: "1", user_id: "1" },
  transport: { method: "webhook", callback },
  created_at: "2026-09-30T00:00:00Z",
  ...extra,
});
const connect = async (f: Fixture, extra: object = {}) =>
  call(f.env, "/api/admin/nesszerra", "POST", { action: "connectChat", ...extra }, await signedIn(f, true));

test("connectChat creates exactly one webhook with the broadcaster condition and deletes stale ones", async (t) => {
  const f = environment();
  const helix = helixMock(t, {
    subscriptions: [
      sub("old-revoked", { status: "authorization_revoked" }),
      sub("wrong-user", { condition: { broadcaster_user_id: "1", user_id: "9" } }),
      sub("other-channel", {
        condition: { broadcaster_user_id: "5", user_id: "5" },
        transport: { method: "webhook", callback: "https://other.example/api/eventsub" },
      }),
    ],
  });
  assert.equal((await connect(f)).status, 200);
  assert.deepEqual(helix.deleted(), ["old-revoked", "wrong-user"]);
  const created = helix.created()[0];
  assert.deepEqual(created.body.condition, { broadcaster_user_id: "1", user_id: "1" });
  const { type, version, transport } = created.body;
  assert.deepEqual(
    [type, version, transport.method, transport.callback],
    ["channel.chat.message", "1", "webhook", await privateCallback(f)],
  );
  assert.equal(transport.secret, await eventsubSecret(f.env));
  assert.equal(created.auth, "Bearer app-token-1");
  assert.deepEqual(f.forwarded.at(-1).body, {
    action: "connected",
    subscriptionId: "sub-new",
    status: "webhook_callback_verification_pending",
    createdAt: Date.parse("2026-10-01T12:00:00Z"),
  });
  // the app token is cached sealed, never stored in plain text
  assert.ok(f.entries.has("app-token:twitch"));
  assert.equal(JSON.stringify(f.entries.get("app-token:twitch")).includes("app-token-1"), false);
});

test("connectChat keeps an existing matching webhook instead of creating another", async (t) => {
  const f = environment();
  const { calls } = helixMock(t, {
    subscriptions: [sub("keep-me"), sub("dupe-pending", { status: "webhook_callback_verification_pending" })],
  });
  assert.equal((await connect(f)).status, 200);
  const writes = calls
    .filter((c) => c.method !== "GET" && c.url.host === "api.twitch.tv")
    .map((c) => c.method + " " + (c.url.searchParams.get("id") || ""));
  assert.deepEqual(writes, ["DELETE dupe-pending"]);
  assert.equal(f.forwarded.at(-1).body.subscriptionId, "keep-me");
});

test("connectChat keeps an enabled subscription still on the old address: no delete, no create", async (t) => {
  const f = environment();
  const helix = helixMock(t, { subscriptions: [sub("old-live")] });
  assert.equal((await connect(f)).status, 200);
  assert.deepEqual(
    helix.calls.filter((c) => c.method !== "GET" && c.url.host === "api.twitch.tv"),
    [],
  );
  assert.equal(f.forwarded.at(-1).body.subscriptionId, "old-live");
});

test("connectChat: after a disconnect, the next connect creates its subscription on the private address", async (t) => {
  const f = environment();
  f.rooms(async (c, url, o, next) =>
    new URL(url).pathname === "/chat" && !o.body
      ? Response.json({ connected: true, subscriptionId: "old-live" })
      : next(c, url, o),
  );
  const live = [sub("old-live")];
  const helix = helixMock(t, { subscriptions: live });
  assert.equal(await f.st("/api/admin/nesszerra", "POST", { action: "disconnectChat" }, await signedIn(f, true)), 200);
  assert.deepEqual(helix.deleted(), ["old-live"]);
  live.length = 0; // Twitch no longer lists the deleted subscription
  assert.equal((await connect(f)).status, 200);
  const created = helix.created();
  assert.equal(created.length, 1);
  assert.equal(created[0].body.transport.callback, await privateCallback(f));
});

test("connectChat: an old-address and a private-address subscription for this channel leave exactly one live", async (t) => {
  const f = environment();
  const helix = helixMock(t, {
    subscriptions: [
      sub("old-live"),
      sub("private-live", { transport: { method: "webhook", callback: await privateCallback(f) } }),
    ],
  });
  assert.equal((await connect(f)).status, 200);
  assert.deepEqual(helix.deleted(), ["old-live"]);
  assert.equal(helix.created().length, 0);
  assert.equal(f.forwarded.at(-1).body.subscriptionId, "private-live");
});

test("connectChat: a cut-off Twitch list with no working subscription in it changes nothing", async (t) => {
  // page 1 holds only a failed subscription, or no list at all; the page that would show the working one never comes
  for (const first of [{ data: [sub("dead", { status: "webhook_callback_verification_failed" })] }, {}]) {
    const f = environment();
    const calls: string[] = [];
    twitchApi(t, (url, init) => {
      calls.push(init.method || "GET");
      return Response.json(url.searchParams.has("after") ? {} : { ...first, pagination: { cursor: "p2" } });
    });
    const res = await connect(f);
    assert.equal(res.status, 502);
    assert.match(res.body.error, /cut off/);
    assert.deepEqual([...new Set(calls)], ["GET"]);
    assert.equal(
      f.forwarded.some((c) => c.body?.subscriptionId),
      false,
    );
  }
});

test("connectChat: a page Twitch sends twice doesn't delete the subscription it keeps", async (t) => {
  const f = environment();
  const writes: string[] = [];
  twitchApi(t, (url, init) => {
    if (init.method && init.method !== "GET") writes.push(init.method + " " + url.searchParams.get("id"));
    return Response.json({ data: [sub("live")], pagination: { cursor: "same" } });
  });
  assert.equal((await connect(f)).status, 200);
  assert.deepEqual(writes, []);
  assert.equal(f.forwarded.at(-1).body.subscriptionId, "live");
});

test("connectChat: a live subscription for the same channel on the other site is a clear 409 unless taken over", async (t) => {
  const f = environment();
  const helix = helixMock(t, {
    subscriptions: [
      sub("on-test-site", { transport: { method: "webhook", callback: "https://test.chat.miolaf.xyz/api/eventsub" } }),
      sub("dead-elsewhere", {
        status: "webhook_callback_verification_failed",
        transport: { method: "webhook", callback: "https://old.example/api/eventsub" },
      }),
    ],
  });
  const res = await connect(f);
  assert.deepEqual([res.status, res.body.connectedElsewhere], [409, "https://test.chat.miolaf.xyz"]);
  assert.match(
    res.body.error,
    /Chat is connected to https:\/\/test\.chat\.miolaf\.xyz\. Only one site can receive chat at a time/,
  );
  const wrote = helix.calls.some((c) => c.method !== "GET" && c.url.host === "api.twitch.tv");
  assert.equal(wrote, false, "nothing is deleted or created without takeover");
  const told = f.forwarded.some((x) => x.path === "/chat" && x.body);
  assert.equal(told, false);
  // takeover deletes the other site's subscription (and dead ones for this channel), then creates ours
  assert.equal((await connect(f, { takeover: true })).status, 200);
  assert.deepEqual(helix.deleted(), ["on-test-site", "dead-elsewhere"]);
  assert.equal(helix.created().length, 1);
  assert.equal(f.forwarded.at(-1).body.subscriptionId, "sub-new");
  // the owner dev settings route takes the same option
  const dev = await call(f.env, "/api/dev/settings", "POST", { action: "connectChat" }, await signedIn(f, true));
  assert.deepEqual([dev.status, dev.body.connectedElsewhere], [409, "https://test.chat.miolaf.xyz"]);
});

test("connectChat: a Helix 409 on create (raced by another site) is the same clear conflict", async (t) => {
  const f = environment();
  helixMock(t, { create: 409 });
  const res = await connect(f);
  assert.deepEqual([res.status, res.body.connectedElsewhere], [409, "another site"]);
  assert.match(res.body.error, /Only one site can receive chat at a time/);
});

test("connectChat: a Twitch authorization error tells the owner to reconnect Twitch", async (t) => {
  const f = environment();
  helixMock(t, { create: 403 });
  const res = await connect(f);
  assert.deepEqual([res.status, res.body.reconnect], [403, "/auth/login?connect=1"]);
  assert.match(res.body.error, /Reconnect Twitch at \/auth\/login\?connect=1/);
  const told = f.forwarded.some((x) => x.path === "/chat" && x.body);
  assert.equal(told, false, "the room is not told anything");
});

test("disconnectChat deletes the subscription and pauses the room; viewers cannot manage chat", async (t) => {
  const f = environment();
  f.rooms(async (c, url, o, next) =>
    new URL(url).pathname === "/chat" && !o.body
      ? Response.json({ connected: true, subscriptionId: "sub-9" })
      : next(c, url, o),
  );
  const helix = helixMock(t);
  const owner = await signedIn(f, true);
  assert.equal(await f.st("/api/admin/nesszerra", "POST", { action: "disconnectChat" }, owner), 200);
  assert.deepEqual(helix.deleted(), ["sub-9"]);
  assert.deepEqual(f.forwarded.at(-1).body, { action: "disconnected", reason: "disconnected" });
  assert.equal(await f.st("/api/admin/nesszerra", "POST", { action: "connectChat" }, await signedIn(f)), 403);
});

test("local test mode marks chat connected without Twitch only for a loopback cf dev", async (t) => {
  const { calls } = helixMock(t);
  const f = environment(),
    owner = await signedIn(f, true),
    local = "http://127.0.0.1:5199";
  Object.assign(f.env, { MINI_LOCAL_TEST: "1", PUBLIC_ORIGIN: local });
  const connectLocal = () =>
    worker.fetch(
      new Request(local + "/api/admin/nesszerra", {
        method: "POST",
        headers: { Origin: local, Cookie: owner, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "connectChat" }),
      }),
      f.env,
    );
  assert.equal((await connectLocal()).status, 200);
  assert.match(f.forwarded.at(-1).body.subscriptionId, /^local-[a-f0-9]{16}$/);
  assert.equal(calls.length, 0, "no Twitch calls in local test mode");
  // the same flag on a public origin does nothing: production must talk to Twitch
  for (const [flag, origin, url] of [
    ["1", ORIGIN, ORIGIN],
    ["1", local, ORIGIN],
    ["true", local, local],
  ])
    assert.equal(localTestMode(asEnv({ MINI_LOCAL_TEST: flag, PUBLIC_ORIGIN: origin }), new URL(url + "/")), false);
  // an http origin without local test mode is refused before calling Twitch
  delete f.env.MINI_LOCAL_TEST;
  assert.equal((await connectLocal()).status, 400);
});

// ---------- Dev token (test site only) ----------
const DEV = "dev-token-for-tests-0123456789abcdefghij";
function devReq(path: string, data?: unknown, token = DEV) {
  return new Request("https://test.chat.miolaf.xyz" + path, {
    method: data === undefined ? "GET" : "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
  });
}
const dev = async (f: Fixture, ...args: Parameters<typeof devReq>) =>
  (await worker.fetch(devReq(...args), f.env)).status;

test("dev token (test site only): a missing binding, a wrong token or no token is refused", async () => {
  const f = environment();
  f.entries.set("owner:nesszerra", { id: "1" });
  // production: no DEV_TOOLS_TOKEN binding, so even a well-formed token is refused and devtools do not exist
  assert.equal(await dev(f, "/api/dev/diagnostics"), 401);
  const chat = await dev(f, "/api/devtools/nesszerra/chat", { userId: "t1", username: "testbot_a", text: "!fight" });
  assert.equal(chat, 401);
  const line = { userId: "t1", username: "testbot_a", text: "hi" };
  const session = await f.st("/api/devtools/nesszerra/chat", "POST", line, await signedIn(f, true));
  assert.equal(session, 404, "an owner session alone does not open devtools");
  f.env.DEV_TOOLS_TOKEN = DEV;
  assert.equal(await dev(f, "/api/dev/diagnostics", undefined, DEV.slice(0, -1) + "x"), 401);
  assert.equal(await dev(f, "/api/dev/diagnostics", undefined, "short"), 401);
  assert.equal(await f.st("/api/admin/nesszerra"), 401);
  // a token shorter than 32 characters in the binding never matches
  f.env.DEV_TOOLS_TOKEN = "x".repeat(31);
  assert.equal(await dev(f, "/api/dev/diagnostics", undefined, "x".repeat(31)), 401);
  assert.equal(f.forwarded.length, 0, "nothing reached a room");
});

test("dev token (test site only): only the ops the scripts use; everything else on /api/dev and /api/admin is refused", async (t) => {
  const twitch: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    twitch.push(String(url));
    return new Response("{}", { status: 500 }); // nothing here may reach Twitch (asserted below)
  });
  const f = environment();
  f.entries.set("owner:nesszerra", { id: "1" });
  f.env.DEV_TOOLS_TOKEN = DEV;
  const refused = async (path: string, data?: unknown) => {
    const r = await worker.fetch(devReq(path, data), f.env);
    return [r.status, (await r.json<Loose>()).reason]; // Loose: the refusal body
  };
  const no = [403, "dev_token_not_allowed"];
  const before = f.forwarded.length;
  for (const [path, data] of [
    ["/api/dev/diagnostics", undefined],
    ["/api/dev/code/tree", undefined],
    ["/api/dev/code/file?path=README.md", undefined],
    ["/api/dev/code/pr", { branch: "live-fix/a", title: "x" }],
    ["/api/dev/restore", { bookmark: "0000007b-0000b26e" }],
    // only the test channel's exact login may be restored with the token
    ["/api/dev/restore", { channel: "nesszerra", at: Date.now() - 120000 }],
    ["/api/dev/restore", { channel: "nesszerra", undo: true }],
    ["/api/dev/restore", { channel: [site.restoreTestChannel], at: Date.now() - 120000 }],
    ["/api/dev/restore", { channel: site.restoreTestChannel + " ", at: Date.now() - 120000 }],
    ["/api/dev/restore", { action: site.restoreTestChannel, channel: "nesszerra", at: Date.now() - 120000 }],
    ["/api/dev/settings", { action: "config", payload: { patch: { quickDuel: false } } }],
    ["/api/dev/settings", { action: "disconnectChat" }],
    ["/api/dev/settings", { action: "connectChat", takeover: true }], // the test site never takes real chat over
    ["/api/dev/rollback", { target: "staging" }],
    ["/api/dev/channels", { action: "pause", login: "miolafff" }],
    ["/api/admin/nesszerra", { action: "resetAllRanks" }],
    ["/api/admin/nesszerra", { action: "restoreRank", payload: { userId: "2", elo: 3000 } }],
    ["/api/admin/nesszerra", { action: "giftDollars ", payload: { username: "alice", amount: 5 } }],
  ] as const)
    assert.deepEqual(await refused(path, data), no, path + " " + JSON.stringify(data));
  assert.equal(f.forwarded.length, before, "nothing refused reached a room");
  assert.deepEqual(twitch, [], "no Twitch call");
  // The listed ones still work: the admin read, the gift, the bot cleanup.
  assert.equal(await dev(f, "/api/admin/nesszerra"), 200);
  assert.equal(
    await dev(f, "/api/admin/nesszerra", { action: "giftDollars", payload: { username: "a", amount: 5 } }),
    200,
  );
  assert.equal(await dev(f, "/api/admin/nesszerra", { action: "removePlayer", userId: "testbot:a" }), 200);
  // The test channel's restore passes the token gate and stops at the channel check (it is not signed up here).
  assert.notEqual(site.restoreTestChannel, site.owner.login, "never the owner's own channel");
  const restore = { channel: site.restoreTestChannel, at: Date.now() - 120000 };
  assert.deepEqual(await refused("/api/dev/restore", restore), [404, "unknown_channel"]);
  // The owner's own session is not limited by the list.
  assert.equal(await f.st("/api/dev/diagnostics", "GET", undefined, await signedIn(f, true)), 200);
});

test("dev token (test site only): it is nobody on viewer sprite routes, and still the owner on /api/dev and /api/admin", async () => {
  const f = environment();
  f.entries.set("owner:nesszerra", { id: "1" });
  f.env.DEV_TOOLS_TOKEN = DEV;
  const before = f.forwarded.length;
  const sprite = { label: "Knight", image: "data:image/png;base64,iVBORw0KGgo=" };
  for (const [path, data] of [
    ["/api/sprite/nesszerra", sprite], // a viewer's upload
    ["/api/sprite/nesszerra/redraw", { image: sprite.image }],
    ["/api/sprites/nesszerra", undefined], // the mods' review list
    ["/api/sprites/nesszerra/abcdef0123456789", { action: "approve" }],
    ["/api/sprites/nesszerra/abcdef0123456789", { action: "reject" }],
    ["/api/profile/nesszerra", { avatar: "player", color: "#22aa44", defaultAbility: "heavy" }],
    ["/api/shop/nesszerra", { kind: "hat", id: "crown" }],
  ] as const) {
    const status = await dev(f, path, data);
    assert.ok(status === 401 || status === 403, `${path} ${JSON.stringify(data)} -> ${status}`);
  }
  // Path tricks that spell /api/admin/ somewhere but land on a viewer route, or only look like /api/admin.
  for (const [path, data] of [
    ["/api/admin/../sprite/nesszerra", sprite],
    ["/api/admin/%2e%2e/sprites/nesszerra/abcdef0123456789", { action: "approve" }],
    ["/api/sprite/nesszerra?x=/api/admin/", sprite],
    ["/api/admin-x/nesszerra", undefined],
  ] as const) {
    const status = await dev(f, path, data);
    assert.ok(status === 401 || status === 404, `${path} ${JSON.stringify(data)} -> ${status}`);
  }
  assert.equal(f.forwarded.length, before, "no refused call reached a room");
  const session = await (await worker.fetch(devReq("/api/session"), f.env)).json<Loose>(); // Loose: read by field
  assert.deepEqual([session.user, session.owner], [null, false], "the token signs nobody in outside its routes");
  // Its own routes still take it as the owner.
  assert.equal(await dev(f, "/api/admin/nesszerra"), 200);
  assert.equal(await dev(f, "/api/admin/nesszerra", { action: "removePlayer", userId: "testbot:a" }), 200);
  // /api/dev still sees the owner: an unlisted op is refused by DEV_TOKEN_ALLOWED, not with sign_in_required.
  const diag = await worker.fetch(devReq("/api/dev/diagnostics"), f.env);
  assert.deepEqual([diag.status, (await diag.json<Loose>()).reason], [403, "dev_token_not_allowed"]); // Loose: the body
});

test("dev token (test site only): nobody on /api/sentry; on /api/assets only the listed writes", async () => {
  const f = environment();
  f.entries.set("owner:nesszerra", { id: "1" });
  f.env.DEV_TOOLS_TOKEN = DEV;
  const send = (path: string, method: string, data?: unknown) =>
    worker.fetch(
      new Request("https://test.chat.miolaf.xyz" + path, {
        method,
        headers: { Authorization: "Bearer " + DEV, "Content-Type": "application/json" },
        ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
      }),
      f.env,
    );
  const before = f.forwarded.length;
  assert.equal((await send("/api/sentry/nesszerra", "GET")).status, 401);
  assert.equal((await send("/api/sentry/nesszerra", "POST", { action: "forget", login: "bob" })).status, 401);
  for (const method of ["PUT", "PATCH"]) {
    const r = await send("/api/assets/nesszerra", method, {});
    assert.deepEqual([r.status, (await r.json<Loose>()).reason], [403, "dev_token_not_allowed"], method); // Loose: the body
  }
  assert.equal(f.forwarded.length, before, "nothing refused reached a room");
  // The writes tests/upload-workerd.ts sends still pass the gate as the owner (here the upload fails validation,
  // and the delete reaches the room).
  const upload = await send("/api/assets/nesszerra", "POST", {});
  assert.deepEqual([upload.status, (await upload.json<Loose>()).reason], [400, "invalid_label"]); // Loose: the body
  assert.equal((await send("/api/assets/nesszerra/c-robot", "DELETE")).status, 200);
  assert.equal(f.forwarded.length, before + 1, "the delete reached the room");
});

test("channel export (dev token only): room tables plus mod access, for a site of its own", async () => {
  const f = environment();
  const session = await f.st("/api/devtools/miolafff/export", "GET", undefined, await signedIn(f, true));
  assert.equal(session, 404, "an owner session alone cannot export");
  f.env.DEV_TOOLS_TOKEN = DEV;
  f.entries.set("broadcaster:miolafff", { sealed: "x" });
  f.entries.set("modsconnected:miolafff", { at: 5 });
  const res = await worker.fetch(devReq("/api/devtools/miolafff/export"), f.env);
  assert.equal(res.status, 200);
  const out = await res.json<Loose>(); // Loose: the JSON reply, read by property
  assert.deepEqual(
    { channel: out.channel, tables: out.tables, auth: out.auth },
    {
      channel: "miolafff",
      tables: { path: "/export" },
      auth: { broadcaster: { sealed: "x" }, modsconnected: { at: 5 } },
    },
  );
  const last = f.forwarded.at(-1);
  assert.deepEqual([last.channel, last.options.method], ["miolafff", undefined]);
  assert.equal(await dev(f, "/api/devtools/miolafff/export", {}), 405);
});

test("dev token (test site only): the right token acts as the owner and can seed profiles and chat lines", async () => {
  const f = environment(),
    bot = { userId: "testbot:a", username: "testbot_a" };
  f.entries.set("owner:nesszerra", { id: "1" });
  f.env.DEV_TOOLS_TOKEN = DEV;
  const last = () => f.forwarded.at(-1);
  assert.equal(await dev(f, "/api/admin/nesszerra"), 200);
  const removed = await dev(f, "/api/admin/nesszerra", { action: "removePlayer", userId: "testbot:a" });
  assert.equal(removed, 200, "no Origin needed");
  assert.equal(last().body.actorId, "1");
  const seeded = {
    userId: "testbot:a",
    username: "TestBot_A",
    avatar: "player",
    color: "#22aa44",
    defaultAbility: "heavy",
  };
  assert.equal(await dev(f, "/api/devtools/nesszerra/profile", seeded), 200);
  assert.deepEqual(
    [last().path, new Headers(last().options.headers).get("X-Mini-User-Id"), last().body.username],
    ["/profile", "testbot:a", "testbot_a"],
  );
  assert.equal(await dev(f, "/api/devtools/miolafff/chat", { ...bot, text: "!fight" }), 200);
  assert.deepEqual([last().channel, last().path, last().body.text], ["miolafff", "/dev-chat", "!fight"]);
  assert.equal(await dev(f, "/api/devtools/miolafff/chat", { ...bot, text: "!drop", mod: true }), 200);
  assert.equal(last().body.mod, true, "a fake line may wear a mod badge");
  assert.equal(await dev(f, "/api/devtools/miolafff/chat", { ...bot, text: "!drop", mod: "yes" }), 400);
  // Bots buy and bring pets through the same room calls as signed-in viewers.
  assert.equal(await dev(f, "/api/devtools/nesszerra/shop", { ...bot, kind: "pet", id: "fox" }), 200);
  assert.deepEqual([last().path, last().body], ["/shop", { userId: "testbot:a", kind: "pet", id: "fox" }]);
  // Style dollars reach the room as a whole amount; anything else stops at the Worker.
  await dev(f, "/api/devtools/nesszerra/style", { ...bot, amount: 200 });
  assert.deepEqual([last().path, last().body], ["/dev-style", { userId: "testbot:a", amount: 200 }]);
  await dev(f, "/api/devtools/nesszerra/profile", { ...bot, pet: "fox" });
  assert.equal(last().body.pet, "fox");
  for (const [path, data, code] of [
    ["nesszerra/profile", { userId: "bad id!", username: "x" }, 400],
    ["nesszerra/profile", { userId: "t", username: "x", color: "red" }, 400],
    ["somechannel/chat", { userId: "t", username: "x", text: "hi" }, 403],
    ["nesszerra/nope", {}, 404],
    ["nesszerra/shop", { ...bot, kind: "car", id: "fox" }, 400],
    ["nesszerra/style", { ...bot, amount: 1.5 }, 400],
    ["nesszerra/style", { ...bot, amount: "200" }, 400],
    ["nesszerra/style", { ...bot, amount: 100001 }, 400],
    ["nesszerra/profile", { ...bot, pet: 7 }, 400],
  ] as const)
    assert.equal(await dev(f, "/api/devtools/" + path, data), code, path + " " + JSON.stringify(data));
});

test("devtools sprite (test site only): a bot's PNG goes to the room's /dev-sprite after the viewer checks; bad ones and non-bots stop here", async () => {
  const f = environment();
  f.entries.set("owner:nesszerra", { id: "1" });
  const seed = { login: "TestBot_A", label: "Knight", image: "data:image/png;base64," + b64png(32, 48) };
  const del = (login: unknown, token = DEV) =>
    worker.fetch(
      new Request("https://test.chat.miolaf.xyz/api/devtools/nesszerra/sprite", {
        method: "DELETE",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ login }),
      }),
      f.env,
    );
  // Off the test site (production has no DEV_TOOLS_TOKEN binding), or without the token: refused before any room.
  assert.equal(await dev(f, "/api/devtools/nesszerra/sprite", seed), 401, "no binding: production");
  assert.equal((await del("testbot_a")).status, 401);
  const cookie = await signedIn(f, true);
  assert.equal(await f.st("/api/devtools/nesszerra/sprite", "POST", seed, cookie), 404, "an owner session alone");
  f.env.DEV_TOOLS_TOKEN = DEV;
  assert.equal(await dev(f, "/api/devtools/nesszerra/sprite", seed, DEV.slice(0, -1) + "x"), 401, "a wrong token");
  assert.equal(f.forwarded.length, 0, "nothing refused reached a room");

  const refused = async (data: unknown) => {
    const r = await worker.fetch(devReq("/api/devtools/nesszerra/sprite", data), f.env);
    return [r.status, (await r.json<Loose>()).reason]; // Loose: the refusal body
  };
  for (const [data, want] of [
    [{ ...seed, login: "alice" }, [400, "not_a_bot"]], // a real viewer never owns one
    [{ ...seed, login: "testbot_e" }, [400, "not_a_bot"]],
    [{ ...seed, login: 7 }, [400, "not_a_bot"]],
    [{ ...seed, image: Buffer.from("GIF89a....").toString("base64") }, [415, "not_png"]],
    [{ ...seed, image: b64png(129, 64) }, [400, "image_dimensions"]],
    [{ ...seed, image: "A".repeat(90_000) }, [413, "image_too_large"]],
    [{ ...seed, label: "x".repeat(25) }, [400, "invalid_label"]],
    [{ ...seed, label: 5 }, [400, "invalid_label"]],
  ] as const)
    assert.deepEqual(await refused(data), want, JSON.stringify(data).slice(0, 80));
  assert.equal(f.forwarded.length, 0, "no bad seed reached a room");
  // An oversized body: a POST's is a sprite over 64 KB; a DELETE's holds only {login}, so its answer says so.
  const big = async (method: string, data: unknown) => {
    const r = await worker.fetch(
      new Request("https://test.chat.miolaf.xyz/api/devtools/nesszerra/sprite", {
        method,
        headers: { Authorization: "Bearer " + DEV, "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
      f.env,
    );
    const out = await r.json<Loose>(); // Loose: the refusal body
    return [r.status, out.reason, out.error];
  };
  assert.deepEqual(await big("POST", { ...seed, image: "A".repeat(100_000) }), [
    413,
    "image_too_large",
    "The sprite is larger than 64 KB",
  ]);
  assert.deepEqual(await big("DELETE", { login: "testbot_a", pad: "x".repeat(1200) }), [
    413,
    "body_too_large",
    "Send only {login}: the body is larger than 1 KB",
  ]);
  assert.equal(f.forwarded.length, 0, "no oversized body reached a room");

  assert.equal(await dev(f, "/api/devtools/nesszerra/sprite", seed), 200);
  const sent = f.forwarded.at(-1);
  assert.deepEqual(
    [sent.channel, sent.path, sent.body.userId, sent.body.username, sent.body.label, sent.body.image],
    ["nesszerra", "/dev-sprite", "testbot:a", "testbot_a", "Knight", seed.image],
  );
  assert.equal((await del("testbot_b")).status, 200);
  const removed = f.forwarded.at(-1);
  assert.deepEqual(
    [removed.path, removed.search, removed.options.method],
    ["/dev-sprite", "?userId=testbot%3Ab", "DELETE"],
  );
  assert.equal((await del("alice")).status, 400);
  assert.equal(await f.st("/api/devtools/nesszerra/sprite", "GET", undefined, cookie), 404);
  const get = await worker.fetch(devReq("/api/devtools/nesszerra/sprite"), f.env);
  assert.equal(get.status, 405);
});

test("dev token binding: declared for the test deploy only, never for production", async () => {
  const { default: config } = await import("../cloudflare.config.ts");
  // only the mode is read here; isPreview stays unset as before
  const env = (mode?: string) => config({ mode } as Parameters<typeof config>[0]).worker.env;
  assert.ok("DEV_TOOLS_TOKEN" in env("test"));
  assert.ok(!("DEV_TOOLS_TOKEN" in env(undefined)));
  assert.ok(!("DEV_TOOLS_TOKEN" in env("production")));
});

test("a local server (cf dev) gets no bot, loot or cloud bindings; deploys do", async () => {
  const { default: config } = await import("../cloudflare.config.ts");
  // as: the config reads only mode
  const env = (mode: string) => config({ mode } as Parameters<typeof config>[0]).worker.env;
  const deployOnly = [
    "CHAT_BOT",
    "BOT_LOGIN",
    "LOOT_CHANNELS",
    "AI",
    "REGISTRY",
    "ANALYTICS",
    "BACKUP_FLOW",
    "WRITE_LIMIT",
  ];
  const bound = (mode: string) => deployOnly.filter((name) => name in env(mode));
  assert.deepEqual(bound("production"), deployOnly);
  assert.deepEqual(bound("test"), deployOnly);
  assert.deepEqual(bound("development"), []);
  // secrets set on the Worker: declared here they would be required, or their values public
  for (const secret of ["SENTRY_CONFIG", "ERROR_REPORT_DSN"]) assert.ok(!(secret in env("production")), secret);
  process.argv.push("build");
  try {
    assert.throws(() => env("development"), /only for cf dev/);
    assert.deepEqual(bound("production"), deployOnly);
  } finally {
    process.argv.pop();
  }
});

test("pets: the catalog and images are public; uploads and deletes need a mod; the shop needs sign-in", async () => {
  const f = environment(),
    last = () => f.forwarded.at(-1);
  assert.equal(await f.st("/api/pets/nesszerra"), 200);
  assert.equal(last().path, "/pets");
  await f.st("/api/pets/nesszerra/p-blob-abc123");
  assert.equal(last().path, "/pets/p-blob-abc123");
  assert.equal(await f.st("/api/pets/nesszerra", "POST", {}), 401);
  assert.equal(await f.st("/api/pets/nesszerra", "POST", {}, await signedIn(f)), 403);
  const owner = await signedIn(f, true),
    sent = f.forwarded.length;
  const mythic = await f.json("/api/pets/nesszerra", "POST", { label: "Blob", tier: "mythic" }, owner);
  assert.equal(mythic.reason, "invalid_tier");
  const fox = await f.st("/api/pets/nesszerra/fox", "DELETE", undefined, owner);
  assert.equal(fox, 404, "built-in pets cannot be deleted");
  assert.equal(f.forwarded.length, sent, "rejected uploads and deletes never reach the room");
  assert.equal(await f.st("/api/pets/nesszerra/p-blob-abc123", "DELETE", undefined, owner), 200);
  assert.equal(last().path, "/pets/p-blob-abc123");

  assert.equal(await f.st("/api/shop/nesszerra", "POST", { kind: "pet", id: "fox" }), 401);
  const viewer = await signedIn(f);
  const shop = (body: object) => f.st("/api/shop/nesszerra", "POST", body, viewer),
    save = (body: object) => f.st("/api/profile/nesszerra", "POST", { ...basic, ...body }, viewer);
  for (const body of [
    { kind: "car", id: "fox" },
    { kind: "pet", id: "x".repeat(65) },
    ...["30", -1, 1.5, null].map((price) => ({ kind: "pet", id: "fox", price })),
  ])
    assert.equal(await shop(body), 400, JSON.stringify(body));
  assert.equal(await f.st("/api/shop/nesszerra", "GET"), 200, "the shop list is public");
  assert.equal(last().path, "/shop");
  assert.equal(await f.st("/api/shop/nesszerra/x", "GET"), 405);
  assert.equal(await shop({ kind: "trail", id: "flames" }), 200);
  assert.equal(await shop({ kind: "slot" }), 200);
  assert.deepEqual(last().body, { userId: "2", kind: "slot", id: "" });
  assert.equal(await shop({ kind: "pet", id: "fox", userId: "forged" }), 200);
  assert.deepEqual([last().path, last().body], ["/shop", { userId: "2", kind: "pet", id: "fox" }]);
  assert.equal(await save({ pet: 7 }), 400);
  assert.equal(await save({ pet: "fox" }), 200);
  assert.equal(last().body.pet, "fox");
  // Cosmetics and the build slot ride along; the room checks ownership.
  for (const bad of [{ title: 7 }, { trail: "x".repeat(33) }, { build: 5 }, { build: 1.5 }, { build: "1" }])
    assert.equal(await save(bad), 400, JSON.stringify(bad));
  assert.equal(await save({ title: "legend", winEffect: "", build: 2 }), 200);
  const { title, winEffect, build, trail } = last().body;
  assert.deepEqual([title, winEffect, build, trail], ["legend", "", 2, undefined]);
});

// ---------- PixFray chat bot (CHAT_BOT) ----------
const botBody = (text: string): ChatBody => ({
  subscription: {
    id: "sub-bot",
    status: "enabled",
    type: "channel.chat.message",
    condition: { broadcaster_user_id: "1", user_id: "99" },
  },
  event: {
    broadcaster_user_id: "1",
    broadcaster_user_login: "nesszerra",
    chatter_user_id: "7",
    chatter_user_login: "viewer",
    chatter_user_name: "Viewer",
    message_id: "chat-9",
    message: { text },
  },
});
/** The bot's fixture: rooms answer every command with `reply`, Helix accepts every chat post. */
function botEnvironment(t: TestContext, reply: string) {
  t.mock.method(Date, "now", () => NOW);
  const f = environment(),
    waits: Promise<unknown>[] = [],
    helix: Loose[] = []; // Loose: Helix posts the test reads by property
  f.rooms(async (channel, url, options) => {
    f.forwarded.push({ channel, url, body: JSON.parse(String(options.body)) }); // bot commands always carry a body
    return Response.json({ ok: true, reply });
  });
  twitchApi(t, (url, init) => {
    helix.push({ url: String(url), body: JSON.parse(String(init.body)) }); // Helix chat posts always carry a body
    return Response.json({ data: [{ message_id: "r1", is_sent: true }] });
  });
  const ctx = asExecutionContext({ waitUntil: (p) => waits.push(p) });
  const post = (body: object, type = "notification") =>
    eventsub(f, body, { type, origin: "https://staging.pixfray.xyz", ctx });
  return { f, waits, helix, post };
}

test("chat bot: only commands reach the room; its reply is sent as the bot, threaded, never as a command", async (t) => {
  builtinIds(t, { nesszerra: "1" });
  const { f, waits, helix, post } = botEnvironment(t, "!ranks are at pixfray");
  assert.equal((await post(botBody("hello chat"))).status, 204);
  assert.equal(f.forwarded.length, 0, "plain chat costs no room request");
  assert.equal((await post(botBody("  !ranks"))).status, 204);
  assert.equal(f.forwarded.length, 1);
  assert.deepEqual([f.forwarded[0].body.bot, f.forwarded[0].body.botId], [true, "99"]);
  assert.match(f.forwarded[0].url, /\/eventsub\?origin=https%3A%2F%2F/);
  await Promise.all(waits);
  assert.equal(helix.length, 1);
  assert.equal(helix[0].url, "https://api.twitch.tv/helix/chat/messages");
  assert.deepEqual(helix[0].body, {
    broadcaster_id: "1",
    sender_id: "99",
    message: "PixFray: !ranks are at pixfray",
    reply_parent_message_id: "chat-9",
  });
  // what Twitch said goes back to the room, for the bot status and the owner log
  await Promise.all(waits);
  assert.equal(f.forwarded.length, 2);
  assert.match(f.forwarded[1].url, /\/bot-sent$/);
  assert.deepEqual(f.forwarded[1].body, { results: [{ sent: true, reason: "" }] });
});

test("chat bot: drop reasons read as words", () => {
  assert.equal(botDropText("msg_duplicate"), "the same line twice within 30 s (msg_duplicate)");
  assert.match(botDropText("Twitch send chat message failed (403)"), /may not chat here \(403\)/);
  assert.equal(botDropText("Twitch send chat message failed (500)"), "Twitch send chat message failed (500)");
  assert.equal(botDropText(""), "unknown");
  for (const key of ["constructor", "__proto__", "toString"]) assert.equal(botDropText(key), key);
});

test("chat bot: a signed-up channel gets its verification, and the bot answers on its own channel", async (t) => {
  const { f, waits, helix, post } = botEnvironment(t, "solo has 1000 elo");
  f.env.CHAT_BOT = "1";
  f.entries.set("channel:solo", { id: "42", login: "solo", enabledAt: NOW });
  f.entries.set("bot:twitch", { id: "42", login: "solo" });
  const condition = { broadcaster_user_id: "42", user_id: "42" };
  const verify = await post(
    {
      subscription: {
        id: "sub-solo",
        status: "webhook_callback_verification_pending",
        type: "channel.chat.message",
        condition,
      },
      challenge: "abc",
    },
    "webhook_callback_verification",
  );
  assert.equal(await verify.text(), "abc");
  const heard = f.forwarded.map((x) => x.channel);
  assert.deepEqual(heard, ["nesszerra", "miolafff", "solo"], "the signed-up room hears its verification");
  f.forwarded.length = 0;
  const line = (login: string, text: string) => {
    const body = botBody(text);
    body.subscription = { id: "sub-solo", status: "enabled", type: "channel.chat.message", condition };
    Object.assign(body.event, { broadcaster_user_id: "42", broadcaster_user_login: login, chatter_user_id: "42" });
    Object.assign(body.event, { chatter_user_login: "solo", chatter_user_name: "solo", message_id: "chat-42" });
    return body;
  };
  assert.equal((await post(line("stranger", "!ranks"))).status, 204);
  assert.equal(f.forwarded.length, 0, "a channel that never signed up is ignored");
  assert.equal((await post(line("solo", "!ranks"))).status, 204);
  assert.equal(f.forwarded.length, 1);
  assert.equal(f.forwarded[0].channel, "solo");
  assert.equal(f.forwarded[0].body.bot, true, "the bot is also the broadcaster here");
  assert.equal(f.forwarded[0].body.botId, "42");
  await Promise.all(waits);
  const senders = helix.map((x) => x.body.sender_id);
  assert.deepEqual(senders, ["42"]);
});

test("chat bot: Connect chat subscribes as the signed-in bot account, and asks for it first", async (t) => {
  const f = environment();
  Object.assign(f.env, { CHAT_BOT: "1", BOT_LOGIN: "pixbot", OWNER_TWITCH_ID: "1" });
  const helix = helixMock(t, {
    subscriptions: [
      sub("broadcaster-self"),
      sub("other-channel", { condition: { broadcaster_user_id: "5", user_id: "99" } }),
    ],
  });
  const first = await connect(f);
  assert.equal(first.status, 409);
  assert.match(first.body.error, /\/auth\/login\?bot=1/);
  f.entries.set("bot:twitch", { id: "99", login: "pixbot" });
  assert.equal((await connect(f)).status, 200);
  assert.deepEqual(helix.created()[0].body.condition, { broadcaster_user_id: "1", user_id: "99" });
  assert.deepEqual(
    helix.deleted(),
    ["broadcaster-self"],
    "the channel's old self-read subscription goes; another channel's bot subscription stays",
  );
  const view = await f.json("/api/admin/nesszerra", "GET", undefined, await signedIn(f, true));
  assert.deepEqual(view.chatBot, { login: "pixbot", debug: false });
});

test("chat bot: bot sign-in needs CHAT_BOT and asks for the chat scopes", async () => {
  const f = environment();
  const scope = async (path: string) =>
    new URL(must((await worker.fetch(req(path), f.env)).headers.get("Location"))).searchParams.get("scope");
  assert.equal(await f.st("/auth/login?bot=1"), 403);
  Object.assign(f.env, { CHAT_BOT: "1", BOT_LOGIN: "pixbot" });
  assert.equal(await f.st("/auth/login?bot=1"), 302);
  assert.equal(await scope("/auth/login?bot=1"), "user:read:chat user:write:chat user:bot");
  assert.equal(await scope("/auth/login?channel=nesszerra&connect=bot"), "moderation:read channel:bot");
});

/** Answers each Helix chat post with the next queued reply; `sent` records the lines posted. */
function chatPosts(t: TestContext, next: () => Response) {
  const sent: string[] = [];
  twitchApi(t, (_, init) => {
    sent.push(JSON.parse(String(init.body)).message); // chat posts always carry a body
    return next();
  });
  return sent;
}
const delivered = (id = "r1") => Response.json({ data: [{ message_id: id, is_sent: true }] });

test("chat bot: a rate-limited reply (429) is retried after a short wait, then gives up", async (t) => {
  const f = environment(),
    waits: number[] = [];
  let statuses = [429, 200];
  chatPosts(t, () => {
    const code = must(statuses.shift()); // the test queues one status per call
    return code === 200 ? delivered() : new Response("{}", { status: code });
  });
  const send = () =>
    sendChatMessage(f.env, {
      broadcasterId: "1",
      senderId: "99",
      message: "hi",
      replyTo: "m1",
      sleep: async (ms) => waits.push(ms),
    });
  assert.deepEqual(await send(), { sent: true, reason: "" });
  assert.deepEqual(waits, [1100]);
  statuses = [429, 429, 429];
  await assert.rejects(send(), /\(429\)/);
  assert.deepEqual(waits, [1100, 1100, 2200]);
});

test("chat bot: a line Twitch drops as a duplicate is resent with an invisible tag character, at most twice", async (t) => {
  const f = environment();
  let dupes = 1;
  const sent = chatPosts(t, () =>
    dupes-- > 0
      ? Response.json({ data: [{ message_id: "", is_sent: false, drop_reason: { code: "msg_duplicate" } }] })
      : delivered(),
  );
  const send = () =>
    sendChatMessage(f.env, { broadcasterId: "1", senderId: "99", message: "PixFray help", replyTo: "m1" });
  assert.deepEqual(await send(), { sent: true, reason: "" });
  assert.deepEqual(sent, ["PixFray help", "PixFray help \u{E0000}"]);
  sent.length = 0;
  dupes = 9;
  assert.deepEqual(await send(), { sent: false, reason: "msg_duplicate" });
  assert.deepEqual(sent, ["PixFray help", "PixFray help \u{E0000}", "PixFray help \u{E0000}\u{E0000}"]);
});

test("chat bot: several reply lines go out in order, about a second apart, and one failure does not stop the rest", async (t) => {
  const f = environment(),
    waits: number[] = [];
  let first = true;
  const sent = chatPosts(t, () => (first ? ((first = false), new Response("{}", { status: 500 })) : delivered("r")));
  const out = await sendChatMessages(f.env, {
    broadcasterId: "1",
    senderId: "99",
    replyTo: "m1",
    messages: ["one", "two", "three"],
    sleep: async (ms) => waits.push(ms),
  });
  assert.deepEqual(sent, ["one", "two", "three"]);
  assert.deepEqual(waits, [1100, 1100]);
  const flags = out.map((r) => r.sent);
  assert.deepEqual(flags, [false, true, true]);
});

test("check-in test mode: a mod or the owner turns it on, only on the site channel; viewers cannot", async () => {
  const f = environment(),
    on = { action: "checkinTest", value: true };
  assert.equal(await f.st("/api/admin/nesszerra", "POST", on, await signedIn(f)), 403);
  const other = await call(f.env, "/api/admin/miolafff", "POST", on, await signedIn(f, true));
  assert.equal(other.status, 403);
  assert.match(other.body.error, /only for nesszerra's channel/);
  const told = f.forwarded.some((x) => x.path === "/checkin-test");
  assert.equal(told, false);
  assert.equal(await f.st("/api/admin/nesszerra", "POST", on, await signedIn(f, true)), 200);
  assert.deepEqual(f.forwarded.find((x) => x.path === "/checkin-test").body, { on: true, by: "nesszerra" });
});

test("viewer sprites: only the owner may wear one; sends need sign-in, reviews need a mod, AI redraw refunds on failure", async () => {
  const f = environment(),
    cookie = await signedIn(f);
  f.rooms(async (channel, url, options, next) => {
    const path = new URL(url).pathname;
    if (path === "/catalog")
      return Response.json([
        { id: "v-mine-aaaaaa", owner: "2" },
        { id: "v-theirs-bbbbbb", owner: "9" },
      ]);
    if (path !== "/sprites/ai") return next(channel, url, options);
    f.forwarded.push({ path, body: JSON.parse(String(options.body)) }); // redraw calls always carry a body
    return Response.json({ ok: true, left: 2 });
  });
  const save = (avatar: string) => call(f.env, "/api/profile/nesszerra", "POST", { ...look, avatar }, cookie);
  assert.equal((await save("v-mine-aaaaaa")).status, 200);
  const theirs = await save("v-theirs-bbbbbb");
  assert.deepEqual([theirs.status, theirs.body.error], [403, "That sprite belongs to another viewer"]);
  assert.deepEqual(f.forwarded.filter((x) => x.path === "/dev/log").at(-1)?.body, {
    source: "warn",
    message: "viewer profile not saved: sprite_not_owned",
    context: { channel: "nesszerra", action: "save", userId: "2", user: "viewer", reason: "sprite_not_owned" },
  });

  assert.equal(await f.st("/api/sprite/nesszerra"), 401);
  assert.deepEqual((await f.json("/api/sprite/nesszerra", "GET", undefined, cookie)).ai, { available: false, left: 0 });
  // The room gets the session's identity, never one from the body.
  const png = "data:image/png;base64," + b64png(32, 48);
  assert.equal(await f.st("/api/sprite/nesszerra", "POST", { label: "Cat", image: png, userId: "1" }, cookie), 200);
  const { userId, username, label } = f.forwarded.at(-1).body;
  assert.deepEqual({ userId, username, label }, { userId: "2", username: "viewer", label: "Cat" });
  assert.equal(await f.st("/api/sprite/nesszerra", "POST", { label: "Cat", image: b64png(200, 20) }, cookie), 400);
  // Mods only: the review list and actions.
  assert.equal(await f.st("/api/sprites/nesszerra", "GET", undefined, cookie), 403);
  assert.equal(await f.st("/api/sprites/nesszerra/v-mine-aaaaaa", "POST", { action: "approve" }, cookie), 403);

  // AI redraw: off without the binding; with it, a failed model call gives the redraw back.
  const redraw = (w: number) => call(f.env, "/api/sprite/nesszerra/redraw", "POST", { image: b64png(w, 64) }, cookie);
  assert.equal((await redraw(64)).status, 503);
  let input: Loose = null; // Loose: set by the fake model below, read after the call
  const ai = (
    run: (model: string, options: { multipart: { contentType: string } }) => Promise<object>,
  ): Partial<Env> => ({
    AI: { run } as unknown as Ai, // a fake with only run, the one Ai call the redraw makes
  });
  Object.assign(
    f.env,
    ai(async (model, { multipart }) => {
      input = { model, type: multipart.contentType };
      return { image: "QUJD" };
    }),
  );
  assert.deepEqual((await redraw(64)).body, { ok: true, image: "QUJD", left: 2 });
  assert.equal(input.model, "@cf/black-forest-labs/flux-2-klein-4b");
  assert.match(input.type, /^multipart\/form-data/);
  assert.equal((await redraw(512)).status, 400);
  Object.assign(
    f.env,
    ai(async () => {
      throw new Error("capacity");
    }),
  );
  assert.equal((await redraw(64)).status, 502);
  const ops = f.forwarded.filter((x) => x.path === "/sprites/ai").map((x) => x.body.op);
  assert.deepEqual(ops, ["take", "take", "refund"]);
});

test("mod sprite walk routes: a viewer cannot read the walk image, and a mod gets the _walk suffix forwarded", async () => {
  const f = environment(),
    viewer = await signedIn(f),
    mod = await signedIn(f, true);
  assert.equal(await f.st("/api/sprites/nesszerra/v-cat-abcdef_walk"), 401);
  assert.equal(await f.st("/api/sprites/nesszerra/v-cat-abcdef_walk", "GET", undefined, viewer), 403);
  assert.equal(await f.st("/api/sprites/nesszerra/v-cat-abcdef_walk", "GET", undefined, mod), 200);
  assert.equal(f.forwarded.at(-1).path, "/sprites/png/v-cat-abcdef_walk");
  assert.equal(await f.st("/api/sprites/nesszerra/v-cat-abcdef_walk_walk", "GET", undefined, mod), 404);
  assert.equal(await f.st("/api/sprites/nesszerra/not-a-sprite_walk", "GET", undefined, mod), 404);
  const reviewed = await call(
    f.env,
    "/api/sprites/nesszerra/v-cat-abcdef",
    "POST",
    { action: "approve", walk: true },
    mod,
  );
  assert.equal(reviewed.status, 200);
  assert.equal(f.forwarded.at(-1).path, "/sprites/review");
  assert.deepEqual(
    [f.forwarded.at(-1).body.id, f.forwarded.at(-1).body.action, f.forwarded.at(-1).body.walk],
    ["v-cat-abcdef", "approve", true],
  );
  const bad = await call(f.env, "/api/sprites/nesszerra/v-cat-abcdef", "POST", { action: "approve", walk: "yes" }, mod);
  assert.deepEqual([bad.status, bad.body.reason], [400, "invalid_action"]);
  assert.equal(await f.st("/api/assets/nesszerra/v-cat-abcdef_walk"), 200);
  assert.equal(f.forwarded.at(-1).path, "/asset/v-cat-abcdef_walk");
});

test("AI redraw: the site's 250 a day (UTC) stop every channel, and an AuthStore it can't reach refuses too", async (t) => {
  t.mock.method(console, "warn", () => {});
  const f = environment(),
    cookie = await signedIn(f);
  // The site counter runs on the real AuthStore; sessions stay in the in-memory one.
  const real = sqliteAuth(),
    memory = f.env.AUTH;
  let down = false;
  f.env.AUTH = namespace(async (name, url, init) => {
    if (new URL(url).pathname !== "/daily") return memory.get(memory.idFromName(name)).fetch(url, init);
    if (down) throw new Error("down");
    return real.store.fetch(new Request(url, init));
  });
  f.rooms(async (channel, url, options, next) => {
    if (new URL(url).pathname !== "/sprites/ai") return next(channel, url, options);
    f.forwarded.push({ path: "/sprites/ai", body: JSON.parse(String(options.body)) }); // redraw calls always carry a body
    return Response.json({ ok: true, left: 2 });
  });
  let runs = 0;
  f.env.AI = {
    run: async () => {
      runs++;
      return { image: "QUJD" };
    },
  } as unknown as Ai; // a fake with only run, the one Ai call the redraw makes
  const day = new Date().toISOString().slice(0, 10);
  real.ctx.storage.sql.exec(
    "INSERT INTO entries(key,value,expires) VALUES(?,?,?)",
    "day:ai:site:" + day,
    "249",
    Date.now() + 86400000,
  );
  const redraw = () => call(f.env, "/api/sprite/nesszerra/redraw", "POST", { image: b64png(64, 64) }, cookie);
  assert.equal((await redraw()).status, 200, "the 250th redraw of the day runs");
  const capped = await redraw();
  assert.deepEqual([capped.status, capped.body.reason], [429, "ai_site_limit"]);
  assert.equal(capped.body.error, "AI redraws are used up for today. Try again tomorrow.");
  assert.ok(capped.body.retryAfter >= 1 && capped.body.retryAfter <= 86400, "until the next UTC day");
  down = true;
  const broken = await redraw();
  assert.deepEqual([broken.status, broken.body.reason], [503, "ai_unavailable"], "fails closed");
  assert.equal(runs, 1, "the model ran only for the redraw the site allowed");
  // The room's take is given back each time the site says no, so the viewer's own 3 aren't spent on it.
  const ops = f.forwarded.filter((x) => x.path === "/sprites/ai").map((x) => x.body.op);
  assert.deepEqual(ops, ["take", "take", "refund", "take", "refund"]);
});

/** The per-account AI tests' setup: a real AuthStore holds the site and account counts (`down` makes its /daily fail), real ChannelRooms hold the viewer counts, and the model succeeds. */
function aiAccountFixture(t: TestContext) {
  t.mock.method(console, "warn", () => {});
  const f = environment(),
    auth = sqliteAuth(),
    rooms = realRooms(),
    memory = f.env.AUTH;
  const state = { down: false, runs: 0 };
  // Sessions stay in the in-memory store; every /daily count (site and account) goes to the real AuthStore.
  f.env.AUTH = namespace(async (name, url, init) => {
    if (new URL(url).pathname !== "/daily") return memory.get(memory.idFromName(name)).fetch(url, init);
    if (state.down) throw new Error("down");
    return auth.store.fetch(new Request(url, init));
  });
  f.entries.set("channel:kaiju", { id: "88", login: "kaiju", enabledAt: 1 }); // a third channel that is on
  f.env.ROOMS = namespace(rooms.fetch);
  f.env.AI = {
    run: async () => {
      state.runs++;
      return { image: "QUJD" };
    },
  } as unknown as Ai; // a fake with only run, the one Ai call the redraw makes
  const redraw = (channel: string, token: string) =>
    call(f.env, "/api/sprite/" + channel + "/redraw", "POST", { image: b64png(64, 64) }, token);
  // A daily count stored for today (UTC); 0 when nothing is stored yet.
  const count = (key: string) =>
    Number(
      auth.ctx.storage.sql
        .exec("SELECT value FROM entries WHERE key = ?", "day:" + key + ":" + new Date().toISOString().slice(0, 10))
        .toArray()[0]?.value ?? 0,
    );
  return { f, state, redraw, count };
}

const SIX_REDRAWS = ["nesszerra", "nesszerra", "nesszerra", "miolafff", "miolafff", "miolafff"];

test("AI redraw: one account gets 6 a day across every channel, and a refused redraw spends no site count", async (t) => {
  const { f, state, redraw, count } = aiAccountFixture(t);
  const cookie = await signIn(f.env);
  for (const channel of SIX_REDRAWS) assert.equal((await redraw(channel, cookie)).status, 200, "the first 6 run");
  assert.deepEqual([count("ai:user:2"), count("ai:site")], [6, 6]);
  const seventh = await redraw("kaiju", cookie);
  assert.deepEqual([seventh.status, seventh.body.reason], [429, "ai_account_limit"]);
  assert.equal(seventh.body.error, "You've used your 6 AI redraws for today. The pixel version still works.");
  assert.ok(seventh.body.retryAfter >= 1 && seventh.body.retryAfter <= 86400, "until 00:00 UTC");
  assert.deepEqual([count("ai:user:2"), count("ai:site")], [6, 6], "the refused redraw moved neither count");
  assert.equal(state.runs, 6, "the model never ran for the seventh");
  const kaiju = await call(f.env, "/api/sprite/kaiju", "GET", undefined, cookie);
  assert.equal(kaiju.body.ai.left, 3, "the room's take on kaiju is given back");
});

test("AI redraw: another account on the same channels is not counted against this one", async (t) => {
  const { f, state, redraw } = aiAccountFixture(t);
  const cookie = await signIn(f.env),
    other = await signIn(f.env, { id: "3", login: "third", displayName: "Third" });
  for (const channel of SIX_REDRAWS) await redraw(channel, cookie);
  assert.equal((await redraw("kaiju", cookie)).body.reason, "ai_account_limit");
  const sibling = await redraw("kaiju", other);
  assert.equal(sibling.status, 200, "the other account still has its 6");
  assert.equal(state.runs, 7);
});

test("AI redraw: the account's count restarts at 00:00 UTC", async (t) => {
  const { f, redraw } = aiAccountFixture(t);
  const cookie = await signIn(f.env);
  for (const channel of SIX_REDRAWS) await redraw(channel, cookie);
  assert.equal((await redraw("kaiju", cookie)).body.reason, "ai_account_limit");
  const DAY_MS = 86400000;
  const nextMidnight = (Math.floor(Date.now() / DAY_MS) + 1) * DAY_MS;
  t.mock.method(Date, "now", () => nextMidnight + 60000);
  await signIn(f.env); // the test session lasts an hour; the same cookie is signed in again
  assert.equal((await redraw("kaiju", cookie)).status, 200, "a new UTC day gives the account 6 more");
});

test("AI redraw: two redraws at once can't both take an account's last one", async (t) => {
  const { f, redraw, count } = aiAccountFixture(t);
  const cookie = await signIn(f.env);
  for (const channel of SIX_REDRAWS.slice(0, 5)) assert.equal((await redraw(channel, cookie)).status, 200);
  const pair = await Promise.all([redraw("kaiju", cookie), redraw("kaiju", cookie)]);
  assert.equal(pair.filter((r) => r.status === 200).length, 1, "exactly one of the two runs");
  assert.deepEqual(
    pair.filter((r) => r.status === 429).map((r) => r.body.reason),
    ["ai_account_limit"],
  );
  assert.equal(count("ai:user:2"), 6);
});

test("AI redraw: an account counter that can't be reached refuses with 503 and gives the take back", async (t) => {
  const { f, state, redraw } = aiAccountFixture(t);
  const cookie = await signIn(f.env);
  state.down = true;
  const refused = await redraw("nesszerra", cookie);
  assert.deepEqual([refused.status, refused.body.reason], [503, "ai_unavailable"], "fails closed");
  assert.equal(state.runs, 0, "the model never ran");
  const mine = await call(f.env, "/api/sprite/nesszerra", "GET", undefined, cookie);
  assert.equal(mine.body.ai.left, 3, "the room's take is given back");
});

test("AI redraw: when the site's 250 are used the room's take comes back and the account's count stays", async (t) => {
  const { f, state, redraw, count } = aiAccountFixture(t);
  const cookie = await signIn(f.env);
  for (let k = 0; k < 250; k++) assert.equal(await siteAiLimit(f.env), null);
  assert.equal(count("ai:site"), 250);
  const refused = await redraw("nesszerra", cookie);
  assert.deepEqual([refused.status, refused.body.reason], [429, "ai_site_limit"]);
  assert.equal(state.runs, 0, "the model never ran");
  const mine = await call(f.env, "/api/sprite/nesszerra", "GET", undefined, cookie);
  assert.equal(mine.body.ai.left, 3, "the room's take is given back");
  assert.deepEqual([count("ai:user:2"), count("ai:site")], [1, 250]);
});

test("AI redraw: a viewer's 4th on one channel is refused there and never counts against the account", async (t) => {
  const { f, redraw, count } = aiAccountFixture(t);
  const cookie = await signIn(f.env);
  for (let k = 0; k < 3; k++) assert.equal((await redraw("nesszerra", cookie)).status, 200);
  const fourth = await redraw("nesszerra", cookie);
  assert.deepEqual([fourth.status, fourth.body.reason], [429, "ai_daily_limit"]);
  assert.equal(fourth.body.error, "You've used your 3 AI redraws today. The pixel version still works.");
  assert.equal(count("ai:user:2"), 3, "the refused 4th is not counted against the account");
  for (const channel of ["miolafff", "miolafff", "miolafff"]) assert.equal((await redraw(channel, cookie)).status, 200);
  assert.equal(
    (await redraw("kaiju", cookie)).body.reason,
    "ai_account_limit",
    "the account's 6 are the 3 + 3 that ran",
  );
});

test("AI redraw: the third failure in a day stops that viewer in that channel, before the site counter and the model", async (t) => {
  t.mock.method(console, "warn", () => {});
  const failedText = "The AI redraw didn't work this time. Try again, or use the pixel version.";
  const blockedText = "AI redraw failed 3 times today. Try again tomorrow, or use the pixel version.";
  // The room's AI tries and failures run in a real ChannelRoom; the sessions and site counter in the real AuthStore.
  const f = environment(),
    auth = sqliteAuth(),
    rooms = realRooms();
  f.env.AUTH = auth.AUTH;
  f.env.ROOMS = namespace(rooms.fetch);
  let runs = 0;
  f.env.AI = {
    run: async () => {
      runs++;
      throw new Error("model down");
    },
  } as unknown as Ai; // a fake with only run, the one Ai call the redraw makes
  const cookie = await signIn(f.env),
    other = await signIn(f.env, { id: "3", login: "third", displayName: "Third" });
  const redraw = (channel: string, token: string) =>
    call(f.env, "/api/sprite/" + channel + "/redraw", "POST", { image: b64png(64, 64) }, token);
  const outcomes = [];
  for (let k = 0; k < 5; k++) outcomes.push(await redraw("nesszerra", cookie));
  for (const r of outcomes.slice(0, 2))
    assert.deepEqual([r.status, r.body.reason, r.body.error], [502, "ai_failed", failedText]);
  for (const r of outcomes.slice(2))
    assert.deepEqual([r.status, r.body.reason, r.body.error], [429, "ai_failed_limit", blockedText]);
  assert.equal(runs, 3, "the model ran only for the first three redraws");
  assert.equal(
    auth.calls.filter((c) => c.split(" ")[1] === "daily" && c.split(" ")[2] === "ai:site").length,
    3,
    "the site counter was asked only for the redraws that reached the model",
  );
  const mine = await call(f.env, "/api/sprite/nesszerra", "GET", undefined, cookie);
  assert.deepEqual(mine.body.ai, { available: true, left: 0 });
  // Another viewer in the same channel still reaches the model, and the blocked viewer still reaches it in another channel.
  const sibling = await redraw("nesszerra", other);
  assert.deepEqual([sibling.status, sibling.body.reason], [502, "ai_failed"]);
  const elsewhere = await redraw("miolafff", cookie);
  assert.deepEqual([elsewhere.status, elsewhere.body.reason], [502, "ai_failed"]);
  assert.equal(runs, 5, "the model ran for the other viewer and for the other channel");

  // The site's 250 a day comes first: a site refusal is not a failure and does not count toward the 3.
  const site = environment(),
    siteAuth = sqliteAuth(),
    siteRooms = realRooms();
  site.env.AUTH = siteAuth.AUTH;
  site.env.ROOMS = namespace(siteRooms.fetch);
  let siteRuns = 0;
  site.env.AI = {
    run: async () => {
      siteRuns++;
      throw new Error("model down");
    },
  } as unknown as Ai; // a fake with only run, the one Ai call the redraw makes
  const day = new Date().toISOString().slice(0, 10);
  siteAuth.ctx.storage.sql.exec(
    "INSERT INTO entries(key,value,expires) VALUES(?,?,?)",
    "day:ai:site:" + day,
    "250",
    Date.now() + 86400000,
  );
  const siteCookie = await signIn(site.env);
  for (let k = 0; k < 4; k++) {
    const r = await call(site.env, "/api/sprite/nesszerra/redraw", "POST", { image: b64png(64, 64) }, siteCookie);
    assert.deepEqual([r.status, r.body.reason], [429, "ai_site_limit"]);
  }
  assert.equal(siteRuns, 0, "the model never ran once the site counter was used up");
  const left = await call(site.env, "/api/sprite/nesszerra", "GET", undefined, siteCookie);
  assert.equal(left.body.ai.left, 3, "the refused takes were given back");
});

// ---------- edge cache (server/edge-cache.ts) ----------
/** A caches.default kept in a Map by URL, installed as the global for one test. */
function fakeCaches(t: TestContext) {
  const stored = new Map<string, Response>();
  const cache = {
    match: async (key: Request) => stored.get(key.url)?.clone(),
    put: async (key: Request, r: Response) => {
      stored.set(key.url, r);
    },
  };
  Object.defineProperty(globalThis, "caches", { value: { default: cache }, configurable: true });
  t.after(() => Reflect.deleteProperty(globalThis, "caches"));
  return stored;
}
const roomCalls = (f: Fixture, path: string) => f.forwarded.filter((x) => x.path === path).length;

test("public state, catalog and picker reads are stored in caches.default and served from it", async (t) => {
  const stored = fakeCaches(t),
    f = environment();
  f.rooms(async (c, u, o, next) =>
    new URL(u).pathname === "/state" ? Response.json({ revision: 4, serverNow: 5 }) : next(c, u, o),
  );
  const first = await worker.fetch(req("/api/state/nesszerra"), f.env);
  assert.deepEqual([first.status, (await first.json<Loose>()).serverNow], [200, 5]);
  assert.equal(stored.get(ORIGIN + "/api/state/nesszerra")?.headers.get("Cache-Control"), "public, max-age=2");
  const again = await worker.fetch(req("/api/state/nesszerra", "GET", undefined, await signedIn(f, true)), f.env);
  const body = await again.json<Loose>();
  assert.deepEqual([again.status, again.headers.get("X-PixFray-Edge"), body.revision], [200, "hit", 4]);
  assert.ok(body.serverNow > 5, "a cached snapshot says the current server time");
  assert.equal(again.headers.get("Cache-Control"), "no-store", "the browser doesn't keep it");
  f.forwarded.length = 0;

  const ids = async () => (await f.json("/api/catalog/nesszerra")).map((x: { id: string }) => x.id);
  assert.deepEqual(
    [await ids(), await ids()],
    [
      ["player", "c-robot"],
      ["player", "c-robot"],
    ],
  );
  assert.equal(roomCalls(f, "/catalog"), 1, "the second catalog read came from the cache");
  assert.equal(stored.get(ORIGIN + "/api/catalog/nesszerra")?.headers.get("Cache-Control"), "public, max-age=10");
  // ?fresh=1 (the overlay after an unknown sprite id) asks the room and replaces the cached copy
  stored.set(ORIGIN + "/api/catalog/nesszerra", Response.json([{ id: "stale" }]));
  assert.deepEqual(await ids(), ["stale"]);
  const fresh = (await f.json("/api/catalog/nesszerra?fresh=1")).map((x: { id: string }) => x.id);
  assert.deepEqual(fresh, ["player", "c-robot"]);
  assert.equal(roomCalls(f, "/catalog"), 2, "fresh skipped the cache");
  assert.deepEqual(await ids(), ["player", "c-robot"], "and the next plain read gets the new copy");

  assert.equal(await f.st("/api/picker"), 200);
  assert.equal(stored.get(ORIGIN + "/api/picker")?.headers.get("Cache-Control"), "public, max-age=30");
  stored.set(ORIGIN + "/api/picker", Response.json({ channels: [], catalog: [], full: true }));
  assert.equal((await f.json("/api/picker")).full, true, "the picker answers from the cache");
});

test("the edge cache never stores errors, admin or cookie answers", async (t) => {
  const stored = fakeCaches(t),
    f = environment();
  const owner = await signedIn(f, true);
  assert.equal(await f.st("/api/admin/nesszerra", "GET", undefined, owner), 200);
  assert.equal(await f.st("/api/leaderboard/nesszerra"), 200);
  assert.equal(stored.size, 0, "only the routes that opt in are cached");
  f.rooms(async (c, u, o, next) => {
    const path = new URL(u).pathname;
    if (path === "/state") return Response.json({ error: "busy" }, { status: 503 });
    return next(c, u, o);
  });
  assert.equal(await f.st("/api/state/nesszerra"), 503);
  assert.equal(stored.size, 0, "a non-200 answer is not stored");
  assert.equal(await f.st("/api/state/nesszerra"), 503, "and the next read asks the room again");
});

test("edgeCached skips Set-Cookie answers and works without caches", async (t) => {
  let made = 0;
  const produce = async () => (made++, Response.json({ ok: true }, { headers: { "Set-Cookie": "s=1" } }));
  assert.equal((await edgeCached(ORIGIN + "/x", 5, undefined, produce)).status, 200, "no caches: produced");
  const stored = fakeCaches(t);
  await edgeCached(ORIGIN + "/x", 5, undefined, produce);
  assert.deepEqual([made, stored.size], [2, 0]);
  const waited: Promise<unknown>[] = [];
  await edgeCached(ORIGIN + "/y", 5, { waitUntil: (p) => waited.push(p) }, async () => Response.json({}));
  await Promise.all(waited);
  assert.deepEqual([waited.length, [...stored.keys()]], [1, [ORIGIN + "/y"]], "the put runs under waitUntil");
});
