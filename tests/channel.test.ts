// ChannelRoom tests: the room itself: chat duels, the Helix re-check, config, ranks, sockets, state cache and alarms.
// Run with: node --import ./tests/register.ts --test tests/channel.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { ChannelRoom, LIVE_FLUSH_MS } from "../server/channel.ts";
import { clientNetwork } from "../server/client-network.ts";
import { AuthStore } from "../server/auth.ts";
import { logRoomError } from "../server/developer.ts";
import { createInitialState } from "../server/game.ts";
import { processChatMessage } from "../server/room-bot.ts";
import { asEnv, fakeCtx, fakeSql, fullStats, must } from "./fakes.ts";
import type { FakeSocketLike, FakeSql, Loose } from "./fakes.ts";
import { shortWaits } from "./short-waits.ts";
import { ensureSetupSchema, readSteps, welcomeFirstOverlay } from "../server/setup-steps.ts";
import {
  SECRET,
  DEV,
  fakeSocket,
  TestRoom,
  room,
  sleep,
  ranks,
  helixRoom,
  withFakePair,
  upgradeAt,
  botRoom,
  fakeTwitch,
  LOOT,
  lootRolls,
  type FakeSocket,
  type Extra,
  type Ranked,
} from "./channel-room.ts";

shortWaits();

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

test("Show overlay off reaches the overlay snapshot; duels, chat and ranks keep working", async () => {
  const r = room();
  await r.saveAll("alice", "bob");
  const live = r.live();
  assert.equal((await r.connectChat()).body.chatStatus.connected, true);
  assert.equal((await r.cfg({ overlayShown: false })).body.ok, true);
  r.flushLive();
  assert.equal(live.sent.at(-1).config.overlayShown, false, "the overlay snapshot carries the switch");
  assert.equal((await r.chat("u1", "alice", "!challenge @bob")).body.ok, true);
  assert.equal((await r.chat("u2", "bob", "!accept")).body.ok, true);
  for (let i = 0; i < 4; i++) {
    await r.chat("u1", "alice", "!heavy");
    const s = r.state();
    const duel = s.duels.find((d) => d.status === "active");
    if (!duel) break;
    must(duel.cooldowns).u1 = { sharedUntil: 0, strikeUntil: 0, heavyUntil: 0, healUntil: 0 };
    r.writeState(s);
  }
  const state = (await r.call("/state")).body;
  assert.deepEqual([state.duels[0].status, state.duels[0].winnerId], ["completed", "u1"]);
  assert.equal(state.chat.connected, true);
  assert.deepEqual(ranks(await r.board()), [1012, 1, 0, 988, 0, 1], "ranks still move while hidden");
});

