import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { AuthStore } from "../server/auth.ts";
import type { ModeratedReport } from "../server/bot-lines.ts";
import { sendChatMessage, sendChatMessages } from "../server/eventsub.ts";
import { asEnv, fakeCtx, fakeSql, rpcOf, type FakeSql } from "./fakes.ts";
import { forgetStoreCaches } from "./worker-fakes.ts";
import {
  LOOT,
  LOOT_CLOSED,
  RESULT_LINE,
  SECRET,
  botRoom,
  fakeTwitch,
  lootOpenAt,
  lootSummaryOwed,
  type BotRoom,
} from "./channel-room.ts";

// The bot account's line gate with real rooms: the Worker's AUTH binding, the real send path and time moved by mock timers.
const NOW = 1800000000000;
const WINDOW_MS = 30000;
const LIMIT = 20;
const noSleep = async () => {};

type Gate = {
  botLine(line: { channel: string; system: boolean }): Promise<{ ok: boolean }>;
  botModerated(report: ModeratedReport): Promise<void>;
};
type Tw = ReturnType<typeof fakeTwitch>;
type Post = { channel: string; message: string; at: number };
type Viewer = { id: string; login: string; when?: (second: number) => boolean };
type Room = { channel: string; viewers: Viewer[] };

const OPEN: Gate = { botLine: async () => ({ ok: true }), botModerated: async () => {} };

/** An AuthStore over one SQL database; the gate is its botLine. */
function gateStore(sql: FakeSql) {
  const store = new AuthStore(fakeCtx({ sql }), asEnv({ INTERNAL_SECRET: SECRET }));
  return { store, gate: rpcOf(store) };
}

/** A new handle on the same rows. The gate keeps its window per handle, so a store on this one starts with an empty window. */
const handle = (db: FakeSql): FakeSql => ({ exec: (query, ...params) => db.exec(query, ...params) });

/** The Worker's AUTH binding: "bot-lines" goes to the gate from gate(), every other name to the store. */
function authOf(store: AuthStore, gate: () => Gate) {
  return {
    idFromName: (name: string) => name,
    get: (name: string) =>
      name === "bot-lines"
        ? { botLine: (line: { channel: string; system: boolean }) => gate().botLine(line) }
        : { fetch: (url: string, init: RequestInit = {}) => store.fetch(new Request(url, init)), ...rpcOf(store) },
  };
}

/** Takes n slots of the window as system lines, so no other line fits until the window clears. */
async function fill(gate: Gate, n: number) {
  for (let i = 0; i < n; i++) assert.ok((await gate.botLine({ channel: "fill", system: true })).ok);
}

/** A gate that started 31 s ago, so the lines it assumes after a restart have left the window. Leaves the clock at NOW. */
async function warmGate(t: TestContext, sql: FakeSql) {
  const { store, gate } = gateStore(sql);
  t.mock.timers.setTime(NOW - 31000);
  await gate.botLine({ channel: "warm", system: false });
  t.mock.timers.setTime(NOW);
  return { store, gate };
}

/** The most posts in any 30 s window that ends at a post. */
const worstWindow = (posts: Post[]) =>
  Math.max(0, ...posts.map((end) => posts.filter((p) => p.at > end.at - WINDOW_MS && p.at <= end.at).length));

/** One viewer asks !ranks in a room; the room's reply goes out through sendChatMessages, as the Worker's waitUntil does. */
async function ask(room: BotRoom, channel: string, viewer: Viewer, posting: object) {
  const body = await room.say(viewer.id, viewer.login, "!ranks");
  const replies: unknown[] = Array.isArray(body.replies) ? body.replies : [body.reply];
  const messages = replies.map((text) => String(text ?? "")).filter(Boolean);
  if (messages.length)
    await sendChatMessages(asEnv(posting), {
      broadcasterId: channel,
      senderId: "u9",
      messages,
      replyTo: "",
      sleep: noSleep,
    });
}

type FloodOptions = { seconds: number; rooms: Room[]; bypass?: boolean; swapAt?: number };

