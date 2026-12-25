// ChannelRoom and AuthStore against real SQLite (node:sqlite) behind a minimal fake DO context.
// Run with: node --import ./tests/register.ts --test tests/channel.test.ts
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import type { SQLInputValue } from "node:sqlite";
import { ChannelRoom, clientNetwork, LIVE_FLUSH_MS } from "../server/channel.ts";
import { AuthStore } from "../server/auth.ts";
import { logRoomError } from "../server/developer.ts";
import { createInitialState, defaultConfig } from "../server/game.ts";
import { makePng, b64 } from "./upload-helpers.ts";
import { effectiveStats } from "../server/upgrades.ts";
import { LATEST_RELEASE } from "../server/release.ts";
import { tierBoost, petOf, PETS, cleanBoost, parseRoll, rollLegendary } from "../server/pets.ts";
import { asEnv, fakeCtx, fakeSql, fullStats, must, rpcOf } from "./fakes.ts";
import { forgetAppToken } from "../server/eventsub.ts";
import type { FakeSocketLike, FakeSql, FakeState, Loose } from "./fakes.ts";
import { realSetTimeout, shortWaits } from "./short-waits.ts";
import type { Duel, GameState } from "../server/model.ts";
import { MAX_DOLLARS } from "../server/room-shared.ts";
import { BOT_WORDS } from "../server/replies.ts";
import { openLootDrop } from "../server/room-bot.ts";
import { record } from "../server/auth.ts";
import { forgetChannel } from "../server/channels.ts";
import { sqliteAuth } from "./worker-fakes.ts";
import { SPRITE_LIMITS } from "../server/sprites.ts";
import { ensureSetupSchema, readSteps, welcomeFirstOverlay } from "../server/setup-steps.ts";

shortWaits();
const SECRET = "test-only-internal-secret-0123456789";
const SITE = "https://test.example/?channel=nesszerra";
const DEV = { DEV_TOOLS_TOKEN: "x".repeat(40) };
const noFighter = (who: string) => `@${who}, you have no fighter in the arena yet! Gear up at ${SITE}`;
const noRival = (who: string) => `@${who} has no fighter in the arena yet! Send them to ${SITE}`;

/** A hibernatable WebSocket stand-in: records what the room sends and how it closed it. */
type FakeSocket = FakeSocketLike & {
  // Loose: the frames are the room's JSON messages, which tests read by property
  sent: Loose[];
  closed: [number | undefined, string | undefined] | null;
  att: unknown;
  send(m: string): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(a: unknown): void;
  deserializeAttachment(): unknown;
};

function fakeSocket(attachment: unknown, tag: string): FakeSocket {
  return {
    tags: [tag],
    readyState: 1,
    sent: [],
    closed: null,
    att: attachment,
    send(m) {
      this.sent.push(JSON.parse(m));
    },
    close(code, reason) {
      this.closed = [code, reason];
      this.readyState = 3;
    },
    serializeAttachment(a) {
      this.att = a;
    },
    deserializeAttachment() {
      return this.att;
    },
  };
}

type CallOptions = { method?: string; body?: unknown; userId?: string | undefined; secret?: string };
type Extra = Record<string, unknown>;
type Actor = { actorId?: string; actorName?: string; actorRole?: string };
// Loose: a leaderboard or player row from a JSON reply; tests read whichever fields they assert on
type Ranked = Loose;
// Loose: a console.error or dev-log record; tests read message and context fields
type LogRow = Loose;
const OWNER: Actor = { actorId: "owner1", actorName: "nesszerra" };

// as: WebSocketPair and WebSocketRequestResponsePair are Workers globals declared outside globalThis's type; tests swap
// in fakes and restore them
const workerGlobals = globalThis as unknown as { WebSocketPair?: unknown; WebSocketRequestResponsePair?: unknown };

/** A completed duel, which always carries the time the stream reveals it (Duel types revealAt as optional). */
type Revealed = Duel & { revealAt: number };

const BOT = "u9"; // the bot account's id, under either login
const LOGIN_IDS: Record<string, string> = { alice: "u1", bob: "u2", cara: "u3", dan: "u4", pixbot: BOT, pixfray: BOT };
/** The chatter fields of an EventSub chat message. */
const chatter = (id: string, who: string) => ({ chatter_user_id: id, chatter_user_login: who, chatter_user_name: who });

/** A ChannelRoom with request helpers for the tests; its fake context stays readable. */
class TestRoom extends ChannelRoom {
  declare ctx: FakeState;
  #events = 0;

  call = async (path: string, { method = "GET", body, userId, secret = SECRET }: CallOptions = {}) => {
    const headers: Record<string, string> = { "X-Mini-Internal": secret, "X-Mini-Channel": "nesszerra" };
    if (userId) headers["X-Mini-User-Id"] = userId;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const init = { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) };
    const res = await this.fetch(new Request("https://room" + path, init));
    const type = res.headers.get("content-type") || "";
    // Loose: the room's JSON (or text) reply, which each test reads by property and asserts on
    return { status: res.status, body: type.includes("json") ? await res.json<Loose>() : await res.text() };
  };
  post = (path: string, body: unknown, userId?: string) => this.call(path, { method: "POST", body, userId });
  save = (id: string, login: string, extra: Extra = {}) => {
    const look = { avatar: "player", color: "#123456", defaultAbility: "strike" };
    return this.post("/profile", { userId: id, username: login, displayName: login, ...look, ...extra }, id);
  };
  /** Saves each login in turn under its id in LOGIN_IDS. */
  saveAll = async (...logins: string[]) => {
    for (const login of logins) await this.save(must(LOGIN_IDS[login]), login);
  };
  shop = (userId: string, kind: string, id = "", extra: Extra = {}) =>
    this.post("/shop", { userId, kind, id, ...extra }, userId);
  // Chat arrives as verified EventSub messages that the Worker forwards to POST /eventsub.
  connectChat = (subscriptionId = "sub-1", status = "enabled") =>
    this.post("/chat", { action: "connected", subscriptionId, status, createdAt: Date.now() });
  disconnect = () => this.post("/chat", { action: "disconnected", reason: "disconnected" });
  notify = (messageType: string, extra: Extra = {}) => {
    const delivery = { messageId: "e" + ++this.#events, messageType, subscriptionType: "channel.chat.message" };
    const subscription = { id: "sub-1", status: "enabled" };
    return this.post("/eventsub", { ...delivery, timestamp: Date.now(), subscription, event: null, ...extra });
  };
  chat = (id: string, login: string, text: string, { color = "#FF4500", ...extra }: { color?: string } & Extra = {}) =>
    this.notify("notification", {
      event: {
        broadcaster_user_login: "nesszerra",
        ...chatter(id, login),
        message_id: "m" + (this.#events + 1),
        message: { text },
        color,
      },
      ...extra,
    });
  live = () => {
    const ws = fakeSocket({ kind: "live", channel: "nesszerra" }, "live");
    this.ctx.sockets.push(ws);
    return ws;
  };
  state = () => this.readState("nesszerra");
  edit = (change: (s: GameState) => void) => {
    const s = this.state();
    change(s);
    this.writeState(s);
  };
  player = (userId: string) => must(this.state().players.find((p) => p.userId === userId));
  // as: a completed duel always carries its reveal time; paid is the room's own field on top of Duel
  completed = () => must(this.state().duels.find((d) => d.status === "completed")) as Revealed & { paid?: boolean };
  /** Clears rematch locks and knockouts so the same fighters can duel again at once. */
  rested = () =>
    this.edit((s) => {
      s.rematchLocks = [];
      for (const p of s.players) p.respawnAt = 0;
    });
  // Loose: SQL rows, read by column
  sql = (query: string, ...params: SQLInputValue[]): Loose[] => this.ctx.storage.sql.exec(query, ...params).toArray();
  profile = async (userId: string) => (await this.call("/profile?userId=" + userId)).body;
  // The broadcaster's role unless a test asks for another: a mod's gifts have limits of their own.
  admin = (action: string, payload?: unknown, { actorId = "mod1", actorName, actorRole = "broadcaster" }: Actor = {}) =>
    this.post("/admin", { actorId, actorName, actorRole, action, payload });
  adminView = async () => (await this.call("/admin")).body;
  cfg = (patch: Extra) => this.admin("config", { patch });
  logs = async (source?: string): Promise<LogRow[]> =>
    (await this.call(source ? "/dev/logs?source=" + source : "/dev/logs")).body;
  board = async (mods?: boolean): Promise<Ranked[]> =>
    (await this.call(mods ? "/leaderboard?private=1" : "/leaderboard")).body;
  devLive = (live: boolean, streamId?: string) => this.post("/dev-live", live ? { live, streamId } : { live });
  devChat = (id: string, login: string, text: string, extra: Extra = {}) =>
    this.post("/dev-chat", { userId: id, username: login, displayName: login, text, ...extra });
}

// HP-fight tests run with quick duels off; pass { quick: true } for the one-hit mode.
function room(env: Extra = {}, { quick = false } = {}) {
  const r = new TestRoom(fakeCtx(), asEnv({ INTERNAL_SECRET: SECRET, ...env }));
  if (!quick) r.writeState({ ...createInitialState("nesszerra"), config: { ...defaultConfig(), quickDuel: false } });
  return r;
}
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
// Loose (Ranked): rows read by property
const ranks = (rows: Ranked[]) => rows.flatMap((p) => [p.elo, p.wins, p.losses]);

test("export: every table a copy needs, BLOBs as base64; a wrong internal secret is refused anywhere", async () => {
  const r = room();
  await r.save("u1", "alice");
  const insert =
    "INSERT INTO custom_characters (id, meta, atlas, bytes, created_by, created_at) VALUES ('c-1', '{}', ?, 3, 'u1', 1)";
  r.sql(insert, new Uint8Array([1, 2, 255]));
  const { status, body } = await r.call("/export");
  // Loose (Ranked): profile rows from the JSON reply
  const usernames = body.profiles.map((p: Ranked) => p.username);
  assert.deepEqual([status, body.game_state[0].channel, usernames], [200, "nesszerra", ["alice"]]);
  assert.deepEqual(body.custom_characters[0].atlas, { $b64: "AQL/" });
  const tables = ["config_history", "builds", "streams", "custom_pets", "owned_items", "viewer_sprites"];
  for (const t of tables) assert.ok(Array.isArray(body[t]), t);
  for (const path of ["/export", "/state"]) assert.equal((await r.call(path, { secret: "wrong" })).status, 403, path);
});

test("profiles are saved server-side, identity must match the session user, and a renamed login can be reused", async () => {
  const r = room();
  const body = { userId: "u2", username: "x", avatar: "player", color: "#123456", defaultAbility: "heal" };
  assert.equal((await r.post("/profile", body, "u1")).status, 403);
  const saved = await r.save("u1", "alice", { defaultAbility: "heavy" });
  assert.deepEqual([saved.status, saved.body.profile.defaultAbility], [200, "heavy"]);
  const got = await r.profile("u1");
  assert.deepEqual([got.username, got.elo], ["alice", 1000]);
  assert.equal(await r.profile("nobody"), null);
  // Another account may take over a login its old owner renamed away from.
  assert.equal((await r.save("u2", "alice")).status, 200);
  assert.equal((await r.profile("u2")).username, "alice");
});

test("chat commands run a full duel; Elo persists to the leaderboard; overlays get snapshots", async () => {
  const r = room();
  await r.saveAll("alice", "bob");
  const live = r.live();
  assert.equal((await r.connectChat()).body.chatStatus.connected, true);
  assert.equal((await r.chat("u1", "alice", "!challenge @bob")).body.ok, true);
  const accepted = await r.chat("u2", "bob", "!accept");
  assert.deepEqual([accepted.status, accepted.body.ok], [200, true]);
  for (let i = 0; i < 4; i++) {
    await r.chat("u1", "alice", "!heavy");
    // The first heavy succeeds; later ones hit the 5 s cooldown. Force the cooldown clear for the test.
    const s = r.state();
    const duel = s.duels.find((d) => d.status === "active");
    if (!duel) break;
    must(duel.cooldowns).u1 = { sharedUntil: 0, strikeUntil: 0, heavyUntil: 0, healUntil: 0 };
    r.writeState(s);
  }
  const state = (await r.call("/state")).body;
  const [duel] = state.duels;
  assert.deepEqual([duel.status, duel.winnerId, state.round, state.chat.connected], ["completed", "u1", 1, true]);
  assert.ok(state.chat.lastSeen > 0, "last notification time is recorded");
  const board = await r.board();
  const names = board.map((p) => p.username);
  assert.deepEqual(names, ["alice", "bob"]);
  assert.deepEqual(ranks(board), [1012, 1, 0, 988, 0, 1]);
  assert.ok(!board.some((p) => "dollars" in p), "dollars stay off the public leaderboard");
  const modsSee = (await r.board(true)).every((p) => Number.isInteger(p.dollars));
  assert.ok(modsSee, "mods see them");
  r.flushLive(); // the commands ran inside one LIVE_FLUSH_MS window: their snapshots go out as one
  assert.ok(live.sent.length >= 1);
  const last = live.sent.at(-1);
  assert.deepEqual([last.type, last.revision], ["snapshot", state.revision]);
  assert.equal("appliedMessageIds" in last, false, "internal bookkeeping is not broadcast");
  assert.equal("relay" in last, false);
});

test("chat bots like StreamElements never join the arena", async () => {
  const r = room();
  await r.connectChat();
  assert.equal((await r.chat("b1", "streamelements", "Thank you for following!")).body.reason, "chat_bot");
  assert.equal((await r.chat("b2", "nightbot", "!challenge @alice")).body.reason, "chat_bot");
  assert.equal((await r.chat("b3", "pixfray", "Fight on: alice vs bob!")).body.reason, "chat_bot");
  assert.equal(r.state().players.length, 0);
});

test("unregistered chatters appear in their Twitch color but cannot duel; rejections are logged", async () => {
  const r = room();
  await r.save("u1", "alice");
  await r.connectChat();
  assert.equal((await r.chat("g1", "guest", "hello chat", { color: "#1e90ff" })).body.reason, "presence_updated");
  assert.equal(r.player("g1").color, "#1E90FF");
  const rejected = await r.chat("g1", "guest", "!challenge @alice");
  assert.deepEqual([rejected.body.ok, rejected.body.reason], [false, "ranked_sign_in_required"]);
  const state = r.state();
  const last = must(state.events.at(-1));
  const event = { type: "command_rejected", userId: "g1", command: "duel", reason: "ranked_sign_in_required" };
  assert.deepEqual(last, { id: String(state.revision), ...event, at: last.at });
  // registered players keep their saved color, whatever Twitch says
  await r.chat("u1", "alice", "hi", { color: "#00FF00" });
  assert.equal(r.player("u1").color, "#123456");
});

test("plain chat refreshes presence at most every 30 s", async () => {
  const r = room();
  await r.connectChat();
  await r.chat("g1", "guest", "one");
  const rev = r.state().revision;
  assert.equal((await r.chat("g1", "guest", "two")).body.reason, "presence_fresh");
  assert.equal(r.state().revision, rev, "no event and no broadcast");
});

test("replayed EventSub messages are ignored; other subscriptions and offline chat are refused", async () => {
  const r = room();
  await r.saveAll("alice", "bob");
  const send = async (messageId: string, id = "sub-1") =>
    (await r.chat("u1", "alice", "!challenge @bob", { messageId, subscription: { id, status: "enabled" } })).body;
  assert.equal((await send("x0")).reason, "unknown_subscription", "nothing is processed before Connect chat");
  await r.connectChat();
  assert.equal((await send("x1")).ok, true);
  const rev = r.state().revision;
  assert.deepEqual(await send("x1"), { ok: true, duplicate: true });
  assert.deepEqual([r.state().revision, r.state().duels.length], [rev, 1]);
  assert.equal((await send("x2", "sub-stale")).reason, "unknown_subscription");
});

test("webhook verification connects chat in either order; revocation records the reason", async () => {
  const r = room();
  const pending = "webhook_callback_verification_pending";
  // verification first, then the create response
  await r.notify("webhook_callback_verification", { subscription: { id: "sub-1", status: pending } });
  assert.equal((await r.call("/state")).body.chat.connected, false);
  assert.equal((await r.connectChat("sub-1", pending)).body.chatStatus.connected, true);
  const other = await r.notify("revocation", { subscription: { id: "sub-old", status: "authorization_revoked" } });
  assert.equal(other.body.ignored, true, "a revocation for another subscription is ignored");
  await r.saveAll("alice", "bob");
  await r.chat("u1", "alice", "!challenge @bob");
  await r.chat("u2", "bob", "!accept");
  await r.notify("revocation", { subscription: { id: "sub-1", status: "authorization_revoked" } });
  const state = (await r.call("/state")).body;
  assert.deepEqual([state.paused, state.duels[0].cancelReason], [true, "chat_disconnected"]);
  const { chatStatus } = await r.adminView();
  assert.deepEqual([chatStatus.connected, chatStatus.lastRevocationReason], [false, "authorization_revoked"]);
  // create response first, then verification
  await r.connectChat("sub-2", pending);
  assert.equal((await r.call("/chat")).body.connected, false);
  await r.notify("webhook_callback_verification", { subscription: { id: "sub-2", status: pending } });
  assert.deepEqual([(await r.call("/chat")).body.connected, (await r.call("/chat")).body.status], [true, "enabled"]);
});

test("chat disconnect cancels open duels without scoring", async () => {
  const r = room();
  await r.saveAll("alice", "bob");
  await r.connectChat();
  await r.chat("u1", "alice", "!challenge @bob");
  await r.chat("u2", "bob", "!accept");
  await r.chat("u1", "alice", "!strike");
  assert.equal((await r.disconnect()).body.reason, "chat_disconnected");
  const state = (await r.call("/state")).body;
  assert.deepEqual([state.duels[0].status, state.duels[0].cancelReason], ["cancelled", "chat_disconnected"]);
  assert.deepEqual([state.paused, state.events.at(-1).type], [true, "chat_disconnected"]);
  assert.ok((await r.board()).every((p) => p.elo === 1000 && p.wins === 0 && p.losses === 0));
  assert.equal((await r.chat("u1", "alice", "!challenge @bob")).body.reason, "unknown_subscription");
});

/** A room wired to a real AuthStore, with Twitch's token and Helix endpoints faked; `helix` sets the Helix answer. */
function helixRoom(t: TestContext, bot = false) {
  const store = new AuthStore(fakeCtx(), asEnv({ INTERNAL_SECRET: SECRET }));
  const fetch = (url: string, init?: RequestInit) => store.fetch(new Request(url, init));
  const app = { AUTH_SECRET: "a".repeat(64), TWITCH_CLIENT_ID: "client-id", TWITCH_CLIENT_SECRET: "client-secret" };
  const env = { AUTH: { idFromName: () => "auth", get: () => ({ fetch, ...rpcOf(store) }) }, ...app };
  forgetAppToken(); // a fresh store: the token comes from Twitch again, as in a new isolate
  const r = bot ? newBotRoom(env) : room(env);
  const calls: string[] = [];
  const fake = { r, calls, helix: (): Response => Response.json({ data: [], pagination: {} }) };
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    fake.calls.push(String(url));
    if (String(url).startsWith("https://id.twitch.tv/oauth2/token"))
      return Response.json({ access_token: "app-token", expires_in: 3600 });
    return fake.helix();
  });
  return fake;
}

test("the hourly alarm re-checks the Helix subscription and disconnects only on a definite answer", async (t) => {
  const fake = helixRoom(t);
  const { r, calls } = fake;
  fake.helix = () => Response.json({ data: [{ id: "sub-1", status: "enabled" }], pagination: {} });
  await r.connectChat();
  assert.ok(must(r.ctx.storage.alarm) <= Date.now() + 3_600_000 + 50, "the check is scheduled at most an hour out");
  await r.alarm();
  assert.equal(calls.length, 0, "not due yet: no Helix call");
  const age = () => r.edit((s) => (s.chat.checkedAt = Date.now() - 3_600_001));
  age();
  await r.alarm();
  assert.equal(calls.filter((u) => u.includes("/helix/eventsub/subscriptions")).length, 1);
  assert.equal((await r.call("/chat")).body.connected, true);
  fake.helix = () => new Response("down", { status: 503 });
  age();
  await r.alarm();
  assert.equal((await r.call("/chat")).body.connected, true, "a failed check changes nothing");
  fake.helix = () => Response.json({ data: [], pagination: {} });
  age();
  await r.alarm();
  const status = (await r.call("/chat")).body;
  assert.deepEqual([status.connected, status.lastRevocationReason], [false, "subscription_missing"]);
  const tokens = calls.filter((u) => u.startsWith("https://id.twitch.tv")).length;
  assert.equal(tokens, 1, "the app token is cached sealed in AuthStore");
});

test("a subscription stuck awaiting verification is re-checked within minutes and a failed verification is recorded", async (t) => {
  const fake = helixRoom(t);
  const { r } = fake;
  let status = "webhook_callback_verification_pending";
  fake.helix = () => Response.json({ data: [{ id: "sub-1", status }], pagination: {} });
  await r.connectChat("sub-1", status);
  const soon = must(r.ctx.storage.alarm) <= Date.now() + 5 * 60_000;
  assert.ok(soon, "a pending subscription is checked within minutes, not an hour");
  const age = () => r.edit((s) => (s.chat.checkedAt = Date.now() - 3 * 60_000 - 1));
  age();
  await r.alarm();
  let chat = (await r.call("/chat")).body;
  assert.deepEqual([chat.connected, chat.subscriptionId], [false, "sub-1"], "still pending: unchanged");
  assert.ok((r.ctx.storage.alarm ?? 0) > Date.now() + 60_000, "the next pending check waits another interval");
  status = "webhook_callback_verification_failed";
  age();
  await r.alarm();
  chat = (await r.call("/chat")).body;
  assert.deepEqual([chat.connected, chat.subscriptionId, chat.lastRevocationReason], [false, "", status]);
  assert.equal(r.ctx.storage.alarm, null, "no further checks once disconnected");
  // a pending subscription that Twitch reports enabled (verification message lost) becomes connected
  await r.connectChat("sub-1", "webhook_callback_verification_pending");
  status = "enabled";
  age();
  await r.alarm();
  assert.equal((await r.call("/chat")).body.connected, true);
});

test("a mod raising the idle timeout mid-duel can't spin the alarm: the duel ends at its own deadline", async (t) => {
  for (const level of ["log", "warn", "error"] as const) t.mock.method(console, level, () => {});
  const r = room();
  await r.saveAll("alice", "bob");
  await r.connectChat();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  await r.chat("u1", "alice", "!challenge @bob");
  await r.chat("u2", "bob", "!accept");
  const duel = must(r.state().duels.find((d) => d.status === "active"));
  const deadline = must(duel.lastActionAt) + must(duel.rules).inactivityMs + 1;
  assert.equal((await r.cfg({ inactivityMs: 120_000 })).status, 200);
  assert.equal(r.ctx.storage.alarm, deadline, "the alarm wakes at the duel's start-rules deadline");
  t.mock.timers.tick(deadline - Date.now());
  await r.alarm();
  const next = r.ctx.storage.alarm;
  assert.ok(
    next === null || next > Date.now() + 1000,
    `no alarm due again right away (in ${(next ?? 0) - Date.now()} ms)`,
  );
  const after = must(r.state().duels.find((d) => d.id === duel.id));
  assert.deepEqual([after.status, after.cancelReason], ["cancelled", "inactivity"]);
});

test("an expired rematch lock is saved away, so the alarm doesn't re-arm for now", async () => {
  const r = room();
  await r.save("u1", "alice");
  r.edit((s) => (s.rematchLocks = [{ pair: "u1:u2", until: Date.now() - 1 }]));
  await r.alarm();
  assert.deepEqual(r.state().rematchLocks, [], "the expired lock is gone from storage");
  const next = r.ctx.storage.alarm;
  assert.ok(next === null || next > Date.now() + 1000, "no alarm due again right away");
});

test("the room log says why each alarm ran, and keeps duel events and chat counts", async (t) => {
  for (const level of ["log", "warn", "error"] as const) t.mock.method(console, level, () => {});
  const r = room();
  await r.saveAll("alice", "bob");
  await r.connectChat();
  await r.chat("u1", "alice", "!challenge @bob");
  r.edit((s) => (s.rematchLocks = [{ pair: "u1:u3", until: Date.now() - 1 }]));
  await r.alarm();
  const log = (source: string) =>
    r.sql("SELECT message FROM error_log WHERE source = ? ORDER BY id", source).map((x) => x.message);
  assert.ok(log("alarm").includes("ran rematch_lock"), log("alarm").join(" | "));
  assert.ok(log("alarm").some((m) => m.startsWith("set challenge_expiry")));
  assert.ok(log("duel").includes("challenge_created"));
  assert.ok(log("chat").includes("chat_connected"));
  const today = (await r.call("/dev/stats")).body.days[0].counts;
  const counts = [today.eventsub_notification, today.event_challenge_created, today.alarms];
  assert.deepEqual(counts, [1, 1, 1]);
  assert.ok(today.requests >= 5);
});

test("versioned config editor: history, optimistic version check, rollback", async () => {
  const r = room();
  const patch = { abilities: { heavy: { damage: 30 } } };
  const a = await r.admin("config", { baseVersion: 1, patch, note: "buff heavy" }, { actorName: "ModOne" });
  assert.deepEqual([a.status, a.body.configVersion], [200, 2]);
  assert.equal((await r.admin("config", { baseVersion: 1, patch: { maxHp: 150 } })).status, 409);
  assert.equal((await r.cfg({ maxHp: -1 })).status, 400);
  const view = await r.adminView();
  // Loose (Ranked): config history rows from the JSON reply
  const history = view.history.flatMap((h: Ranked) => [h.version, h.actorId, h.note]);
  assert.deepEqual(history, [2, "mod1", "buff heavy", 1, "system", "initial"]);
  assert.equal(view.history[0].config.abilities.heavy.damage, 30);
  assert.equal(view.history[0].actorName, "ModOne", "history keeps the actor display name");
  assert.deepEqual(view.customUsage, { count: 0, limit: 24, bytes: 0 });
  const rb = await r.admin("rollbackConfig", { version: 1 });
  assert.deepEqual([rb.status, rb.body.configVersion], [200, 3]);
  const after = await r.adminView();
  assert.deepEqual([after.config.abilities.heavy.damage, after.history[0].note], [35, "rollback to v1"]);
  assert.equal((await r.admin("rollbackConfig", { version: 99 })).status, 404);
  // A version saved before a setting existed (here: the Stage 4 prices) restores that setting's default.
  const old = JSON.parse(must(r.sql("SELECT config FROM config_history WHERE version = 1")[0]).config);
  delete old.trailPrice;
  delete old.buildSlotPrice;
  r.sql("UPDATE config_history SET config = ? WHERE version = 1", JSON.stringify(old));
  const cheap = await r.admin("config", { baseVersion: 3, patch: { trailPrice: 7, buildSlotPrice: 11 } });
  assert.equal(cheap.status, 200);
  assert.equal((await r.admin("rollbackConfig", { version: 1 })).status, 200);
  const { config } = await r.adminView();
  const prices = [config.trailPrice, config.buildSlotPrice];
  assert.deepEqual(prices, [40, 60], "a setting missing from the old version goes back to its default");
});

test("mod gifts: at most $2,000 added a day per mod on a channel, never to themselves; the broadcaster has neither limit", async () => {
  const r = room();
  for (const [id, name] of [
    ["u1", "alice"],
    ["u2", "bob"],
    ["m1", "modmax"],
  ])
    await r.save(must(id), must(name));
  const asMod = (username: string, amount: number, actorId = "m1") =>
    r.admin("giftDollars", { username, amount }, { actorId, actorRole: "mod" });
  const self = await asMod("modmax", 5);
  assert.deepEqual([self.status, self.body.reason], [403, "self_gift"]);
  assert.equal(self.body.error, "Mods can't gift dollars to themselves");
  assert.equal((await asMod("alice", 1500)).status, 200);
  const over = await asMod("bob", 600);
  assert.deepEqual([over.status, over.body.reason, over.body.left], [429, "gift_daily_limit", 500]);
  assert.equal(over.body.error, "A mod can add at most $2,000 a day here; you have $500 left today");
  assert.equal((await asMod("alice", -300)).status, 200, "taking dollars back isn't capped");
  assert.equal((await asMod("bob", 500)).status, 200, "and doesn't give the mod more to add");
  assert.equal((await asMod("bob", 1)).body.reason, "gift_daily_limit");
  assert.equal((await asMod("bob", 2000, "m2")).status, 200, "each mod has their own $2,000");
  // A body with no role (or one the room doesn't know) counts as a mod.
  const bare = await r.post("/admin", {
    actorId: "m1",
    action: "giftDollars",
    payload: { username: "bob", amount: 1 },
  });
  assert.equal(bare.body.reason, "gift_daily_limit");
  // The broadcaster (and the owner) keep today's rules: any amount up to 10,000 a gift, themselves included.
  assert.equal((await r.admin("giftDollars", { username: "alice", amount: 5000 }, { actorId: "m1" })).status, 200);
  assert.equal((await r.admin("giftDollars", { username: "modmax", amount: 50 }, { actorId: "m1" })).status, 200);
  assert.equal(
    (await r.admin("giftDollars", { username: "modmax", amount: 50 }, { actorRole: "owner", actorId: "m1" })).status,
    200,
  );
  assert.deepEqual(
    r.sql("SELECT actor_id, amount FROM mod_gifts ORDER BY actor_id"),
    [
      { actor_id: "m1", amount: 2000 },
      { actor_id: "m2", amount: 2000 },
    ],
    "only mods' additions are counted",
  );
  // A new UTC day starts over, and older days are cleared.
  r.sql("UPDATE mod_gifts SET day = '2000-01-01'");
  assert.equal((await asMod("bob", 2000)).status, 200);
  assert.deepEqual(r.sql("SELECT actor_id, amount FROM mod_gifts"), [{ actor_id: "m1", amount: 2000 }]);
});

test("rank reset reaches stored profiles; removePlayer deletes the profile", async () => {
  const r = room();
  await r.save("u1", "alice");
  r.sql("UPDATE profiles SET elo = 1300, wins = 9 WHERE user_id = ?", "u1");
  await r.save("u2", "bob");
  assert.equal((await r.admin("resetRank", { userId: "u1" })).status, 200);
  assert.equal((await r.profile("u1")).elo, 1000);
  assert.equal((await r.admin("removePlayer", { userId: "u2" })).status, 200);
  assert.equal(await r.profile("u2"), null);
  assert.equal((await r.post("/admin", { action: "resetAll" })).status, 403);
});

test("rank resets clear the stored loss run, so the next chat line can't bring the comeback sync back", async () => {
  const r = room({}, { quick: true });
  await r.saveAll("alice", "bob", "cara");
  await r.connectChat();
  const streaks = () => r.sql("SELECT user_id, loss_streak FROM profiles ORDER BY user_id").map((x) => x.loss_streak);
  const losing = (...ids: string[]) => {
    for (const id of ids)
      r.sql("UPDATE profiles SET loss_streak = 4, dollars = 50, bonus_points = 2 WHERE user_id = ?", id);
    r.edit((s) => {
      for (const p of s.players) if (ids.includes(p.userId)) p.lossStreak = 4;
    });
  };
  losing("u1", "u2", "u3");
  // cara is off stage: only her saved row has the run.
  r.edit((s) => (s.players = s.players.filter((p) => p.userId !== "u3")));
  assert.equal((await r.admin("resetRank", { userId: "u1" })).status, 200);
  const restore = await r.admin("restoreRank", { userId: "u2", elo: 1042, wins: 5, losses: 1 });
  assert.equal(restore.status, 200);
  assert.deepEqual(streaks(), [0, 0, 4]);
  await r.chat("u1", "alice", "hello arena");
  await r.chat("u2", "bob", "hi there");
  assert.deepEqual([r.player("u1").lossStreak, r.player("u2").lossStreak], [0, 0], "chat reloads the saved profile");
  losing("u1", "u2", "u3");
  assert.equal((await r.admin("resetAllRanks")).status, 200);
  assert.deepEqual(streaks(), [0, 0, 0], "on stage and off stage");
  await r.chat("u3", "cara", "back again");
  assert.equal(r.player("u3").lossStreak, 0);
  const kept = r.sql("SELECT dollars, bonus_points FROM profiles WHERE user_id = 'u3'");
  assert.deepEqual(kept, [{ dollars: 50, bonus_points: 2 }], "a rank reset keeps dollars and bonus");
  // A loss after the reset starts the run again at 1.
  await r.chat("u1", "alice", "!fight @bob");
  await r.chat("u2", "bob", "!accept");
  const duel = r.completed();
  const loser = duel.winnerId === "u1" ? "u2" : "u1";
  assert.deepEqual(r.sql("SELECT loss_streak FROM profiles WHERE user_id = ?", loser), [{ loss_streak: 1 }]);
  assert.equal(r.player(loser).lossStreak, 1);
});