test("Show overlay off: loot drops still open and roll", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  assert.equal((await r.cfg({ overlayShown: false, lootNothingPct: 0 })).body.ok, true);
  assert.equal(await r.line("u2", "modmia", "!drop", { mod: true }), "");
  assert.match(await r.line("u1", "alice", "!loot"), /^@alice grabbed (\$\d+|the .+) from the loot drop!$/);
  assert.equal(lootRolls(r).length, 1, "the roll happened while the overlay was hidden");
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

/** Twitch pages one subscription per page: page n answers with ids[n], and the last page has no cursor. */
const onePerPage =
  (ids: string[], statuses: Record<string, string> = {}) =>
  (url: string): Response => {
    const cursor = new URL(url).searchParams.get("after");
    const page = cursor ? Number(cursor.slice(1)) : 0;
    const id = ids[page];
    if (id === undefined) throw new Error("no subscription on page " + page);
    const pagination = page === ids.length - 1 ? {} : { cursor: "p" + (page + 1) };
    return Response.json({ data: [{ id, status: statuses[id] ?? "enabled" }], pagination });
  };

test("a channel past the tenth subscription page stays connected with its duel open", async (t) => {
  const fake = helixRoom(t);
  const { r } = fake;
  fake.helix = onePerPage(Array.from({ length: 11 }, (_, i) => "sub-" + (i + 1)));
  await r.saveAll("alice", "bob");
  await r.connectChat("sub-11");
  // the delivery names the channel's subscription; notify() defaults to sub-1
  const onSub11 = { subscription: { id: "sub-11", status: "enabled" } };
  await r.chat("u1", "alice", "!challenge @bob", onSub11);
  await r.chat("u2", "bob", "!accept", onSub11);
  const before = (await r.call("/state")).body.duels[0].status;
  assert.ok(["pending", "active"].includes(before), "the duel is open before the check");
  r.edit((s) => (s.chat.checkedAt = Date.now() - 3_600_001));
  await r.alarm();
  assert.equal(
    (await r.call("/chat")).body.connected,
    true,
    "Twitch's list was cut off, so the channel is not reported missing",
  );
  assert.equal((await r.call("/state")).body.duels[0].status, before, "the open duel is not cancelled");
});

test("a channel on the second subscription page gets its real status", async (t) => {
  const fake = helixRoom(t);
  const { r } = fake;
  fake.helix = onePerPage(["sub-1", "sub-2"], { "sub-2": "authorization_revoked" });
  await r.connectChat("sub-2");
  r.edit((s) => (s.chat.checkedAt = Date.now() - 3_600_001));
  await r.alarm();
  const status = (await r.call("/chat")).body;
  assert.deepEqual([status.connected, status.lastRevocationReason], [false, "authorization_revoked"]);
});

test("a repeated subscription cursor ends the list read and a channel not seen in it changes nothing", async (t) => {
  const fake = helixRoom(t);
  const { r, calls } = fake;
  fake.helix = () => Response.json({ data: [{ id: "other", status: "enabled" }], pagination: { cursor: "same" } });
  await r.connectChat("sub-1");
  r.edit((s) => (s.chat.checkedAt = Date.now() - 3_600_001));
  await r.alarm();
  assert.equal(
    calls.filter((u) => u.includes("/helix/eventsub/subscriptions")).length,
    2,
    "Twitch sent the same cursor twice: the read stops",
  );
  assert.equal((await r.call("/chat")).body.connected, true, "a list that was cut off is no answer");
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

test("mod gifts: only the dollars a receiver can take count against the mod's $2,000", async () => {
  const r = room();
  for (const [id, name] of [
    ["u2", "bob"],
    ["m1", "modmax"],
  ])
    await r.save(must(id), must(name));
  r.sql("UPDATE profiles SET dollars = 999900 WHERE user_id = 'u2'");
  const asMod = (amount: number) =>
    r.admin("giftDollars", { username: "bob", amount }, { actorId: "m1", actorRole: "mod" });
  const capped = await asMod(600);
  assert.deepEqual([capped.status, capped.body.dollars], [200, 1_000_000]);
  assert.deepEqual(
    r.sql("SELECT amount FROM mod_gifts WHERE actor_id = 'm1'"),
    [{ amount: 100 }],
    "only the $100 that fit counts",
  );
  const full = await asMod(1900);
  assert.deepEqual([full.status, full.body.dollars], [200, 1_000_000]);
  assert.deepEqual(
    r.sql("SELECT amount FROM mod_gifts WHERE actor_id = 'm1'"),
    [{ amount: 100 }],
    "a gift to a full wallet adds nothing to the day",
  );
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

test("/looks returns saved looks by login for the overlay: saved profiles only, at most 20 logins", async () => {
  const r = room();
  await r.save("u1", "Alice", { avatar: "toon-ghoul", color: "#112233" });
  const looks = (await r.call("/looks?u=alice,nobody,bad%20name,ALICE")).body;
  const blank = {
    hat: "",
    pet: "",
    petTier: "",
    morePets: [],
    petSpots: [],
    morePetTiers: [],
    recolor: "",
    petColor: "",
    accessory: "",
    trail: "",
    winEffect: "",
  };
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
  const [obs, oldestViewer] = fakeSockets(r);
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

test("untrusted role=overlay sockets never take protected slots; only trusted keyed ones do, up to 8", async () => {
  // Strangers fill all 200 slots with untrusted role=overlay sockets, two per network so the per-network cap is not hit.
  const full = room();
  for (let i = 0; i < 200; i++) await withFakePair(() => upgradeAt(full, "203.0.113." + (i % 100), true));
  const sockets = fakeSockets(full);
  assert.equal(sockets.length, 200, "the strangers' sockets all connected as ordinary sockets");
  assert.equal(
    sockets.filter((ws) => ws.tags.includes("overlay")).length,
    0,
    "no untrusted role=overlay socket is protected",
  );
  // A viewer still gets in: the oldest ordinary socket (the first) is dropped for it.
  await withFakePair(() => upgradeAt(full, "192.0.2.9", false));
  assert.equal(full.ctx.sockets.length, 201, "the viewer connected");
  assert.deepEqual(sockets[0]?.closed, [1013, "room full"], "the oldest ordinary socket was dropped");
  assert.ok(must(full.ctx.sockets.at(-1)).tags.includes("ip:192.0.2.9"), "the viewer is tagged with its network");
  // A trusted role=overlay socket (the channel's overlay key) takes one of the 8 protected slots.
  await withFakePair(() => upgradeAt(full, "192.0.2.10", true, true));
  assert.equal(full.ctx.sockets.length, 202, "the trusted overlay connected");
  assert.equal(must(full.ctx.sockets.at(-1)).tags.includes("overlay"), true, "the trusted overlay is protected");
  // The first 8 trusted sockets get protected slots; the 9th is an ordinary socket.
  for (let i = 1; i < 8; i++) await withFakePair(() => upgradeAt(full, "198.51.100." + i, true, true));
  assert.equal(full.ctx.sockets.filter((ws) => ws.tags.includes("overlay")).length, 8, "only 8 protected slots");
  await withFakePair(() => upgradeAt(full, "198.51.100.20", true, true));
  assert.equal(
    must(full.ctx.sockets.at(-1)).tags.includes("overlay"),
    false,
    "the 9th trusted overlay is not protected",
  );
  // Untrusted sockets are dropped before protected ones.
  await withFakePair(() => upgradeAt(full, "192.0.2.11", false));
  assert.ok(
    sockets.filter((ws) => ws.tags.includes("overlay")).every((ws) => ws.closed === null),
    "protected overlays stay open",
  );
});

test("a full room drops a viewer before a streamer's overlay, even when a stranger's network holds the protected slots", async () => {
  const r = room();
  for (let i = 0; i < 8; i++) r.ctx.acceptWebSocket(fakeSocket(null, "live"), ["live", "ip:198.51.100.9", "overlay"]);
  await withFakePair(() => upgradeAt(r, "192.0.2.50", true, true)); // past the 8 protected slots: an ordinary overlay socket
  for (let i = 0; i < 191; i++)
    r.ctx.acceptWebSocket(fakeSocket(null, "live"), ["live", "ip:198.18.0." + (Math.floor(i / 3) + 1)]);
  // as: every socket this room accepted is a fakeSocket, which records how it was closed
  const sockets = fakeSockets(r);
  assert.equal(sockets.length, 200, "the room is full");
  for (let k = 0; k < 5; k++) await withFakePair(() => upgradeAt(r, "192.0.2." + (100 + k), false));
  assert.equal(must(sockets[8]).closed, null, "the streamer's overlay stays");
  assert.equal(sockets.filter((ws) => ws.closed !== null).length, 5, "each join dropped one socket");
  assert.ok(
    sockets.slice(0, 8).every((ws) => ws.closed === null),
    "the protected sockets stay open",
  );
});

test("a full room drops a viewer before a streamer's overlay when every other network holds one socket", async () => {
  const r = room();
  for (let i = 0; i < 8; i++) r.ctx.acceptWebSocket(fakeSocket(null, "live"), ["live", "ip:198.51.100.9", "overlay"]);
  r.ctx.acceptWebSocket(fakeSocket({ kind: "live", channel: "nesszerra", overlay: true }, "live"), [
    "live",
    "ip:10.1.0.1",
  ]);
  for (let i = 0; i < 191; i++) r.ctx.acceptWebSocket(fakeSocket(null, "live"), ["live", "ip:10.1.0." + (i + 2)]);
  // as: every socket this room accepted is a fakeSocket, which records how it was closed
  const sockets = fakeSockets(r);
  await withFakePair(() => upgradeAt(r, "192.0.2.9", false));
  assert.equal(sockets.length, 201, "the viewer connected");
  assert.equal(must(sockets[8]).closed, null, "the streamer's overlay is the oldest, but it asked for overlay");
  assert.deepEqual(must(sockets[9]).closed, [1013, "room full"], "the oldest viewer goes first");
});

test("a streamer's three overlay sources from one network stay open while an attacker network holds more", async () => {
  const r = room();
  for (let i = 0; i < 8; i++) r.ctx.acceptWebSocket(fakeSocket(null, "live"), ["live", "ip:198.51.100.9", "overlay"]);
  for (let i = 0; i < 3; i++) await withFakePair(() => upgradeAt(r, "192.0.2.7", true, true));
  for (let i = 0; i < 8; i++) await withFakePair(() => upgradeAt(r, "198.51.100.9", false));
  for (let i = 0; i < 181; i++) r.ctx.acceptWebSocket(fakeSocket(null, "live"), ["live", "ip:10.3.0." + (i + 1)]);
  // as: every socket this room accepted is a fakeSocket, which records how it was closed
  const sockets = fakeSockets(r);
  assert.equal(sockets.length, 200, "the room is full, with the attacker network at 16");
  for (let k = 0; k < 8; k++) await withFakePair(() => upgradeAt(r, "192.0.2." + (200 + k), false));
  assert.ok(
    sockets.slice(8, 11).every((ws) => ws.closed === null),
    "all three streamer sources stay open",
  );
  assert.ok(
    sockets.slice(11, 19).every((ws) => ws.closed !== null),
    "the attacker network's 8 ordinary sockets went first",
  );
});

test("a full room treats small networks alike: protected overlays and a second tab don't make a network busy", async () => {
  const r = room();
  for (let i = 0; i < 3; i++) r.ctx.acceptWebSocket(fakeSocket(null, "live"), ["live", "ip:192.0.2.7", "overlay"]);
  for (let i = 0; i < 5; i++) r.ctx.acceptWebSocket(fakeSocket(null, "live"), ["live", "ip:198.51.100.9", "overlay"]);
  for (let i = 0; i < 189; i++) r.ctx.acceptWebSocket(fakeSocket(null, "live"), ["live", "ip:10.4.0." + (i + 1)]);
  for (let i = 0; i < 2; i++) r.ctx.acceptWebSocket(fakeSocket(null, "live"), ["live", "ip:203.0.113.50"]);
  await withFakePair(() => upgradeAt(r, "192.0.2.7", true, true)); // the streamer's 4th source, past the protected 8
  // as: every socket this room accepted is a fakeSocket, which records how it was closed
  const sockets = fakeSockets(r);
  for (let k = 0; k < 5; k++) await withFakePair(() => upgradeAt(r, "192.0.2." + (100 + k), false));
  assert.equal(must(sockets[199]).closed, null, "the streamer's 4th source stays");
  assert.ok(
    sockets.slice(197, 199).every((ws) => ws.closed === null),
    "both tabs of one viewer stay",
  );
  assert.deepEqual(must(sockets[8]).closed, [1013, "room full"], "the oldest viewer goes first");
});

test("an unreadable attachment doesn't keep a viewer out of a full room", async () => {
  const r = room();
  const broken = fakeSocket(null, "live");
  broken.deserializeAttachment = () => {
    throw new Error("corrupt attachment");
  };
  r.ctx.acceptWebSocket(broken, ["live", "ip:10.5.0.1"]);
  for (let i = 1; i < 200; i++) r.ctx.acceptWebSocket(fakeSocket(null, "live"), ["live", "ip:10.5.0." + (i + 1)]);
  await withFakePair(() => upgradeAt(r, "192.0.2.9", false));
  assert.equal(r.ctx.sockets.length, 201, "the viewer connected");
});

test("sockets with no ip tag count as their own network, and an attachment from before overlay was recorded is read", async () => {
  const r = room();
  r.ctx.acceptWebSocket(fakeSocket(null, "live"), ["live", "overlay"]); // protected, old attachment
  r.ctx.acceptWebSocket(fakeSocket({ kind: "live", channel: "nesszerra", overlay: true }, "live"), ["live"]);
  r.ctx.acceptWebSocket(fakeSocket({ kind: "live", channel: "nesszerra" }, "live"), ["live"]); // old attachment
  for (let i = 3; i < 200; i++) r.ctx.acceptWebSocket(fakeSocket(null, "live"), ["live"]);
  await withFakePair(() => upgradeAt(r, "192.0.2.9", false));
  // as: every socket this room accepted is a fakeSocket, which records how it was closed
  const sockets = fakeSockets(r);
  assert.equal(sockets.length, 201, "the viewer connected");
  assert.equal(must(sockets[1]).closed, null, "the socket that asked for overlay stays on a tie");
  assert.deepEqual(must(sockets[2]).closed, [1013, "room full"], "a socket that did not ask for overlay goes first");
});

test("a full room of ordinary viewers still lets a new viewer in, dropping the oldest", async () => {
  const r = room();
  for (let i = 0; i < 200; i++) r.ctx.acceptWebSocket(fakeSocket(null, "live"), ["live", "ip:10.4.0." + (i + 1)]);
  await withFakePair(() => upgradeAt(r, "192.0.2.9", false));
  // as: every socket this room accepted is a fakeSocket, which records how it was closed
  const sockets = fakeSockets(r);
  assert.equal(sockets.length, 201, "the viewer connected");
  assert.deepEqual(must(sockets[0]).closed, [1013, "room full"], "the oldest viewer went first");
  assert.ok(must(sockets[200]).tags.includes("ip:192.0.2.9"));
});

test("overlay sockets opened with role=overlay are counted for the admin setup checklist", async () => {
  const r = room();
  assert.equal((await r.adminView()).overlays, 0);
  const headers = { Upgrade: "websocket", "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  for (const path of ["/live?role=overlay&trusted=1", "/live?role=overlay", "/live"])
    await withFakePair(() => r.fetch(new Request("https://room" + path, { headers })));
  const overlayTags = r.ctx.sockets.map((s) => s.tags.includes("overlay"));
  assert.deepEqual(overlayTags, [true, false, false], "only the trusted role=overlay socket is counted");
  assert.equal((await r.adminView()).overlays, 1);
  assert.ok(readSteps(r).firstOverlayAt > 0, "the owner page's sign-up steps see that an overlay connected");
});

test("profiles save upgrades and hats within the points and unlocks the saved wins allow", async () => {
  const r = room();
  await r.save("u1", "alice");
  assert.equal((await r.save("u1", "alice", { stats: { power: 1 } })).body.error, "invalid_upgrades");
  assert.equal((await r.save("u1", "alice", { hat: "crown" })).body.error, "hat_locked");
  assert.equal((await r.save("u1", "alice", { hat: "no-such-hat" })).status, 400);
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

test("a saved overlay size reaches the overlay snapshot", async () => {
  const r = room();
  const saved = await r.admin("config", { baseVersion: 1, patch: { overlaySize: 72 } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(r.publicState(r.state()).config.overlaySize, 72);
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

test("state cache: a chat line reuses the cached normalized state without a clone or a second normalize", async () => {
  const r = room();
  await r.saveAll("alice");
  r.edit((s) => {
    s.chat.connected = true;
    s.chat.subscriptionId = "sub-1";
    s.chat.lastSeen = 0;
  });
  r.state(); // warm the state cache
  const now = 1_800_000_000_000;
  const message = (userId: string, login: string, displayName: string, at: number) => ({
    messageId: "m-" + userId + "-" + at,
    timestamp: at,
    subscription: { id: "sub-1", status: "enabled" },
    event: {
      chatter_user_id: userId,
      chatter_user_login: login,
      chatter_user_name: displayName,
      message_id: "m-" + userId + "-" + at,
      message: { text: "hello there" },
      color: "#FF4500",
    },
  });
  // Warm the room's tracker (its first read parses counts once) before counting this line's work.
  // as: processChatMessage accepts the event fields the test message fixture carries.
  processChatMessage(r, "nesszerra", message("u98", "warm", "Warm", now - 1000) as never, now - 1000, null);
  const realParse = JSON.parse,
    realStringify = JSON.stringify,
    realClone = globalThis.structuredClone;
  let parses = 0,
    stringifies = 0,
    clones = 0;
  // as: the test wrapper has the same signature as JSON.parse.
  JSON.parse = ((...args: Parameters<typeof JSON.parse>) => (parses++, realParse(...args))) as typeof JSON.parse;
  // as: the test wrapper has the same signature as JSON.stringify.
  JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => (
    stringifies++,
    realStringify(...args)
  )) as typeof JSON.stringify; // as: same signature as JSON.stringify
  // as: the test wrapper has the same signature as structuredClone.
  globalThis.structuredClone = ((value: unknown, options?: StructuredSerializeOptions) => (
    clones++,
    realClone(value, options)
  )) as typeof structuredClone; // as: same signature as structuredClone
  let outcome: ReturnType<typeof processChatMessage>;
  try {
    // as: processChatMessage accepts the event fields the test message fixture carries.
    outcome = processChatMessage(r, "nesszerra", message("u99", "newbie", "Newbie", now) as never, now, null);
  } finally {
    JSON.parse = realParse;
    JSON.stringify = realStringify;
    globalThis.structuredClone = realClone;
  }
  assert.equal(outcome.changed, true);
  assert.equal(clones, 0, "takeState returns the cached state, no structuredClone");
  // writeState parses the saved text once and createInitialState clones the new-channel config once.
  assert.ok(parses <= 2, "no redundant normalize parse, got " + parses);
  assert.ok(stringifies <= 5, "writeState plus the log lines stringify, got " + stringifies);
  assert.equal(r.player("u99").displayName, "Newbie");
  const saved = String(must(r.sql("SELECT document FROM game_state")[0]).document);
  assert.ok(saved.includes("Newbie"));
  assert.deepEqual(JSON.parse(saved).players, r.state().players, "saved bytes hold the same state readState returns");
});

test("state cache: a throw after taking the cached state rolls back and drops it", () => {
  const r = room();
  r.edit((s) => (s.round = 3));
  const before = r.state();
  assert.throws(
    () =>
      r.transaction(() => {
        const state = r.takeState("nesszerra");
        state.round = 99;
        r.writeState(state);
        assert.equal(r.readState("nesszerra").round, 99, "inside the transaction the write is seen");
        throw new Error("boom");
      }),
    /boom/,
  );
  assert.deepEqual(r.state(), before);
  assert.equal(r.sql("SELECT document FROM game_state")[0].document.includes('"round":3'), true);
  // The next write starts from the rolled-back state, not the mutated cached object.
  r.edit((s) => (s.round = 4));
  assert.equal(r.state().round, 4);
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
  await withFakePair(() => upgradeAt(r, "192.0.2.2", true, true));
  assert.equal(welcomes(lastSocket(r)), 1, "the first overlay gets the welcome, after the viewer did not take it");
  await withFakePair(() => upgradeAt(r, "192.0.2.3", true, true));
  assert.equal(welcomes(lastSocket(r)), 0, "a second overlay does not");
});

test("welcome: an untrusted role=overlay socket gets no welcome and does not mark the setup step", async () => {
  const r = room();
  await withFakePair(() => upgradeAt(r, "192.0.2.1", true, false));
  const stranger = lastSocket(r);
  assert.equal(welcomes(stranger), 0, "an untrusted role=overlay socket gets no welcome");
  assert.equal((await r.call("/admin")).body.firstOverlayAt || 0, 0, "it does not mark the overlay setup step");
});

test("welcome: not sent while a chatter is on the stage, and the first overlay keeps its mark", async () => {
  const r = room(DEV);
  await r.devChat("u1", "alice", "hi");
  assert.ok(r.state().players.length > 0, "a chatter is on the stage");
  await withFakePair(() => upgradeAt(r, "192.0.2.4", true, true));
  assert.equal(welcomes(lastSocket(r)), 0);
  r.rested();
  r.edit((s) => (s.players = []));
  await withFakePair(() => upgradeAt(r, "192.0.2.5", true, true));
  assert.equal(welcomes(lastSocket(r)), 0, "the first overlay was already marked, so an empty stage later gets none");
});

test("welcome: a channel played before first overlays were counted gets none, unless the test site asks for it", async () => {
  const r = room(DEV);
  await r.save("u1", "alice");
  r.rested();
  r.edit((s) => (s.players = []));
  assert.equal(r.ctx.storage.sql.exec("SELECT 1 FROM profiles").toArray().length, 1, "alice's fighter is saved");
  assert.equal(r.ctx.storage.sql.exec("SELECT 1 FROM setup_steps").toArray().length, 0, "no first overlay was kept");
  await withFakePair(() => upgradeAt(r, "192.0.2.11", true, true));
  assert.equal(welcomes(lastSocket(r)), 0);
  assert.ok((await r.call("/admin")).body.firstOverlayAt > 0, "the overlay still counts as the first");
  assert.equal((await r.post("/dev-welcome", {})).status, 200);
  await withFakePair(() => upgradeAt(r, "192.0.2.12", true, true));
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
  await withFakePair(() => upgradeAt(production, "192.0.2.6", true, true));
  assert.equal(welcomes(lastSocket(production)), 1);
  await withFakePair(() => upgradeAt(production, "192.0.2.7", true, true));
  assert.equal(welcomes(lastSocket(production)), 0);

  const r = room(DEV);
  await withFakePair(() => upgradeAt(r, "192.0.2.8", true, true));
  assert.equal(welcomes(lastSocket(r)), 1);
  assert.equal((await r.post("/dev-welcome", {})).status, 200);
  await withFakePair(() => upgradeAt(r, "192.0.2.9", true, true));
  assert.equal(welcomes(lastSocket(r)), 1, "the next overlay plays the welcome again");
});

// Full-room join rules: a page reloads a tab the room closed, so each closed tab joins again (rejoinLoop).
// The fakes type sockets loosely; FakeSocket adds the close() record these tests read.
const fakeSockets = (r: TestRoom): FakeSocket[] => r.ctx.sockets as FakeSocket[];
// upgrade() stores {kind, channel, overlay} as the attachment, which the fakes type unknown.
const askedOverlay = (ws: FakeSocket): boolean =>
  (ws.deserializeAttachment() as { overlay?: boolean } | null)?.overlay === true;
const FULL_ROOM = 200; // the room's MAX_LIVE_SOCKETS
const STREAMER = "192.0.2.7";
const ATTACKER = "203.0.113.66";
const OBS_HOME = "198.51.100.50";

function addTabs(r: TestRoom, ip: string, n: number, opts: { overlay?: boolean; protectedSlot?: boolean } = {}) {
  for (let i = 0; i < n; i++) {
    const tags = ["live", "ip:" + clientNetwork(ip), ...(opts.protectedSlot ? ["overlay"] : [])];
    r.ctx.acceptWebSocket(
      fakeSocket({ kind: "live", channel: "nesszerra", overlay: opts.overlay === true }, "live"),
      tags,
    );
  }
}

/** Fills the room with one-tab networks in 10.4.x.x until it holds FULL_ROOM live sockets. */
function fillRoom(r: TestRoom) {
  for (let i = 0; r.ctx.getWebSockets("live").length < FULL_ROOM; i++)
    addTabs(r, `10.4.${Math.floor(i / 250)}.${i % 250}`, 1);
}

/** One join: "in" when the room accepted the socket, else the refusal status. */
async function join(r: TestRoom, ip: string, overlay: boolean, trusted = false): Promise<"in" | number> {
  const before = r.ctx.sockets.length;
  const got: { status?: number } = {};
  await withFakePair(async () => {
    got.status = (await upgradeAt(r, ip, overlay, trusted)).status;
  });
  return r.ctx.sockets.length > before ? "in" : must(got.status);
}

type Tab = { ip: string; overlay: boolean };

/** Tabs from `loopIps` start at `starts`; each tab the room closes (from a loop network) rejoins with its own role, refused or not.
 * Closes of other networks' sockets count as otherCloses. Stops after `attempts` joins. */
async function rejoinLoop(r: TestRoom, starts: Tab[], loopIps: string[], attempts = 200) {
  const loop = new Set(loopIps);
  const queue = [...starts];
  const seen = new Set<FakeSocket>();
  let closes = 0;
  let otherCloses = 0;
  let refusals = 0;
  let ran = 0;
  while (queue.length && ran < attempts) {
    const tab = must(queue.shift());
    ran++;
    if ((await join(r, tab.ip, tab.overlay)) !== "in") {
      refusals++;
      queue.push(tab);
    }
    for (const ws of fakeSockets(r)) {
      if (!ws.closed || seen.has(ws)) continue;
      seen.add(ws);
      ws.finishClose(); // the close completes before the tab rejoins, as it does on Cloudflare
      const ip = must(ws.tags.find((t) => t.startsWith("ip:"))).slice(3);
      if (!loop.has(ip)) {
        otherCloses++;
        continue;
      }
      closes++;
      queue.push({ ip, overlay: askedOverlay(ws) });
    }
  }
  return { closes, otherCloses, refusals, ran };
}

function fullRoomWith(networks: [string, number][]) {
  const r = room();
  for (const [ip, n] of networks) addTabs(r, ip, n);
  fillRoom(r);
  return r;
}

test("a full room: one network of 6, 8 or 16 tabs gets its rejoining tabs refused and closes nothing", async () => {
  for (const n of [6, 8, 16]) {
    const ip = "198.51.100.20";
    const r = fullRoomWith([[ip, n]]);
    const result = await rejoinLoop(r, [{ ip, overlay: false }], [ip]);
    assert.deepEqual(result, { closes: 0, otherCloses: 0, refusals: 200, ran: 200 }, `${n} tabs`);
  }
});

test("a full room: networks of 5 and 6 tabs refuse each other and close nothing", async () => {
  const [a, b] = ["198.51.100.31", "198.51.100.32"];
  const r = fullRoomWith([
    [a, 6],
    [b, 5],
  ]);
  const result = await rejoinLoop(
    r,
    [
      { ip: b, overlay: false },
      { ip: a, overlay: false },
    ],
    [a, b],
  );
  assert.deepEqual(result, { closes: 0, otherCloses: 0, refusals: 200, ran: 200 });
});

test("a full room: networks of 5, 6 and 7 tabs close one tab (of the 7) and then stop", async () => {
  const [a, b, c] = ["198.51.100.41", "198.51.100.42", "198.51.100.43"];
  const r = fullRoomWith([
    [a, 5],
    [b, 6],
    [c, 7],
  ]);
  const result = await rejoinLoop(r, [{ ip: a, overlay: false }], [a, b, c]);
  assert.deepEqual(result, { closes: 1, otherCloses: 0, refusals: 199, ran: 200 });
  assert.ok(must(fakeSockets(r).find((s) => s.closed)).tags.includes("ip:" + c), "the 7-tab network gave up one tab");
});

test("a full room: a 16-tab network against a 6-tab network closes one of the 16, then holds", async () => {
  const [big, small] = ["198.51.100.51", "198.51.100.52"];
  const r = fullRoomWith([
    [big, 16],
    [small, 6],
  ]);
  const result = await rejoinLoop(r, [{ ip: small, overlay: false }], [big, small]);
  assert.deepEqual(result, { closes: 1, otherCloses: 0, refusals: 199, ran: 200 });
  assert.ok(must(fakeSockets(r).find((s) => s.closed)).tags.includes("ip:" + big));
});

test("a full room: two equal big networks (8 and 8) don't close each other's sockets", async () => {
  const [a, b] = ["198.51.100.61", "198.51.100.62"];
  const r = fullRoomWith([
    [a, 8],
    [b, 8],
  ]);
  const result = await rejoinLoop(
    r,
    [
      { ip: a, overlay: false },
      { ip: b, overlay: false },
    ],
    [a, b],
  );
  assert.deepEqual(result, { closes: 0, otherCloses: 0, refusals: 200, ran: 200 });
});

test("a full room: an attacker's 16 role=overlay tabs never close the streamer's overlay sources", async () => {
  const r = room();
  addTabs(r, STREAMER, 3, { overlay: true, protectedSlot: true });
  addTabs(r, ATTACKER, 15, { overlay: true });
  fillRoom(r);
  const result = await rejoinLoop(r, [{ ip: ATTACKER, overlay: true }], [ATTACKER]);
  assert.deepEqual(
    fakeSockets(r)
      .slice(0, 3)
      .map((s) => s.closed),
    [null, null, null],
    "the streamer's overlays stay open",
  );
  // Untrusted role=overlay tabs take no protected slot, so the busy attacker network is simply refused.
  assert.deepEqual(result, { closes: 0, otherCloses: 0, refusals: 200, ran: 200 });
});

test("OBS refresh: a streamer's new OBS source closes its own viewer tab once, and the old source stays", async () => {
  const r = room();
  for (let i = 0; i < 8; i++) addTabs(r, "198.51.100." + (100 + i), 1, { overlay: true, protectedSlot: true });
  addTabs(r, OBS_HOME, 1, { overlay: true }); // the old OBS source, not protected: the slots are full
  addTabs(r, OBS_HOME, 1); // the streamer's own viewer tab
  fillRoom(r);
  const result = await rejoinLoop(r, [{ ip: OBS_HOME, overlay: true }], [OBS_HOME]);
  assert.deepEqual(result, { closes: 1, otherCloses: 1, refusals: 0, ran: 2 });
  assert.equal(must(fakeSockets(r)[8]).closed, null, "the old OBS source stays open");
  assert.deepEqual(must(fakeSockets(r)[9]).closed, [1013, "room full"], "the viewer tab was the one closed");
});

test("a single viewer on a small network still gets into a full room while a 16-tab network is there", async () => {
  const r = fullRoomWith([["198.51.100.71", 16]]);
  assert.equal(await join(r, "192.0.2.9", false), "in");
  assert.deepEqual(must(fakeSockets(r)[0]).closed, [1013, "room full"], "the oldest tab of the 16 went");
});

test("a joiner's closed tabs don't count against its network", async () => {
  const [y, n] = ["198.51.100.81", "198.51.100.82"];
  const r = room();
  addTabs(r, y, 7);
  addTabs(r, n, 2);
  for (let i = 0; i < 4; i++) {
    const dead = fakeSocket({ kind: "live", channel: "nesszerra", overlay: false }, "live");
    dead.readyState = 3;
    r.ctx.acceptWebSocket(dead, ["live", "ip:" + n]);
  }
  fillRoom(r);
  assert.equal(await join(r, n, false), "in", "2 open tabs, not 6");
  assert.deepEqual(must(fakeSockets(r)[0]).closed, [1013, "room full"], "the 7-tab network gave up its oldest");
});

// Break-it findings on d5ad3b14: a socket that is still closing does not count, and a protected join closes its own network first.
test("a socket still closing leaves a free slot: 199 open and 1 closing admit a join", async () => {
  const r = room();
  addTabs(r, "198.51.100.91", 5);
  fillRoom(r);
  assert.equal(await join(r, "198.51.100.93", false), "in"); // closes the oldest of the 5; that close has not finished
  assert.equal(fakeSockets(r).filter((ws) => ws.readyState === 2).length, 1);
  must(fakeSockets(r).find((ws) => ws.readyState === 1)).finishClose(); // a viewer leaves: 199 open
  const closedBefore = fakeSockets(r).filter((ws) => ws.closed).length;
  assert.equal(await join(r, "198.51.100.94", false), "in", "199 open + 1 closing is not a full room");
  assert.equal(fakeSockets(r).filter((ws) => ws.closed).length, closedBefore, "the free slot closes nobody");
});

test("a socket still closing is never picked again", async () => {
  const r = room();
  fillRoom(r);
  assert.equal(await join(r, "198.51.100.95", false), "in");
  assert.equal(await join(r, "198.51.100.96", false), "in");
  const closed = fakeSockets(r).filter((ws) => ws.closed);
  assert.equal(closed.length, 2);
  assert.notEqual(closed[0], closed[1]);
});

test("tabs still closing don't count toward their network's size", async () => {
  const r = room();
  addTabs(r, "198.51.100.97", 5);
  fillRoom(r);
  const own = fakeSockets(r).filter((ws) => ws.tags.includes("ip:198.51.100.97"));
  own.slice(0, 2).forEach((ws) => ws.close());
  assert.equal(await join(r, "198.51.100.97", false), "in", "3 open tabs plus this one is a small network");
});

test("a protected overlay join closes its own network's oldest tab before another network's", async () => {
  const r = room();
  const [b, a] = ["198.51.100.101", "198.51.100.102"];
  addTabs(r, b, 8);
  addTabs(r, a, 8);
  fillRoom(r);
  for (let i = 0; i < 8; i++) assert.equal(await join(r, a, true, true), "in");
  const closedNetworks = fakeSockets(r)
    .filter((ws) => ws.closed)
    .map((ws) => ws.tags.find((t) => t.startsWith("ip:")));
  assert.equal(closedNetworks.length, 8);
  assert.ok(
    closedNetworks.every((t) => t === "ip:" + a),
    "protected joins by " + a + " closed: " + closedNetworks.join(),
  );
});

test("a protected overlay join closes another network's tab only when its own network has none", async () => {
  const r = room();
  const [b, a] = ["198.51.100.103", "198.51.100.104"];
  addTabs(r, b, 8);
  addTabs(r, a, 1);
  fillRoom(r);
  const closedNetworks = () =>
    fakeSockets(r)
      .filter((ws) => ws.closed)
      .map((ws) => ws.tags.find((t) => t.startsWith("ip:")));
  assert.equal(await join(r, a, true, true), "in");
  // fakeSockets lists in creation order, so check the closes after each join rather than their order overall
  assert.deepEqual(closedNetworks(), ["ip:" + a], "its one ordinary tab goes first");
  assert.equal(await join(r, a, true, true), "in");
  assert.equal(closedNetworks().length, 2, "then the busiest network, since its own has none left");
  assert.ok(closedNetworks().includes("ip:" + b), "the second close is from the busiest network");
});

test("a rejoining tab's own network stays at 4 open sockets or fewer in a full room", async () => {
  const r = room();
  fillRoom(r);
  await rejoinLoop(r, [{ ip: "198.51.100.110", overlay: false }], ["198.51.100.110"], 300);
  const own = fakeSockets(r).filter((ws) => ws.readyState === 1 && ws.tags.includes("ip:198.51.100.110"));
  assert.ok(own.length <= 4, "its own network holds " + own.length + " open sockets");
});