/** Runs the asks one second at a time and returns the posts Twitch received during the run. */
async function flood(
  t: TestContext,
  tw: Tw,
  { seconds, rooms, bypass = false, swapAt = -1 }: FloodOptions,
): Promise<Post[]> {
  forgetStoreCaches();
  const db = fakeSql();
  const first = await warmGate(t, db);
  let gate: Gate = first.gate;
  const env = { ...tw.env, AUTH: authOf(first.store, () => gate) };
  const posting = { ...tw.env, AUTH: authOf(first.store, () => (bypass ? OPEN : gate)) };
  const live = [];
  for (const room of rooms)
    live.push({ channel: room.channel, viewers: room.viewers, room: await botRoom(env, "alice") });
  const seen0 = tw.sent.length;
  const posts: Post[] = [];
  let seen = seen0;
  for (let second = 0; second < seconds; second++) {
    if (second === swapAt) gate = gateStore(handle(db)).gate;
    for (const { channel, viewers, room } of live)
      for (const viewer of viewers) if (!viewer.when || viewer.when(second)) await ask(room, channel, viewer, posting);
    for (const m of tw.sent.slice(seen)) posts.push({ channel: m.broadcaster_id, message: m.message, at: Date.now() });
    seen = tw.sent.length;
    t.mock.timers.tick(1000);
  }
  return posts;
}

const twoRooms: Room[] = [
  { channel: "b1", viewers: [{ id: "u1", login: "alice" }] },
  { channel: "b2", viewers: [{ id: "u1", login: "alice" }] },
];

test("B1 one viewer in two rooms, one command a second for 120 s: no 30 s window holds over 20 posts", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const tw = fakeTwitch(t);
  const posts = await flood(t, tw, { seconds: 120, rooms: twoRooms });
  t.diagnostic(`B1 gated: ${posts.length} posts, worst 30 s window ${worstWindow(posts)}`);
  assert.ok(posts.length > 0);
  assert.ok(worstWindow(posts) <= LIMIT, `${worstWindow(posts)} posts in one 30 s window`);
});

test("B1 control: the same flood with the gate bypassed goes over 20", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const tw = fakeTwitch(t);
  const posts = await flood(t, tw, { seconds: 120, rooms: twoRooms, bypass: true });
  const worst = worstWindow(posts);
  t.diagnostic(`B1 bypassed: ${posts.length} posts, worst 30 s window ${worst}, over the limit by ${worst - LIMIT}`);
  assert.ok(worst > LIMIT, `bypassed worst window is ${worst}`);
});

test("B2 one room alone, one command a second for 120 s: as many posts as the bypassed run", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const tw = fakeTwitch(t);
  const room: Room[] = [{ channel: "b1", viewers: [{ id: "u1", login: "alice" }] }];
  const gated = await flood(t, tw, { seconds: 120, rooms: room });
  const open = await flood(t, tw, { seconds: 120, rooms: room, bypass: true });
  t.diagnostic(`B2 gated ${gated.length} posts, bypassed ${open.length} posts`);
  assert.ok(gated.length > 0);
  assert.equal(gated.length, open.length);
});

test("B3 two rooms flood and a third room's command every 15 s is answered", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const tw = fakeTwitch(t);
  const rooms: Room[] = [
    { channel: "b1", viewers: [1, 2, 3, 4].map((n) => ({ id: "u" + n, login: "flood" + n })) },
    { channel: "b2", viewers: [5, 6, 7, 8].map((n) => ({ id: "u" + n, login: "flood" + n })) },
    { channel: "b3", viewers: [{ id: "u1", login: "cara", when: (s) => s % 15 === 5 }] },
  ];
  const posts = await flood(t, tw, { seconds: 60, rooms });
  const answered = [5, 20, 35, 50].filter((s) => posts.some((p) => p.channel === "b3" && p.at === NOW + s * 1000));
  t.diagnostic(`B3 worst 30 s window ${worstWindow(posts)}; b3 answered at ${answered.length} of 4 asks`);
  assert.equal(answered.length, 4);
  assert.ok(worstWindow(posts) <= LIMIT);
});