test("a rank reset during an open duel clears the saved loss run too", async () => {
  const r = room();
  await r.saveAll("alice", "bob");
  await r.connectChat();
  await r.chat("u1", "alice", "!fight @bob");
  await r.chat("u2", "bob", "!accept");
  assert.ok(r.state().duels.some((d) => d.status === "active"));
  r.sql("UPDATE profiles SET loss_streak = 3 WHERE user_id = 'u1'");
  r.edit((s) => (must(s.players.find((p) => p.userId === "u1")).lossStreak = 3));
  assert.equal((await r.admin("resetRank", { userId: "u1" })).status, 200);
  assert.deepEqual(r.sql("SELECT loss_streak FROM profiles WHERE user_id = 'u1'"), [{ loss_streak: 0 }]);
  await r.chat("u1", "alice", "!strike");
  assert.equal(r.player("u1").lossStreak, 0);
});

test("restoreRank sets a fighter's stored rank, offline or active, and logs who did it", async () => {
  const r = room();
  await r.saveAll("alice", "bob");
  r.edit((s) => (s.players = s.players.filter((p) => p.userId !== "u1")));
  const restore = (payload: Extra) => r.admin("restoreRank", payload, { actorId: "1", actorName: "owner" });
  assert.equal((await restore({ userId: "u1", elo: 1016, wins: 3, losses: 3 })).status, 200);
  assert.equal((await restore({ userId: "u2", elo: 1042, wins: 5, losses: 1 })).status, 200);
  assert.deepEqual(ranks([await r.profile("u1"), await r.profile("u2")]), [1016, 3, 3, 1042, 5, 1]);
  assert.deepEqual(ranks([r.player("u2")]), [1042, 5, 1]);
  const bad = await restore({ userId: "u1", elo: 1016.5, wins: 3, losses: 3 });
  assert.deepEqual([bad.status, bad.body.reason], [400, "invalid_rank"]);
  assert.equal((await restore({ userId: "nobody", elo: 1000, wins: 0, losses: 0 })).body.reason, "profile_not_found");
  const logs = (await r.logs("command")).filter((x) => x.context?.action === "restoreRank").map((x) => x.message);
  assert.deepEqual(logs, ["owner restored rank 1042/5/1 -> u2", "owner restored rank 1016/3/3 -> u1"]);
});

test("rank history records every rank change, and restoreRank can go back to before a time", async () => {
  const r = room();
  await r.save("u1", "alice");
  r.sql("UPDATE profiles SET elo = 1106, wins = 14, losses = 9 WHERE user_id = ?", "u1");
  await sleep(5);
  const mark = Date.now();
  await sleep(5);
  await r.save("u1", "alice", { color: "#654321" });
  await r.admin("resetRank", { userId: "u1" });
  const history = async (user: string) => ranks((await r.call("/dev/ranks?user=" + user)).body);
  assert.deepEqual(await history("Alice"), [1000, 0, 0, 1106, 14, 9, 1000, 0, 0]);
  assert.deepEqual(await history("u1"), await history("alice"), "by login or by id");
  const restore = (payload: Extra) => r.admin("restoreRank", payload, { actorId: "1", actorName: "owner" });
  assert.equal((await restore({ userId: "u1", before: mark })).status, 200);
  const p = await r.profile("u1");
  assert.deepEqual([p.elo, p.wins, p.losses, p.color], [1106, 14, 9, "#654321"]);
  const none = await restore({ userId: "u1", before: 0 });
  assert.deepEqual([none.status, none.body.reason], [404, "no_rank_history"]);
  assert.equal((await r.call("/dev/ranks")).body.reason, "invalid_user");
});

test("rank history starts from the current ranks in a room that had fighters before it", async () => {
  const r = room();
  await r.save("u1", "alice");
  r.sql("UPDATE profiles SET elo = 1042, wins = 5, losses = 1 WHERE user_id = ?", "u1");
  for (const name of ["rank_log_insert", "rank_log_update"]) r.sql("DROP TRIGGER " + name);
  r.sql("DROP TABLE rank_log");
  const again = new ChannelRoom(r.ctx, asEnv({ INTERNAL_SECRET: SECRET }));
  const rows = again.ctx.storage.sql.exec("SELECT user_id, elo, wins, losses FROM rank_log").toArray();
  assert.deepEqual(rows, [{ user_id: "u1", elo: 1042, wins: 5, losses: 1 }]);
});

test("looks push: profile writes for viewers off the active list reach open overlays", async () => {
  const r = room();
  await r.saveAll("alice", "bob");
  r.sql("UPDATE profiles SET elo = 1300 WHERE user_id = ?", "u1");
  r.edit((s) => (s.players = s.players.filter((p) => p.userId !== "u1"))); // alice went quiet; bob is still listed
  const live = r.live();
  const looks = () => live.sent.filter((m) => m.type === "looks");
  await r.admin("resetRank", { userId: "u1" });
  await sleep(5);
  const pushed = looks().flatMap((m) => [Object.keys(m.looks), m.looks.alice.elo, m.looks.alice.color]);
  assert.deepEqual(pushed, [["alice"], 1000, "#123456"]);
  await r.admin("resetRank", { userId: "u2" });
  await sleep(5);
  assert.equal(looks().length, 1, "bob is on the active list, so the snapshot carries him");
  await r.admin("resetAllRanks");
  await sleep(5);
  assert.equal(looks().at(-1).reset, true);
  r.deleteProfile("u1");
  await sleep(5);
  assert.deepEqual(looks().at(-1).looks, { alice: null });
  const noRevision = live.sent.every((m) => m.type !== "looks" || !("revision" in m));
  assert.ok(noRevision, "a looks message is not a snapshot");
});

test("catalog, assets and dev routes answer inside the room; uploads validate", async () => {
  const r = room();
  assert.deepEqual((await r.call("/catalog")).body, []);
  assert.equal((await r.call("/asset/c-missing")).status, 404);
  assert.equal((await r.call("/asset")).body.usage.limit, 24);
  const bad = await r.post("/asset", {});
  assert.deepEqual([bad.status, bad.body.reason], [400, "invalid_label"]);
  const diag = (await r.call("/dev/diagnostics")).body;
  assert.deepEqual([diag.channel, diag.sockets], ["nesszerra", { live: 0 }]);
  const idle = { connected: false, source: "", status: "disconnected", subscriptionId: "", createdAt: 0 };
  assert.deepEqual(diag.chatStatus, { ...idle, lastNotificationAt: 0, lastRevocationReason: "", checkedAt: 0 });
  logRoomError(r, new Error("boom"), { path: "/x" });
  assert.equal((await r.logs())[0].message, "boom");
});

test("an alarm that fails outside its guarded steps is logged, and still thrown so the runtime retries it", async (t) => {
  const r = room();
  await r.call("/state");
  const read = t.mock.method(r, "readStoredState", () => {
    throw new Error("storage gone");
  });
  await assert.rejects(r.alarm(), /storage gone/);
  read.mock.restore();
  const [row] = await r.logs();
  assert.equal(row.message, "storage gone");
  assert.equal(JSON.stringify(row).includes("alarm:uncaught"), true);
});

test("AuthStore consume returns a value exactly once", async () => {
  const store = new AuthStore(fakeCtx(), asEnv({ INTERNAL_SECRET: SECRET }));
  const call = async (path: string, method: string, body?: unknown) => {
    const headers = { "X-Mini-Internal": SECRET, "Content-Type": "application/json" };
    const init = { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) };
    return (await store.fetch(new Request("https://auth" + path, init))).json();
  };
  await call("/entry?key=pair:abc", "POST", { value: { channel: "nesszerra" }, expires: Date.now() + 60_000 });
  const results = await Promise.all([call("/consume?key=pair:abc", "POST"), call("/consume?key=pair:abc", "POST")]);
  assert.deepEqual(results.filter(Boolean), [{ channel: "nesszerra" }]);
  await call("/entry?key=pair:old", "POST", { value: { channel: "nesszerra" }, expires: Date.now() + 5 });
  await sleep(10);
  assert.equal(await call("/consume?key=pair:old", "POST"), null);
  assert.equal(await call("/entry?key=pair:old", "GET"), null, "expired code is gone after consume");
});

test("bot quick duel: !fight settles it at once, but chat sees the result only after the stream shows it", async (t) => {
  const tw = fakeTwitch(t); // the bot's result line goes to Helix
  const r = await benchRoom(tw.env, { quick: true });
  await r.saveAll("alice", "bob");
  await r.reply("u1", "alice", "challenge", "bob");
  assert.equal(
    await r.reply("u2", "bob", "accept"),
    "Fight on: alice (1000) vs bob (1000)! Watch the stream for the winner.",
  );
  assert.equal(await r.reply("u2", "bob", "accept"), "bob, nobody has challenged you yet. Start one: !fight @name");
  // Until the overlay has played the duel (plus stream delay), every read shows the pre-fight numbers.
  const duel = r.completed();
  const wait = duel.revealAt - Date.now();
  assert.ok(wait > 6000 && wait < 40_000, "revealed after the replay and the stream delay");
  const before = await r.board();
  assert.deepEqual(ranks(before), [1000, 0, 0, 1000, 0, 0], "leaderboard holds the result back");
  assert.match(await r.reply("u2", "bob", "top"), /^Top 2: 1\. alice 1000 · 2\. bob 1000\./);
  assert.equal((await r.profile("u2")).wins, 0);
  assert.equal((await r.call("/looks?u=alice")).body.alice.elo, 1000);
  // The loser's knockout (hp 0, respawnAt) would name them, so public reads leave it out; so does a website save.
  const standing = before.every((p) => p.hp === 100 && !(p.respawnAt > Date.now()));
  assert.ok(standing, "leaderboard shows nobody knocked out");
  for (const id of ["u1", "u2"]) {
    const p = await r.profile(id);
    assert.ok(p.hp !== 0 && !(p.respawnAt > Date.now()), id);
  }
  const shown = ranks([(await r.save("u1", "alice")).body.profile]);
  assert.deepEqual(shown, [1000, 0, 0], "a save answers with the shown numbers");
  // A third viewer challenging either fighter hears the same thing, so the reply can't tell the winner from the loser.
  await r.save("u3", "cara");
  for (const target of ["alice", "bob"])
    assert.equal(
      await r.reply("u3", "cara", "challenge", target),
      `cara is in line to fight ${target}. The challenge goes out when the arena is ready (held 2 min). !decline leaves the line.`,
      target,
    );
  const clock = t.mock.method(Date, "now", () => duel.revealAt + 1);
  const after = await r.board();
  const tally = [after[0].wins, after.at(-1).losses, after[0].elo > 1000, after.at(-1).elo < 1000];
  assert.deepEqual(tally, [1, 1, true, true], "shown once the stream has shown it");
  const rank = after.findIndex((p) => p.username === "alice");
  assert.match(await r.reply("u1", "alice", "top"), new RegExp(`alice ${after[rank].elo}`));
  clock.mock.restore();
  // The result is saved, so the next command (which reloads the stored profile) keeps it. A flawless win adds 3 Elo.
  const [a, b] = r.sql("SELECT elo, wins, losses FROM profiles WHERE user_id IN ('u1', 'u2') ORDER BY user_id");
  assert.deepEqual([a.wins + b.wins, a.losses + b.losses, [2000, 2003].includes(a.elo + b.elo)], [1, 1, true]);
  assert.notEqual(a.elo, 1000);
  // Every command lands in the dev log with what came in, the game's decision and the reply.
  const log = (await r.logs("command")).filter((x) => x.context.action !== "save");
  const trail = ["challenge", "quick_duel", "challenge_not_found", "top", "queued", "queued", "top"];
  assert.deepEqual(log.map((x) => x.context.reason).reverse(), trail);
  const quick = log.find((x) => x.context.reason === "quick_duel");
  assert.match(quick.context.swings, /^([1-6][hxcm] ?)+$/);
  // The bot's account-age and live lookups have no Twitch stub here; any other warning fails the test.
  const warns = (await r.logs("warn")).filter((x) => !/account age lookup failed|live check failed/.test(x.message));
  assert.equal(warns.length, 0);
  // A result that didn't reach the stored profile is flagged.
  const state = r.state();
  must(state.players.find((p) => p.userId === "u1")).wins += 5;
  r.checkSavedProfiles(state, quick.context.duelId);
  assert.match((await r.logs("warn"))[0].message, /profile for alice not saved/);
});

test("!give: a receiver whose fighter is gone after the live check is refused, and the giver keeps the dollars", async (t) => {
  const sent: Loose[] = [];
  const AUTH = { idFromName: () => "auth", get: () => ({ fetch: async () => Response.json(null) }) };
  const r = await benchRoom({ AUTH, AUTH_SECRET: "test-auth-secret", TWITCH_CLIENT_ID: "cid" }, { quick: true });
  // No DEV_TOOLS_TOKEN here, so the live check awaits Helix; the stream answer removes the receiver's fighter mid-lookup.
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    if (url.startsWith("https://id.twitch.tv/oauth2/token"))
      return Response.json({ access_token: "app", expires_in: 3600 });
    if (url.includes("/helix/streams")) {
      r.sql("DELETE FROM profiles WHERE user_id = 'u2'");
      return Response.json({
        data: [{ id: "s9", type: "live", started_at: new Date().toISOString() }],
        pagination: {},
      });
    }
    if (url.endsWith("/helix/chat/messages")) {
      sent.push(JSON.parse(init.body as string));
      return Response.json({ data: [{ is_sent: true }] });
    }
    throw new Error("unexpected fetch " + url);
  });
  await r.saveAll("alice", "bob");
  r.sql("UPDATE profiles SET wins = 3, losses = 2, dollars = 100 WHERE user_id = 'u1'");
  assert.equal(await r.reply("u1", "alice", "give", "bob", { amount: "10" }), noRival("bob"));
  assert.equal(
    r.sql("SELECT dollars FROM profiles WHERE user_id = 'u1'")[0].dollars,
    100,
    "the giver keeps the dollars",
  );
});

test("!give: two gives at once from one wallet spend it once, and the loser is told what is left", async () => {
  const r = await benchRoom(DEV, { quick: true });
  await r.saveAll("alice", "bob", "cara");
  await r.devLive(true);
  r.sql("UPDATE profiles SET wins = 3, losses = 2, dollars = 100 WHERE user_id = 'u1'");
  const replies = await Promise.all([
    r.reply("u1", "alice", "give", "bob", { amount: "all" }),
    r.reply("u1", "alice", "give", "cara", { amount: "all" }),
  ]);
  assert.equal(replies.filter((x) => x.startsWith("@alice gave $100 to @")).length, 1);
  assert.equal(replies.filter((x) => x === "@alice, you only have $0.").length, 1);
  // !: SUM always gives one row
  assert.equal(r.sql("SELECT SUM(dollars) AS total FROM profiles")[0]!.total, 100);
});

test("storage: dollars and style dollars can't go negative, even by a direct write", async () => {
  const r = room({});
  await r.saveAll("alice");
  assert.throws(() => r.sql("UPDATE profiles SET dollars = -1 WHERE user_id = 'u1'"), /negative balance/);
  assert.throws(() => r.sql("UPDATE profiles SET style_dollars = -1 WHERE user_id = 'u1'"), /negative balance/);
  assert.equal(r.sql("SELECT dollars FROM profiles WHERE user_id = 'u1'")[0].dollars, 0);
});

test("storage: a room that starts on stored negative balances or an older profiles table ends with none negative", async () => {
  const sql = fakeSql();
  const start = () => new TestRoom(fakeCtx({ sql }), asEnv({ INTERNAL_SECRET: SECRET }));
  const r = start();
  await r.saveAll("alice", "bob");
  const money = () =>
    r.sql("SELECT dollars, style_dollars FROM profiles ORDER BY user_id").map((x) => [x.dollars, x.style_dollars]);
  r.sql("DROP TRIGGER profiles_money_nonneg_update");
  r.sql("UPDATE profiles SET dollars = -5, style_dollars = -7 WHERE user_id = 'u1'");
  r.sql("UPDATE profiles SET dollars = 9 WHERE user_id = 'u2'");
  for (const run of ["first start", "second start"]) {
    start();
    assert.deepEqual(
      money(),
      [
        [0, 0],
        [9, 0],
      ],
      run,
    );
  }
  assert.throws(() => r.sql("UPDATE profiles SET dollars = -1 WHERE user_id = 'u1'"), /negative balance/);
  assert.throws(
    () => r.sql("INSERT INTO profiles (user_id, username, display_name, dollars) VALUES ('u8', 'h', 'h', -1)"),
    /negative balance/,
  );
  // A table from before style dollars: the column is added before the triggers that name it.
  r.sql("DROP TRIGGER profiles_money_nonneg_update");
  r.sql("DROP TRIGGER profiles_money_nonneg_insert");
  r.sql("ALTER TABLE profiles DROP COLUMN style_dollars");
  start();
  assert.deepEqual(money(), [
    [0, 0],
    [9, 0],
  ]);
  assert.throws(() => r.sql("UPDATE profiles SET style_dollars = -1 WHERE user_id = 'u1'"), /negative balance/);
});

test("storage: a room with both balance triggers doesn't rescan profiles on each start", () => {
  const sql: FakeSql = fakeSql();
  const run = sql.exec.bind(sql);
  let clamps = 0;
  sql.exec = (query: string, ...params: SQLInputValue[]) => {
    if (query.startsWith("UPDATE profiles SET dollars = MAX(")) clamps++;
    return run(query, ...params);
  };
  const start = () => new TestRoom(fakeCtx({ sql }), asEnv({ INTERNAL_SECRET: SECRET }));
  start();
  assert.equal(clamps, 1, "a new room clamps once, before its triggers exist");
  start();
  start();
  assert.equal(clamps, 1, "starts with both triggers skip the clamp");
  // One trigger gone: the next start clamps again and recreates it.
  sql.exec("DROP TRIGGER profiles_money_nonneg_insert");
  sql.exec(
    "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses, last_seen, dollars) VALUES ('u9', 'n', 'n', '', '#ffffff', 'strike', 1000, 0, 0, 0, -4)",
  );
  start();
  assert.equal(clamps, 2);
  assert.deepEqual(sql.exec("SELECT dollars FROM profiles WHERE user_id = 'u9'").toArray(), [{ dollars: 0 }]);
  assert.throws(
    () =>
      sql.exec(
        "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses, last_seen, dollars) VALUES ('u8', 'h', 'h', '', '#ffffff', 'strike', 1000, 0, 0, 0, -1)",
      ),
    /negative balance/,
  );
});

test("alarm: a failing step doesn't stop a due duel's result line from posting", async (t) => {
  const tw = fakeTwitch(t);
  const r = await benchRoom(tw.env, { quick: true });
  await r.saveAll("alice", "bob");
  await r.reply("u1", "alice", "challenge", "bob");
  await r.reply("u2", "bob", "accept");
  const duel = r.completed();
  const advance = r.advance.bind(r);
  let failed = false;
  t.mock.method(r, "advance", (...args: Parameters<typeof advance>) => {
    if (!failed) {
      failed = true;
      throw new Error("forced alarm step failure");
    }
    return advance(...args);
  });
  t.mock.method(Date, "now", () => duel.revealAt + 1);
  tw.sent.length = 0;
  await r.alarm();
  assert.ok(failed, "the tick step ran and failed");
  assert.ok(
    tw.sent.some((m) => RESULT_LINE.test(String(m.message))),
    "the result line still posted",
  );
});

test("bot !rematch challenges the last opponent, saved with the profile; two !rematch start the duel", async (t) => {
  const r = await benchRoom({}, { quick: true });
  await r.saveAll("alice", "bob", "cara");
  const nobody = "alice, you have nobody to rematch yet. Start one: !fight @name";
  assert.equal(await r.reply("u1", "alice", "rematch"), nobody);
  await r.reply("u1", "alice", "challenge", "bob");
  assert.match(await r.reply("u2", "bob", "accept"), /^Fight on: alice \(\d+\) vs bob \(\d+\)!/);
  const rows = r.sql("SELECT user_id, last_opponent FROM profiles ORDER BY user_id");
  const opponents = rows.flatMap((x) => [x.user_id, x.last_opponent]);
  assert.deepEqual(opponents, ["u1", "u2", "u2", "u1", "u3", ""]);
  const cooling = /^Rematch in \d+ s! Catch your breath first\.$|^That fight is still playing on stream/;
  assert.match(await r.reply("u2", "bob", "rematch"), cooling);
  // A website save carries no opponent and must not clear it; the game state forgetting the players must not either.
  await r.save("u2", "bob", { color: "#445566" });
  r.edit((s) => {
    s.players = [];
    s.rematchLocks = [];
  });
  const realNow = Date.now;
  const clock = t.mock.method(Date, "now", () => realNow() + 60_000); // past the respawn and the stream reveal
  const named =
    "bob wants a rematch with @alice! @alice, type !rematch or !accept to fight, or !decline to back out within 60 s.";
  assert.equal(await r.reply("u2", "bob", "rematch", "cara"), named, "a name after !rematch is ignored");
  assert.equal(
    await r.reply("u3", "cara", "challenge", "alice"),
    "cara is in line to fight alice. The challenge goes out when the arena is ready (held 2 min). !decline leaves the line.",
  );
  // the Elo each had after their first duel
  const started = /^Fight on: bob \(\d+\) vs alice \(\d+\)! Watch the stream for the winner\.$/;
  assert.match(await r.reply("u1", "alice", "rematch"), started, "answering !rematch with !rematch starts it");
  clock.mock.restore();
  const logs = (await r.logs("command")).filter((x) => x.context.action !== "save");
  const reasons = logs.map((x) => x.context.reason).reverse();
  const want = ["no_previous_opponent", "challenge", "quick_duel", "rematch", "queued", "quick_duel"];
  assert.deepEqual(reasons.toSpliced(3, 1), want);
  assert.match(reasons[3], /^(rematch_cooldown|respawning)$/);
});

test("bot !ranks, !new, !fray, legacy hints and retired notices work even while duels are paused", async () => {
  const r = await benchRoom();
  const alice = (action: string, target = "") => r.reply("u1", "alice", action, target);
  // Nothing follows the link: Twitch would take it into the link.
  const helpLine = `PixFray duels: !fight @name, they answer !accept. Again? !rematch. Also: !daily !wallet !ranks !new !feedback. Gear up at ${SITE}`;
  assert.equal(await alice("help"), helpLine);
  const emptyTop = `The arena has no champions yet! Gear up at ${SITE} and win a duel.`;
  assert.equal(await alice("top"), emptyTop);
  assert.equal(await r.line("u1", "alice", "!top"), `Use !ranks instead of !top. ${emptyTop}`);
  assert.equal(await r.line("u1", "alice", "!elo"), "!elo is retired. Use !ranks for the leaderboard.");
  assert.equal(await r.line("u1", "alice", "!look"), `!look is retired. See your fighter on ${SITE}`);
  await r.saveAll("alice", "bob", "cara");
  r.sql("UPDATE profiles SET elo = 1040, wins = 3, losses = 1 WHERE user_id = 'u2'");
  r.sql("UPDATE profiles SET elo = 990, wins = 0, losses = 1 WHERE user_id = 'u3'");
  const top = `Top 3: 1. bob 1040 · 2. alice 1000 · 3. cara 990. Full list: ${SITE}#ranks`;
  assert.equal(await alice("top"), top);
  assert.equal(await r.line("u1", "alice", "!top"), `Use !ranks instead of !top. ${top}`);
  const release = `PixFray ${LATEST_RELEASE.version}: ${LATEST_RELEASE.name}. Every change: https://test.example/changelog/`;
  assert.equal(await alice("changelog"), release);
  assert.equal(await r.line("u1", "alice", "!changelog"), `!changelog is now !new. ${release}`);
  assert.equal((await r.logs("command"))[0].context.reason, "changelog");
});

test("!daily and !checkin share exactly one SQL award per live stream in both orders", async () => {
  const hint = "!checkin is now !daily. ";
  for (const words of [
    ["!checkin", "!daily"],
    ["!DAILY", "!CHECKIN"],
  ]) {
    const r = await benchRoom(DEV, { quick: true });
    await r.saveAll("alice");
    await r.cfg({ enabled: false });
    await r.devLive(true, "s1");
    const reward = `@alice checked in! +1 point, 1 point to spend at ${SITE}#upgrades`;
    const claimed = "@alice, you already checked in this stream (1-stream streak). Come back next stream!";
    for (const [i, word] of words.entries()) {
      const out = await r.say("u1", "alice", word);
      const reply = (word.toLowerCase() === "!checkin" ? hint : "") + (i === 0 ? reward : claimed);
      assert.deepEqual(out.replies, [reply], word);
      assert.equal(out.reply, reply);
      assert.deepEqual(r.sql("SELECT bonus_points, checkins, streak, last_stream FROM profiles"), [
        { bonus_points: 1, checkins: 1, streak: 1, last_stream: "dev-s1" },
      ]);
    }
    assert.deepEqual(
      (await r.logs("command")).slice(0, 2).map((x) => x.context.reason),
      ["already_checked_in", "checked_in"],
    );
  }
});

test("!checkin prefixes missing-fighter and offline replies; !daily stays clean", async () => {
  const r = await benchRoom(DEV, { quick: true });
  const hint = "!checkin is now !daily. ";
  assert.equal(await r.line("u1", "alice", "!checkin"), hint + noFighter("alice"));
  assert.equal(await r.line("u1", "alice", "!daily"), noFighter("alice"));
  await r.saveAll("alice");
  await r.devLive(false);
  const offline = "Check-ins open while nesszerra is live. See you next stream!";
  assert.equal(await r.line("u1", "alice", "!checkin"), hint + offline);
  assert.equal(await r.line("u1", "alice", "!daily"), offline);
  assert.equal(r.sql("SELECT checkins FROM profiles")[0].checkins, 0);
});

test("!checkin prefixes the Twitch failure reply without awarding points", async (t) => {
  const fake = helixRoom(t, true);
  const r = fake.r;
  assert.ok(r instanceof BotRoom);
  await r.connectChat("sub-bot");
  await r.saveAll("alice");
  fake.helix = () => new Response("down", { status: 503 });
  const error = "Couldn't reach Twitch to check the stream. Try again in a minute!";
  assert.equal(await r.line("u1", "alice", "!checkin"), "!checkin is now !daily. " + error);
  assert.equal(await r.line("u1", "alice", "!daily"), error);
  assert.deepEqual(r.sql("SELECT bonus_points, checkins FROM profiles"), [{ bonus_points: 0, checkins: 0 }]);
});

test("saved custom !checkin still wins, but both daily words reject new custom saves", async () => {
  const r = await benchRoom(DEV, { quick: true });
  await r.saveAll("alice");
  await r.devLive(true, "s1");
  r.sql(
    "INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES (?, ?, ?, ?)",
    "!checkin",
    "custom check-in ${count visits}",
    1,
    "mod",
  );
  const row = r.sql("SELECT * FROM bot_commands");
  assert.equal(await r.line("u1", "alice", "!checkin"), "custom check-in 1");
  assert.deepEqual(r.sql("SELECT * FROM bot_commands"), row);
  assert.equal(r.sql("SELECT value FROM bot_counters WHERE name = 'visits'")[0].value, 1);
  assert.equal(r.sql("SELECT checkins FROM profiles")[0].checkins, 0);
  for (const name of ["!checkin", "!daily"]) {
    assert.equal((await r.admin("saveCommand", { name, reply: "new reply" }, OWNER)).body.error, "command_name_taken");
  }
  assert.match(await r.line("u1", "alice", "!daily"), /^@alice checked in!/);
  assert.equal(r.sql("SELECT checkins FROM profiles")[0].checkins, 1);
  assert.equal(
    (await r.admin("saveCommand", { name: "!visit", oldName: "!checkin", reply: row[0].reply }, OWNER)).body.ok,
    true,
  );
  assert.equal(await r.line("u1", "alice", "!visit"), "custom check-in 2");
  assert.match(await r.line("u1", "alice", "!checkin"), /^!checkin is now !daily\. @alice, you already checked in/);
});

test("fake chat preserves a saved custom !checkin without granting a daily reward", async () => {
  const r = room(DEV, { quick: true });
  await r.saveAll("alice");
  await r.devLive(true, "s1");
  r.sql(
    "INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES (?, ?, ?, ?)",
    "!checkin",
    "custom check-in",
    1,
    "mod",
  );
  const out = (await r.devChat("u1", "alice", "!CHECKIN")).body;
  assert.deepEqual(out.replies, ["custom check-in"]);
  assert.equal(r.sql("SELECT checkins FROM profiles")[0].checkins, 0);
  const daily = (await r.devChat("u1", "alice", "!daily")).body;
  assert.equal(daily.reason, "checked_in");
  assert.match(daily.reply, /^@alice checked in!/);
  assert.equal(r.sql("SELECT checkins FROM profiles")[0].checkins, 1);
});

test("fake chat accepts both daily words, preserves reward JSON and offline test mode", async () => {
  for (const words of [
    ["!checkin", "!daily"],
    ["!DAILY", "!CHECKIN"],
  ]) {
    const r = room(DEV, { quick: true });
    const hint = "!checkin is now !daily. ";
    assert.equal((await r.devChat("u1", "alice", "!checkin")).body.reason, "no_fighter");
    await r.saveAll("alice");
    await r.devLive(false);
    for (const word of words) {
      const out = (await r.devChat("u1", "alice", word)).body;
      assert.deepEqual(out, {
        reason: "not_live",
        reply:
          (word.toLowerCase() === "!checkin" ? hint : "") +
          "Check-ins open while nesszerra is live. See you next stream!",
      });
    }
    await r.post("/checkin-test", { on: true, by: "Mod" });
    for (const word of words) {
      const out = (await r.devChat("u1", "alice", word)).body;
      const prefix = word.toLowerCase() === "!checkin" ? hint : "";
      assert.equal(out.reason, "checked_in");
      assert.deepEqual([out.test, out.points, out.streak, out.total, out.unspent], [true, 1, 1, 1, 1]);
      assert.equal(out.reply, prefix + "[Test, not saved] @alice would check in! +1 point, 1 point to spend.");
      assert.equal(r.sql("SELECT checkins FROM profiles")[0].checkins, 0);
      assert.equal(r.sql("SELECT COUNT(*) AS n FROM streams")[0].n, 0);
    }
    await r.devLive(true, "s1");
    for (const [i, word] of words.entries()) {
      const out = (await r.devChat("u1", "alice", word)).body;
      const prefix = word.toLowerCase() === "!checkin" ? hint : "";
      assert.equal(out.reason, i === 0 ? "checked_in" : "already_checked_in");
      assert.equal(out.streak, 1);
      if (i === 0) {
        assert.deepEqual([out.points, out.milestone, out.freeMiss, out.total, out.unspent], [1, false, false, 1, 1]);
        assert.equal(out.reply, prefix + "@alice checked in! +1 point, 1 point to spend.");
      } else
        assert.equal(
          out.reply,
          prefix + "@alice, you already checked in this stream (1-stream streak). Come back next stream!",
        );
      assert.deepEqual(r.sql("SELECT bonus_points, checkins, streak FROM profiles"), [
        { bonus_points: 1, checkins: 1, streak: 1 },
      ]);
    }
  }
});

test("daily words obey subscription, bot-off and the ordinary reply budget", async () => {
  const r = await benchRoom(DEV, { quick: true });
  await r.saveAll("alice");
  await r.devLive(true, "s1");
  for (const word of ["!daily", "!checkin"]) {
    assert.equal((await r.say("u1", "alice", word, { sub: "old-sub" })).reason, "unknown_subscription");
  }
  await r.cfg({ botEnabled: false });
  for (const word of ["!daily", "!checkin"]) {
    assert.equal((await r.say("u1", "alice", word)).reason, "bot_off");
  }
  assert.equal(r.sql("SELECT checkins FROM profiles")[0].checkins, 0);
  await r.cfg({ botEnabled: true });
  for (let i = 0; i < 13; i++) await r.line("u2", "bob", "!daily");
  const out = await r.say("u1", "alice", "!checkin");
  assert.equal(out.replies.length, 1);
  assert.match(out.reply, /^!checkin is now !daily\. @alice checked in!/);
  assert.equal((await r.say("u1", "alice", "!daily")).reason, "reply_limit");
  assert.equal(must(r.botReplies).length, 14);
  assert.equal(r.sql("SELECT checkins FROM profiles")[0].checkins, 1);
});