test("B4 a duel result refused as bot_busy is posted once, after the window clears", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const tw = fakeTwitch(t);
  forgetStoreCaches();
  const { store, gate } = await warmGate(t, fakeSql());
  const env = { ...tw.env, AUTH: authOf(store, () => gate) };
  await fill(gate, 18);
  const r = await botRoom(env, "alice", "bob");
  await r.say("u1", "alice", "!challenge @bob");
  await r.say("u2", "bob", "!accept");
  r.rested();
  r.edit((s) => {
    for (const d of s.duels) if ((d.revealAt ?? 0) > Date.now()) d.revealAt = Date.now() - 1;
  });
  const results = () => tw.sent.filter((m) => RESULT_LINE.test(m.message));
  await r.alarm();
  assert.equal(results().length, 0);
  for (let i = 0; i < 20 && results().length === 0; i++) {
    t.mock.timers.tick(5000);
    await r.alarm();
  }
  assert.equal(results().length, 1);
  assert.ok(Date.now() >= NOW + WINDOW_MS);
  t.mock.timers.tick(60000);
  await r.alarm();
  assert.equal(results().length, 1);
});

test("B5 a loot summary refused as bot_busy is still owed, then posted once", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const tw = fakeTwitch(t);
  forgetStoreCaches();
  const { store, gate } = gateStore(fakeSql());
  const env = { ...tw.env, ...LOOT, AUTH: authOf(store, () => gate) };
  const r = await botRoom(env, "alice");
  await r.devLive(true);
  await r.say("u2", "modmia", "!drop", { mod: true });
  await r.say("u1", "alice", "!loot");
  const close = lootOpenAt(r);
  // The !drop and !loot replies already took slots; fill the rest until the gate refuses.
  while ((await gate.botLine({ channel: "fill", system: true })).ok);
  const closed = () => tw.sent.filter((m) => LOOT_CLOSED.test(m.message)).length;
  await r.postLoot("nesszerra", close);
  assert.equal(closed(), 0);
  assert.match(lootSummaryOwed(r) ?? "", LOOT_CLOSED);
  for (let i = 0; i < 20 && closed() === 0; i++) {
    t.mock.timers.tick(5000);
    await r.postLoot("nesszerra", Date.now());
  }
  assert.equal(closed(), 1);
  assert.equal(lootSummaryOwed(r), null);
  t.mock.timers.tick(60000);
  await r.postLoot("nesszerra", Date.now());
  assert.equal(closed(), 1);
});

test("B6 a reminder refused as bot_busy does not throw and next_at moves on", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const tw = fakeTwitch(t);
  forgetStoreCaches();
  const { store, gate } = await warmGate(t, fakeSql());
  const env = { ...tw.env, AUTH: authOf(store, () => gate) };
  await fill(gate, 18);
  const r = await botRoom(env, "alice");
  await r.devLive(true);
  await r.say("u1", "alice", "!ranks");
  r.edit((s) => (s.config.reminderMin = 30));
  const due = r.reminderDue(r.state());
  await r.scheduleAlarm(r.state());
  await r.postReminder("nesszerra", due);
  assert.equal(tw.sent.length, 0);
  assert.equal(Number(r.sql("SELECT next_at FROM bot_reminder WHERE id = 1")[0]?.next_at), due + 30 * 60000);
});

test("B7 17 slots taken, two lines at once: exactly one gets the last slot", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const tw = fakeTwitch(t);
  forgetStoreCaches();
  const { store, gate } = await warmGate(t, fakeSql());
  const env = asEnv({ ...tw.env, AUTH: authOf(store, () => gate) });
  await fill(gate, 17);
  const lines = ["first line", "second line"].map((message) =>
    sendChatMessage(env, { broadcasterId: "b1", senderId: "u9", message, system: true, sleep: noSleep }),
  );
  const results = await Promise.all(lines);
  assert.equal(results.filter((x) => x.sent).length, 1);
  assert.equal(results.filter((x) => x.reason === "bot_busy").length, 1);
  assert.equal(tw.sent.length, 1);
});

test("B8 the gate is replaced by a new store on the same storage halfway through the flood", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const tw = fakeTwitch(t);
  const posts = await flood(t, tw, { seconds: 120, rooms: twoRooms, swapAt: 60 });
  const worst = worstWindow(posts);
  t.diagnostic(
    `B8 worst 30 s window ${worst}; ${posts.filter((p) => p.at >= NOW + 60000).length} posts after the swap`,
  );
  assert.ok(posts.some((p) => p.at >= NOW + 60000));
  assert.ok(worst <= LIMIT);
});

test("B9 the window is written to entries on the sixth line, not before", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  forgetStoreCaches();
  const db = fakeSql();
  const { gate } = gateStore(db);
  const saved = () => db.exec("SELECT key FROM entries WHERE key = ?", "bot-lines:window").toArray().length;
  for (let i = 0; i < 5; i++) assert.ok((await gate.botLine({ channel: "c" + i, system: false })).ok);
  assert.equal(saved(), 0);
  assert.ok((await gate.botLine({ channel: "c5", system: false })).ok);
  assert.equal(saved(), 1);
});

/** How many of 30 lines the gate lets through. */
async function takeUpTo30(gate: Gate, channel: string, system: boolean) {
  let ok = 0;
  for (let i = 0; i < 30; i++) if ((await gate.botLine({ channel, system })).ok) ok++;
  return ok;
}

test("B10 a restart after any number of lines never lets more than 18 out in 30 s, and still answers", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  for (const system of [true, false])
    for (let before = 0; before <= 18; before++) {
      const db = fakeSql();
      const { gate } = await warmGate(t, db);
      let sent = 0;
      for (let i = 0; i < before; i++) if ((await gate.botLine({ channel: "b1", system })).ok) sent++;
      const after = await takeUpTo30(gateStore(handle(db)).gate, "b2", true);
      assert.ok(sent + after <= 18, `${before} lines, then a restart: ${sent + after} in 30 s`);
      if (before <= 5) assert.equal(after, 13, `after ${before} lines`);
    }
});

test("B11 a restart late in a busy window counts the saved lines still in it and the unsaved ones", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const db = fakeSql();
  const { gate } = await warmGate(t, db);
  await fill(gate, 7); // saved
  t.mock.timers.setTime(NOW + 31000);
  await fill(gate, 5); // the saved lines are out of the window, these five are not saved
  assert.equal(await takeUpTo30(gateStore(handle(db)).gate, "b2", true), 13);
});

test("B12 30 s after a restart the whole budget is back", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { gate } = gateStore(fakeSql());
  assert.ok((await gate.botLine({ channel: "b1", system: false })).ok);
  t.mock.timers.setTime(NOW + 30000);
  assert.equal(await takeUpTo30(gate, "b1", true), 18);
});

test("T4 four moderated rooms, 18 lines each inside 30 s: all 72 are posted", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const tw = fakeTwitch(t);
  forgetStoreCaches();
  const { store, gate } = gateStore(fakeSql());
  const env = asEnv({ ...tw.env, AUTH: authOf(store, () => gate) });
  const channels = ["m1", "m2", "m3", "m4"];
  for (const channel of channels) await gate.botModerated({ channel, moderated: true });
  let n = 0;
  for (let i = 0; i < 18; i++)
    for (const channel of channels) {
      const res = await sendChatMessage(env, {
        broadcasterId: channel,
        senderId: "u9",
        message: channel + " line " + ++n,
        system: true,
        sleep: noSleep,
      });
      assert.ok(res.sent, channel + " line " + n + " refused: " + res.reason);
    }
  assert.equal(tw.sent.length, 72);
});

test("T5 a moderated channel keeps posting after an unmoderated one is refused", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const tw = fakeTwitch(t);
  forgetStoreCaches();
  const { store, gate } = await warmGate(t, fakeSql());
  const env = asEnv({ ...tw.env, AUTH: authOf(store, () => gate) });
  await gate.botModerated({ channel: "mod", moderated: true });
  let n = 0;
  const say = (channel: string) =>
    sendChatMessage(env, {
      broadcasterId: channel,
      senderId: "u9",
      message: channel + " line " + ++n,
      system: true,
      sleep: noSleep,
    });
  // System lines fill the account's 18 slots; the 19th unmoderated line is refused.
  for (let i = 0; i < 18; i++) assert.ok((await say("plain")).sent, "plain line " + i);
  assert.equal((await say("plain")).reason, "bot_busy");
  for (let i = 0; i < 30; i++) assert.ok((await say("mod")).sent, "moderated line " + i);
  assert.equal((await say("plain")).reason, "bot_busy");
  assert.equal(tw.sent.length, 48);
});