test("long legacy daily reward keeps its hint and final link below 480 characters", async () => {
  const r = await benchRoom(DEV, { quick: true });
  await r.saveAll("alice", "bob");
  await r.devLive(true, "s1");
  await r.line("u1", "alice", "!daily");
  r.sql("UPDATE profiles SET streak = 364, bonus_points = 999989 WHERE user_id = 'u1'");
  await r.devLive(true, "s2");
  await r.line("u2", "bob", "!daily");
  await r.devLive(true, "s3");
  const name = "a".repeat(25);
  const out = await r.say("u1", name, "!checkin");
  const reply = `!checkin is now !daily. @${name} checked in, 365 streams in a row! +11 points with a streak bonus (free miss used), 1000000 points to spend at ${SITE}#upgrades`;
  assert.deepEqual(out.replies, [reply]);
  assert.ok(reply.length <= 480, `${reply.length} characters`);
});

test("!top hints once and runs the ranks action once", async () => {
  const r = await benchRoom(DEV, { quick: true });
  await r.saveAll("alice", "bob");
  const canonical = await r.line("u1", "alice", "!ranks");
  assert.match(canonical, /^Top 2: /);
  const legacy = await r.say("u1", "alice", "!top");
  assert.deepEqual(legacy.replies, [`Use !ranks instead of !top. ${canonical}`]);
  assert.equal(legacy.replies[0].match(/Use !ranks/g)?.length, 1);
  const topLogs = (await r.logs("command")).filter((x) => x.context.action === "top");
  assert.equal(topLogs.length, 2);
  assert.ok(topLogs.every((x) => x.context.reason === "top"));
});

test("retired commands give one notice and no old output, with and without targets", async () => {
  const r = await benchRoom(DEV, { quick: true });
  await r.saveAll("alice", "bob");
  const notices: [string, string][] = [
    ["!elo", "!elo is retired. Use !ranks for the leaderboard."],
    ["!pet", `!pet is retired. See your fighter on ${SITE}`],
    ["!stats", `!stats is retired. See your fighter on ${SITE}`],
    ["!look", `!look is retired. See your fighter on ${SITE}`],
  ];
  const oldOutput = /Elo, rank|\(rare\)|points unspent|has no pet yet|pick your fighter here|change your look here/;
  for (const [word, notice] of notices) {
    for (const line of [word, `${word} @bob`, `${word.toUpperCase()} @nobody`]) {
      const out = await r.say("u1", "alice", line);
      assert.deepEqual(out.replies, [notice], line);
      assert.equal(out.reply, notice, line);
      assert.doesNotMatch(out.reply, oldOutput, line);
    }
  }
  assert.equal((await r.say("u9", "nofighter", "!pet")).reply, `!pet is retired. See your fighter on ${SITE}`);
  assert.equal((await r.profile("u1")).pet, "");
  assert.equal((await r.profile("u1")).upgrades.points, 0);
});

test("retired notices obey subscription, bot-off and the ordinary reply budget", async () => {
  const r = await benchRoom(DEV, { quick: true });
  await r.saveAll("alice", "bob");
  const words = ["!pet", "!stats", "!look", "!elo"];
  for (const word of words) {
    assert.equal((await r.say("u1", "alice", word, { sub: "old-sub" })).reason, "unknown_subscription", word);
  }
  await r.cfg({ botEnabled: false });
  for (const word of words) {
    assert.equal((await r.say("u1", "alice", word)).reason, "bot_off", word);
    assert.equal((await r.say("u1", "alice", `${word} @bob`)).reason, "bot_off", word);
  }
  await r.cfg({ botEnabled: true });
  for (let i = 0; i < 14; i++) assert.notEqual(await r.line("u2", "bob", "!ranks"), "");
  const capped = await r.say("u1", "alice", "!pet");
  assert.deepEqual([capped.reason, capped.reply, capped.replies], ["reply_limit", "", []]);
  assert.equal(must(r.botReplies).length, 14);
  r.botReplies = [];
  assert.equal(await r.line("u1", "alice", "!pet"), `!pet is retired. See your fighter on ${SITE}`);
});

test("custom rows win over legacy and retired words; retired names stay free", async () => {
  const r = await benchRoom(DEV, { quick: true });
  await r.saveAll("alice", "bob");
  for (const word of ["!pet", "!stats", "!look", "!elo"]) {
    const saved = await r.admin("saveCommand", { name: word, reply: `custom ${word}` }, OWNER);
    assert.equal(saved.body.ok, true, word);
    for (const line of [word, `${word} @bob`]) {
      r.commandCooldowns?.clear();
      assert.equal(await r.line("u1", "alice", line), `custom ${word}`, line);
    }
  }
  for (const name of ["!checkin", "!changelog", "!top", "!daily", "!new", "!ranks"]) {
    assert.equal((await r.admin("saveCommand", { name, reply: "x" }, OWNER)).body.error, "command_name_taken", name);
  }
  for (const [name, reply] of [
    ["!top", "custom top"],
    ["!changelog", "custom changelog"],
  ] as [string, string][]) {
    r.sql("INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES (?, ?, ?, ?)", name, reply, 1, "mod");
    r.commandCooldowns?.clear();
    assert.equal(await r.line("u1", "alice", name), reply, name);
  }
});

test("fake chat matches current, legacy and retired bot behavior", async () => {
  const r = room(DEV, { quick: true });
  await r.saveAll("alice", "bob");
  const release = `PixFray ${LATEST_RELEASE.version}: ${LATEST_RELEASE.name}. Every change: the changelog on the PixFray site`;
  assert.equal((await r.devChat("u1", "alice", "!new")).body.reply, release);
  assert.equal((await r.devChat("u1", "alice", "!changelog")).body.reply, `!changelog is now !new. ${release}`);
  const ranks = (await r.devChat("u1", "alice", "!ranks")).body.reply;
  assert.equal((await r.devChat("u1", "alice", "!top")).body.reply, `Use !ranks instead of !top. ${ranks}`);
  for (const [word, notice] of [
    ["!elo", "!elo is retired. Use !ranks for the leaderboard."],
    ["!pet", "!pet is retired. See your fighter on the PixFray site"],
    ["!stats", "!stats is retired. See your fighter on the PixFray site"],
    ["!look", "!look is retired. See your fighter on the PixFray site"],
  ] as [string, string][]) {
    for (const line of [word, `${word} @bob`]) {
      const out = (await r.devChat("u1", "alice", line)).body;
      assert.deepEqual(out.replies, [notice], line);
      assert.equal(out.reply, notice, line);
    }
  }
  r.sql(
    "INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES (?, ?, ?, ?)",
    "!pet",
    "custom pet",
    1,
    "mod",
  );
  assert.equal((await r.devChat("u1", "alice", "!pet @bob")).body.reply, "custom pet");
});

test("legacy hints keep every reply under 480 characters", async () => {
  const r = await benchRoom(DEV, { quick: true });
  const long = "a".repeat(25);
  await r.saveAll("alice", "bob", "cara", "dan");
  await r.save("u5", "erin");
  r.sql("UPDATE profiles SET display_name = ?", long);
  const top = await r.say("u1", "alice", "!top");
  assert.equal(top.replies.length, 1);
  assert.ok(top.reply.startsWith("Use !ranks instead of !top. "), top.reply);
  assert.ok(top.reply.length <= 480, `${top.reply.length} characters`);
  const release = await r.say("u1", "alice", "!changelog");
  assert.equal(release.replies.length, 1);
  assert.ok(release.reply.startsWith("!changelog is now !new. "), release.reply);
  assert.ok(release.reply.length <= 480, `${release.reply.length} characters`);
  const checkin = await r.say("u1", "alice", "!checkin");
  assert.ok(checkin.reply.length <= 480, `${checkin.reply.length} characters`);
});

test("!daily: once per stream while live, streaks with one free miss a week, milestone bonus; points survive a rank reset", async () => {
  const r = await benchRoom(DEV, { quick: true });
  const say = (id: string, login: string) => r.reply(id, login, "checkin");
  assert.equal(await say("u1", "alice"), noFighter("alice"));
  await r.saveAll("alice", "bob");
  assert.deepEqual((await r.devLive(false)).body, { ok: true, live: false, streamId: "" });
  assert.equal(await say("u1", "alice"), "Check-ins open while nesszerra is live. See you next stream!");
  await r.devLive(true, "s1");
  const first = `@alice checked in! +1 point, 1 point to spend at ${SITE}#upgrades`;
  assert.equal(await say("u1", "alice"), first);
  const again = "@alice, you already checked in this stream (1-stream streak). Come back next stream!";
  assert.equal(await say("u1", "alice"), again);
  // Alice misses s4: the free miss keeps her streak. Missing s6 too, within the week, starts it over.
  for (const [stream, who, want] of [
    ["s2", ["u1", "alice"], "checked in, 2 streams in a row! +1 point, 2 points to spend at "],
    ["s3", ["u1", "alice"], "checked in, 3 streams in a row! +2 points with a streak bonus, 4 points to spend at "],
    ["s4", ["u2", "bob"], ""],
    ["s5", ["u1", "alice"], "checked in, 4 streams in a row! +1 point (free miss used), 5 points to spend at "],
    ["s6", ["u2", "bob"], ""],
    ["s7", ["u1", "alice"], "@alice checked in! +1 point, 6 points to spend at "],
  ] satisfies [string, [string, string], string][]) {
    await r.devLive(true, stream);
    const reply = await say(...who);
    assert.ok(reply.includes(want), stream + ": " + reply);
  }
  let p = await r.profile("u1");
  assert.deepEqual([p.bonus, p.checkins, p.streak, p.upgrades.points, p.upgrades.fromCheckins], [6, 5, 1, 6, 6]);
  assert.equal(r.player("u1").bonus, 6, "the next duel counts the new points");
  assert.equal((await r.logs("command"))[0].context.reason, "checked_in");
  // The points are spendable, and a rank reset keeps them.
  r.sql("UPDATE profiles SET wins = 3 WHERE user_id = 'u1'");
  const saved = (await r.save("u1", "alice", { stats: { power: 8, guard: 1 } })).body.profile;
  assert.deepEqual([saved.bonus, saved.checkins, saved.streak], [6, 5, 1], "the save answer keeps the streak");
  assert.equal((await r.save("u1", "alice", { stats: { power: 8, guard: 2 } })).body.error, "invalid_upgrades");
  await r.admin("resetRank", { userId: "u1" });
  p = await r.profile("u1");
  assert.deepEqual([p.wins, p.bonus, p.upgrades.points], [0, 6, 6]);
  // Mods tune it: no points per check-in and no streak bonus still count the streak. maxStatLevel takes 1 to 200.
  for (const patch of [{ checkinPoints: 4 }, { streakBonus: "yes" }, { maxStatLevel: 0 }, { maxStatLevel: 2.5 }]) {
    const key = Object.keys(patch)[0];
    assert.equal((await r.cfg(patch)).body.error, "invalid_config_" + key, key);
  }
  assert.equal((await r.cfg({ checkinPoints: 0, streakBonus: false })).status, 200);
  await r.devLive(true, "s8");
  assert.equal(await say("u1", "alice"), "@alice checked in, 2 streams in a row!", "no points, none to spend");
  // Long streaks give more at each milestone: +2 at 60 and +3 at 100.
  assert.equal((await r.cfg({ streakBonus: true })).status, 200);
  r.sql("UPDATE profiles SET streak = 59 WHERE user_id = 'u1'");
  await r.devLive(true, "s9");
  const sixty = "@alice checked in, 60 streams in a row! +2 points with a streak bonus.";
  assert.equal(await say("u1", "alice"), sixty);
  r.sql("UPDATE profiles SET streak = 99 WHERE user_id = 'u1'");
  await r.devLive(true, "s10");
  const hundred = "@alice checked in, 100 streams in a row! +3 points with a streak bonus, 2 points to spend at ";
  assert.equal(await say("u1", "alice"), `${hundred}${SITE}#upgrades`, "the link ends the line");
  assert.equal((await r.cfg({ maxStatLevel: 24 })).status, 200);
  assert.equal((await r.profile("u1")).upgrades.maxLevel, 24);
});

test("dollars: paid once per finished duel and hidden until the stream shows it; mod gifts; !wallet; !give and its limits", async (t) => {
  const tw = fakeTwitch(t);
  const r = await benchRoom({ ...DEV, ...tw.env }, { quick: true });
  // The bot's replies share one 30 s window (18 lines); this test sends more than that, so each command starts a fresh window.
  const quiet = () => {
    r.botReplies = [];
  };
  await r.saveAll("alice", "bob", "cara");
  const give = (target: string, amount?: string, [id, login] = ["u3", "cara"]) => (
    quiet(),
    r.reply(id, login, "give", target, amount === undefined ? {} : { amount })
  );
  const dollars = () =>
    Object.fromEntries(r.sql("SELECT username, dollars FROM profiles").map((x) => [x.username, x.dollars]));
  await r.reply("u1", "alice", "challenge", "bob");
  await r.reply("u2", "bob", "accept");
  const duel = r.completed();
  const [win, lose] = duel.winnerId === "u1" ? ["alice", "bob"] : ["bob", "alice"];
  const winId = win === "alice" ? "u1" : "u2";
  const paid = dollars();
  assert.deepEqual([paid[win], paid[lose], duel.paid], [5, 3, true], "paid in the same transaction as the result");
  // Until the stream has shown the fight, !wallet and the website show the old balance.
  const wallet = await r.reply("u1", "alice", "wallet");
  assert.equal(wallet, "@alice: $0 PixFray dollars, 0 upgrade points, 0-stream streak.");
  assert.equal((await r.profile("u1")).dollars, 0);
  const point = { stats: { power: 1, guard: 0, luck: 0 } };
  const early = (await r.save(winId, win, point)).body.error;
  assert.equal(early, "invalid_upgrades", "a save cannot spend (or reveal) a win the stream has not shown");
  const clock = t.mock.method(Date, "now", () => duel.revealAt + 1);
  assert.equal((await r.save(winId, win, point)).body.profile.stats.power, 1, "the point is spendable once shown");
  assert.equal(
    await r.reply(winId, win, "wallet"),
    `@${win}: $5 PixFray dollars (#1 richest here), 1 upgrade point, 0-stream streak.`,
  );
  r.advance("nesszerra", { type: "tick" }, Date.now());
  assert.deepEqual([dollars()[win], dollars()[lose]], [5, 3], "never paid twice");
  const loseId = winId === "u1" ? "u2" : "u1";
  assert.match(
    await r.reply(loseId, lose, "wallet"),
    /^@\w+: \$3 PixFray dollars \(#2 richest here\), /,
    "the loser is second",
  );
  clock.mock.restore();
  // A website save and a rank reset keep dollars.
  assert.equal((await r.save("u3", "cara")).body.profile.dollars, 0);
  const gift = (username: string, amount: number) => r.admin("giftDollars", { username, amount }, { actorName: "Mod" });
  const g = (await gift("@Cara", 50)).body;
  assert.deepEqual([g.ok, g.username, g.amount, g.dollars], [true, "cara", 50, 50]);
  for (const n of [0, 10_001]) assert.equal((await gift("cara", n)).body.error, "invalid_amount", `${n}`);
  assert.equal((await gift("nobody", 5)).status, 404);
  assert.equal((await gift("cara", -80)).body.dollars, 0, "taking back never goes below 0");
  await gift("cara", 50);
  assert.match((await r.logs("command"))[0].message, /^Mod gift 50 -> cara$/);
  await r.admin("resetRank", { userId: "u3" });
  assert.equal((await r.save("u3", "cara")).body.profile.dollars, 50, "a rank reset and a save keep dollars");
  // !give: usage, targets and the live check come first.
  assert.equal(await give("alice"), "Give who, and how much? Type !give @name 10, or !give @name all");
  assert.equal(await give("nobody", "5"), noRival("nobody"));
  assert.equal(await give("cara", "5"), "@cara, you can't give dollars to yourself!");
  assert.equal(await give("alice", "5", ["u9", "zed"]), noFighter("zed"));
  await r.devLive(false);
  assert.equal(await give("alice", "5"), "Giving opens while nesszerra is live. See you next stream!");
  await r.devLive(true, "s1");
  assert.equal(await give("alice", "5"), "@cara, finish 5 duels before giving dollars. You have 0 so far.");
  r.sql("UPDATE profiles SET wins = 3, losses = 2 WHERE user_id = 'u3'");
  assert.equal(await give("alice", "60"), "@cara, you only have $50.");
  const before = dollars().alice;
  assert.equal(await give("alice", "$30"), "@cara gave $30 to @alice. You have $20 left.");
  assert.deepEqual([dollars().cara, dollars().alice], [20, before + 30]);
  await gift("cara", 200);
  // No limit per stream: $220 in one stream, then "all" gives the rest.
  assert.equal(await give("alice", "190"), "@cara gave $190 to @alice. You have $30 left.");
  assert.equal(await give("alice", "ALL"), "@cara gave $30 to @alice. You have $0 left.");
  assert.equal(await give("alice", "all"), "@cara, you only have $0.", "nothing left to give");
  await gift("cara", 150);
  await r.devLive(true, "s2");
  const fresh = await give("bob", "10");
  assert.equal(fresh, "@cara gave $10 to @bob. You have $140 left.");
  const log = await r.logs("command");
  assert.deepEqual([log[0].context.reason, log[0].context.amount], ["given", 10]);
  // The dev chat (test site) answers like the bot would, once the room is off real chat (it refuses one that is on).
  await r.disconnect();
  const dev = async (text: string) => (quiet(), (await r.devChat("u3", "cara", text)).body.reply);
  assert.equal(
    await dev("!wallet"),
    "@cara: $140 PixFray dollars (#2 richest here), 3 upgrade points, 0-stream streak.",
  );
  assert.equal(await dev("!pay @bob 5"), "@cara gave $5 to @bob. You have $135 left.");
  // A wallet at the $1,000,000 cap: a gift that wouldn't fit is refused, and nobody loses dollars.
  await r.devLive(true, "s3");
  r.sql("UPDATE profiles SET dollars = 999990 WHERE user_id = 'u2'");
  assert.equal(await dev("!pay @bob 20"), "@bob can hold only $10 more.");
  assert.deepEqual([dollars().cara, dollars().bob], [135, 999990]);
  assert.equal(await dev("!pay @bob 10"), "@cara gave $10 to @bob. You have $125 left.");
  assert.equal(await dev("!pay @bob 1"), "@bob already holds the most dollars a fighter can.");
  await r.connectChat("sub-bot");
  // Mods tune it or turn !give off; payouts follow the config.
  assert.equal((await r.cfg({ winDollars: 101 })).body.error, "invalid_config_winDollars");
  assert.equal((await r.cfg({ giveEnabled: "no" })).body.error, "invalid_config_giveEnabled");
  assert.equal((await r.cfg({ giveEnabled: false, winDollars: 0, lossDollars: 1 })).status, 200);
  assert.equal(await give("bob", "5"), "Giving dollars is off on this channel.");
  await r.save("u4", "dan"); // alice and bob's duel is still hidden from chat
  await r.reply("u3", "cara", "challenge", "dan");
  await r.reply("u4", "dan", "accept");
  const second = must(r.state().duels.findLast((d) => d.status === "completed"));
  assert.deepEqual(Object.values(must(second.payout)), [1], "no win payout at 0; the loser gets 1");
});

test("!checkin asks Twitch whether the channel is live, keeps the answer a minute, and says try again when Twitch fails", async (t) => {
  const fake = helixRoom(t, true);
  const { calls } = fake;
  const r = fake.r as BotRoom;
  await r.connectChat("sub-bot");
  fake.helix = () => new Response("down", { status: 503 });
  const say = (id: string, login: string) => r.reply(id, login, "checkin");
  await r.saveAll("alice", "bob");
  assert.equal(await say("u1", "alice"), "Couldn't reach Twitch to check the stream. Try again in a minute!");
  assert.equal((await r.profile("u1")).bonus, 0);
  assert.equal((await r.devLive(true)).status, 404, "no pretend streams without the dev token");
  fake.helix = () => Response.json({ data: [{ id: "4242", type: "live", started_at: "2026-10-04T10:00:00Z" }] });
  assert.ok((await say("u1", "alice")).includes("@alice checked in! +1 point"));
  assert.match(await say("u2", "bob"), /^@bob checked in/);
  const lookups = calls.filter((u) => u.includes("/helix/streams?user_login=nesszerra")).length;
  assert.equal(lookups, 3, "the failed lookup was retried once and not cached; the live answer is");
  assert.equal(must(r.sql("SELECT stream_id FROM streams")[0]).stream_id, "4242");
});

test("!checkin rides out a single Twitch 5xx: the lookup is retried once", async (t) => {
  const fake = helixRoom(t, true);
  const r = fake.r as BotRoom;
  await r.connectChat("sub-bot");
  let first = true;
  fake.helix = () => {
    if (first) return ((first = false), new Response("origin error", { status: 520 }));
    return Response.json({ data: [{ id: "4343", type: "live", started_at: "2026-10-04T10:00:00Z" }] });
  };
  await r.saveAll("alice");
  assert.ok((await r.reply("u1", "alice", "checkin")).includes("@alice checked in! +1 point"));
  const lookups = fake.calls.filter((u) => u.includes("/helix/streams?user_login=nesszerra")).length;
  assert.equal(lookups, 2);
});

test("/looks returns saved looks by login for the overlay: saved profiles only, at most 20 logins", async () => {
  const r = room();
  await r.save("u1", "Alice", { avatar: "toon-ghoul", color: "#112233" });
  const looks = (await r.call("/looks?u=alice,nobody,bad%20name,ALICE")).body;
  const blank = { hat: "", pet: "", petTier: "", recolor: "", petColor: "", accessory: "", trail: "", winEffect: "" };
  const alice = { avatar: "toon-ghoul", color: "#112233", ...blank, taunt: "", title: "", displayName: "Alice" };
  assert.deepEqual(looks, { alice: { ...alice, elo: 1000 } });
  assert.deepEqual((await r.call("/looks")).body, {});
  for (let i = 0; i < 25; i++) await r.save("x" + i, "v" + i);
  const many = (await r.call("/looks?u=" + Array.from({ length: 25 }, (_, i) => "v" + i).join(","))).body;
  assert.equal(Object.keys(many).length, 20);
});

test("account age: looked up once per fighter; a duel with an account under 7 days old is just for fun", async () => {
  const r = room({ ...DEV, TWITCH_CLIENT_ID: "cid" }, { quick: true });
  const age: Record<string, number> = { b1: Date.now() - 400 * 86_400_000, b2: Date.now() - 2 * 86_400_000 };
  const looked: string[] = [];
  r.lookupAccount = async (id) => {
    looked.push(id);
    if (id === "b3") throw new Error("helix down");
    return age[id] ?? 0;
  };
  for (const n of ["1", "2", "3"]) await r.save("b" + n, "testbot_" + "abc"[Number(n) - 1]);
  await r.devChat("b1", "testbot_a", "!challenge @testbot_b");
  const fight = (await r.devChat("b2", "testbot_b", "!accept")).body;
  assert.equal(fight.reason, "quick_duel");
  assert.ok(fight.reply.endsWith("Just for fun (a Twitch account under 7 days old): no Elo or dollars."), fight.reply);
  const records = r.sql("SELECT wins, losses, dollars FROM profiles").map((p) => p.wins + p.losses + p.dollars);
  assert.deepEqual(records, [0, 0, 0]);
  await r.devChat("b1", "testbot_a", "hi");
  assert.deepEqual(looked, ["b1", "b2"], "a known age is not looked up again");
  assert.equal((await r.devChat("b3", "testbot_c", "hi")).status, 200, "a failed lookup does not block chat");
  await r.devChat("b3", "testbot_c", "hi again");
  assert.deepEqual(looked, ["b1", "b2", "b3"], "a failed lookup waits an hour before retrying");
});

/** Runs `open` with a fake WebSocketPair. Node's Response can't build a 101, so the upgrade's own throw is ignored. */
async function withFakePair(open: () => Promise<unknown>) {
  const saved = workerGlobals.WebSocketPair;
  workerGlobals.WebSocketPair = class {
    declare 0: unknown;
    declare 1: FakeSocket;
    constructor() {
      this[0] = {};
      this[1] = fakeSocket(null, "live");
    }
  };
  try {
    await open().catch(() => {});
  } finally {
    workerGlobals.WebSocketPair = saved;
  }
}

test("overlay sockets: one network is capped; a full room drops the oldest viewer socket, never an overlay", async () => {
  const upgrade = (target: TestRoom, ip: string) => {
    const headers = { Upgrade: "websocket", "X-Mini-Client-Ip": ip };
    return target.upgrade(new Request("https://room/live", { headers }), "live", "nesszerra");
  };
  const r = room();
  r.ctx.acceptWebSocket(fakeSocket(null, "live"), ["live", "ip:198.51.100.7", "overlay"]); // the streamer's OBS, first in
  for (let i = 1; i < 16; i++) r.ctx.acceptWebSocket(fakeSocket(null, "live"), ["live", "ip:198.51.100.7"]);
  assert.equal((await upgrade(r, "198.51.100.7")).status, 429);
  for (let i = 16; i < 200; i++) r.ctx.acceptWebSocket(fakeSocket(null, "live"), ["live", "ip:203.0.113." + i]);
  // as: every socket this room accepted is a fakeSocket, which records how it was closed
  const [obs, oldestViewer] = r.ctx.sockets as FakeSocket[];
  await withFakePair(() => upgrade(r, "192.0.2.1")); // the eviction happens before the 101
  assert.deepEqual([must(obs).closed, must(oldestViewer).closed], [null, [1013, "room full"]], "the overlay stays");
  assert.ok(must(r.ctx.sockets.at(-1)).tags.includes("ip:192.0.2.1"), "the new socket is tagged with its network");
});

test("overlay sockets: IPv6 addresses in one /64 count as one network; IPv4 is unchanged", async () => {
  const upgrade = (target: TestRoom, ip: string) => {
    const headers = { Upgrade: "websocket", "X-Mini-Client-Ip": ip };
    return target.upgrade(new Request("https://room/live", { headers }), "live", "nesszerra");
  };
  for (const [ip, key] of [
    ["2001:db8:1:2::1", "2001:db8:1:2::/64"],
    ["2001:0DB8:0001:0002:ffff:aaaa:bbbb:cccc", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["fe80::1%eth0", "fe80:0:0:0::/64"],
    ["::ffff:192.0.2.5", "192.0.2.5"],
    ["198.51.100.7", "198.51.100.7"],
    ["not-an-ip", "not-an-ip"],
    ["1:2:3:4:5:6:7:8:9", "1:2:3:4:5:6:7:8:9"],
  ])
    assert.equal(clientNetwork(must(ip)), key, ip);
  const r = room();
  // 15 sockets from one address, then one from another address in the same /64: the 16th fits, the 17th is refused.
  for (let i = 1; i < 16; i++) r.ctx.acceptWebSocket(fakeSocket(null, "live"), ["live", "ip:2001:db8:1:2::/64"]);
  await withFakePair(() => upgrade(r, "2001:db8:1:2::beef"));
  assert.ok(must(r.ctx.sockets.at(-1)).tags.includes("ip:2001:db8:1:2::/64"), "tagged with its /64");
  assert.equal((await upgrade(r, "2001:db8:1:2:aaaa:bbbb:cccc:dddd")).status, 429, "another address in the /64");
  await withFakePair(() => upgrade(r, "2001:db8:1:3::1")); // the next /64 is another network
  assert.ok(must(r.ctx.sockets.at(-1)).tags.includes("ip:2001:db8:1:3::/64"));
});

test("a stranger's role=overlay sockets cannot fill a room: only 8 are protected, the rest drop like viewers", async () => {
  // Strangers fill all 200 slots with role=overlay sockets, two per network so the per-network cap is not hit.
  const full = room();
  for (let i = 0; i < 200; i++) await withFakePair(() => upgradeAt(full, "203.0.113." + (i % 100), true));
  const sockets = full.ctx.sockets as FakeSocket[];
  assert.equal(sockets.length, 200, "the strangers' sockets all connected");
  const protectedSockets = sockets.filter((ws) => ws.tags.includes("overlay"));
  assert.equal(protectedSockets.length, 8, "only the first 8 role=overlay sockets are protected");
  assert.deepEqual(
    sockets.slice(0, 8).map((ws) => ws.tags.includes("overlay")),
    Array(8).fill(true),
    "the protected ones are the first 8",
  );
  // A viewer still gets in: the oldest unprotected socket (the 9th) is dropped for it.
  await withFakePair(() => upgradeAt(full, "192.0.2.9", false));
  assert.equal(full.ctx.sockets.length, 201, "the viewer connected");
  assert.deepEqual(sockets[8]?.closed, [1013, "room full"], "the first unprotected socket was dropped");
  assert.ok(must(full.ctx.sockets.at(-1)).tags.includes("ip:192.0.2.9"), "the viewer is tagged with its network");
  // A stranger's role=overlay socket is also let in as an ordinary one, dropping the next unprotected socket.
  await withFakePair(() => upgradeAt(full, "192.0.2.10", true));
  assert.equal(full.ctx.sockets.length, 202, "the extra overlay connected");
  assert.deepEqual(sockets[9]?.closed, [1013, "room full"], "the next unprotected socket was dropped");
  assert.equal(must(full.ctx.sockets.at(-1)).tags.includes("overlay"), false, "the extra overlay is not protected");
  // The 8 protected sockets are never closed.
  assert.ok(
    protectedSockets.every((ws) => ws.closed === null),
    "protected overlays stay open",
  );
});

function upgradeAt(target: TestRoom, ip: string, overlay: boolean) {
  const headers = { Upgrade: "websocket", "X-Mini-Client-Ip": ip };
  return target.upgrade(new Request("https://room/live", { headers }), "live", "nesszerra", overlay);
}

test("overlay sockets opened with role=overlay are counted for the admin setup checklist", async () => {
  const r = room();
  assert.equal((await r.adminView()).overlays, 0);
  const headers = { Upgrade: "websocket", "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  for (const path of ["/live?role=overlay", "/live"])
    await withFakePair(() => r.fetch(new Request("https://room" + path, { headers })));
  const overlayTags = r.ctx.sockets.map((s) => s.tags.includes("overlay"));
  assert.deepEqual(overlayTags, [true, false]);
  assert.equal((await r.adminView()).overlays, 1);
  assert.ok(readSteps(r).firstOverlayAt > 0, "the owner page's sign-up steps see that an overlay connected");
});

test("profiles save upgrades and hats within the points and unlocks the saved wins allow", async () => {
  const r = room();
  await r.save("u1", "alice");
  assert.equal((await r.save("u1", "alice", { stats: { power: 1 } })).body.error, "invalid_upgrades");
  assert.equal((await r.save("u1", "alice", { hat: "crown" })).body.error, "hat_locked");
  assert.equal((await r.save("u1", "alice", { hat: "sombrero" })).status, 400);
  // Six wins, in the database and in the live game state (duels keep the two in step).
  r.sql("UPDATE profiles SET wins = 6 WHERE user_id = 'u1'");
  r.edit((s) => (must(s.players.find((p) => p.userId === "u1")).wins = 6));
  const build = { power: 2, luck: 1, crit: 1, dodge: 1, counter: 1 }; // 6 points, every new stat stored
  const saved = await r.save("u1", "alice", { stats: build, hat: "tophat" });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.profile.stats, fullStats(build));
  const got = await r.profile("u1");
  assert.deepEqual([got.hat, got.stats, got.upgrades.points], ["tophat", fullStats(build), 6]);
  const stored = r.sql("SELECT crit, dodge, counter FROM profiles WHERE user_id = 'u1'");
  assert.deepEqual(stored, [{ crit: 1, dodge: 1, counter: 1 }]);
  assert.equal(got.upgrades.hats.find((h: { id: string }) => h.id === "tophat").unlocked, true);
  // Leaving stats and hat out keeps them.
  assert.equal((await r.save("u1", "alice", { color: "#654321" })).body.profile.hat, "tophat");
  assert.equal((await r.profile("u1")).stats.counter, 1);
  // Overlays get the hat with the player.
  const state = (await r.call("/state")).body;
  assert.equal(state.players.find((p: { userId: string }) => p.userId === "u1")?.hat, "tophat");
});

test("snapshots carry the deploy build id and the announce setting so open overlays follow them", () => {
  const r = room({ CF_VERSION_METADATA: { id: "build-42" } });
  const snap = r.publicState(r.state());
  assert.deepEqual([snap.build, snap.config.announce], ["build-42", "off"]);
  assert.equal(room().publicState(createInitialState("nesszerra")).build, "");
});

test("the chat bubbles switch: on by default, a saved off reaches the next overlay snapshot", async () => {
  const r = room();
  assert.equal(r.publicState(r.state()).config.overlayBubbles, true);
  assert.equal((await r.admin("config", { patch: { overlayBubbles: false } }, OWNER)).body.ok, true);
  assert.equal(r.state().config.overlayBubbles, false, "stored");
  assert.equal((await r.call("/state")).body.config.overlayBubbles, false, "the overlay snapshot carries it");
});

test("the hit effects and duel sounds switches: their defaults and a saved value reach the overlay snapshot", async () => {
  const r = room();
  assert.equal(r.publicState(r.state()).config.overlayFx, true, "effects show until the channel says otherwise");
  assert.equal(r.publicState(r.state()).config.overlaySound, false, "sounds stay opt-in");
  assert.equal((await r.admin("config", { patch: { overlayFx: false, overlaySound: true } }, OWNER)).body.ok, true);
  assert.equal(r.state().config.overlayFx, false, "stored");
  assert.equal(r.state().config.overlaySound, true, "stored");
  const sent = (await r.call("/state")).body.config;
  assert.equal(sent.overlayFx, false, "the overlay snapshot carries the effects switch");
  assert.equal(sent.overlaySound, true, "and the sounds switch");
});

test("pets: tier boosts, added after the upgrade cap", () => {
  const none = { power: 0, guard: 0, luck: 0 };
  for (const [tier, stat, stat2, want] of [
    ["common", "power", undefined, { ...none, power: 1 }],
    ["rare", "luck", undefined, { ...none, luck: 2 }],
    ["epic", "guard", "power", { power: 1, guard: 2, luck: 0 }],
    ["epic", "guard", "guard", { ...none, guard: 2 }], // an epic second stat must differ
    ["legendary", undefined, undefined, {}], // a legendary boosts what it rolled
    ["mythic", "power", undefined, none],
  ] satisfies [string, string | undefined, string | undefined, Parameters<typeof fullStats>[0]][])
    assert.deepEqual(tierBoost(tier, stat, stat2), fullStats(want), `${tier} ${stat} ${stat2}`);
  const rolled = tierBoost("legendary", undefined, undefined, ["crit", "dodge", "luck", "vitality"]);
  assert.deepEqual(rolled, fullStats({ luck: 1, crit: 1, dodge: 1, vitality: 1 }));
  assert.equal(PETS.length, 14);
  assert.equal(petOf("p-gone", ""), null, "a deleted upload is no pet");
  assert.deepEqual(must(petOf("p-blob-1a2b3c", "rare:power:")).boost, fullStats({ power: 2, guard: 0, luck: 0 }));
  // 8 power at 8 points stays 8 before the pet, then the fox's +2 goes past the per-stat cap.
  const boosted = effectiveStats({ power: 8 }, { wins: 8 }, tierBoost("rare", "power"));
  assert.deepEqual(boosted, fullStats({ power: 10, guard: 0, luck: 0 }));
  assert.deepEqual(effectiveStats({ power: 8 }, { wins: 3 }, null), fullStats({ power: 3, guard: 0, luck: 0 }));
});

test("shop: buy pets and hats with shown dollars, equip on save, custom pet uploads and deletes", async () => {
  const r = await benchRoom(DEV, { quick: true });
  await r.saveAll("alice", "bob");
  const gift = (username: string, amount: number) => r.admin("giftDollars", { username, amount });
  // The catalog: built-ins with the config prices, and the hat price per win.
  const catalog = (await r.call("/pets")).body;
  assert.equal(catalog.pets.length, 14);
  const fox = { id: "fox", label: "Fox", tier: "rare", boost: fullStats({ power: 2, guard: 0, luck: 0 }), price: 60 };
  const listed = catalog.pets.find((p: { id: string }) => p.id === "fox");
  assert.deepEqual(listed, { ...fox, custom: false });
  assert.equal(catalog.hatPricePerWin, 3);
  // Buying: identity, unknown items, money.
  assert.equal((await r.post("/shop", { userId: "u2", kind: "pet", id: "fox" }, "u1")).status, 403);
  assert.equal((await r.shop("u9", "pet", "fox")).body.error, "no_fighter");
  assert.equal((await r.shop("u1", "pet", "unicorn")).body.error, "unknown_item");
  const poor = await r.shop("u1", "pet", "fox");
  assert.deepEqual([poor.status, poor.body.error, poor.body.price, poor.body.dollars], [409, "not_enough", 60, 0]);
  await gift("alice", 250);
  const { ok, price, dollars, owned } = (await r.shop("u1", "pet", "fox")).body;
  assert.deepEqual([ok, price, dollars, owned.pets, owned.hats, owned.slots], [true, 60, 190, ["fox"], [], 1]);
  assert.equal((await r.shop("u1", "pet", "fox")).body.error, "owned");
  // Hats: free ones are already unlocked; locked ones cost wins x hatPricePerWin; 0 turns hat sales off.
  assert.equal((await r.shop("u1", "hat", "cap")).body.error, "already_unlocked");
  assert.equal((await r.shop("u1", "hat", "wizard")).body.price, 9);
  assert.equal((await r.save("u1", "alice", { hat: "tophat" })).body.error, "hat_locked");
  const hat = (await r.save("u1", "alice", { hat: "wizard" })).body.profile.hat;
  assert.equal(hat, "wizard", "a bought hat saves before its wins");
  assert.equal((await r.cfg({ petPriceRare: 0 })).body.error, "invalid_config_petPriceRare");
  assert.equal((await r.cfg({ hatPricePerWin: 0 })).status, 200);
  assert.equal((await r.shop("u1", "hat", "crown")).body.error, "hats_not_for_sale");
  // Equip: only owned pets; the profile, the game state and /looks carry it.
  const petNotice = `!pet is retired. See your fighter on ${SITE}`;
  assert.equal(await r.line("u1", "alice", "!pet"), petNotice);
  assert.equal((await r.save("u1", "alice", { pet: "wolf" })).body.error, "pet_locked");
  assert.equal((await r.save("u1", "alice", { pet: 7 })).body.error, "invalid_profile");
  const saved = (await r.save("u1", "alice", { pet: "fox" })).body.profile;
  assert.deepEqual([saved.pet, saved.petTier, saved.petBoost, saved.dollars], ["fox", "rare", fox.boost, 181]);
  const { pets, hats } = (await r.profile("u1")).owned;
  assert.deepEqual({ pets, hats }, { pets: ["fox"], hats: ["wizard"] });
  assert.equal(r.player("u1").petBoost.power, 2, "duels count the boost");
  const looks = (await r.call("/looks?u=alice")).body.alice;
  assert.deepEqual([looks.pet, looks.petTier], ["fox", "rare"]);
  const kept = (await r.save("u1", "alice", { avatar: "toon-ghoul" })).body.profile.pet;
  assert.equal(kept, "fox", "a save without pet keeps it");
  assert.equal(await r.line("u1", "alice", "!pet @alice"), petNotice);
  assert.equal(await r.line("u1", "alice", "!pet @nobody"), petNotice);
  await r.disconnect(); // fake chat refuses a room on real chat
  assert.equal(
    (await r.devChat("u2", "bob", "!pet @alice")).body.reply,
    "!pet is retired. See your fighter on the PixFray site",
  );
  await r.connectChat("sub-bot");
  // A duel's result write keeps the pet (upsertProfile from the game state).
  await r.reply("u1", "alice", "challenge", "bob");
  await r.reply("u2", "bob", "accept");
  assert.ok(r.state().duels.some((d) => d.status === "completed"));
  assert.equal(must(r.sql("SELECT pet FROM profiles WHERE user_id = 'u1'")[0]).pet, "fox");
  // Custom pets: checked uploads, priced by tier; deleting one takes it off fighters and owners.
  const blob = { label: "Blob", tier: "epic", stat: "luck", stat2: "guard", createdBy: "mod1" };
  const upload = (body: Extra) => r.post("/pets", { ...blob, image: b64(makePng(32, 32)), ...body });
  const text = b64(Buffer.from("not a png at all, just some text that is long enough to read"));
  for (const [body, reason] of [
    [{ stat2: "luck" }, "invalid_stat"],
    [{ tier: "mythic" }, "invalid_tier"],
    [{ image: b64(makePng(65, 32)) }, "image_dimensions"],
    [{ image: text }, "not_png"],
  ] satisfies [Extra, string][])
    assert.equal((await upload(body)).body.reason, reason, reason);
  const item = (await upload({})).body.item;
  assert.match(item.id, /^p-blob-[0-9a-f]{6}$/);
  const [boost, url] = [fullStats({ power: 0, guard: 1, luck: 2 }), "/api/pets/nesszerra/" + item.id];
  assert.deepEqual([item.tier, item.boost, item.price, item.url], ["epic", boost, 140, url]);
  const headers = { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  const png = await r.fetch(new Request("https://room/pets/" + item.id, { headers }));
  assert.equal(png.headers.get("content-type"), "image/png");
  await gift("bob", 500);
  assert.equal((await r.shop("u2", "pet", item.id)).body.price, 140);
  assert.equal((await r.save("u2", "bob", { pet: item.id })).body.profile.petTier, "epic");
  assert.equal(await r.line("u2", "bob", "!pet"), petNotice);
  assert.equal((await r.call("/pets/" + item.id, { method: "DELETE" })).body.ok, true);
  const bob = await r.profile("u2");
  assert.deepEqual([bob.pet, bob.owned.pets], ["", []]);
  assert.equal(r.player("u2").pet, "");
  assert.equal((await r.call("/pets/" + item.id, { method: "DELETE" })).status, 404);
  // A deleted profile takes its purchases with it.
  await r.admin("removePlayer", { userId: "u1" });
  assert.equal(must(r.sql("SELECT COUNT(*) AS n FROM owned_items WHERE user_id = 'u1'")[0]).n, 0);
});

test("cosmetics and builds: the shop list, buying, wearing, build slots with their own loadout, duels keep them", async () => {
  const r = room({}, { quick: true });
  await r.saveAll("alice", "bob");
  const buy = (kind: string, id: string, price?: number) => r.shop("u1", kind, id, { price });
  // The public list: every kind with the config price, and the build slot prices.
  const shop = (await r.call("/shop")).body;
  assert.equal(shop.pets.length, 14);
  assert.deepEqual(Object.keys(shop.items), ["recolor", "petcolor", "accessory", "trail", "effect", "taunt", "title"]);
  const flames = shop.items.trail.find((x: { id: string }) => x.id === "flames");
  assert.deepEqual(flames, { id: "flames", label: "Flames", price: 40 });
  assert.deepEqual(shop.slots, { max: 5, prices: [60, 120, 120, 120] });
  // Buying: unknown ids, money, owned.
  assert.equal((await buy("accessory", "jetpack")).body.error, "unknown_item");
  assert.equal((await buy("trail", "flames")).body.error, "not_enough");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  // The page sends the price it showed; after a mod's change the buy is refused with the new price.
  const stale = await buy("trail", "flames", 100);
  assert.deepEqual([stale.status, stale.body.error, stale.body.price], [409, "price_changed", 40]);
  assert.deepEqual((({ price, dollars }) => [price, dollars])((await buy("trail", "flames", 40)).body), [40, 1960]);
  assert.equal((await buy("trail", "flames")).status, 409);
  const items = { recolor: "crimson", petcolor: "gold", accessory: "cape", effect: "fireworks", taunt: "gg" };
  for (const [kind, id] of Object.entries({ ...items, title: "legend" }))
    assert.equal((await buy(kind, id)).body.ok, true, kind);
  // Wearing: only bought ones; "" takes one off; left out keeps it.
  assert.equal((await r.save("u1", "alice", { accessory: "glasses" })).body.error, "item_locked");
  assert.equal((await r.save("u1", "alice", { title: "Supreme Leader" })).body.error, "invalid_profile");
  const gear = { recolor: "crimson", petColor: "gold", accessory: "cape", trail: "flames" };
  const worn = { ...gear, winEffect: "fireworks", taunt: "gg", title: "legend" };
  let p = (await r.save("u1", "alice", worn)).body.profile;
  assert.deepEqual(Object.fromEntries(Object.keys(worn).map((k) => [k, p[k]])), worn);
  const kept = (await r.save("u1", "alice", { avatar: "toon-ghoul" })).body.profile.trail;
  assert.equal(kept, "flames", "a save without cosmetics keeps them");
  assert.equal((await r.save("u1", "alice", { title: "" })).body.profile.title, "");
  await r.save("u1", "alice", { title: "legend" });
  const looks = (await r.call("/looks?u=alice")).body.alice;
  const shown = ["crimson", "cape", "flames", "fireworks", "gg", "legend"];
  assert.deepEqual([looks.recolor, looks.accessory, looks.trail, looks.winEffect, looks.taunt, looks.title], shown);
  assert.equal(r.player("u1").trail, "flames", "the overlay state carries them");
  // Build slots: 1 free, the 2nd costs 60, then 120 each, up to 5.
  assert.equal((await r.save("u1", "alice", { build: 1 })).body.error, "invalid_build");
  const slot = (await buy("slot", "")).body;
  assert.deepEqual([slot.price, slot.owned.slots], [60, 2]);
  // Slot 1 keeps its own character, stats and cosmetics; slot 0 is untouched.
  const loadout = { build: 1, avatar: "soldier", stats: { power: 0, guard: 0, luck: 0 }, recolor: "", trail: "" };
  p = (await r.save("u1", "alice", { ...loadout, title: "legend" })).body.profile;
  assert.deepEqual([p.build, p.avatar, p.recolor, p.trail], [1, "soldier", "", ""]);
  let prof = await r.profile("u1");
  const [b0, b1] = prof.builds;
  const slots = [1, 2, "player", "flames", "soldier", ""];
  assert.deepEqual([prof.build, prof.builds.length, b0.avatar, b0.trail, b1.avatar, b1.trail], slots);
  // Switching back = saving slot 0's loadout to slot 0.
  p = (await r.save("u1", "alice", { ...b0, build: 0 })).body.profile;
  assert.deepEqual([p.build, p.avatar, p.trail], [0, "player", "flames"]);
  for (const price of [120, 120, 120]) assert.equal((await buy("slot", "")).body.price, price);
  assert.equal((await buy("slot", "")).body.error, "max_slots");
  prof = await r.profile("u1");
  assert.deepEqual([prof.owned.slots, prof.builds.length, prof.builds[2]], [5, 5, null]);
  // A build saved with an uploaded pet that was deleted since loads with no pet.
  const gone = JSON.stringify({ ...prof.builds[0], pet: "c-gone-abc123" });
  r.sql("INSERT INTO builds (user_id, slot, data) VALUES ('u1', 2, ?)", gone);
  prof = await r.profile("u1");
  assert.deepEqual([prof.builds[2].pet, prof.builds[2].trail], ["", "flames"]);
  // A duel's result write keeps the cosmetics; a removed fighter loses builds and purchases.
  await r.connectChat();
  await r.chat("u1", "alice", "!fight @bob");
  await r.chat("u2", "bob", "!accept");
  assert.ok(r.state().duels.some((d) => d.status === "completed"));
  const [row] = r.sql("SELECT trail, title, build FROM profiles WHERE user_id = 'u1'");
  assert.deepEqual(row, { trail: "flames", title: "legend", build: 0 });
  await r.admin("removePlayer", { userId: "u1" });
  assert.equal(must(r.sql("SELECT COUNT(*) AS n FROM builds WHERE user_id = 'u1'")[0]).n, 0);
});

test("comeback sync: a website save keeps the stored loss run, and the run never reaches the snapshot, leaderboard or profile", async () => {
  const r = room();
  await r.save("u1", "alice");
  r.sql("UPDATE profiles SET loss_streak = 3 WHERE user_id = 'u1'");
  assert.equal((await r.save("u1", "alice", { color: "#654321" })).status, 200);
  assert.equal(must(r.sql("SELECT loss_streak FROM profiles WHERE user_id = 'u1'")[0]).loss_streak, 3);
  r.edit((s) => (must(s.players.find((p) => p.userId === "u1")).lossStreak = 3));
  const snap = r.publicState(r.state());
  assert.ok(snap.players.length > 0);
  assert.ok(
    snap.players.every((p: object) => !("lossStreak" in p)),
    "players are sent without lossStreak",
  );
  assert.equal(r.player("u1").lossStreak, 3, "the server still has it");
  for (const ranked of [...(await r.board()), ...(await r.board(true))])
    assert.ok(!("lossStreak" in ranked), "the leaderboard leaves it out");
  assert.ok(!("lossStreak" in (await r.profile("u1"))), "the viewer page's profile leaves it out");
});

test("a save after the fighter left the arena keeps its stored rank and record", async () => {
  const r = room();
  await r.save("u1", "alice");
  r.sql("UPDATE profiles SET elo = 1106, wins = 14, losses = 9 WHERE user_id = 'u1'");
  r.edit((s) => (s.players = s.players.filter((p) => p.userId !== "u1")));
  assert.equal((await r.save("u1", "alice", { color: "#654321" })).status, 200);
  const [row] = r.sql("SELECT elo, wins, losses, color FROM profiles WHERE user_id = 'u1'");
  assert.deepEqual(row, { elo: 1106, wins: 14, losses: 9, color: "#654321" });
  const fighter = r.player("u1");
  assert.deepEqual([fighter.elo, fighter.wins, fighter.losses], [1106, 14, 9]);
});

test("owner log: a save lands as a command row; a refusal, from the room or from the Worker, as a warn row", async () => {
  const r = room();
  await r.save("u1", "alice");
  const saved = (await r.logs("command"))[0];
  assert.deepEqual([saved.message, saved.context.reason], ["alice saved profile", "saved"]);
  assert.equal((await r.save("u1", "alice", { accessory: "glasses" })).body.error, "item_locked");
  const refused = (await r.logs("warn"))[0];
  assert.equal(refused.message, "alice profile not saved: item_locked");
  const who = { channel: "nesszerra", action: "save", userId: "u1", user: "alice" };
  assert.deepEqual(refused.context, { ...who, reason: "item_locked" });
  const message = "bob profile not saved: unknown_character";
  const context = { reason: "unknown_character" };
  await r.post("/dev/log", { source: "warn", message, context });
  const row = (await r.logs("warn"))[0];
  assert.deepEqual([row.source, row.message, row.context], ["warn", message, context]);
});

// BOT_DEBUG: the bot account (u9 pixbot) plays back. The Worker forwards the subscription's bot id and a mod flag.
class BotRoom extends TestRoom {
  #lines = 0;
  botOrigin = "https://staging.example";
  /** Posts a chat line as the bot's EventSub delivery; resolves to the room's JSON reply (reply, replies, reason). */
  say = async (id: string, login: string, text: string, { mod = false, sub = "sub-bot" } = {}) => {
    const n = ++this.#lines;
    const delivery = { messageId: "d" + n, messageType: "notification", bot: true, botId: "u9", timestamp: Date.now() };
    const event = { broadcaster_user_id: "owner1", broadcaster_user_login: "nesszerra", ...chatter(id, login), mod };
    const subscription = { id: sub, status: "enabled" };
    const body = { ...delivery, subscription, event: { ...event, message_id: "dm" + n, message: { text } } };
    return (await this.post("/eventsub?origin=" + encodeURIComponent(this.botOrigin), body)).body;
  };
  /** The bot's reply text to one chat line. */
  line = async (id: string, login: string, text: string, opts: { mod?: boolean; sub?: string } = {}): Promise<string> =>
    (await this.say(id, login, text, opts)).reply;
  /** A command as a chat line: the bot's word for the action, then an optional @target and amount. Resolves to the reply. */
  reply = (
    id: string,
    login: string,
    action: string,
    target = "",
    { amount = "" }: { amount?: string | number } = {},
  ) =>
    this.line(
      id,
      login,
      [BOT_WORDS[action as keyof typeof BOT_WORDS], target && "@" + target, amount].filter(Boolean).join(" "),
    );
}

const newBotRoom = (env: Extra = {}) =>
  new BotRoom(fakeCtx(), asEnv({ INTERNAL_SECRET: SECRET, CHAT_BOT: "1", ...env }));
/** A bot room for tests that read the bot's replies: test-site origin, chat connected, quick duels as in room(). */
async function benchRoom(env: Extra = {}, { quick = false } = {}) {
  const r = newBotRoom({ ...env });
  r.botOrigin = "https://test.example";
  if (!quick) r.writeState({ ...createInitialState("nesszerra"), config: { ...defaultConfig(), quickDuel: false } });
  await r.connectChat("sub-bot");
  return r;
}
/** A bot room with the dev tools on: saves the given fighters, then connects the bot's chat subscription. */
async function botRoom(env: Extra, ...logins: string[]) {
  const r = newBotRoom({ ...DEV, ...env });
  await r.saveAll(...logins);
  await r.connectChat("sub-bot");
  return r;
}

test("chat bot: commands by the channel names get a reply; chat, other commands and other subscriptions get none", async () => {
  const r = await botRoom({}, "alice", "bob");
  assert.match(await r.line("u1", "alice", "!fray"), /staging\.example\/\?channel=nesszerra/);
  assert.equal(await r.line("u1", "alice", "!discord"), "", "another bot's command");
  const old = await r.line("u1", "alice", "!fray", { sub: "sub-old" });
  assert.equal(old, "", "a subscription the room no longer uses");
  assert.match(await r.line("u1", "alice", "!challenge @bob"), /bob/);
  await r.say("u2", "bob", "!ACCEPT");
  const settled = r.state().duels.some((d) => d.status === "completed");
  assert.ok(settled, "a quick duel through the bot");
  // Command replies stop BOT_RESERVED_LINES (4) short of the 18-line cap; 3 were sent above.
  const replies = [];
  for (let i = 0; i < 20; i++) replies.push(await r.line("u1", "alice", "!ranks"));
  assert.equal(replies.filter(Boolean).length, 11);
});

test("chat bot: a notification confirms a pending subscription", async () => {
  const r = room({ CHAT_BOT: "1" }, { quick: true });
  await r.connectChat("sub-bot", "webhook_callback_verification_pending");
  // A delivery without a bot id, subscription status or origin.
  const event = { ...chatter("u1", "alice"), message_id: "x1", message: { text: "!ranks" } };
  const delivery = { messageId: "p1", messageType: "notification", bot: true, timestamp: Date.now() };
  const reply = (await r.post("/eventsub", { ...delivery, subscription: { id: "sub-bot" }, event })).body.reply;
  assert.ok(reply);
  assert.equal(r.state().chat.connected, true);
});

test("style dollars: buy hats, cosmetics and build slots before dollars, never pets; !give can't move them; private like dollars", async () => {
  const r = await benchRoom(DEV, { quick: true });
  await r.saveAll("alice", "bob");
  const style = (userId: string, amount: number) => r.post("/dev-style", { userId, amount });
  const buy = async (kind: string, id = "") => {
    const { status, body } = await r.shop("u1", kind, id);
    return [status, body.error || body.reason, body.price, body.dollars, body.styleDollars];
  };
  assert.equal((await style("u9", 100)).status, 404, "no fighter, no style dollars");
  assert.equal((await style("u1", 100)).body.styleDollars, 100);
  assert.deepEqual(await buy("pet", "fox"), [409, "not_enough", 60, 0, 100], "style dollars never buy a pet");
  assert.deepEqual(await buy("hat", "wizard"), [200, "bought", 9, 0, 91]);
  assert.deepEqual(await buy("trail", "flames"), [200, "bought", 40, 0, 51]);
  assert.deepEqual(await buy("slot"), [409, "not_enough", 60, 0, 51], "$51 style is $9 short of a slot");
  await r.admin("giftDollars", { username: "alice", amount: 20 });
  assert.deepEqual(await buy("slot"), [200, "bought", 60, 11, 0], "style dollars first, then $9 of dollars");
  assert.deepEqual(await buy("pet", "fox"), [409, "not_enough", 60, 11, 0]);
  assert.equal((await style("u1", 30)).body.styleDollars, 30);
  const profile = await r.profile("u1");
  assert.deepEqual([profile.dollars, profile.styleDollars], [11, 30]);
  const wallet = await r.reply("u1", "alice", "wallet");
  assert.equal(
    wallet,
    "@alice: $11 PixFray dollars (#1 richest here), $30 style dollars, 0 upgrade points, 0-stream streak.",
  );
  assert.equal(await r.reply("u2", "bob", "wallet"), "@bob: $0 PixFray dollars, 0 upgrade points, 0-stream streak.");
  const balances = (await r.board()).map((p) => ["dollars", "styleDollars"].filter((k) => k in p));
  assert.deepEqual(balances, [[], []], "the public board shows neither balance");
  assert.equal((await r.board(true)).find((p) => p.userId === "u1").styleDollars, 30);
  // !give (and !pay) move dollars only: $11 is all alice can give, and her style dollars stay.
  await r.devLive(true, "s1");
  r.sql("UPDATE profiles SET wins = 3, losses = 2 WHERE user_id = 'u1'");
  assert.equal(await r.reply("u1", "alice", "give", "bob", { amount: "20" }), "@alice, you only have $11.");
  const given = await r.reply("u1", "alice", "give", "bob", { amount: "11" });
  assert.equal(given, "@alice gave $11 to @bob. You have $0 left.");
  const rows = r.sql("SELECT username, dollars, style_dollars FROM profiles ORDER BY username");
  const settled = rows.flatMap((x) => [x.username, x.dollars, x.style_dollars]);
  assert.deepEqual(settled, ["alice", 0, 30, "bob", 11, 0]);
  assert.equal((await style("u1", -1000)).body.styleDollars, 0, "taking style dollars back stops at 0");
});

test("chat bot: text commands from the admin page answer in chat, with counters, cooldowns and protected names", async () => {
  const r = await botRoom({});
  const admin = (action: string, payload: Extra) => r.admin(action, payload, OWNER);
  const save = (name: string, reply: string) => admin("saveCommand", { name, reply });
  assert.equal((await save("sens", "0.14 3600dpi")).body.ok, true);
  const saved = await save("!NT", "Nesszerra has tried $(count nt) times!");
  assert.deepEqual(saved.body.botCommands.counters, [{ name: "nt", value: 0 }], "a new counter starts at 0");
  assert.equal((await admin("setCounter", { name: "nt", value: 1 })).body.ok, true);
  assert.equal(await r.line("u1", "alice", "!sens"), "0.14 3600dpi");
  assert.equal(await r.line("u1", "alice", "!nt"), "Nesszerra has tried 2 times!");
  assert.equal(await r.line("u2", "bob", "!nt"), "", "global cooldown");
  assert.equal(await r.line("u1", "alice", "sens"), "", "needs the !");
  must(r.commandCooldowns).clear();
  assert.equal(await r.line("u2", "bob", "!NT now"), "Nesszerra has tried 3 times!");
  await save("hug", "${user} hugs ${touser} (${getcount nt})");
  assert.equal(await r.line("u1", "alice", "!hug @bob"), "alice hugs bob (3)");
  assert.equal((await r.say("u1", "alice", "!unknown")).reason, "not_command");
  // Names PixFray uses, and bad input, are refused.
  const taken = ["fray", "!give", "pay", "fight", "challenge", "accept"];
  for (const [name, reply, error] of [
    ...taken.map((name): [string, string, string] => [name, "x", "command_name_taken"]),
    ["a b", "x", "invalid_command_name"],
    ["x", "  ", "empty_command_reply"],
    ["sens", "dup", "command_exists"],
  ] satisfies [string, string, string][])
    assert.equal((await save(name, reply)).body.error, error, name);
  assert.equal((await admin("setCounter", { name: "nt", value: -1 })).body.error, "invalid_counter_value");
  // Edit with a rename, then delete; the admin page sees the list.
  assert.equal((await admin("saveCommand", { name: "sensitivity", reply: "0.15", oldName: "!sens" })).body.ok, true);
  const names = (await r.adminView()).botCommands.commands.map((c: { name: string }) => c.name);
  assert.deepEqual(names, ["!hug", "!nt", "!sensitivity"]);
  must(r.commandCooldowns).clear();
  assert.equal(await r.line("u1", "alice", "!sens"), "");
  assert.equal((await admin("deleteCommand", { name: "hug" })).body.botCommands.commands.length, 2);
  // A reply the cap would drop doesn't count or start the cooldown.
  must(r.commandCooldowns).clear();
  r.botReplies = Array(14).fill(Date.now());
  assert.equal((await r.say("u1", "alice", "!nt")).reason, "reply_limit");
  r.botReplies = [];
  assert.equal(await r.line("u1", "alice", "!nt"), "Nesszerra has tried 4 times!");
  // A reply that can outgrow a chat line saves with a warning and is cut at a word break.
  assert.equal(saved.body.warning, undefined);
  const long = (await save("long", "${user} ".repeat(10) + "x".repeat(300))).body;
  assert.deepEqual([long.ok, long.warning, long.longest, long.max], [true, "reply_may_be_cut", 560, 480]);
  const cut = await r.line("u3", "abcdefghijklmnopqrstuvwxy", "!long");
  assert.ok(cut.length <= 480 && cut.endsWith("abcdefghijklmnopqrstuvwxy…"), cut);
});

test("chat bot status: heard, sent and dropped replies, held-back replies and !fray debug for mods", async () => {
  const r = await botRoom({}, "alice");
  r.edit((s) => (s.config.reminderMin = 0)); // new channels start with the reminder on; this test checks it off
  const status = async () => (await r.adminView()).botStatus;
  assert.deepEqual((({ heardAt, sent, failed }) => [heardAt, sent, failed])(await status()), [0, 0, 0]);
  await r.say("u1", "alice", "!ranks");
  await r.post("/bot-sent", { results: [{ sent: true, reason: "" }] });
  await r.post("/bot-sent", { results: [{ sent: false, reason: "msg_duplicate" }] });
  const s = await status();
  assert.equal(s.heard, "alice !ranks");
  assert.ok(s.heardAt > 0 && s.sentAt > 0 && s.failedAt >= s.sentAt);
  const dup = "the same line twice within 30 s (msg_duplicate)";
  assert.deepEqual([s.sent, s.failed, s.failedReason, s.failedText], [1, 1, "msg_duplicate", dup]);
  assert.match((await r.logs("warn"))[0].message, /^bot reply dropped: the same line twice/);
  // !fray debug: broadcaster, mods and the bot get the status line; viewers get a no
  const line = await r.line("u2", "modmia", "!fray debug", { mod: true });
  const debug =
    /^PixFray debug: chat connected · last command alice !ranks \d+ s · replies 1 sent, 1 dropped \(last drop \d+ s: the same line twice within 30 s \(msg_duplicate\)\) · \d+\/18 replies in 30 s · reminder off$/;
  assert.match(line, debug);
  assert.match(await r.line("u1", "alice", "!fray debug"), /only the broadcaster or a mod/);
  // An old subscription's line, and the reply cap, are held back, noted and logged.
  const event = { chatter_user_id: "u1", chatter_user_login: "alice", message_id: "o1", message: { text: "!ranks" } };
  const old = { messageId: "old1", messageType: "notification", bot: true, botId: "u9", timestamp: Date.now() };
  await r.post("/eventsub", { ...old, subscription: { id: "sub-old" }, event });
  assert.equal((await status()).heldReason, "unknown_subscription");
  for (let i = 0; i < 20; i++) await r.say("u1", "alice", "!ranks");
  assert.equal((await status()).heldReason, "reply_limit");
  const warns = (await r.logs("warn")).map((x) => x.message);
  const held = (reason: string) => warns.filter((m) => m === "bot reply held back: " + reason).length;
  assert.equal(held("unknown_subscription"), 1);
  assert.equal(held("reply_limit"), 1, "once a minute per reason");
});

test("chat bot: !fray off / !fray on (broadcaster or mod) silences the whole bot; the admin page toggles it too", async () => {
  const r = await botRoom({}, "alice", "bob");
  assert.match(await r.line("u1", "alice", "!fray off"), /^PixFray duels/, "a viewer gets the help line");
  assert.equal(r.state().config.botEnabled, true);
  assert.match(await r.line("u2", "modmia", "!fray off", { mod: true }), /^PixFray bot is off: .*!fray on\.$/);
  const s = r.state();
  assert.equal(s.config.botEnabled, false);
  assert.deepEqual(r.dueResults(s, Date.now()), [], "no result lines while off");
  for (const text of ["!fray", "!challenge @bob", "!ranks", "!fray debug", "!fray on"])
    assert.equal(await r.line("u1", "alice", text), "", "silent for " + text);
  assert.equal(r.state().duels.length, s.duels.length, "no duel started");
  const now = r.state();
  assert.equal(r.reminderDue({ ...now, config: { ...now.config, reminderMin: 30 } }), 0, "no reminder while off");
  assert.match(await r.line("u2", "modmia", "!fray off", { mod: true }), /is off/, "off again just says so");
  const on = await r.line("owner1", "nesszerra", "!fray on");
  assert.match(on, /^PixFray bot is on\. Type !fray to play\.$/, "the broadcaster turns it back on");
  assert.match(await r.line("u1", "alice", "!challenge @bob"), /bob/);
  // the admin page's Rules switch is the same setting
  const cfg = (patch: Extra) => r.admin("config", { patch }, OWNER);
  assert.equal((await cfg({ botEnabled: false })).body.ok, true);
  assert.equal(await r.line("u2", "bob", "!fight"), "");
  assert.equal((await cfg({ botEnabled: "no" })).body.reason, "invalid_config_botEnabled");
  assert.equal((await cfg({ botEnabled: true })).body.ok, true);
  assert.notEqual(await r.line("u2", "bob", "!ranks"), "");
});

// Twitch for the bot's Helix posts: an app token, then each chat line recorded; down: true fails every send (503).
function fakeTwitch(t: TestContext) {
  // Loose: the Helix chat bodies the room sent; tests read message and reply fields
  const sent: Loose[] = [];
  // an AuthStore that holds nothing and takes every write (the app token is fetched from Twitch each time)
  const AUTH = {
    idFromName: () => "auth",
    get: () => ({ fetch: async () => Response.json(null), read: async () => null, write: async () => ({ ok: true }) }),
  };
  forgetAppToken();
  // hold: when set, each send waits on it (waiting counts the sends that are waiting).
  const tw = {
    sent,
    down: false,
    hold: null as Promise<unknown> | null,
    waiting: 0,
    env: { AUTH, AUTH_SECRET: "test-auth-secret", TWITCH_CLIENT_ID: "cid" },
  };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    if (url.startsWith("https://id.twitch.tv/oauth2/token"))
      return Response.json({ access_token: "app", expires_in: 3600 });
    if (url.endsWith("/helix/chat/messages")) {
      if (tw.down) return new Response("unavailable", { status: 503 });
      if (tw.hold) {
        tw.waiting += 1;
        await tw.hold;
      }
      sent.push(JSON.parse(init.body as string)); // as: the room sends Helix chat as a JSON string body
      return Response.json({ data: [{ is_sent: true }] });
    }
    throw new Error("unexpected fetch " + url);
  });
  return tw;
}

test("chat bot reminder: off at 0; on, it posts the !fray line as the bot each interval, only while live", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice");
  await r.say("u1", "alice", "!ranks"); // the room learns the bot (u9) and the channel (owner1)
  r.edit((s) => (s.config.reminderMin = 0));
  assert.equal(r.reminderDue(r.state()), 0, "off at 0");
  r.edit((s) => (s.config.reminderMin = 30));
  const due = r.reminderDue(r.state());
  assert.ok(due > Date.now() + 29 * 60000 && due <= Date.now() + 30 * 60000, "first one a full interval out");
  await r.scheduleAlarm(r.state());
  assert.ok(must(r.ctx.storage.alarm) <= due);
  // Offline: nothing posted, and it waits another interval.
  await r.devLive(false);
  await r.postReminder("nesszerra", due);
  assert.equal(tw.sent.length, 0);
  assert.equal(r.reminderDue(r.state(), due), due + 30 * 60000);
  // Live: one line from the bot in the channel, with this channel's names and link.
  await r.devLive(true);
  await r.postReminder("nesszerra", due + 30 * 60000);
  assert.equal(tw.sent.length, 1);
  assert.deepEqual([tw.sent[0].broadcaster_id, tw.sent[0].sender_id], ["owner1", "u9"]);
  const reminder =
    /^PixFray duels: !fight @name, they answer !accept\. Again\? !rematch\. Also: !daily !wallet !ranks !new !feedback\. Gear up at https:\/\/staging\.example\/\?channel=nesszerra$/;
  assert.match(tw.sent[0].message, reminder);
  await r.postReminder("nesszerra", due + 30 * 60000 + 1000);
  assert.equal(tw.sent.length, 1, "not again until the next interval");
  // Turned off, or the bot disconnected: nothing due.
  r.edit((s) => (s.config.reminderMin = 0));
  assert.equal(r.reminderDue(r.state()), 0);
});

// Loot drops in the room (server/loot.ts, room-bot.ts): !drop opens a window, !loot rolls once per fighter, the summary
// and the timed drop post as the bot. Twitch is fake (fakeTwitch); the live state comes from devLive.
const LOOT = { LOOT_CHANNELS: '["nesszerra"]' };
// A bot result line: it opens with the winner and one of the result line's verbs (replies.ts resultHeadline).
const RESULT_LINE = /^(?:Upset! )?\S+ (?:beat|came back|countered|knocked out|finished) /;
const lootOpenAt = (r: TestRoom) => Number(r.sql("SELECT closes_at FROM loot_drop WHERE id = 1")[0]!.closes_at);
const lootRolls = (r: TestRoom) => r.sql("SELECT user_id, outcome FROM loot_roll ORDER BY user_id");

test("loot: an open is stamped and its window opened at the clock's time", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  const now = Date.now();
  let calls = 0;
  let stampWhileOpening = 0;
  const later = () => {
    stampWhileOpening = Number(r.sql("SELECT opening_at FROM loot_drop WHERE id = 1")[0]!.opening_at);
    return now + 5000 * ++calls;
  };
  assert.equal(await openLootDrop(r, "nesszerra", now, false, [], later), "");
  assert.equal(stampWhileOpening, now + 5000, "the reservation carries the clock's time when it was taken");
  assert.equal(lootOpenAt(r), now + 10_000 + 60_000, "the 60 second window starts at the clock's time");
});

test("loot: !loot with no drop open is told so once; !drop is for the broadcaster and mods, and opens one only while live", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  assert.match(
    await r.line("u1", "alice", "!loot"),
    /^@alice, no loot drop is open right now\. Watch chat for the next one\.$/,
    "no window: told once",
  );
  assert.equal(await r.line("u1", "alice", "!loot"), "", "then silent");
  assert.equal(lootRolls(r).length, 0, "no roll");
  assert.equal(await r.line("u1", "alice", "!drop"), "Only the broadcaster or a mod can use !drop.");
  await r.devLive(false);
  assert.equal(
    await r.line("u2", "modmia", "!drop", { mod: true }),
    "A loot drop can't open while the stream is offline.",
    "offline: refused",
  );
  assert.equal(lootOpenAt(r), 0, "nothing open");
  await r.devLive(true);
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "", "the line goes out as the bot");
  assert.equal(tw.sent[0].message, "A loot drop appeared! Type !loot in the next 60 seconds before it flies away.");
  assert.ok(lootOpenAt(r) > Date.now() + 59_000 && lootOpenAt(r) <= Date.now() + 60_000, "a 60 second window");
  assert.match(
    await r.line("u2", "modmia", "!drop", { mod: true }),
    /^A loot drop is still going\. Try !drop again once it flies away\.$/,
    "one at a time",
  );
  assert.equal(lootRolls(r).length, 0, "no roll from the drop itself");
  // In a loot channel the two words are PixFray's, so a mod can't save them as commands.
  assert.equal((await r.admin("saveCommand", { name: "!drop", reply: "x" }, OWNER)).body.error, "command_name_taken");
  assert.equal((await r.admin("saveCommand", { name: "!loot", reply: "x" }, OWNER)).body.error, "command_name_taken");
});

test("loot: one roll per fighter per drop; a viewer with no fighter is told so and rolls nothing", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  assert.match(
    await r.line("u1", "alice", "!loot"),
    /^@alice grabbed (\$\d+|the .+) from the loot drop!$/,
    "the roll is answered",
  );
  assert.equal(await r.line("u1", "alice", "!loot"), "", "a second roll is silent");
  assert.deepEqual(
    lootRolls(r).map((x) => x.user_id),
    ["u1"],
    "one roll for alice",
  );
  assert.match(await r.line("u3", "bob", "!loot"), /^@bob, you have no fighter in the arena yet!/);
  assert.equal(await r.line("u3", "bob", "!loot"), "", "bob is told once");
  assert.equal(lootRolls(r).filter((x) => x.outcome !== "no_fighter").length, 1, "bob rolled nothing");
});

test("loot: the typos !loor, !lot and !lott roll like !loot, unless the channel has a custom command with that name", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  assert.match(
    await r.line("u1", "alice", "!loor"),
    /^@alice grabbed (\$\d+|the .+) from the loot drop!$/,
    "!loor rolls",
  );
  assert.equal(await r.line("u1", "alice", "!lott"), "", "!lott is a second try, so it is silent");
  assert.equal(lootRolls(r).length, 1, "one roll");
  const saved = await r.admin("saveCommand", { name: "!lot", reply: "custom lot" }, OWNER);
  assert.equal(saved.body.ok, true);
  assert.equal(await r.line("u1", "alice", "!lot"), "custom lot", "the custom command wins");
});

test("dev-chat (test site) with no chat subscription: every command answers in the JSON, once, and nothing goes to Twitch", async (t) => {
  const tw = fakeTwitch(t);
  const off = newBotRoom({ ...tw.env, ...LOOT });
  assert.equal((await off.devChat("u1", "alice", "!loot")).status, 404, "production (no dev token): no fake chat");
  const r = newBotRoom({ ...DEV, ...tw.env, ...LOOT });
  r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
  await r.saveAll("alice", "bob");
  // The bot account and channel a real bot command saved earlier (staging has them): fake chat posts as neither and keeps them.
  r.sql(
    "INSERT INTO bot_reminder (id, broadcaster_id, bot_id, origin) VALUES (1, 'owner1', 'u9', 'https://staging.example')",
  );
  const reminder = r.sql("SELECT broadcaster_id, bot_id, origin FROM bot_reminder");
  await r.devLive(true, "s1");
  assert.equal(r.state().chat.subscriptionId, "", "no chat subscription");
  const say = async (id: string, login: string, text: string, mod = false) =>
    (await r.devChat(id, login, text, mod ? { mod } : {})).body;
  assert.match((await say("u1", "alice", "!fray")).reply, /^PixFray duels: !fight @name/);
  assert.match(r.state().chat.subscriptionId, /^local-dev-/, "the room got a local subscription");
  assert.equal(r.state().chat.connected, true);
  const shown = r.publicState(r.state()).chat;
  assert.deepEqual([shown.bot, shown.local], [false, true], "public state: a local subscription, not the bot");
  // !drop: mods only; it opens the window and its line comes back instead of going to Twitch.
  assert.equal((await say("u3", "cara", "!drop")).reply, "Only the broadcaster or a mod can use !drop.");
  const drop = await say("u3", "cara", "!drop", true);
  assert.deepEqual(
    [drop.reason, drop.reply],
    ["loot_opened", "A loot drop appeared! Type !loot in the next 60 seconds before it flies away."],
  );
  assert.ok(lootOpenAt(r) > Date.now(), "the window is open");
  assert.match((await say("u1", "alice", "!loot")).reply, /^@alice grabbed (\$\d+|the .+) from the loot drop!$/);
  assert.equal((await say("u1", "alice", "!lott")).reply, "", "a typo is a second roll: silent");
  assert.match((await say("u2", "bob", "!loor")).reply, /^@bob grabbed /);
  assert.match((await say("u3", "cara", "!fray debug", true)).reply, /^PixFray debug: chat connected/);
  assert.match(
    (await say("u9", "pixbot", "!fray debug")).reply,
    /^PixFray debug: /,
    "the saved bot account is the bot",
  );
  // A custom command from the admin page.
  assert.equal((await r.admin("saveCommand", { name: "sens", reply: "0.14 3600dpi" }, OWNER)).body.ok, true);
  assert.equal((await say("u1", "alice", "!sens")).reply, "0.14 3600dpi");
  // !give pays once, on either path: the quick form, and a line with extra words (read as the bot reads it).
  r.sql("UPDATE profiles SET wins = 3, losses = 2, dollars = 50 WHERE user_id = 'u1'");
  const dollars = () => r.sql("SELECT dollars FROM profiles ORDER BY user_id").map((p) => p.dollars);
  const [, bob] = dollars();
  assert.equal((await say("u1", "alice", "!give @bob 10")).reply, "@alice gave $10 to @bob. You have $40 left.");
  assert.equal((await say("u1", "alice", "!give @bob 5 thanks")).reply, "@alice gave $5 to @bob. You have $35 left.");
  assert.deepEqual(dollars(), [35, bob + 15]);
  // A duel plays without real chat.
  await say("u1", "alice", "!fight @bob");
  assert.equal((await say("u2", "bob", "!accept")).reason, "quick_duel");
  // The window closes and the duel's result is due: the alarm posts neither.
  r.sql("UPDATE loot_drop SET closes_at = ? WHERE id = 1", Date.now() - 1);
  r.edit((s) => s.duels.forEach((d) => (d.revealAt = Date.now() - 1000)));
  await r.alarm();
  assert.equal(lootOpenAt(r), 0, "the window closed");
  const logged = (await r.logs("command")).some((l) => /^fake chat loot summary \(not posted\): ./.test(l.message));
  assert.ok(logged, "the summary went to the room log");
  assert.equal(r.sql("SELECT summary FROM loot_drop WHERE id = 1")[0]!.summary, null, "no summary owed to chat");
  assert.deepEqual(tw.sent, [], "no Helix chat message");
  assert.deepEqual(
    r.sql("SELECT broadcaster_id, bot_id, origin FROM bot_reminder"),
    reminder,
    "the saved bot is unchanged",
  );
});

test("dev-chat on real Twitch chat (connected or pending): 409 real_chat_connected, nothing changes, nothing posts", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
  const live = r.live();
  for (const status of ["enabled", "webhook_callback_verification_pending"]) {
    await r.connectChat("sub-" + status, status);
    r.flushLive();
    const [before, sent] = [r.state(), live.sent.length];
    for (const line of ["!fight @bob", "hello there"]) {
      const { status: code, body } = await r.devChat("u1", "alice", line);
      assert.deepEqual([code, body.reason], [409, "real_chat_connected"], status + ": " + line);
    }
    r.flushLive();
    assert.deepEqual(r.state(), before, status + ": no duel, presence or local subscription");
    assert.equal(live.sent.length, sent, status + ": no snapshot");
    assert.equal(r.publicState(r.state()).chat.local, false, status + ": public state shows real chat");
  }
  assert.deepEqual(tw.sent, [], "no Helix chat message");
});

test("dev-chat after real chat was revoked runs on a local subscription; a real one connected later skips its results", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
  await r.say("u1", "alice", "!ranks"); // the room learns the bot account (bot_reminder)
  await r.devLive(true, "s1");
  await r.post("/chat", { action: "disconnected", reason: "authorization_revoked" });
  assert.deepEqual([r.state().chat.subscriptionId, r.state().chat.status], ["", "authorization_revoked"]);
  await r.devChat("u1", "alice", "!fight @bob");
  assert.equal((await r.devChat("u2", "bob", "!accept")).body.reason, "quick_duel");
  assert.match(r.state().chat.subscriptionId, /^local-dev-/);
  // The fake duel is revealed only after the connect (its replay and the stream delay still run).
  const later = Date.now() + 30_000;
  r.edit((s) => s.duels.forEach((d) => (d.revealAt = later)));
  assert.equal(r.dueResults(r.state(), later + 1).length, 0, "a local subscription posts nothing");
  await r.connectChat("sub-new");
  assert.equal(r.botSource(r.state()), true);
  assert.equal(r.dueResults(r.state(), later + 1).length, 0, "the fake duel's result is never announced");
  // A real duel settled after the connect, with a shorter replay, is revealed before the fake one: it is announced.
  const fake = must(r.state().duels[0]);
  r.edit((s) => s.duels.push({ ...fake, id: "real-1", endedAt: Date.now() + 1000, revealAt: later - 10_000 }));
  assert.deepEqual(
    r.dueResults(r.state(), later + 1).map((d) => d.id),
    ["real-1"],
    "only the real duel is due",
  );
  t.mock.method(Date, "now", () => later + 1);
  await r.alarm();
  assert.equal(tw.sent.length, 1, "the real duel's result is said");
  await r.alarm();
  assert.equal(tw.sent.length, 1, "said once; the fake one never");
});

test("chat bot: reconnecting real chat without fake chat still announces a duel that just finished", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  await r.say("u1", "alice", "!challenge @bob");
  await r.say("u2", "bob", "!accept");
  const duel = r.completed();
  await r.disconnect();
  await r.connectChat();
  r.edit((s) => (must(s.duels.find((d) => d.id === duel.id)).revealAt = Date.now() - 1));
  assert.equal(r.dueResults(r.state(), Date.now()).length, 1, "the result is still due after the reconnect");
  await r.alarm();
  assert.equal(tw.sent.length, 1, "the bot says the result");
});

test("dev-chat: a fake challenge still open when real chat connects is cancelled, so it never expires into real chat", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
  await r.say("u1", "alice", "!ranks"); // the room learns the bot account (bot_reminder)
  await r.post("/chat", { action: "disconnected", reason: "authorization_revoked" });
  assert.match((await r.devChat("u1", "alice", "!fight @bob")).body.reply, /alice challenges @bob/);
  assert.match(r.state().chat.subscriptionId, /^local-dev-/);
  await r.connectChat("sub-bot");
  assert.deepEqual(
    r.state().duels.map((d) => [d.status, d.cancelReason]),
    [["cancelled", "chat_disconnected"]],
    "the fake challenge is cancelled at the connect",
  );
  r.edit((s) => s.duels.forEach((d) => (d.expiresAt = Date.now() - 1)));
  await r.alarm();
  assert.deepEqual(tw.sent, [], "no challenge expired line in real chat");
  // A real challenge on the real subscription still expires with its line.
  await r.line("u1", "alice", "!challenge @bob");
  r.edit((s) => s.duels.forEach((d) => d.status === "pending" && (d.expiresAt = Date.now() - 1)));
  await r.alarm();
  assert.equal(tw.sent.length, 1, "a real challenge's expiry is still said");
});

test("loot: the window's close posts one summary naming the winners; a later !loot is told once", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice", "bob");
  await r.devLive(true);
  await r.line("u7", "modmia", "!drop", { mod: true });
  t.mock.method(Math, "random", () => 0); // the roll pays $3
  assert.equal(await r.line("u1", "alice", "!loot"), "@alice grabbed $3 from the loot drop!");
  await r.postLoot("nesszerra", lootOpenAt(r));
  assert.equal(tw.sent.length, 2, "the open line, then one summary");
  assert.match(tw.sent[1].message, /^The loot drop flew away\. @alice got \$3\. Back in about \d+ min\.$/);
  assert.equal(lootOpenAt(r), 0, "closed");
  assert.match(
    await r.line("u2", "bob", "!loot"),
    /^@bob, no loot drop is open right now\. Watch chat for the next one\.$/,
    "after the close: told once",
  );
  assert.equal(await r.line("u2", "bob", "!loot"), "", "then silent");
  assert.match(
    await r.line("u1", "alice", "!loot"),
    /^@alice, no loot drop is open right now\./,
    "alice rolled, and is told once too",
  );
  assert.equal(await r.line("u1", "alice", "!loot"), "", "then silent");
  // The next drop opens: everyone may be told again after it.
  r.ctx.storage.sql.exec("UPDATE loot_drop SET opened_at = ? WHERE id = 1", Date.now() - 5 * 60_000 - 1000);
  await r.line("u7", "modmia", "!drop", { mod: true });
  assert.equal(r.sql("SELECT user_id FROM loot_closed").length, 0, "emptied at the open");
  assert.match(await r.line("u2", "bob", "!loot"), /^@bob grabbed /, "bob rolls in the new drop");
});

test("loot overlay: the open, each paying grab and the close reach open overlays, and the snapshot carries an open drop", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  const live = r.live();
  const shown = () => live.sent.filter((m) => m.type === "loot");
  const closed = { type: "loot", openedAt: 0, closesAt: 0, grabs: [] };
  assert.deepEqual((await r.call("/state")).body.loot, { openedAt: 0, closesAt: 0, grabs: [] }, "no drop open");
  await r.devLive(true);
  await r.line("u7", "modmia", "!drop", { mod: true });
  const opened = shown().at(-1);
  assert.equal(shown().length, 1, "the open");
  assert.ok(opened.openedAt <= Date.now() && opened.closesAt === opened.openedAt + 60_000, "a 60 s window");
  assert.deepEqual(opened.grabs, []);
  t.mock.method(Math, "random", () => 0); // the roll pays $3
  await r.line("u1", "alice", "!loot");
  assert.deepEqual(shown().at(-1).grabs, [{ userId: "u1", login: "alice", prize: "$3" }], "alice's grab");
  await r.line("u3", "bob", "!loot"); // no fighter: told so in chat, nothing on the overlay
  await r.line("u1", "alice", "!loot"); // a second roll: silent
  assert.equal(shown().length, 2, "only a paying grab is sent");
  const state = (await r.call("/state")).body.loot;
  assert.deepEqual([state.closesAt, state.grabs.length], [opened.closesAt, 1], "a reloaded overlay sees the open drop");
  await r.postLoot("nesszerra", lootOpenAt(r));
  assert.deepEqual(shown().at(-1), closed, "the close");
  // Off: a drop still runs in chat, and overlays show nothing.
  assert.equal((await r.admin("config", { patch: { lootOverlay: false } }, OWNER)).body.ok, true);
  r.ctx.storage.sql.exec("UPDATE loot_drop SET opened_at = ? WHERE id = 1", Date.now() - 5 * 60_000 - 1000);
  await r.line("u7", "modmia", "!drop", { mod: true });
  assert.ok(lootOpenAt(r) > Date.now(), "the drop opened");
  assert.deepEqual(shown().at(-1), closed, "the overlay is told nothing is open");
  assert.equal(
    (await r.admin("config", { patch: { lootOverlay: "yes" } }, OWNER)).body.reason,
    "invalid_config_lootOverlay",
  );
});

test("loot: a viewer with no fighter is told once per drop, and leaves nothing in the summary", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  assert.match(await r.line("u3", "bob", "!loot"), /^@bob, you have no fighter/, "the first !loot is answered");
  assert.equal(await r.line("u3", "bob", "!loot"), "", "the second is silent");
  await r.postLoot("nesszerra", lootOpenAt(r));
  assert.equal(tw.sent.length, 2, "the open line, then the unclaimed line");
  assert.match(tw.sent[1].message, /^Nobody grabbed the loot drop and it flew away\. Back in about \d+ min\.$/);
  assert.equal(lootOpenAt(r), 0, "closed");
});

test("loot: a Twitch account under 7 days old gets no roll and is told why once", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  r.ctx.storage.sql.exec("UPDATE profiles SET account_created_at = ? WHERE user_id = ?", Date.now() - 86_400_000, "u1");
  assert.equal(await r.line("u1", "alice", "!loot"), "@alice, Twitch accounts under 7 days old can't claim loot yet.");
  assert.equal(await r.line("u1", "alice", "!loot"), "", "told once");
  assert.deepEqual(
    lootRolls(r).map((x) => x.outcome),
    ["new_account"],
    "no roll",
  );
  r.ctx.storage.sql.exec(
    "UPDATE profiles SET account_created_at = ? WHERE user_id = ?",
    Date.now() - 30 * 86_400_000,
    "u1",
  );
  r.ctx.storage.sql.exec("DELETE FROM loot_roll"); // as the next drop's open empties it
  assert.match(await r.line("u1", "alice", "!loot"), /^@alice grabbed /, "a month old: rolls");
  assert.deepEqual(
    lootRolls(r).map((x) => x.user_id),
    ["u1"],
    "a month old: rolls",
  );
});

test("loot: a new account's !loot rolls nothing even before its age is known", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT, TWITCH_CLIENT_ID: "cid" }, "alice");
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  r.lookupAccount = async () => Date.now() - 86_400_000;
  assert.match(await r.line("u1", "alice", "!loot"), /under 7 days old/, "a day old: told why");
  assert.deepEqual(
    lootRolls(r).map((x) => x.outcome),
    ["new_account"],
    "no roll",
  );
  assert.ok(
    Number(r.sql("SELECT account_created_at FROM profiles WHERE user_id = 'u1'")[0]!.account_created_at) > 0,
    "the age was looked up",
  );
});

test("loot: a manual !drop waits lootDropWaitMin (5 by default, 0 = none) after the last window opened; an automatic drop doesn't wait", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.say("u1", "alice", "!ranks"); // the room learns the bot and the channel, as the timed-drop test does
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  await r.postLoot("nesszerra", lootOpenAt(r));
  assert.equal(
    await r.line("u2", "modmia", "!drop", { mod: true }),
    "The next loot drop can start in 5 min.",
    "refused",
  );
  assert.equal(tw.sent.length, 2, "refused: only the open and unclaimed lines went out");
  await r.scheduleAlarm(r.state());
  const next = Number(r.sql("SELECT next_at FROM loot_drop WHERE id = 1")[0]!.next_at);
  await r.postLoot("nesszerra", next);
  assert.equal(tw.sent.length, 3, "the automatic drop opens inside the cooldown");
  assert.match(tw.sent[2].message, /^A loot drop appeared!/);
  await r.postLoot("nesszerra", lootOpenAt(r));
  r.ctx.storage.sql.exec("UPDATE loot_drop SET opened_at = ? WHERE id = 1", Date.now() - 5 * 60_000 - 1000);
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "", "five minutes on: opens");
  assert.equal(tw.sent.length, 5, "its unclaimed line, then the manual drop's line");
  // Mods set the wait: 0 lets the next !drop open as soon as the last one has flown away.
  await r.postLoot("nesszerra", lootOpenAt(r));
  assert.equal((await r.admin("config", { patch: { lootDropWaitMin: 0 } }, OWNER)).body.ok, true);
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "", "no wait: opens at once");
  assert.equal(tw.sent.length, 7);
  await r.postLoot("nesszerra", lootOpenAt(r));
  assert.equal((await r.admin("config", { patch: { lootDropWaitMin: 20 } }, OWNER)).body.ok, true);
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "The next loot drop can start in 20 min.");
});

test("loot: the log credits the dollars a wallet gained, after the MAX_DOLLARS cap", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  r.ctx.storage.sql.exec("UPDATE profiles SET dollars = ? WHERE user_id = ?", MAX_DOLLARS - 1, "u1");
  t.mock.method(Math, "random", () => 0); // the roll pays $3
  await r.line("u1", "alice", "!loot");
  const logged = (await r.logs("command")).filter((x) => x.context.action === "loot");
  assert.equal(logged.length, 1);
  assert.equal(logged[0]!.context.dollars, 1, "one dollar fit under the cap, not the $3 rolled");
  assert.equal(r.sql("SELECT dollars FROM profiles WHERE user_id = 'u1'")[0]!.dollars, MAX_DOLLARS);
});

test("loot: the broadcaster's own !loot rolls with lootStreamerLuck (100 by default); viewers' rolls don't", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.save("owner1", "nesszerra");
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  // 0.7 lands in $3-8 at even odds, and in $10-25 once that band starts at 4800 (luck 100).
  t.mock.method(Math, "random", () => 0.7);
  assert.match(await r.line("u1", "alice", "!loot"), /^@alice grabbed \$7 from/);
  assert.match(await r.line("owner1", "nesszerra", "!loot"), /^@nesszerra grabbed \$21 from/);
  const luck = (await r.logs("command")).filter((x) => x.context.action === "loot").map((x) => x.context.luck);
  assert.deepEqual(luck, [100, undefined], "logged on the broadcaster's roll only");
  const cfg = (v: unknown) => r.admin("config", { patch: { lootStreamerLuck: v } }, OWNER);
  for (const v of [-1, 101, 2.5])
    assert.equal((await cfg(v)).body.reason, "invalid_config_lootStreamerLuck", String(v));
  for (const v of [0, 100]) assert.equal((await cfg(v)).body.ok, true, String(v));
});

test("loot: a loot-only item is never sold; a loot drop gives it, and then it can be worn", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  const titles = (await r.call("/shop")).body.items.title;
  const listed = (id: string) => titles.find((x: { id: string }) => x.id === id);
  assert.deepEqual(listed("grab"), { id: "grab", label: "Lucky Grab", loot: true, price: null });
  assert.deepEqual(listed("legend"), { id: "legend", label: "Legend", price: 15 });
  await r.admin("giftDollars", { username: "alice", amount: 500 });
  const refused = await r.shop("u1", "title", "grab");
  assert.deepEqual([refused.status, refused.body.error], [400, "loot_only"]);
  for (const [kind, id] of [
    ["accessory", "wings"],
    ["trail", "coins"],
    ["effect", "chest"],
    ["recolor", "rainbow"],
  ])
    assert.equal((await r.shop("u1", kind!, id!)).body.error, "loot_only", id);
  assert.equal((await r.shop("u1", "petcolor", "rainbow")).body.error, "unknown_item", "Rainbow is no pet color");
  assert.equal((await r.save("u1", "alice", { title: "grab" })).body.error, "item_locked");
  await r.devLive(true);
  await r.line("u7", "modmia", "!drop", { mod: true });
  t.mock.method(Math, "random", () => 0.9675); // the loot-only band (9650 to 9699), then its last item
  assert.equal(
    await r.line("u1", "alice", "!loot"),
    '@alice grabbed the loot-only "Lucky Grab" title from the loot drop!',
  );
  assert.equal((await r.save("u1", "alice", { title: "grab" })).body.profile.title, "grab");
  assert.equal((await r.shop("u1", "title", "grab")).body.error, "loot_only", "owned or not, never sold");
  await r.postLoot("nesszerra", lootOpenAt(r));
  assert.match(tw.sent[1].message, /^The loot drop flew away\. @alice got the loot-only "Lucky Grab" title\./);
});

test("loot: the automatic drop posts only while live, and moves its timer on either way", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  r.edit((s) => (s.config.lootEveryMin = 30)); // new channels start every 15 min; this test uses 30
  r.sql("UPDATE loot_drop SET next_at = 0 WHERE id = 1"); // the 15-min timer set on connect
  await r.say("u1", "alice", "!ranks"); // the room learns the bot (u9) and the channel (owner1)
  await r.scheduleAlarm(r.state()); // the first automatic drop is set a full interval out
  const next = Number(r.sql("SELECT next_at FROM loot_drop WHERE id = 1")[0]!.next_at);
  assert.ok(next > Date.now() + 29 * 60000 && next <= Date.now() + 30 * 60000, "due in 30 minutes");
  await r.devLive(false);
  await r.postLoot("nesszerra", next);
  assert.equal(tw.sent.length, 0, "offline: nothing posted");
  const moved = Number(r.sql("SELECT next_at FROM loot_drop WHERE id = 1")[0]!.next_at);
  assert.equal(moved, next + 30 * 60000, "the next one a full interval on");
  await r.devLive(true);
  await r.postLoot("nesszerra", moved);
  assert.equal(tw.sent.length, 1);
  assert.deepEqual([tw.sent[0].broadcaster_id, tw.sent[0].sender_id], ["owner1", "u9"]);
  assert.equal(tw.sent[0].message, "A loot drop appeared! Type !loot in the next 60 seconds before it flies away.");
  assert.ok(lootOpenAt(r) > Date.now() && lootOpenAt(r) <= Date.now() + 60_000, "the window is open for 60 seconds");
});

test("loot: an offline channel's idle loot timer leaves no alarm log rows; one that opens a drop is traced", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.say("u1", "alice", "!ranks");
  await r.scheduleAlarm(r.state());
  const alarmLog = () =>
    r.sql("SELECT message FROM error_log WHERE source = 'alarm' ORDER BY id").map((x) => String(x.message));
  const due = () => r.sql("UPDATE loot_drop SET next_at = ? WHERE id = 1", Date.now() - 1);
  await r.devLive(false);
  due();
  const before = alarmLog().length;
  await r.alarm();
  assert.deepEqual(alarmLog().slice(before), [], "offline: nothing stored");
  assert.ok(Number(r.sql("SELECT next_at FROM loot_drop WHERE id = 1")[0]!.next_at) > Date.now(), "the timer moved on");
  await r.devLive(true);
  due();
  await r.alarm();
  assert.equal(tw.sent.length, 1, "live: the drop opened");
  assert.ok(alarmLog().includes("ran loot"), alarmLog().join(" | "));
});

test("loot: every !loot that pays nothing is logged with why", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.line("u1", "alice", "!loot");
  await r.line("u1", "alice", "!loot");
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  await r.line("u3", "nobody", "!loot");
  await r.line("u3", "nobody", "!loot");
  const outcomes = (await r.logs("command"))
    .filter((x) => x.context.action === "loot")
    .map((x) => x.message)
    .reverse();
  assert.deepEqual(outcomes, [
    "alice loot -> closed",
    "alice loot -> closed_again",
    "nobody loot -> no_fighter",
    "nobody loot -> already_rolled",
  ]);
});

test("loot: a window that is already past its close can't loop the alarm", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.say("u1", "alice", "!ranks");
  await r.devLive(true);
  r.ctx.storage.sql.exec("UPDATE loot_drop SET closes_at = ? WHERE id = 1", Date.now() - 1000);
  await r.alarm();
  assert.equal(lootOpenAt(r), 0, "closed once");
  assert.ok(!r.ctx.storage.alarm || r.ctx.storage.alarm > Date.now() + 60_000, "no alarm stuck in the past");
});

test("loot: a shorter interval moves the next automatic drop in at once", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.say("u1", "alice", "!ranks");
  assert.equal((await r.admin("config", { patch: { lootEveryMin: 240 } }, OWNER)).body.ok, true);
  r.ctx.storage.sql.exec("UPDATE loot_drop SET next_at = 0 WHERE id = 1"); // as if the 4-hour timer had been set first
  await r.scheduleAlarm(r.state());
  const far = Number(r.sql("SELECT next_at FROM loot_drop WHERE id = 1")[0]!.next_at);
  assert.ok(far > Date.now() + 239 * 60000, "due in 4 hours");
  assert.equal((await r.admin("config", { patch: { lootEveryMin: 10 } }, OWNER)).body.ok, true);
  await r.scheduleAlarm(r.state());
  const near = Number(r.sql("SELECT next_at FROM loot_drop WHERE id = 1")[0]!.next_at);
  assert.ok(near <= Date.now() + 10 * 60000, "due within 10 minutes, not after the old 4 hours");
});

test("loot: the admin sets the interval (0 or 10 to 240 minutes), the window (10 to 300 seconds), the !drop wait (0 to 60 minutes) and the owned payouts ($1 to $500)", async () => {
  const r = room({ ...LOOT });
  await r.saveAll("alice");
  const cfg = (patch: Extra) => r.admin("config", { patch }, OWNER);
  assert.equal((await cfg({ lootEveryMin: 5 })).body.reason, "invalid_config_lootEveryMin");
  for (const v of [0, 10, 240]) assert.equal((await cfg({ lootEveryMin: v })).body.ok, true, "every " + v);
  assert.equal((await cfg({ lootWindowSec: 9 })).body.reason, "invalid_config_lootWindowSec");
  for (const v of [10, 300]) assert.equal((await cfg({ lootWindowSec: v })).body.ok, true, "window " + v);
  for (const v of [-1, 61, 2.5])
    assert.equal((await cfg({ lootDropWaitMin: v })).body.reason, "invalid_config_lootDropWaitMin", "wait " + v);
  for (const v of [0, 60]) assert.equal((await cfg({ lootDropWaitMin: v })).body.ok, true, "wait " + v);
  for (const key of ["lootOwnedCommon", "lootOwnedRare"]) {
    for (const v of [0, 501])
      assert.equal((await cfg({ [key]: v })).body.reason, "invalid_config_" + key, key + " " + v);
    for (const v of [1, 500]) assert.equal((await cfg({ [key]: v })).body.ok, true, key + " " + v);
  }
});

test("loot: without LOOT_CHANNELS the room runs no drops", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env }, "alice");
  await r.devLive(true);
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "", "not a command here");
  assert.equal(await r.line("u1", "alice", "!loot"), "");
  assert.equal(lootOpenAt(r), 0);
  assert.equal(lootRolls(r).length, 0);
  // Outside the loot channels the words are free: a mod can save !drop, and it answers as a custom command.
  assert.equal((await r.admin("saveCommand", { name: "!drop", reply: "dropped" }, OWNER)).body.ok, true);
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "dropped");
});

test("loot and reminder share the alarm: the earlier of the two is set", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.say("u1", "alice", "!ranks");
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  r.edit((s) => (s.config.reminderMin = 30));
  await r.scheduleAlarm(r.state());
  assert.ok(must(r.ctx.storage.alarm) <= lootOpenAt(r), "the 60 second window wakes the alarm first");
});

test("loot: a !drop whose line Twitch refuses opens no window; the next !drop can open one", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  tw.down = true;
  assert.match(await r.line("u2", "modmia", "!drop", { mod: true }), /^The loot drop didn't open/, "refused");
  assert.equal(lootOpenAt(r), 0, "no window without its line");
  tw.down = false;
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "", "the line goes out as the bot");
  assert.ok(lootOpenAt(r) > Date.now(), "the window opens once the line is sent");
});

test("loot: a !drop wakes the alarm at its close, and that alarm posts the summary", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  const start = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  await r.line("u2", "modmia", "!drop", { mod: true }); // no scheduleAlarm by hand
  assert.equal(lootOpenAt(r), start + 60_000);
  assert.equal(r.ctx.storage.alarm, start + 60_000, "the alarm wakes at the close");
  await r.line("u1", "alice", "!loot");
  t.mock.timers.tick(60_000);
  await r.alarm();
  assert.equal(tw.sent.length, 2, "the open line, then the summary");
  assert.match(tw.sent[1].message, /^The loot drop flew away\./);
  assert.equal(lootOpenAt(r), 0, "closed");
});

test("loot: a window that closes with the bot off posts no summary", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  await r.line("u1", "alice", "!loot");
  r.edit((s) => (s.config.botEnabled = false));
  await r.postLoot("nesszerra", lootOpenAt(r));
  assert.equal(tw.sent.length, 1, "only the open line went out");
  assert.equal(lootOpenAt(r), 0, "closed");
});

// The summary a closed window still owes chat (loot_drop.summary), or null.
const lootSummaryOwed = (r: TestRoom) => r.sql("SELECT summary FROM loot_drop WHERE id = 1")[0]!.summary ?? null;
const LOOT_CLOSED = /^The loot drop flew away\./;
// A drop opened by a mod, with one roll; returns the room and the window's close.
async function lootWindowWithRoll(tw: ReturnType<typeof fakeTwitch>) {
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  await r.line("u1", "alice", "!loot");
  return { r, close: lootOpenAt(r) };
}

test("loot: a summary Twitch refuses stays pending, holds the next drop, and goes out on a later alarm", async (t) => {
  const tw = fakeTwitch(t);
  const { r, close } = await lootWindowWithRoll(tw);
  tw.down = true;
  await r.postLoot("nesszerra", close);
  assert.equal(tw.sent.length, 1, "only the open line went out");
  assert.match(String(lootSummaryOwed(r)), LOOT_CLOSED, "the summary is kept");
  assert.match(
    await r.line("u2", "modmia", "!drop", { mod: true }),
    /^A loot drop is still going\. Try !drop again once it flies away\.$/,
    "a new drop waits",
  );
  tw.down = false;
  await r.postLoot("nesszerra", close + 15_000);
  assert.equal(tw.sent.length, 2, "the retry sends it");
  assert.match(tw.sent[1].message, LOOT_CLOSED);
  assert.equal(lootSummaryOwed(r), null, "sent, so nothing is owed");
});

test("loot: a summary Twitch keeps refusing is dropped after 3 minutes, with a warning", async (t) => {
  const tw = fakeTwitch(t);
  const { r, close } = await lootWindowWithRoll(tw);
  tw.down = true;
  await r.postLoot("nesszerra", close);
  for (let at = close + 15_000; at < close + 180_000; at += 15_000) {
    await r.postLoot("nesszerra", at);
    assert.notEqual(lootSummaryOwed(r), null, "still owed at +" + (at - close) / 1000 + " s");
  }
  await r.postLoot("nesszerra", close + 180_000);
  assert.equal(lootSummaryOwed(r), null, "given up at 3 minutes");
  assert.equal((await r.logs("warn")).filter((x) => /loot summary dropped/.test(x.message)).length, 1, "one warning");
  assert.equal(tw.sent.length, 1, "only the open line went out");
});

test("loot: a summary and the next automatic open line in one alarm go out about a second apart", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.say("u1", "alice", "!ranks"); // the room learns the bot (u9) and the channel (owner1)
  await r.devLive(true);
  await r.line("u2", "modmia", "!drop", { mod: true });
  await r.line("u1", "alice", "!loot");
  const close = lootOpenAt(r);
  r.ctx.storage.sql.exec("UPDATE loot_drop SET next_at = ? WHERE id = 1", close); // the automatic drop is due now
  t.mock.method(globalThis, "setTimeout", realSetTimeout);
  const started = Date.now();
  await r.postLoot("nesszerra", close);
  assert.ok(Date.now() - started >= 1000, "a second between the summary and the open line");
  assert.equal(tw.sent.length, 3, "the first open line, the summary, the next open line");
  assert.match(tw.sent[1].message, LOOT_CLOSED);
  assert.match(tw.sent[1].message, / Back in about 1 min\.$/, "the next drop is due now");
  assert.match(tw.sent[2].message, /^A loot drop appeared!/);
});

test("loot: two !drops at once open one window; the second is refused while the first's line is in flight", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  const replies = await Promise.all([
    r.line("u2", "modmia", "!drop", { mod: true }),
    r.line("u3", "modbo", "!drop", { mod: true }),
  ]);
  assert.equal(replies.filter((x) => x === "").length, 1, "one drop opened");
  assert.equal(replies.filter((x) => x.startsWith("A loot drop is still going")).length, 1, "the other was refused");
  assert.equal(tw.sent.length, 1, "one open line");
});

test("loot: a reservation left over from a restart (over 30 seconds old) doesn't block the next drop", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  r.ctx.storage.sql.exec("UPDATE loot_drop SET opening_at = ? WHERE id = 1", Date.now() - 31_000);
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "", "opens");
  assert.ok(lootOpenAt(r) > Date.now(), "the window is open");
});

test("loot: a refused summary is retried by the alarm itself, 15 seconds on, until Twitch takes it", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  const start = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  await r.line("u2", "modmia", "!drop", { mod: true });
  await r.line("u1", "alice", "!loot");
  const close = lootOpenAt(r);
  t.mock.timers.tick(close - start);
  tw.down = true;
  await r.alarm();
  assert.equal(r.ctx.storage.alarm, close + 15_000, "the alarm wakes 15 seconds on to retry");
  tw.down = false;
  t.mock.timers.tick(15_000);
  await r.alarm();
  assert.equal(tw.sent.length, 2, "the retry sends the summary");
  assert.match(tw.sent[1].message, LOOT_CLOSED);
  assert.equal(lootSummaryOwed(r), null, "sent, so nothing is owed");
});

test("loot: a drop whose line was still in flight when a later open took the reservation opens no window", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  let release: () => void = () => {};
  tw.hold = new Promise<void>((done) => (release = done));
  const first = r.line("u2", "modmia", "!drop", { mod: true });
  for (let i = 0; i < 400 && tw.waiting === 0; i++) await new Promise((done) => setTimeout(done, 5));
  assert.equal(tw.waiting, 1, "the first open's line is with Twitch");
  const later = Date.now() + 1;
  r.ctx.storage.sql.exec("UPDATE loot_drop SET opening_at = ? WHERE id = 1", later);
  release();
  assert.match(
    await first,
    /^A loot drop is still going\. Try !drop again once it flies away\.$/,
    "the first is refused",
  );
  assert.equal(lootOpenAt(r), 0, "no window from the first open");
  assert.equal(
    Number(r.sql("SELECT opening_at FROM loot_drop WHERE id = 1")[0]!.opening_at),
    later,
    "the later reservation stands",
  );
});

test("loot: an automatic open after a slow summary send still holds its reservation against a !drop", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  // No !drop wait, so only the reservation stands between a !drop and a second open line.
  r.edit((s) => (s.config.lootDropWaitMin = 0));
  const start = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  await r.line("u2", "modmia", "!drop", { mod: true });
  await r.line("u1", "alice", "!loot");
  const close = lootOpenAt(r);
  t.mock.timers.tick(close - start);
  r.botReplies = [];
  r.sql("UPDATE loot_drop SET next_at = ? WHERE id = 1", close);
  const waiting = async (n: number) => {
    for (let i = 0; i < 600 && tw.waiting < n; i++) await sleep(5);
  };
  let releaseSummary = () => {};
  let releaseOpen = () => {};
  tw.hold = new Promise<void>((done) => (releaseSummary = done));
  const alarm = r.postLoot("nesszerra", Date.now());
  await waiting(1);
  t.mock.timers.tick(31_000);
  releaseSummary();
  tw.hold = new Promise<void>((done) => (releaseOpen = done));
  await waiting(2);
  assert.equal(tw.waiting, 2, "the automatic open line is with Twitch");
  let answer: string | null = null;
  const drop = r.line("u3", "modbo", "!drop", { mod: true }).then((x) => (answer = x));
  for (let i = 0; i < 100 && answer === null && tw.waiting < 3; i++) await sleep(5);
  const sends = tw.waiting;
  releaseOpen();
  await Promise.all([alarm, drop]);
  assert.equal(sends, 2, "no second open line while the first is in flight");
  assert.match(String(answer), /^A loot drop is still going\./);
});

test('chat bot: an unanswered challenge gets a "challenge expired" line, from the alarm or the next command, once', async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  const expire = () =>
    r.edit((s) => {
      for (const d of s.duels) if (d.status === "pending") d.expiresAt = Date.now() - 1;
    });
  // The alarm notices it: the bot posts the line itself, and it counts as a sent reply.
  assert.match(await r.line("u1", "alice", "!challenge @bob"), /alice challenges @bob/);
  expire();
  await r.alarm();
  const expired = "Challenge expired: @bob didn't answer alice within 60 s. alice, try again with !fight @bob";
  const posted = tw.sent.map((m) => [m.sender_id, m.message]);
  assert.deepEqual(posted, [["u9", expired]]);
  assert.equal((await r.adminView()).botStatus.sent, 1);
  await r.alarm();
  assert.equal(tw.sent.length, 1, "said once");
  // A later command notices it first: the line comes before that command's reply, and the alarm doesn't repeat it.
  await r.say("u1", "alice", "!challenge @bob");
  expire();
  const late = await r.say("u2", "bob", "!accept");
  assert.match(late.replies[0], /^Challenge expired: @bob didn't answer alice/);
  assert.match(late.replies[1], /nobody has challenged you yet/);
  await r.alarm();
  assert.equal(tw.sent.length, 1);
});

test("chat bot: after the stream has played a duel, the bot says who won, the Elo change and the pay, once", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  await r.say("u1", "alice", "!challenge @bob");
  assert.match((await r.say("u2", "bob", "!accept")).replies.join(" "), /Watch the stream for the winner/);
  const duel = r.completed();
  assert.ok(duel.revealAt > Date.now());
  await r.scheduleAlarm(r.state());
  assert.ok(must(r.ctx.storage.alarm) <= duel.revealAt + 1, "the alarm wakes for the reveal");
  await r.alarm();
  assert.equal(tw.sent.length, 0, "nothing before the stream has shown it");
  r.edit((s) => (must(s.duels.find((d) => d.id === duel.id)).revealAt = Date.now() - 1));
  await r.alarm();
  const [w, l] = duel.winnerId === "u1" ? ["alice", "bob"] : ["bob", "alice"];
  assert.equal(tw.sent.length, 1);
  // the default pay: $5 for the win, $3 for the loss
  const elo = (who: string, sign: string, pay: number) => `${who} \\d+ Elo \\(${sign}\\d+, \\+\\$${pay}\\)`;
  // the opening names both fighters and the duel's moment ("came back", "in one blow", ...)
  const result = `^(?:Upset! )?${w} [^!]*${l}[^!]*! ${elo(w, "\\+", 5)}, ${elo(l, "-", 3)}\\.$`;
  assert.match(tw.sent[0].message, new RegExp(result));
  await r.alarm();
  assert.equal(tw.sent.length, 1, "said once");
});

test("chat bot: a result line survives a full reply cap, a Twitch outage, a missed alarm and an alarm error", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob", "cara");
  const reveal = () =>
    r.edit((s) => {
      for (const d of s.duels) if ((d.revealAt ?? 0) > Date.now()) d.revealAt = Date.now() - 1;
    });
  const duel = async ({ shown = true } = {}) => {
    await r.say("u1", "alice", "!challenge @bob");
    await r.say("u2", "bob", "!accept");
    r.rested();
    if (shown) reveal();
  };
  const results = () => tw.sent.filter((m) => RESULT_LINE.test(m.message)).length;
  // A viewer spamming commands fills only the command share of the cap; the result still goes out.
  await duel({ shown: false });
  for (let i = 0; i < 20; i++) await r.say("u3", "cara", "!ranks");
  assert.equal(r.botStatus().heldReason, "reply_limit", "commands hit their share of the cap");
  reveal();
  await r.alarm();
  assert.equal(results(), 1, "the reserved lines carry the result");
  // Twitch down: the line stays due and the alarm comes back within seconds, then it goes out once.
  r.botReplies = [];
  tw.down = true;
  await duel();
  await r.alarm();
  assert.equal(results(), 1);
  assert.ok(must(r.ctx.storage.alarm) <= Date.now() + 5000, "retried soon");
  tw.down = false;
  await r.alarm();
  assert.equal(results(), 2);
  await r.alarm();
  assert.equal(results(), 2, "once");
  // The alarm never ran: the next command posts the result before its own reply.
  await duel();
  const before = tw.sent.length;
  await r.say("u3", "cara", "!ranks");
  assert.equal(results(), 3);
  assert.match(tw.sent[before].message, RESULT_LINE);
  // An error inside the alarm is logged and the next alarm is still set.
  const real = r.postReminder;
  r.postReminder = async () => {
    throw new Error("boom");
  };
  await duel();
  r.ctx.storage.alarm = null;
  await r.alarm();
  r.postReminder = real;
  assert.equal(results(), 4, "results go out before the failing step");
  assert.match((await r.logs("room"))[0].message, /^boom$/);
  assert.ok(r.ctx.storage.alarm, "the alarm is set again");
});

test("chat bot: a queued fight's turn opens after the result line, and its call line follows", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob", "cara");
  assert.match(await r.line("u1", "alice", "!challenge @bob"), /^alice challenges @bob!/);
  assert.equal(
    await r.line("u3", "cara", "!challenge @bob"),
    "cara is in line to fight bob. The challenge goes out when the arena is ready (held 2 min). !decline leaves the line.",
  );
  assert.match((await r.say("u2", "bob", "!accept")).reply, /^Fight on:/);
  await r.alarm();
  assert.equal(tw.sent.length, 0, "nothing while the result is hidden and the fight waits in line");
  r.edit((s) => {
    for (const d of s.duels) if (d.revealAt !== undefined) d.revealAt = Date.now() - 1;
    for (const p of s.players) if (p.respawnAt > 0) p.respawnAt = Date.now() - 1;
  });
  await r.alarm();
  assert.equal(tw.sent.length, 2);
  assert.match(tw.sent[0].message, RESULT_LINE);
  assert.equal(
    tw.sent[1].message,
    "@bob, cara's fight is up! Type !accept to fight or !decline to back out within 60 s.",
  );
  await r.alarm();
  assert.equal(tw.sent.length, 2, "said once");
});

test("chat bot: a fight that runs out of time in line is said once, and leaving the line says nothing more", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob", "cara");
  const expire = () =>
    r.edit((s) => {
      for (const d of s.duels) d.expiresAt = Date.now() + 60_000;
      for (const e of s.queue) e.expiresAt = Date.now() - 1;
    });
  const LINE = "@cara, your fight with alice timed out after 2 min in line. Try again with !fight @alice";
  await r.line("u1", "alice", "!challenge @bob");
  assert.match(await r.line("u3", "cara", "!challenge @alice"), /^cara is in line/);
  const wake = must(r.state().queue[0]).expiresAt;
  r.edit((s) => {
    for (const d of s.duels) d.expiresAt = Date.now() + 600_000;
  });
  await r.alarm();
  assert.equal(tw.sent.length, 0, "nothing while it waits");
  assert.ok(must(r.ctx.storage.alarm) <= wake, "the alarm is set for the 2 minutes");
  expire();
  await r.alarm();
  await r.alarm();
  assert.deepEqual(
    tw.sent.map((m) => m.message),
    [LINE],
    "said once",
  );
  // !decline takes it out of the line, so no timeout line follows
  assert.match(await r.line("u3", "cara", "!challenge @alice"), /^cara is in line/);
  assert.equal(await r.line("u3", "cara", "!decline"), "cara is out of the fight line.");
  expire();
  await r.alarm();
  assert.equal(tw.sent.length, 1);
});

test("chat bot: a page read that notices a timeout first leaves its line to the alarm, said once", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob", "cara");
  const texts = () => tw.sent.map((m) => m.message);
  await r.line("u1", "alice", "!challenge @bob");
  await r.line("u3", "cara", "!challenge @alice");
  r.edit((s) => {
    for (const e of s.queue) e.expiresAt = Date.now() - 1;
  });
  await r.call("/state");
  assert.equal(r.state().queue.length, 0, "the read dropped the entry");
  assert.deepEqual(texts(), []);
  assert.ok(must(r.ctx.storage.alarm) <= Date.now() + 1000, "the alarm is set for now");
  await r.alarm();
  assert.match(must(texts()[0]), /^@cara, your fight with alice timed out/);
  // the same for a challenge that ran out
  r.edit((s) => {
    for (const d of s.duels) d.expiresAt = Date.now() - 1;
  });
  await r.call("/state");
  await r.alarm();
  assert.equal(tw.sent.length, 2);
  assert.match(must(texts()[1]), /^Challenge expired: @bob didn't answer alice/);
  await r.alarm();
  assert.equal(tw.sent.length, 2, "each said once");
  assert.equal(r.unsaidSince, undefined);
  assert.ok((r.ctx.storage.alarm ?? Infinity) > Date.now() + 1000, "no alarm loop");
});

test("chat bot: the reply cap holds a queued turn, and the alarm retries it soon", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob", "cara");
  await r.line("u1", "alice", "!challenge @bob");
  await r.line("u3", "cara", "!challenge @bob");
  await r.line("u2", "bob", "!decline");
  r.botReplies = Array(13).fill(Date.now());
  await r.alarm();
  assert.equal(r.state().duels.filter((d) => d.status === "pending").length, 0, "no challenge opened under the cap");
  assert.equal(tw.sent.length, 0, "no call line under the cap");
  assert.ok(must(r.ctx.storage.alarm) >= Date.now() + 4000, "the turn retries in 5 s");
  r.advance("nesszerra", { type: "tick" }, Date.now());
  assert.equal(r.state().duels.filter((d) => d.status === "pending").length, 0, "a plain tick opens nothing");
  r.botReplies = [];
  await r.alarm();
  assert.equal(tw.sent.length, 1);
  assert.equal(
    tw.sent[0].message,
    "@bob, cara's fight is up! Type !accept to fight or !decline to back out within 60 s.",
  );
  await r.alarm();
  assert.equal(tw.sent.length, 1, "said once");
});

test("chat bot: !fight challenges, !accept accepts, and a bare !fight never accepts", async () => {
  const r = await botRoom({}, "alice", "bob");
  assert.match(await r.line("u1", "alice", "!fight @bob"), /^alice challenges @bob! @bob, type !accept to fight/);
  assert.equal(
    await r.line("u2", "bob", "!fight"),
    "@bob, type !accept to fight alice or !decline to back out.",
    "a bare !fight with a challenge to bob names the answer",
  );
  assert.equal(
    r.state().duels.filter((d) => d.status === "pending").length,
    1,
    "the bare !fight leaves the challenge open",
  );
  assert.match(await r.line("u2", "bob", "!ACCEPT"), /^Fight on: alice \(\d+\) vs bob \(\d+\)!/);
});

test("chat bot: a bare !fight with no challenge to the viewer keeps the name prompt", async () => {
  const r = await botRoom({}, "alice", "bob");
  assert.equal(await r.line("u2", "bob", "!fight"), "Challenge who? Name your rival: !fight @name");
  assert.match(await r.line("u1", "alice", "!fight @bob"), /^alice challenges @bob!/);
  // alice challenged bob, so the open challenge is from alice, not to her
  assert.equal(await r.line("u1", "alice", "!fight"), "Challenge who? Name your rival: !fight @name");
});

test("chat bot, botCompact on: short !fight, !accept, result, !wallet, !daily, !fray and reminder lines", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  await r.devLive(true, "s1");
  assert.equal((await r.cfg({ botCompact: true })).body.ok, true);
  assert.equal(await r.line("u1", "alice", "!fight @bob"), "@bob, alice wants a fight: !accept or !decline (60 s)");
  assert.equal(await r.line("u2", "bob", "!accept"), "Fight on: alice vs bob!");
  const duel = r.completed();
  await r.scheduleAlarm(r.state());
  r.edit((s) => (must(s.duels.find((d) => d.id === duel.id)).revealAt = Date.now() - 1));
  await r.alarm();
  const [w, l] = duel.winnerId === "u1" ? ["alice", "bob"] : ["bob", "alice"];
  assert.equal(tw.sent.length, 1);
  assert.match(tw.sent[0].message, new RegExp("^" + w + " beat " + l + "! \\+\\d+ Elo, \\+\\$5$"));
  assert.match(
    await r.line("u1", "alice", "!wallet"),
    /^@alice: \$\d+(, \$\d+ style)?, \d+ points?, \d+-stream streak$/,
  );
  assert.equal(await r.line("u1", "alice", "!daily"), "@alice checked in! +1 point");
  const fray = "Type !fight @name to duel, !accept to answer. More: https://staging.example/?channel=nesszerra";
  assert.equal(await r.line("u1", "alice", "!fray"), fray);
  r.edit((s) => (s.config.reminderMin = 30));
  const due = r.reminderDue(r.state());
  const sent = tw.sent.length;
  await r.postReminder("nesszerra", due);
  assert.deepEqual(
    tw.sent.slice(sent).map((m) => m.message),
    [fray],
  );
});

test("chat bot: a saved !drop still answers in a loot channel, and no drop opens", async () => {
  const r = await botRoom(LOOT, "alice");
  r.sql("INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES ('!drop', 'dropped', 1, 'owner1')");
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "dropped");
  assert.equal(lootOpenAt(r), 0, "no drop opened");
});

test("loot: a !loot saved before drops ran stays editable, and no drop opens while it answers", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  r.sql("INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES ('!loot', 'mine', 1, 'owner1')");
  const edited = await r.admin("saveCommand", { name: "!loot", oldName: "!loot", reply: "still mine" }, OWNER);
  assert.equal(edited.body.ok, true);
  assert.equal(await r.line("u1", "alice", "!loot"), "still mine");
  assert.equal(await openLootDrop(r, "nesszerra", Date.now()), "unavailable");
  assert.equal(tw.sent.length, 0);
});

test("loot: the bot turned off while Twitch is asked about the stream opens no drop", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.say("u1", "alice", "!ranks"); // the room learns the bot (u9) and the channel (owner1)
  await r.devLive(true);
  const opening = openLootDrop(r, "nesszerra", Date.now());
  r.edit((s) => (s.config.botEnabled = false));
  assert.equal(await opening, "unavailable");
  assert.equal(tw.sent.length, 0);
});

test("a channel that is turned off gets no loot drop and no reminder; turned on again, it does", async (t) => {
  const tw = fakeTwitch(t);
  const { AUTH } = sqliteAuth();
  const env = { ...tw.env, AUTH, LOOT_CHANNELS: '["*"]' };
  const r = await botRoom({ ...env }, "alice");
  await r.say("u1", "alice", "!ranks"); // the room learns the bot (u9) and the channel (owner1)
  await r.devLive(true);
  const rec = { id: "55", login: "newstreamer", enabledAt: 1 };
  const post = async (channel: object) => {
    await record(r.env, "channel:newstreamer", channel, Date.now() + 3_600_000);
    forgetChannel();
    r.sql("UPDATE bot_reminder SET next_at = 1 WHERE id = 1");
    const why = await openLootDrop(r, "newstreamer", Date.now());
    r.edit((s) => (s.config.reminderMin = 30));
    await r.postReminder("newstreamer", Date.now());
    return [why, tw.sent.length];
  };
  assert.deepEqual(await post({ ...rec, pausedAt: 5, pausedBy: "broadcaster" }), ["unavailable", 0]);
  assert.deepEqual(await post(rec), ["", 2]);
});

test("a channel turned off mid-lookup opens no drop, and one turned off while a drop is open posts no summary", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, AUTH: sqliteAuth().AUTH, LOOT_CHANNELS: '["*"]' }, "alice");
  await r.say("u1", "alice", "!ranks"); // the room learns the bot (u9) and the channel (owner1)
  await r.devLive(true);
  const turn = async (off: object) => {
    const rec = { id: "55", login: "newstreamer", enabledAt: 1, ...off };
    await record(r.env, "channel:newstreamer", rec, Date.now() + 3_600_000);
    forgetChannel();
  };
  const OFF = { pausedAt: 5, pausedBy: "broadcaster" };
  await turn({});
  r.sql("DELETE FROM dev_live"); // the stream lookup goes to Twitch, and the channel goes off before it answers
  const twitch = globalThis.fetch;
  const lookups = t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    if (String(args[0]).includes("/streams")) await turn(OFF);
    return twitch(...args);
  });
  await openLootDrop(r, "newstreamer", Date.now());
  assert.ok(lookups.mock.callCount() > 0, "Twitch was asked");
  assert.equal(tw.sent.length, 0, "no drop");
  lookups.mock.restore();
  await turn({});
  await r.devLive(true);
  assert.equal(await openLootDrop(r, "newstreamer", Date.now()), "");
  await r.line("u1", "alice", "!loot");
  await turn(OFF);
  await r.postLoot("newstreamer", lootOpenAt(r));
  assert.equal(tw.sent.length, 1, "only the open line went out");
  assert.deepEqual([lootOpenAt(r), lootSummaryOwed(r)], [0, null], "closed, with nothing owed for later");
});

test("new channels start at 15 and 30 min and keep them; a room first visited before that stays at 30 and 0", async () => {
  const timers = (r: TestRoom) => [r.state().config.lootEveryMin, r.state().config.reminderMin];
  const fresh = new TestRoom(fakeCtx(), asEnv({ INTERNAL_SECRET: SECRET }));
  await fresh.adminView(); // writes config_history, but no game_state row
  fresh.stateCache = undefined;
  assert.deepEqual(timers(fresh), [15, 30]);
  const old = new TestRoom(fakeCtx(), asEnv({ INTERNAL_SECRET: SECRET }));
  old.sql(
    "INSERT INTO config_history (version, config, actor_id, actor_name, at, note) VALUES (1, ?, 'system', '', 1, 'initial')",
    JSON.stringify({ ...defaultConfig(), botCompact: undefined }),
  );
  assert.deepEqual(timers(old), [30, 0]);
});

test("chat bot, botCompact on: the loot open line is short", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  assert.equal((await r.cfg({ botCompact: true })).body.ok, true);
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "");
  assert.deepEqual(
    tw.sent.map((m) => m.message),
    ["Loot drop! Type !loot (60 s)"],
  );
});

test("chat bot, botCompact on: the expired challenge line is short", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom(tw.env, "alice", "bob");
  assert.equal((await r.cfg({ botCompact: true })).body.ok, true);
  assert.equal(await r.line("u1", "alice", "!fight @bob"), "@bob, alice wants a fight: !accept or !decline (60 s)");
  r.edit((s) => {
    for (const d of s.duels) if (d.status === "pending") d.expiresAt = Date.now() - 1;
  });
  await r.alarm();
  assert.deepEqual(
    tw.sent.map((m) => m.message),
    ["@bob didn't answer alice in 60 s."],
  );
});

test("chat bot: !challenge and !duel are hidden aliases; !top is a legacy hint and a custom row wins", async () => {
  const r = await botRoom({}, "alice", "bob");
  assert.match(await r.line("u1", "alice", "!challenge @bob"), /^alice challenges @bob!/);
  assert.equal(
    await r.line("u2", "bob", "!duel"),
    "@bob, type !accept to fight alice or !decline to back out.",
    "a bare !duel with a challenge to bob names the answer",
  );
  assert.match(await r.line("u2", "bob", "!accept"), /^Fight on: alice \(\d+\) vs bob \(\d+\)!/);
  assert.match(await r.line("u1", "alice", "!top"), /^Use !ranks instead of !top\. Top \d: /);
  assert.equal(await r.line("u1", "alice", "!elo @bob,"), "!elo is retired. Use !ranks for the leaderboard.");
  // A saved custom !top row wins over the legacy word.
  r.sql(
    "INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES (?, ?, ?, ?)",
    "!top",
    "custom top",
    1,
    "mod",
  );
  assert.equal(await r.line("u1", "alice", "!top"), "custom top");
});

test("!checkin does not count a win the stream has not shown yet", async () => {
  const r = await botRoom(DEV, "alice", "bob");
  await r.devLive(true, "s1");
  await r.say("u1", "alice", "!challenge @bob");
  await r.say("u2", "bob", "!accept");
  const d = r.completed();
  assert.ok(d.revealAt > Date.now());
  const [id, login] = d.winnerId === "u1" ? ["u1", "alice"] : ["u2", "bob"];
  assert.match(await r.line(id, login, "!checkin"), / 1 point to spend /, "the hidden win is not counted");
});

test("debug bot: a challenge aimed at the bot is fought back, !fray spar challenges you; off without BOT_DEBUG", async () => {
  const r = await botRoom({ BOT_DEBUG: "1" }, "alice", "pixbot");
  await r.devLive(false);
  const fought = await r.say("u1", "alice", "!challenge @pixbot");
  assert.equal(fought.replies.length, 2);
  assert.match(fought.replies[0], /alice challenges @pixbot/);
  assert.match(fought.replies[1], /Fight on: alice vs pixbot/);
  assert.ok(r.state().duels.some((d) => d.status === "completed" && d.a === "u1" && d.b === "u9"));
  await sleep(10);
  r.rested();
  r.edit((s) => s.duels.forEach((d) => (d.revealAt = 0)));
  const spar = await r.say("u1", "alice", "!fray spar");
  assert.deepEqual(spar.replies.length, 1);
  assert.match(spar.reply, /pixbot challenges @alice/);
  assert.ok(r.state().duels.some((d) => d.status === "pending" && d.a === "u9" && d.b === "u1"));
  assert.match(await r.line("u9", "pixbot", "!fray spar"), /can't spar with itself/);

  const plain = await botRoom({ BOT_LOGIN: "pixbot" }, "alice", "pixbot");
  // Without BOT_DEBUG the bot account is a fixed fighter: a challenge on it is an unrated quick duel. It is still refused as a wallet.
  const once = await plain.say("u1", "alice", "!challenge @pixbot");
  assert.match(once.reply, /^Fight on: alice vs PixFray bot! /);
  assert.deepEqual(
    plain.state().duels.map((d) => [d.status, d.unrated]),
    [["completed", "bot"]],
    "one unrated bot fight",
  );
  const give = await plain.line("u1", "alice", "!give @pixbot 5");
  assert.equal(give, "The bot doesn't take dollars. Give them to a rival!");
  assert.match(await plain.line("u1", "alice", "!fray spar"), /gear up/i, "spar is just the help reply");
});

test("chat bot: !fight on the bot is an instant unrated quick duel, logged as quick_duel, and writes no profile for the bot", async () => {
  const r = await botRoom({ BOT_LOGIN: "pixfray" }, "alice");
  const fought = await r.say("u1", "alice", "!fight @pixfray");
  assert.equal(
    fought.reply,
    "Fight on: alice vs PixFray bot! Watch the stream for the winner. Just for fun (PixFray bot): no Elo or dollars.",
  );
  const [command] = await r.logs("command");
  assert.equal(command?.context.reason, "quick_duel");
  assert.equal(r.state().duels.find((d) => d.status === "completed")?.unrated, "bot");
  assert.deepEqual(r.sql("SELECT user_id FROM profiles WHERE user_id = 'u9'"), [], "the bot has no profile row");
  assert.ok(
    !(await r.logs("warn")).some((l) => /not saved/.test(l.message)),
    "no profile-not-saved warning after the bot fight",
  );
  const dollars = r.sql("SELECT dollars FROM profiles WHERE user_id = 'u1'");
  assert.equal(dollars.length, 1, "the viewer has a saved profile to pay from");
  const give = await r.line("u1", "alice", "!give @pixfray 5");
  assert.equal(give, "The bot doesn't take dollars. Give them to a rival!");
  assert.deepEqual(r.sql("SELECT dollars FROM profiles WHERE user_id = 'u1'"), dollars, "nothing paid to the bot");
  assert.deepEqual(r.sql("SELECT user_id FROM profiles WHERE user_id = 'u9'"), [], "still no bot profile row");
});

test("debug bot on the real login: !fight @pixfray is one bot fight, the saved bot row is left alone, and !fray spar still works", async () => {
  const r = await botRoom({ BOT_DEBUG: "1", BOT_LOGIN: "pixfray" }, "alice", "pixfray");
  await r.devLive(false);
  const before = r.sql("SELECT elo, wins, losses FROM profiles WHERE user_id = 'u9'");
  const fought = await r.say("u1", "alice", "!fight @pixfray");
  assert.match(fought.reply, /^Fight on: alice vs /);
  assert.equal(r.state().duels.filter((d) => d.status === "completed").length, 1, "one fight");
  assert.deepEqual(r.sql("SELECT elo, wins, losses FROM profiles WHERE user_id = 'u9'"), before, "bot row unchanged");
  await sleep(10);
  r.rested();
  r.edit((s) => s.duels.forEach((d) => (d.revealAt = 0)));
  const spar = await r.say("u1", "alice", "!fray spar");
  assert.match(spar.reply, /pixfray challenges @alice/);
});

test("debug bot: the real bot login (pixfray, a known chat bot) still plays every e2e step on the test site", async (t) => {
  const r = await botRoom({ BOT_DEBUG: "1" }, "alice", "bob", "pixfray");
  await r.devLive(false);
  const run = await r.say("u1", "alice", "!fray e2e", { mod: true });
  assert.match(run.replies[0], /^PixFray e2e, pixfray vs alice: 14 of 14 steps passed\.$/);
  // Outside the bot's own commands, a chat line from pixfray is still ignored.
  const open = () => r.state().duels.filter((d) => d.status === "pending").length;
  const before = open();
  const realNow = Date.now;
  t.mock.method(Date, "now", () => realNow() + 60_000); // past the reveal of the run's last fight
  await r.say("u9", "pixfray", "!challenge @bob");
  assert.equal(open(), before, "pixfray's own typed !challenge opens no duel");
});

test("debug bot: !fray e2e plays every command once against the asker and posts which steps passed", async () => {
  const r = await botRoom({ BOT_DEBUG: "1" }, "alice", "pixbot");
  await r.devLive(false);
  assert.match(await r.line("u1", "alice", "!fray e2e"), /only the broadcaster or a mod/);
  const run = await r.say("u1", "alice", "!fray e2e", { mod: true });
  assert.match(run.replies[0], /^PixFray e2e, pixbot vs alice: 14 of 14 steps passed\.$/);
  const detail = run.replies.slice(1).join(" · ");
  assert.doesNotMatch(detail, /FAIL/);
  assert.match(detail, /daily ok \(not_live\)/);
  assert.match(detail, /accept by alice ok \(quick_duel\)/);
  assert.ok(run.replies.every((line: string) => line.length <= 480));
  const open = r.state().duels.filter((d) => d.status === "pending" || d.status === "active");
  assert.equal(open.length, 0, "the run leaves no open duel");
  // Right after, the pair is still in its cooldown: the run stops at the first challenge and says so.
  const again = await r.say("u1", "alice", "!fray e2e", { mod: true });
  assert.match(again.replies[0], /stopped early/);
  assert.match(again.replies.slice(1).join(" "), /FAIL fight @alice/);
  // The bot account names an opponent; nobody needs a fighter it doesn't have.
  for (const [id, login, text, reply] of [
    ["u9", "pixbot", "!fray e2e", /name the opponent/],
    ["u9", "pixbot", "!fray e2e @nobody", /@nobody has no saved fighter/],
    ["owner1", "nesszerra", "!fray e2e", /@nesszerra has no saved fighter/],
  ] satisfies [string, string, string, RegExp][])
    assert.match(await r.line(id, login, text), reply, login + " " + text);
});

test("!checkin test mode: answers while offline with what a check-in would give, saves nothing, ends by itself, and steps aside when live", async (t) => {
  const r = await benchRoom(DEV, { quick: true });
  const say = (id: string, login: string) => r.reply(id, login, "checkin");
  const test = (on: boolean) => r.post("/checkin-test", { on, by: "ModMia" });
  const checkinTest = async () => (await r.adminView()).checkinTest;
  await r.save("u1", "alice");
  await r.devLive(true, "s1");
  assert.match(await say("u1", "alice"), /^@alice checked in! \+1 point/);
  await r.devLive(false);
  assert.equal(await checkinTest(), null);
  const on = (await test(true)).body.checkinTest;
  assert.equal(on.by, "ModMia");
  assert.ok(on.until > Date.now() + 14 * 60_000 && on.until <= Date.now() + 15 * 60_000);
  assert.deepEqual(await checkinTest(), on);
  const before = await r.profile("u1");
  const reply = "[Test, not saved] @alice would check in, 2 streams in a row! +1 point, 2 points to spend.";
  assert.equal(await say("u1", "alice"), reply, "the next stream continues the streak");
  assert.equal(await say("u1", "alice"), reply, "repeatable: nothing was saved");
  const after = await r.profile("u1");
  assert.deepEqual([after.bonus, after.checkins, after.streak], [before.bonus, before.checkins, before.streak]);
  assert.equal(must(r.sql("SELECT COUNT(*) AS n FROM streams")[0]).n, 1, "no stream row for a test");
  assert.match(await say("u2", "bob"), /no fighter/, "a viewer without a fighter still hears how to get one");
  // live wins over test mode: a real check-in, saved
  await r.devLive(true, "s2");
  assert.match(await say("u1", "alice"), /^@alice checked in, 2 streams in a row! \+1 point/);
  await r.devLive(false);
  assert.equal((await test(false)).body.checkinTest, null);
  const closed = "Check-ins open while nesszerra is live. See you next stream!";
  assert.equal(await say("u1", "alice"), closed);
  // it switches itself off after 15 minutes
  await test(true);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 15 * 60_000 + 1);
  assert.equal(await say("u1", "alice"), closed);
  assert.equal(await checkinTest(), null);
});

test("viewer sprites: send, mod approves, worn and in the catalog with its owner; reject, replace, remove, limits", async () => {
  const r = room();
  await r.save("u1", "alice");
  const send = (userId: string, label: string, extra: Extra = {}) => {
    const [username, displayName] = userId === "u1" ? ["alice", "Alice"] : ["bob", "Bob"];
    return r.post("/sprites", { userId, username, displayName, label, image: b64(makePng(64, 96)), ...extra });
  };
  const review = (id: string, action: string) =>
    r.post("/sprites/review", { id, action, actorId: "mod1", actorName: "Mod" });
  const headers = { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  const raw = (path: string) => r.fetch(new Request("https://room" + path, { headers }));
  const catalog = async () => (await r.call("/catalog")).body;
  const mine = async () => (await r.call("/sprites/mine?userId=u1")).body;
  // What alice wears: on her stored profile, on stage, and in build slot 1 (null until that slot exists).
  const worn = async () => {
    const build = r.sql("SELECT data FROM builds WHERE user_id = 'u1' AND slot = 1")[0];
    return [(await r.profile("u1")).avatar, r.player("u1").avatar, build ? JSON.parse(build.data).avatar : null];
  };

  const first = await send("u1", "My Cat!", { ai: true });
  assert.equal(first.status, 201);
  const id1 = first.body.pending.id;
  assert.match(id1, /^v-my-cat-[0-9a-f]{6}$/);
  const { status, ai, width, height } = first.body.pending;
  assert.deepEqual([status, ai, width, height], ["pending", true, 64, 96]);
  const m = await mine();
  assert.deepEqual([m.pending.id, m.live, m.rejected, m.submitsLeft, m.aiLeft], [id1, null, null, 5, 3]);
  assert.equal((await raw("/sprites/png/pending?userId=u1")).headers.get("content-type"), "image/png");
  // Waiting sprites are not public.
  assert.deepEqual(await catalog(), []);
  assert.equal((await raw("/asset/" + id1)).status, 404);
  assert.equal((await r.call("/sprites/list")).body.pending.length, 1);
  assert.equal((await review(id1, "remove")).status, 409);

  // Approve: on the saved fighter and the overlay's player, in the catalog for its owner only, the PNG public.
  const ws = r.live();
  assert.deepEqual((await review(id1, "approve")).body, { ok: true, id: id1, status: "live" });
  assert.deepEqual(await worn(), [id1, id1, null]);
  r.flushLive(); // the snapshot would go out LIVE_FLUSH_MS later
  assert.ok(ws.sent.length > 0);
  const entry = (await catalog())[0];
  const frames = [{ x: 0, y: 0, w: 64, h: 96 }];
  const listing = [id1, "u1", "single", "/api/assets/nesszerra/" + id1, frames, "Uploaded by Alice"];
  assert.deepEqual([entry.id, entry.owner, entry.mode, entry.url, entry.frames, entry.license], listing);
  const asset = await raw("/asset/" + id1);
  assert.deepEqual([asset.status, asset.headers.get("content-type")], [200, "image/png"]);
  assert.equal((await review(id1, "approve")).status, 409);

  // A second approved sprite replaces the first everywhere, build slots included.
  const slot1 = JSON.stringify({ avatar: id1, color: "#123456" });
  r.sql("INSERT INTO builds (user_id, slot, data) VALUES ('u1', 1, ?)", slot1);
  const id2 = (await send("u1", "Dog")).body.pending.id;
  await review(id2, "approve");
  const listed = (await catalog()).map((e: { id: string }) => e.id);
  assert.deepEqual(listed, [id2]);
  assert.equal((await raw("/asset/" + id1)).status, 404);
  assert.deepEqual(await worn(), [id2, id2, id2]);

  // Reject: the image is dropped and the viewer sees it; a new send clears the rejection.
  const id3 = (await send("u1", "Frog")).body.pending.id;
  assert.equal((await review(id3, "reject")).body.status, "rejected");
  assert.equal((await raw("/sprites/png/" + id3)).status, 404);
  const after = await mine();
  const liveUrl = "/api/assets/nesszerra/" + id2;
  assert.deepEqual([after.rejected.id, after.pending, after.live.id, after.live.url], [id3, null, id2, liveUrl]);
  // A viewer with no fighter yet: approval only adds it to the catalog.
  const idb = (await send("u2", "Bob Sprite")).body.pending.id;
  await review(idb, "approve");
  assert.equal(await r.profile("u2"), null);
  const owners = (await catalog()).flatMap((e: { id: string; owner: string }) => [e.id, e.owner]);
  assert.deepEqual(owners, [id2, "u1", idb, "u2"]);

  // Remove: fighters wearing it go back to the default character.
  assert.equal((await review(id2, "remove")).body.status, "removed");
  assert.deepEqual(await worn(), ["player", "player", "player"]);

  // Withdraw a waiting one; the daily send limit counts withdrawn and rejected sends too.
  await send("u1", "Owl");
  assert.equal((await r.call("/sprites/mine?kind=pending&userId=u1", { method: "DELETE" })).body.ok, true);
  assert.equal((await r.call("/sprites/mine?kind=pending&userId=u1", { method: "DELETE" })).status, 404);
  await send("u1", "Bat");
  await send("u1", "Elk");
  const over = await send("u1", "Rat");
  assert.deepEqual([over.status, over.body.reason], [429, "daily_limit"]);
  const jpeg = b64(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]));
  for (const [userId, label, extra, reason] of [
    ["u1", "x".repeat(25), {}, "invalid_label"],
    ["u2", "Big", { image: b64(makePng(129, 64)) }, "image_dimensions"],
    ["u2", "Jpeg", { image: jpeg }, "not_png"],
  ] satisfies [string, string, Extra, string][])
    assert.equal((await send(userId, label, extra)).body.reason, reason, label);
});

test("sprite walks: refuses a 3-frame walk", async () => {
  const r = room();
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "Alice",
    label: "Walk",
    image: b64(makePng(64, 96)),
    walk: b64(makePng(384, 96)),
  });
  assert.equal(sent.status, 400);
  assert.equal(sent.body.reason, "image_dimensions");
  assert.equal(sent.body.error, "The walk frames don't match the sprite");
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM viewer_sprites")[0].n, 0, "nothing stored");
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM sprite_usage")[0].n, 0, "no send counted");
});

test("sprite walks: refuses a walk over 64 KB", async () => {
  const r = room();
  const still = makePng(64, 96),
    base = makePng(512, 96),
    cap = SPRITE_LIMITS.walkMaxBytes;
  assert.equal(cap, 65_536);
  const walk = makePng(512, 96, { extra: [["tEXt", Buffer.alloc(cap + 1 - base.length - 12)]] });
  assert.equal(walk.length, cap + 1, "the PNG is valid and exactly one byte over the cap");
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "Alice",
    label: "Walk",
    image: b64(still),
    walk: b64(walk),
  });
  assert.equal(sent.status, 413);
  assert.equal(sent.body.reason, "image_too_large");
  assert.equal(sent.body.error, "The image is larger than 64 KB");
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM viewer_sprites")[0].n, 0, "nothing stored");
});

test("sprite walks: refuses an animated still or walk", async () => {
  const r = room();
  const still = makePng(64, 96),
    walk = makePng(512, 96),
    chunks = ["acTL", "fcTL", "fdAT"] as const;
  const send = (image: string, walkImage: string) =>
    r.post("/sprites", {
      userId: "u1",
      username: "alice",
      displayName: "Alice",
      label: "Anim",
      image,
      walk: walkImage,
    });
  for (const chunk of chunks) {
    const animated = makePng(64, 96, { extra: [[chunk, Buffer.alloc(chunk === "fcTL" ? 26 : 8)]] });
    for (const sent of [
      await send(b64(animated), b64(walk)),
      await send(b64(still), b64(makePng(512, 96, { extra: [[chunk, Buffer.alloc(chunk === "fcTL" ? 26 : 8)]] }))),
    ]) {
      assert.equal(sent.status, 415, chunk);
      assert.equal(sent.body.reason, "not_png", chunk);
      assert.equal(sent.body.error, "Animated PNGs are not allowed", chunk);
    }
  }
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM viewer_sprites")[0].n, 0, "nothing stored");
});

test("sprite walks: a send with a walk stores it and reports hasWalk", async () => {
  const r = room();
  const walk = makePng(512, 96);
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "Alice",
    label: "Walker",
    image: b64(makePng(64, 96)),
    walk: b64(walk),
  });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.pending.hasWalk, true);
  assert.equal(sent.body.pending.walkOk, false);
  const row = r.sql("SELECT walk, walk_ok FROM viewer_sprites")[0];
  assert.deepEqual(Buffer.from(row.walk), walk);
  assert.equal(row.walk_ok, 0);
  const mine = (await r.call("/sprites/mine?userId=u1")).body;
  assert.equal(mine.pending.hasWalk, true);
  assert.equal(mine.pending.walkOk, false);
  const listed = (await r.call("/sprites/list")).body;
  assert.equal(listed.pending[0].hasWalk, true);
  assert.equal(listed.pending[0].walkOk, false);
});

test("sprite walks: a send without walk has hasWalk false", async () => {
  const r = room();
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "Alice",
    label: "Still",
    image: b64(makePng(64, 96)),
  });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.pending.hasWalk, false);
  assert.equal(sent.body.pending.walkOk, false);
  const row = r.sql("SELECT walk, walk_ok FROM viewer_sprites")[0];
  assert.equal(row.walk, null);
  assert.equal(row.walk_ok, 0);
});

test("an existing viewer_sprites table gains the two columns", () => {
  const ctx = fakeCtx();
  ctx.storage.sql.exec(
    "CREATE TABLE viewer_sprites (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, username TEXT NOT NULL, display_name TEXT NOT NULL, label TEXT NOT NULL, status TEXT NOT NULL, png BLOB NOT NULL, bytes INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, ai INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, reviewed_by TEXT NOT NULL DEFAULT '', reviewed_at INTEGER NOT NULL DEFAULT 0)",
  );
  ctx.storage.sql.exec(
    "INSERT INTO viewer_sprites (id, user_id, username, display_name, label, status, png, bytes, width, height, ai, created_at) VALUES ('v-old-aaaaaa', 'u1', 'alice', 'Alice', 'Old', 'pending', X'', 0, 64, 96, 0, 1)",
  );
  new ChannelRoom(ctx, asEnv({ INTERNAL_SECRET: SECRET }));
  const cols = ctx.storage.sql
    .exec("PRAGMA table_info(viewer_sprites)")
    .toArray()
    .map((c) => c.name);
  assert.ok(cols.includes("walk"), "walk column added");
  assert.ok(cols.includes("walk_ok"), "walk_ok column added");
  const row = ctx.storage.sql.exec("SELECT walk, walk_ok FROM viewer_sprites WHERE id = 'v-old-aaaaaa'").toArray()[0];
  assert.equal(row.walk, null);
  assert.equal(row.walk_ok, 0);
});

test("an existing sprite_usage table gains the failure count, 0 on old rows", () => {
  const ctx = fakeCtx();
  ctx.storage.sql.exec(
    "CREATE TABLE sprite_usage (user_id TEXT NOT NULL, day TEXT NOT NULL, submits INTEGER NOT NULL DEFAULT 0, ai INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, day))",
  );
  ctx.storage.sql.exec(
    "INSERT INTO sprite_usage (user_id, day, submits, ai) VALUES ('u1', ?, 2, 1)",
    new Date().toISOString().slice(0, 10),
  );
  new ChannelRoom(ctx, asEnv({ INTERNAL_SECRET: SECRET }));
  // Reopening after a restore runs the same migration again and must not throw.
  new ChannelRoom(ctx, asEnv({ INTERNAL_SECRET: SECRET }));
  const row = ctx.storage.sql.exec("SELECT submits, ai, ai_failed FROM sprite_usage WHERE user_id = 'u1'").toArray()[0];
  assert.equal(row.submits, 2);
  assert.equal(row.ai, 1);
  assert.equal(row.ai_failed, 0);
});

test("sprite walks: approve without a walk flag is refused and stays pending", async () => {
  const r = room();
  const headers = { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  const raw = (path: string) => r.fetch(new Request("https://room" + path, { headers }));
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "Alice",
    label: "Walker",
    image: b64(makePng(64, 96)),
    walk: b64(makePng(512, 96)),
  });
  const id = sent.body.pending.id;
  const review = (extra: Extra = {}) =>
    r.post("/sprites/review", { id, action: "approve", actorId: "mod1", actorName: "Mod", ...extra });
  const refused = await review();
  assert.equal(refused.status, 409);
  assert.deepEqual(
    [refused.body.reason, refused.body.error],
    ["walk_unseen", "This sprite has walk frames. Reload the mod page and check them before approving."],
  );
  const badFlag = await review({ walk: "yes" });
  assert.deepEqual([badFlag.status, badFlag.body.reason], [400, "invalid_action"]);
  const row = r.sql("SELECT status, walk, walk_ok FROM viewer_sprites WHERE id = ?", id)[0];
  assert.equal(row.status, "pending");
  assert.ok(row.walk, "the walk is kept");
  assert.equal(row.walk_ok, 0);
  assert.deepEqual((await r.call("/catalog")).body, []);
  assert.equal((await raw("/asset/" + id + "_walk")).status, 404);
});

test("sprite walks: walk:false approves and drops the walk", async () => {
  const r = room();
  const headers = { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  const raw = (path: string) => r.fetch(new Request("https://room" + path, { headers }));
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "Alice",
    label: "Walker",
    image: b64(makePng(64, 96)),
    walk: b64(makePng(512, 96)),
  });
  const id = sent.body.pending.id;
  const approved = await r.post("/sprites/review", {
    id,
    action: "approve",
    walk: false,
    actorId: "mod1",
    actorName: "Mod",
  });
  assert.deepEqual([approved.status, approved.body.status], [200, "live"]);
  const row = r.sql("SELECT walk, walk_ok FROM viewer_sprites WHERE id = ?", id)[0];
  assert.equal(row.walk, null);
  assert.equal(row.walk_ok, 0);
  const entry = (await r.call("/catalog")).body[0];
  assert.equal("walk" in entry, false, "no walk in the catalog entry");
  assert.deepEqual(entry.frames, [{ x: 0, y: 0, w: 64, h: 96 }]);
  assert.equal((await raw("/asset/" + id)).status, 200);
  assert.equal((await raw("/asset/" + id + "_walk")).status, 404);
  assert.equal((await raw("/sprites/png/" + id + "_walk")).status, 404);
});

test("sprite walks: walk:true serves <id>_walk and lists it in the catalog", async () => {
  const r = room();
  const headers = { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  const raw = (path: string) => r.fetch(new Request("https://room" + path, { headers }));
  const still = makePng(64, 96),
    walk = makePng(512, 96);
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "Alice",
    label: "Walker",
    image: b64(still),
    walk: b64(walk),
  });
  const id = sent.body.pending.id;
  const approved = await r.post("/sprites/review", {
    id,
    action: "approve",
    walk: true,
    actorId: "mod1",
    actorName: "Mod",
  });
  assert.deepEqual([approved.status, approved.body.status], [200, "live"]);
  const row = r.sql("SELECT walk, walk_ok FROM viewer_sprites WHERE id = ?", id)[0];
  assert.deepEqual(Buffer.from(row.walk), walk);
  assert.equal(row.walk_ok, 1);
  const entry = (await r.call("/catalog")).body[0];
  assert.deepEqual(entry.walk, {
    url: "/api/assets/nesszerra/" + id + "_walk",
    frames: [0, 1, 2, 3].map((i) => ({ x: i * (64 + 64), y: 0, w: 64 + 64, h: 96 })),
  });
  const pub = await raw("/asset/" + id + "_walk");
  assert.deepEqual([pub.status, pub.headers.get("content-type")], [200, "image/png"]);
  assert.equal(pub.headers.get("cache-control"), "public, max-age=86400, immutable");
  assert.deepEqual(Buffer.from(await pub.arrayBuffer()), walk);
  const mod = await raw("/sprites/png/" + id + "_walk");
  assert.deepEqual([mod.status, mod.headers.get("cache-control")], [200, "private, no-store"]);
  assert.deepEqual(Buffer.from(await mod.arrayBuffer()), walk);
});

test("sprite walks: pending or rejected walk is 404 in public", async () => {
  const r = room();
  const headers = { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  const raw = (path: string) => r.fetch(new Request("https://room" + path, { headers }));
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "Alice",
    label: "Walker",
    image: b64(makePng(64, 96)),
    walk: b64(makePng(512, 96)),
  });
  const id = sent.body.pending.id;
  assert.equal((await raw("/asset/" + id + "_walk")).status, 404);
  assert.equal((await raw("/sprites/png/" + id + "_walk")).status, 200, "mods see a pending walk");
  const rejected = await r.post("/sprites/review", {
    id,
    action: "reject",
    actorId: "mod1",
    actorName: "Mod",
  });
  assert.equal(rejected.status, 200);
  const row = r.sql("SELECT walk, walk_ok FROM viewer_sprites WHERE id = ?", id)[0];
  assert.equal(row.walk, null);
  assert.equal(row.walk_ok, 0);
  assert.equal((await raw("/asset/" + id + "_walk")).status, 404);
  assert.equal((await raw("/sprites/png/" + id + "_walk")).status, 404);
});

test("sprite walks: a row with walk but walk_ok 0 (old approve) has no catalog walk and 404", async () => {
  const r = room();
  const headers = { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  const raw = (path: string) => r.fetch(new Request("https://room" + path, { headers }));
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "Alice",
    label: "Walker",
    image: b64(makePng(64, 96)),
    walk: b64(makePng(512, 96)),
  });
  const id = sent.body.pending.id;
  r.sql("UPDATE viewer_sprites SET status = 'live', reviewed_by = 'old', reviewed_at = 1 WHERE id = ?", id);
  const entry = (await r.call("/catalog")).body[0];
  assert.equal("walk" in entry, false, "an old approve leaves no catalog walk");
  assert.equal((await raw("/asset/" + id + "_walk")).status, 404);
  assert.equal((await raw("/asset/" + id)).status, 200);
  r.sql("UPDATE viewer_sprites SET walk_ok = 1 WHERE id = ?", id);
  const gated = (await r.call("/catalog")).body[0];
  assert.ok(gated.walk, "walk_ok 1 is what exposes the walk");
  assert.equal((await raw("/asset/" + id + "_walk")).status, 200);
});

test("sprite walks: approving the replaced id is 404", async () => {
  const r = room();
  const headers = { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  const raw = (path: string) => r.fetch(new Request("https://room" + path, { headers }));
  const send = (label: string) =>
    r.post("/sprites", {
      userId: "u1",
      username: "alice",
      displayName: "Alice",
      label,
      image: b64(makePng(64, 96)),
      walk: b64(makePng(512, 96)),
    });
  const first = await send("First"),
    second = await send("Second");
  const id1 = first.body.pending.id,
    id2 = second.body.pending.id;
  assert.notEqual(id1, id2);
  const stale = await r.post("/sprites/review", {
    id: id1,
    action: "approve",
    walk: true,
    actorId: "mod1",
    actorName: "Mod",
  });
  assert.deepEqual([stale.status, stale.body.reason], [404, "not_found"]);
  assert.deepEqual(
    r.sql("SELECT id, status FROM viewer_sprites").map((row) => [row.id, row.status]),
    [[id2, "pending"]],
  );
  const fresh = await r.post("/sprites/review", {
    id: id2,
    action: "approve",
    walk: true,
    actorId: "mod1",
    actorName: "Mod",
  });
  assert.equal(fresh.status, 200);
  assert.equal((await raw("/asset/" + id1 + "_walk")).status, 404);
  assert.equal((await raw("/asset/" + id2 + "_walk")).status, 200);
});

test("sprite walks: remove and withdraw leave nothing", async () => {
  const r = room();
  const headers = { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  const raw = (path: string) => r.fetch(new Request("https://room" + path, { headers }));
  const send = (label: string) =>
    r.post("/sprites", {
      userId: "u1",
      username: "alice",
      displayName: "Alice",
      label,
      image: b64(makePng(64, 96)),
      walk: b64(makePng(512, 96)),
    });
  const review = (id: string, action: string) =>
    r.post("/sprites/review", { id, action, walk: true, actorId: "mod1", actorName: "Mod" });
  const live1 = (await send("Live One")).body.pending.id;
  assert.equal((await review(live1, "approve")).status, 200);
  assert.equal((await raw("/asset/" + live1 + "_walk")).status, 200);
  const waiting = (await send("Waiting")).body.pending.id;
  assert.equal((await r.call("/sprites/mine?kind=pending&userId=u1", { method: "DELETE" })).body.ok, true);
  assert.equal((await raw("/asset/" + waiting + "_walk")).status, 404);
  assert.equal((await raw("/sprites/png/" + waiting + "_walk")).status, 404);
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM viewer_sprites WHERE id = ?", waiting)[0].n, 0);
  assert.equal(
    (await raw("/asset/" + live1 + "_walk")).status,
    200,
    "withdrawing the waiting sprite leaves live alone",
  );
  const live2 = (await send("Live Two")).body.pending.id;
  assert.equal((await review(live2, "approve")).status, 200);
  assert.equal((await raw("/asset/" + live1 + "_walk")).status, 404, "a replacement drops the old walk");
  assert.equal((await raw("/sprites/png/" + live1 + "_walk")).status, 404);
  assert.equal((await raw("/asset/" + live2 + "_walk")).status, 200);
  assert.equal((await review(live2, "remove")).status, 200);
  assert.equal((await raw("/asset/" + live2 + "_walk")).status, 404);
  assert.equal((await raw("/sprites/png/" + live2 + "_walk")).status, 404);
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM viewer_sprites WHERE id = ?", live2)[0].n, 0);
});

test("dev-sprite (test site): a bot's sprite is checked, approved, worn and in the catalog; DELETE removes it; bots only", async () => {
  const off = room();
  const bot = { userId: "testbot:a", username: "testbot_a", displayName: "testbot_a" };
  const seed = { ...bot, label: "Knight", image: b64(makePng(32, 48)) };
  // Off the test site (no DEV_TOOLS_TOKEN): the route doesn't exist, and nothing is stored.
  assert.equal((await off.post("/dev-sprite", seed)).status, 404);
  assert.equal((await off.call("/dev-sprite?userId=testbot:a", { method: "DELETE" })).status, 404);
  assert.equal(off.sql("SELECT COUNT(*) AS n FROM viewer_sprites")[0].n, 0);

  const r = room(DEV);
  await r.save("testbot:a", "testbot_a");
  const ws = r.live();
  const made = await r.post("/dev-sprite", seed);
  assert.equal(made.status, 201);
  const { id, status, worn, url } = made.body;
  assert.match(id, /^v-knight-[0-9a-f]{6}$/);
  assert.deepEqual([status, worn, url], ["live", true, "/api/assets/nesszerra/" + id]);
  const row = r.sql("SELECT user_id, username, status, reviewed_by, width, height FROM viewer_sprites")[0];
  assert.deepEqual(
    [row.user_id, row.username, row.status, row.reviewed_by, row.width, row.height],
    ["testbot:a", "testbot_a", "live", "devtools", 32, 48],
  );
  // The same catalog entry and public PNG a mod's approval gives, worn by the bot on its fighter and on stage.
  const entry = (await r.call("/catalog")).body[0];
  assert.deepEqual(
    [entry.id, entry.owner, entry.source, entry.license],
    [id, "testbot:a", "viewer", "Uploaded by testbot_a"],
  );
  const asset = await r.fetch(
    new Request("https://room/asset/" + id, { headers: { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" } }),
  );
  assert.deepEqual([asset.status, asset.headers.get("content-type")], [200, "image/png"]);
  assert.deepEqual([(await r.profile("testbot:a")).avatar, r.player("testbot:a").avatar], [id, id]);
  r.flushLive();
  assert.ok(ws.sent.length > 0, "the stage was broadcast");
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM sprite_usage")[0].n, 0, "no daily send counted");

  // The viewer checks still apply, and only the devtools bots may own one.
  for (const [body, reason] of [
    [{ ...seed, image: b64(makePng(129, 64)) }, "image_dimensions"],
    [{ ...seed, image: b64(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])) }, "not_png"],
    [{ ...seed, label: "  " }, "invalid_label"],
    [{ ...seed, userId: "12345", username: "alice" }, "not_a_bot"],
    [{ ...seed, userId: "testbot:a", username: "testbot_b" }, "not_a_bot"],
  ] satisfies [Extra, string][])
    assert.equal((await r.post("/dev-sprite", body)).body.reason, reason, reason);
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM viewer_sprites")[0].n, 1, "a refused seed stores nothing");

  // A second seed replaces the first everywhere, as a second approval does.
  const id2 = (await r.post("/dev-sprite", { ...seed, label: "Mage" })).body.id;
  assert.deepEqual(
    (await r.call("/catalog")).body.map((e: { id: string }) => e.id),
    [id2],
  );
  // A bot with no saved fighter: catalog only.
  const b = await r.post("/dev-sprite", { ...seed, userId: "testbot:b", username: "testbot_b", label: "Rogue" });
  assert.deepEqual([b.status, b.body.worn], [201, false]);

  // DELETE (scripts/devtools.ts clean): the bot's sprite is gone and its fighter is back on the default character.
  const del = (userId: string) => r.call("/dev-sprite?userId=" + encodeURIComponent(userId), { method: "DELETE" });
  assert.deepEqual((await del("testbot:a")).body, { ok: true, userId: "testbot:a", removed: [id2] });
  assert.deepEqual([(await r.profile("testbot:a")).avatar, r.player("testbot:a").avatar], ["player", "player"]);
  assert.deepEqual((await del("testbot:a")).body.removed, []);
  assert.equal((await del("12345")).body.reason, "not_a_bot");
  assert.deepEqual((await del("testbot:b")).body.removed, [b.body.id]);
  assert.deepEqual((await r.call("/catalog")).body, []);
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM viewer_sprites")[0].n, 0);
});

test("dev-sprite (test site): a seed at the channel's approved-sprite cap is refused and leaves no row", async () => {
  const r = room(DEV);
  await r.save("testbot:a", "testbot_a");
  const max = SPRITE_LIMITS.maxLive;
  r.sql(
    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) INSERT INTO viewer_sprites (id, user_id, username, display_name, label, status, png, bytes, width, height, ai, created_at) SELECT 'v-seed-' || i, 's' || i, 's' || i, 'S', 'Seed', 'live', X'', 0, 64, 96, 0, i FROM n",
    max,
  );
  const seed = { userId: "testbot:a", username: "testbot_a", displayName: "testbot_a", label: "Knight" };
  const out = await r.post("/dev-sprite", { ...seed, image: b64(makePng(32, 48)) });
  assert.deepEqual(
    [out.status, out.body.reason, out.body.error],
    [409, "live_limit", `This channel has ${max} approved sprites; remove one first`],
  );
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM viewer_sprites WHERE user_id = 'testbot:a'")[0].n, 0, "no row left");
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM viewer_sprites WHERE status = 'live'")[0].n, max);
  assert.equal((await r.profile("testbot:a")).avatar, "player", "the bot wears nothing new");
});

test("viewer sprites: AI redraws per viewer and per channel each day, refunded when the model fails", async () => {
  const r = room();
  const take = (userId: string) => r.post("/sprites/ai", { userId, op: "take" });
  assert.deepEqual((await take("u1")).body, { ok: true, left: 2 });
  await take("u1");
  await take("u1");
  const over = await take("u1");
  assert.deepEqual([over.status, over.body.reason], [429, "ai_daily_limit"]);
  await r.post("/sprites/ai", { userId: "u1", op: "refund" });
  assert.equal((await take("u1")).body.left, 0);
  // The channel cap: other viewers' redraws count toward it.
  r.sql("INSERT INTO sprite_usage (user_id, day, ai) VALUES ('many', ?, 57)", new Date().toISOString().slice(0, 10));
  assert.equal((await take("u2")).body.reason, "ai_channel_limit");
  assert.equal((await r.call("/sprites/mine?userId=u2")).body.aiLeft, 0);
});

test("viewer sprites: 3 failed AI redraws stop that viewer until the next UTC day", async () => {
  const r = room();
  const take = (userId: string) => r.post("/sprites/ai", { userId, op: "take" });
  const failed = (userId: string) => r.post("/sprites/ai", { userId, op: "refund", failed: true });
  for (let i = 0; i < 2; i++) {
    assert.equal((await take("u1")).status, 200);
    assert.deepEqual((await failed("u1")).body, { ok: true, blocked: false });
  }
  assert.equal((await r.call("/sprites/mine?userId=u1")).body.aiLeft, 3);
  await take("u1");
  assert.deepEqual((await failed("u1")).body, { ok: true, blocked: true });
  const over = await take("u1");
  assert.deepEqual([over.status, over.body.reason], [429, "ai_failed_limit"]);
  assert.equal(over.body.error, "AI redraw failed 3 times today. Try again tomorrow, or use the pixel version.");
  const mine = (await r.call("/sprites/mine?userId=u1")).body;
  assert.equal(mine.aiLeft, 0);
  assert.equal(mine.submitsLeft, 6);
  assert.equal((await take("u2")).status, 200, "another viewer can still take");
  // Plain refunds never raise the failure count.
  await take("u3");
  await r.post("/sprites/ai", { userId: "u3", op: "refund" });
  assert.deepEqual(r.sql("SELECT ai_failed FROM sprite_usage WHERE user_id = 'u3'"), [{ ai_failed: 0 }]);
  // One successful take, then 3 failures: the tries left don't help.
  await take("u4");
  for (let i = 0; i < 3; i++) await failed("u4");
  assert.equal((await take("u4")).body.reason, "ai_failed_limit");
  // The next UTC day starts clean.
  r.sql("UPDATE sprite_usage SET day = '2020-01-01'");
  assert.deepEqual((await take("u1")).body, { ok: true, left: 2 });
});

test("legendary pets: 4 stats rolled at purchase, one free reroll to a new set, refused mid-duel", async () => {
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  const refused = async (userId: string, id: string) =>
    (({ status, body }) => [status, body.error])(await r.shop(userId, "reroll", id));
  const bought = (await r.shop("u1", "pet", "dragon")).body;
  const roll: string[] = bought.owned.rolls.dragon;
  assert.equal(roll.length, 4);
  assert.equal(new Set(roll).size, 4, "4 different stats");
  const ordered = ["power", "guard", "luck", "crit", "dodge", "counter", "vitality"].filter((s) => roll.includes(s));
  assert.deepEqual(roll, ordered, "in STATS order");
  assert.deepEqual(bought.owned.rerolled, []);
  const saved = (await r.save("u1", "alice", { pet: "dragon" })).body.profile;
  assert.deepEqual(saved.petBoost, fullStats(Object.fromEntries(roll.map((s) => [s, 1]))));
  // Not a legendary, or not owned: nothing to reroll.
  assert.deepEqual(await refused("u2", "dragon"), [400, "unknown_item"]);
  await r.shop("u1", "pet", "fox");
  assert.deepEqual(await refused("u1", "fox"), [400, "unknown_item"]);
  // An open challenge with the dragon out blocks the reroll.
  const challenge = await r.chat("u1", "alice", "!fight @bob");
  assert.equal(challenge.status, 200);
  assert.deepEqual(await refused("u1", "dragon"), [409, "in_duel"]);
  await r.admin("cancelDuel", { duelId: must(r.state().duels[0]).id });
  const again = (await r.shop("u1", "reroll", "dragon")).body;
  assert.equal(again.ok, true, again.error);
  assert.notDeepEqual(again.owned.rolls.dragon, roll, "a reroll never gives the same set");
  assert.deepEqual(again.owned.rerolled, ["dragon"]);
  const rerolled = fullStats(Object.fromEntries(again.owned.rolls.dragon.map((s: string) => [s, 1])));
  assert.deepEqual(r.player("u1").petBoost, rerolled, "the fighter on stage takes the new roll");
  assert.deepEqual(await refused("u1", "dragon"), [409, "rerolled"]);
});

test("legendary pets bought before rolls get one when the room starts", async () => {
  const r = room();
  await r.save("u1", "alice");
  const pets = "('u1', 'pet', 'phoenix', 900, 1), ('u1', 'pet', 'fox', 60, 2)";
  r.sql("INSERT INTO owned_items (user_id, kind, item_id, price, bought_at) VALUES " + pets);
  new ChannelRoom(r.ctx, asEnv({ INTERNAL_SECRET: SECRET }));
  const rows = Object.fromEntries(r.sql("SELECT item_id, roll FROM owned_items").map((x) => [x.item_id, x.roll]));
  assert.equal(rows.fox, "", "only legendaries roll");
  assert.equal(String(rows.phoenix).split(",").length, 4);
});

test("saved upgrades keep working while !stats answers a retired notice", async () => {
  const r = await benchRoom({}, { quick: true });
  await r.saveAll("alice", "bob");
  // Ten wins, in the database and in the live game state (duels keep the two in step).
  r.sql("UPDATE profiles SET wins = 10 WHERE user_id = 'u1'");
  r.edit((s) => (must(s.players.find((p) => p.userId === "u1")).wins = 10));
  const saved = await r.save("u1", "alice", { stats: { power: 2, vitality: 3 } });
  assert.equal(saved.status, 200, saved.body.error);
  assert.equal(r.sql("SELECT vitality FROM profiles WHERE user_id = 'u1'")[0]?.vitality, 3);
  const profile = await r.profile("u1");
  assert.deepEqual([profile.stats.power, profile.stats.vitality, profile.upgrades.points], [2, 3, 10]);
  assert.equal((await r.profile("u2")).upgrades.points, 0);
  assert.equal((await r.cfg({ pairRankedPerStream: 5 })).status, 200);
  const notice = `!stats is retired. See your fighter on ${SITE}`;
  assert.equal(await r.line("u1", "alice", "!stats"), notice);
  assert.equal(await r.line("u1", "alice", "!stats @bob"), notice);
  assert.equal(await r.line("u1", "alice", "!stats @nobody"), notice);
});

test("!new and !changelog return the same current release while paused", async () => {
  const line = (origin: string) =>
    `PixFray ${LATEST_RELEASE.version}: ${LATEST_RELEASE.name}. Every change: ${origin}/changelog/`;
  const bot = await botRoom({});
  assert.equal(await bot.line("u1", "alice", "!new"), line("https://staging.example"));
  assert.equal(
    await bot.line("u1", "alice", "!changelog"),
    `!changelog is now !new. ${line("https://staging.example")}`,
  );
  const r = await benchRoom({}, { quick: true });
  r.edit((s) => (s.config.enabled = false));
  const paused = "no fighter needed, and it works while duels are paused";
  assert.equal(await r.reply("u9", "nofighter", "changelog"), line("https://test.example"), paused);
  assert.equal(await r.line("u9", "nofighter", "!new"), line("https://test.example"), paused);
  assert.equal(
    await r.line("u9", "nofighter", "!changelog"),
    `!changelog is now !new. ${line("https://test.example")}`,
    paused,
  );
});

test("!resetpair @a @b: mods start a pair's ranked count for this stream over; the mod page does the same", async () => {
  const r = await botRoom({}, "alice", "bob", "cara");
  const plays = (pair: string, n: number) => Array.from({ length: n }, (_, i) => ({ pair, at: 1 + i, stream: "" }));
  const seed = () =>
    r.edit((s) => {
      s.config.pairRankedPerStream = 5;
      s.pairPlays = [...plays("u1:u2", 5), ...plays("u1:u3", 2)];
    });
  const mod = (text: string) => r.line("u9", "modmia", text, { mod: true });
  seed();
  assert.match(await r.line("u1", "alice", "!resetpair @alice @bob"), /only the broadcaster or a mod/i);
  assert.equal(r.state().pairPlays.length, 7, "a viewer changes nothing");
  assert.equal(await mod("!resetpair @Alice @bob"), "Ranked duels reset for alice and bob: 5 left this stream.");
  const pairsLeft = r.state().pairPlays.map((p) => p.pair);
  assert.deepEqual(pairsLeft, ["u1:u3", "u1:u3"], "only that pair's count is cleared");
  assert.equal(await mod("!resetpair @alice @nobody"), "@nobody has no saved fighter on this channel.");
  assert.match(await mod("!resetpair @alice"), /!resetpair @name @name/);
  assert.match(await mod("!resetpair @bob @bob"), /two different fighters/);
  seed();
  const page = await r.admin("resetPair", { a: "@BOB", b: "alice" });
  assert.deepEqual([page.status, page.body.ok, page.body.left], [200, true, 5]);
  assert.equal(r.state().pairPlays.length, 2);
  const missing = await r.admin("resetPair", { a: "bob", b: "zed" });
  assert.deepEqual([missing.status, missing.body.error], [404, "profile_not_found"]);
});

test("!charac: mods list, approve (with a rename), reject and remove viewer characters from chat, as on the mod page", async () => {
  const r = await botRoom({}, "alice", "bob");
  const send = (userId: string, username: string, label: string) =>
    r.post("/sprites", { userId, username, displayName: username, label, image: b64(makePng(64, 96)) });
  const mod = (text: string) => r.line("u9", "modmia", text, { mod: true });
  const status = (userId: string) =>
    r.sql("SELECT status, label FROM viewer_sprites WHERE user_id = ? ORDER BY created_at DESC", userId)[0];
  assert.equal(await mod("!charac"), "No characters waiting.");
  const id1 = (await send("u1", "alice", "Knight")).body.pending.id;
  await send("u7", "zed", "Ghost");
  r.sql("UPDATE viewer_sprites SET created_at = 1"); // both sent in one millisecond: still listed in send order

  assert.match(await r.line("u2", "bob", "!charac approve @alice"), /only the broadcaster or a mod/i);
  assert.equal(status("u1").status, "pending", "a viewer changes nothing");
  assert.equal(await mod("!charac"), "2 waiting: @alice, @zed", "logins only, not the unchecked names");
  assert.match(await mod("!charac approve"), /!charac approve\|reject\|remove @name/);
  assert.match(await mod("!charac ban @alice"), /!charac approve\|reject\|remove @name/);
  assert.equal(await mod("!charac approve @bob"), "@bob has no character waiting.");
  assert.equal(await mod("!charac approve @alice " + "x".repeat(25)), "Character names are 1-24 characters.");
  assert.equal(status("u1").status, "pending", "a bad rename approves nothing");

  // Approve with a two-word rename: on the saved fighter and on stage, like the mod page's approve.
  const ws = r.live();
  assert.equal(
    await mod("!charac approve @Alice  Iron   Knight"),
    "Approved @alice's Iron Knight; it's on their fighter now.",
  );
  assert.deepEqual(status("u1"), { status: "live", label: "Iron Knight" });
  assert.deepEqual([(await r.profile("u1")).avatar, r.player("u1").avatar], [id1, id1]);
  r.flushLive(); // the snapshot would go out LIVE_FLUSH_MS later
  assert.ok(ws.sent.length > 0, "the overlay hears the new look");
  assert.equal(await mod("!charac approve @alice"), "@alice has no character waiting.");
  // zed has no saved fighter: approved, but nothing to wear it yet.
  assert.equal(await mod("!charac approve @zed"), "Approved @zed's character; they can pick it on their fighter page.");

  const id2 = (await send("u2", "bob", "Slime")).body.pending.id;
  assert.equal(await mod("!charac reject bob"), "Rejected @bob's character.");
  assert.equal(status("u2").status, "rejected");
  assert.equal(
    (await r.post("/sprites/review", { id: id2, action: "approve", actorId: "m", actorName: "M" })).status,
    404,
  );
  assert.equal(await mod("!charac remove @bob"), "@bob has no approved character.");
  assert.equal(await mod("!charac remove @alice"), "Removed @alice's character; they're back to the default.");
  assert.deepEqual([(await r.profile("u1")).avatar, r.player("u1").avatar], ["player", "player"]);
  assert.equal(status("u1"), undefined);
  assert.equal(await mod("!charac"), "No characters waiting.");
});

test("!charac approve points to the mod page for a walk sprite; reject still works", async () => {
  const r = await botRoom({}, "alice");
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "alice",
    label: "Walker",
    image: b64(makePng(64, 96)),
    walk: b64(makePng(512, 96)),
  });
  const id = sent.body.pending.id;
  const mod = (text: string) => r.line("u9", "modmia", text, { mod: true });
  const reply = await mod("!charac approve @alice");
  assert.equal(reply, "@alice's character has a walk. Check and approve it on the mod page's Characters tab.");
  assert.ok(reply.length < 480, `${reply.length} characters`);
  const row = r.sql("SELECT status, walk FROM viewer_sprites WHERE id = ?", id)[0];
  assert.equal(row.status, "pending");
  assert.ok(row.walk, "the walk is kept");
  assert.equal(await mod("!charac reject @alice"), "Rejected @alice's character.");
  const after = r.sql("SELECT status, walk FROM viewer_sprites WHERE id = ?", id)[0];
  assert.equal(after.status, "rejected");
  assert.equal(after.walk, null);
});

test("!charac approve: the channel's approved-sprite limit holds in chat too", async () => {
  const r = await botRoom({}, "bob");
  await r.post("/sprites", {
    userId: "u1",
    username: "bob",
    displayName: "Bob",
    label: "Slime",
    image: b64(makePng(64, 96)),
  });
  r.sql(
    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300) INSERT INTO viewer_sprites (id, user_id, username, display_name, label, status, png, bytes, width, height, ai, created_at) SELECT 'v-seed-' || i, 's' || i, 's' || i, 'S', 'Seed', 'live', X'', 0, 64, 96, 0, i FROM n",
  );
  const line = await r.line("u9", "modmia", "!charac approve @bob", { mod: true });
  assert.equal(line, "This channel has 300 approved characters; remove one first.");
  assert.equal(r.sql("SELECT status FROM viewer_sprites WHERE user_id = 'u1'")[0].status, "pending");
});

test("!charac list: capped to one chat line with a count of the rest", async () => {
  const r = await botRoom({}, "alice");
  for (let i = 0; i < 40; i++)
    await r.post("/sprites", {
      userId: "w" + i,
      username: "waitingviewer" + String(i).padStart(2, "0"),
      displayName: "W",
      label: "Thing",
      image: b64(makePng(64, 96)),
    });
  const line = await r.line("u9", "modmia", "!charac", { mod: true });
  assert.match(line, /^40 waiting: @waitingviewer\d\d, .* \+\d+ more$/);
  assert.ok(line.length <= 480, String(line.length));
});

test("legendary rolls: 4 different stats in STATS order, never the set it replaces; stored text parses back", () => {
  let i = 0;
  const seq = (values: number[]) => () => must(values[i++ % values.length]);
  // always the first stat left in the pool
  assert.deepEqual(rollLegendary(seq([0])), ["power", "guard", "luck", "crit"]);
  i = 0;
  // the same draw again is refused; the next draw (last stat each time) wins
  const last = rollLegendary(seq([0, 0, 0, 0, 0.99, 0.99, 0.99, 0.99]), ["power", "guard", "luck", "crit"]);
  assert.deepEqual(last, ["crit", "dodge", "counter", "vitality"]);
  for (let n = 0; n < 50; n++) {
    const roll = rollLegendary();
    assert.equal(new Set(roll).size, 4);
    assert.deepEqual(parseRoll(roll.join(",")), roll);
  }
  for (const [text, roll, why] of [
    ["vitality,crit,dodge,luck", ["luck", "crit", "dodge", "vitality"], "sorted into STATS order"],
    ["crit,dodge,luck", [], "3 stats is no roll"],
    ["crit,dodge,luck,speed", [], "an unknown stat is no roll"],
    ["", [], "empty"],
  ] satisfies [string, string[], string][])
    assert.deepEqual(parseRoll(text), roll, why);
  const rolled = petOf("dragon", "", "crit,dodge,luck,vitality")?.boost;
  assert.deepEqual(rolled, fullStats({ luck: 1, crit: 1, dodge: 1, vitality: 1 }));
  assert.deepEqual(petOf("dragon")?.boost, fullStats({}), "an unrolled legendary boosts nothing");
  assert.deepEqual(cleanBoost({ vitality: 1, counter: 5, crit: "x" }), fullStats({ vitality: 1, counter: 2 }));
});

test("state cache: game_state is read once per room instance; each read is a fresh copy of the saved state", async () => {
  const base = fakeSql();
  let reads = 0;
  const sql: FakeSql = {
    exec(query, ...params) {
      if (/FROM game_state/.test(query)) reads++;
      return base.exec(query, ...params);
    },
  };
  const r = new TestRoom(fakeCtx({ sql }), asEnv({ INTERNAL_SECRET: SECRET }));
  await r.saveAll("alice");
  const first = r.state();
  assert.deepEqual(r.state(), first, "the same state each read");
  await r.call("/state");
  const readsBefore = reads;
  for (let i = 0; i < 5; i++) r.state();
  await r.call("/leaderboard");
  assert.equal(reads, readsBefore, "reads and requests after the first come from memory");
  assert.ok(reads <= 1, "game_state selected at most once, got " + reads);
  // A caller may change what it got: the next read still has the saved state.
  const mine = r.state();
  mine.round = 777;
  must(mine.players[0]).username = "changed";
  assert.equal(r.state().round, first.round);
  assert.equal(r.player("u1").username, "alice");
  // A write is what the next read returns, and what a restarted room reads back from SQLite.
  r.edit((s) => (s.round = 5));
  assert.equal(r.state().round, 5);
  const restarted = new TestRoom(fakeCtx({ sql }), asEnv({ INTERNAL_SECRET: SECRET }));
  assert.deepEqual(restarted.state(), r.state());
  // The read after a write is served from memory, not parsed from the saved text, and matches what SQLite returns:
  // a value JSON can't keep (NaN) reads back as the stored text has it.
  const readsAtWrite = reads;
  r.writeState({ ...r.state(), round: 6, nextDuelId: Number.NaN });
  const parse = JSON.parse;
  let parsed = 0;
  JSON.parse = (...args: Parameters<typeof JSON.parse>) => (parsed++, parse(...args));
  let afterWrite: unknown;
  try {
    afterWrite = r.state();
  } finally {
    JSON.parse = parse;
  }
  assert.equal(parsed, 0, "a cache hit: no JSON.parse");
  assert.equal(reads, readsAtWrite, "and no game_state read");
  const reread = new TestRoom(fakeCtx({ sql }), asEnv({ INTERNAL_SECRET: SECRET }));
  assert.deepEqual(afterWrite, reread.state());
  assert.equal(reread.state().nextDuelId, 1, "NaN reads back as the default");
});

test("state cache: a transaction that throws rolls the write back, and the next read has the state from before it", () => {
  const r = room();
  r.edit((s) => (s.round = 3));
  const before = r.state();
  assert.throws(
    () =>
      r.transaction(() => {
        r.writeState({ ...r.state(), round: 99 });
        assert.equal(r.state().round, 99, "inside the transaction the write is seen");
        throw new Error("boom");
      }),
    /boom/,
  );
  assert.deepEqual(r.state(), before);
  assert.equal(r.sql("SELECT document FROM game_state")[0].document.includes('"round":3'), true);
});

test("state cache: every server transaction that may write game_state goes through room.transaction", () => {
  const dir = import.meta.dirname + "/../server/";
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
    const text = readFileSync(dir + file, "utf8");
    if (!/\bwriteState\(/.test(text)) continue;
    const direct = text.match(/storage\.transactionSync\(/g)?.length ?? 0;
    // channel.ts holds room.transaction itself, the one direct call
    assert.equal(direct, file === "channel.ts" ? 1 : 0, file + " calls ctx.storage.transactionSync directly");
  }
});

test("alarm: setAlarm runs only when the target moves, and again after the alarm fired; deleteAlarm only once", async () => {
  const r = room();
  await r.saveAll("alice");
  const at = Date.now() + 60_000;
  r.edit((s) => (must(s.players[0]).respawnAt = at));
  const writes = () => r.ctx.storage.alarmWrites;
  await r.scheduleAlarm(r.state());
  const once = writes();
  await r.scheduleAlarm(r.state());
  await r.call("/leaderboard");
  await r.scheduleAlarm(r.state());
  assert.equal(writes(), once, "the same target again writes nothing");
  assert.equal(r.ctx.storage.alarm, at);
  r.edit((s) => (must(s.players[0]).respawnAt = at + 1000));
  await r.scheduleAlarm(r.state());
  assert.equal(writes(), once + 1, "a moved target is set");
  assert.equal(r.ctx.storage.alarm, at + 1000);
  // The runtime clears an alarm once it fires, so the first schedule after a wake always writes.
  const fired = writes();
  await r.alarm();
  assert.equal(writes(), fired + 1, "the alarm sets its next one even when the target didn't move");
  assert.equal(r.ctx.storage.alarm, at + 1000);
  // Nothing due: cleared once, then not again.
  r.edit((s) => (must(s.players[0]).respawnAt = 0));
  await r.scheduleAlarm(r.state());
  await r.scheduleAlarm(r.state());
  assert.equal(writes(), fired + 2);
  assert.equal(r.ctx.storage.alarm, null);
});

test("live snapshots: a burst inside LIVE_FLUSH_MS goes out once with the latest revision; the same one is not resent", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] }); // before the saves, whose snapshots would start a real timer
  const r = room();
  await r.saveAll("alice", "bob");
  const live = r.live();
  const snapshots = () => live.sent.filter((m) => m.type === "snapshot");
  await r.connectChat();
  await r.chat("u1", "alice", "!challenge @bob");
  await r.chat("u2", "bob", "!accept");
  assert.equal(snapshots().length, 0, "nothing goes out before the window ends");
  t.mock.timers.tick(LIVE_FLUSH_MS);
  assert.equal(snapshots().length, 1, "three changes, one send");
  assert.equal(must(snapshots()[0]).revision, r.state().revision, "the latest state");
  assert.equal(must(snapshots()[0]).duels[0].status, "active");
  r.broadcast(r.state());
  t.mock.timers.tick(LIVE_FLUSH_MS);
  assert.equal(snapshots().length, 1, "the same snapshot is not sent again");
  await r.chat("u1", "alice", "!strike");
  t.mock.timers.tick(LIVE_FLUSH_MS);
  assert.deepEqual(
    [snapshots().length, must(snapshots()[1]).revision],
    [2, r.state().revision],
    "a new change goes out",
  );
  assert.ok(Number.isFinite(must(snapshots()[1]).serverNow), "serverNow is still sent");
});

test("live snapshots: a new socket gets one at once; a push sent after a waiting snapshot arrives after it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const r = room();
  await r.saveAll("alice");
  const live = r.live();
  r.broadcast(r.state());
  const open = () =>
    r.upgrade(new Request("https://room/live", { headers: { Upgrade: "websocket" } }), "live", "nesszerra");
  await withFakePair(open);
  // as: every socket this room accepted is a fakeSocket, which records what it was sent
  const joined = must(r.ctx.sockets.at(-1)) as FakeSocket;
  assert.notEqual(joined, live);
  assert.deepEqual(
    joined.sent.map((m) => [m.type, m.revision]),
    [["snapshot", r.state().revision]],
    "no wait for a new socket",
  );
  assert.equal(live.sent.length, 0, "the others still wait for the window");
  r.sendLive({ type: "looks", looks: {} });
  assert.deepEqual(
    live.sent.map((m) => m.type),
    ["snapshot", "looks"],
    "the waiting snapshot goes first",
  );
  t.mock.timers.tick(LIVE_FLUSH_MS);
  assert.equal(live.sent.length, 2, "and only once");
});

/** How many welcome messages a socket was sent; the snapshot is a separate message. */
const welcomes = (s: FakeSocketLike) => (s as FakeSocket).sent.filter((m) => (m as Loose).type === "welcome").length;
/** The server side of the socket the last connection opened. */
const lastSocket = (r: TestRoom) => must(r.ctx.sockets.at(-1));

test("welcome: a channel's first overlay gets one welcome; viewers and later overlays do not", async () => {
  const r = room();
  await withFakePair(() => upgradeAt(r, "192.0.2.1", false));
  assert.equal(welcomes(lastSocket(r)), 0, "a viewer gets no welcome");
  await withFakePair(() => upgradeAt(r, "192.0.2.2", true));
  assert.equal(welcomes(lastSocket(r)), 1, "the first overlay gets the welcome, after the viewer did not take it");
  await withFakePair(() => upgradeAt(r, "192.0.2.3", true));
  assert.equal(welcomes(lastSocket(r)), 0, "a second overlay does not");
});

test("welcome: not sent while a chatter is on the stage, and the first overlay keeps its mark", async () => {
  const r = room(DEV);
  await r.devChat("u1", "alice", "hi");
  assert.ok(r.state().players.length > 0, "a chatter is on the stage");
  await withFakePair(() => upgradeAt(r, "192.0.2.4", true));
  assert.equal(welcomes(lastSocket(r)), 0);
  r.rested();
  r.edit((s) => (s.players = []));
  await withFakePair(() => upgradeAt(r, "192.0.2.5", true));
  assert.equal(welcomes(lastSocket(r)), 0, "the first overlay was already marked, so an empty stage later gets none");
});

test("welcome: a channel played before first overlays were counted gets none, unless the test site asks for it", async () => {
  const r = room(DEV);
  await r.save("u1", "alice");
  r.rested();
  r.edit((s) => (s.players = []));
  assert.equal(r.ctx.storage.sql.exec("SELECT 1 FROM profiles").toArray().length, 1, "alice's fighter is saved");
  assert.equal(r.ctx.storage.sql.exec("SELECT 1 FROM setup_steps").toArray().length, 0, "no first overlay was kept");
  await withFakePair(() => upgradeAt(r, "192.0.2.11", true));
  assert.equal(welcomes(lastSocket(r)), 0);
  assert.ok((await r.call("/admin")).body.firstOverlayAt > 0, "the overlay still counts as the first");
  assert.equal((await r.post("/dev-welcome", {})).status, 200);
  await withFakePair(() => upgradeAt(r, "192.0.2.12", true));
  assert.equal(welcomes(lastSocket(r)), 1);
});

test("welcome: a socket that closed while connecting doesn't break the connection", () => {
  const ctx = fakeCtx();
  ensureSetupSchema(ctx.storage.sql as never); // the fake covers the calls these make
  ctx.storage.sql.exec("CREATE TABLE profiles (user_id TEXT PRIMARY KEY)");
  const closed = {
    send() {
      throw new Error("socket closed");
    },
  };
  // the room and the socket are stubs: only ctx and send are used
  assert.doesNotThrow(() => welcomeFirstOverlay({ ctx } as never, closed as never, createInitialState("a")));
});

test("welcome: /dev-welcome is refused off the test site; on it, the next overlay gets the welcome again", async () => {
  const production = room();
  assert.equal((await production.post("/dev-welcome", {})).status, 404);
  await withFakePair(() => upgradeAt(production, "192.0.2.6", true));
  assert.equal(welcomes(lastSocket(production)), 1);
  await withFakePair(() => upgradeAt(production, "192.0.2.7", true));
  assert.equal(welcomes(lastSocket(production)), 0);

  const r = room(DEV);
  await withFakePair(() => upgradeAt(r, "192.0.2.8", true));
  assert.equal(welcomes(lastSocket(r)), 1);
  assert.equal((await r.post("/dev-welcome", {})).status, 200);
  await withFakePair(() => upgradeAt(r, "192.0.2.9", true));
  assert.equal(welcomes(lastSocket(r)), 1, "the next overlay plays the welcome again");
});

test("the owner's setup progress and the setup page both report when the first overlay connected", async () => {
  const r = room();
  for (const path of ["/dev/progress", "/admin"]) assert.equal((await r.call(path)).body.firstOverlayAt, 0, path);
  await withFakePair(() => upgradeAt(r, "192.0.2.10", true));
  for (const path of ["/dev/progress", "/admin"]) assert.ok((await r.call(path)).body.firstOverlayAt > 0, path);
});
