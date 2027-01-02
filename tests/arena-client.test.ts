// Arena client: server times are shifted into the local clock, so a PC with a wrong clock still plays fresh events.
import test from "node:test";
import assert from "node:assert/strict";
import { createArenaClient } from "../src/served/arena-client.ts";
import { socketChange } from "../src/served/look-queue.ts";
import { resetWarnings } from "../src/served/parse.ts";
import type { LooksMessage } from "../src/served/parse.ts";
import { must } from "./fakes.ts";
import type { Loose } from "./fakes.ts";

/** The client's socket constructor; the fakes below are plain constructor functions. */
type SocketConstructor = new (url: string) => WebSocket;
/** A message as the client's onmessage reads it. */
type FakeMessage = { data: string };

/** The socket harness() hands the client: onopen and onmessage are set by the client. */
type FakeSocket = {
  url: string;
  readyState: number;
  sent: string[];
  closed: boolean;
  send(message: string): void;
  close(): void;
  onopen(): void;
  onmessage(message: FakeMessage): void;
  onclose(event: { code: number }): void;
};
function harness(
  extra: {
    channel?: string;
    role?: string;
    key?: string;
    onWelcome?: () => void;
    pingMs?: number;
    onStatus?: (status: Parameters<typeof socketChange>[0]) => void;
  } = {},
) {
  // a partial Location on purpose: the client reads only protocol and host
  globalThis.location = { protocol: "https:", host: "test.example" } as Location;
  const sockets: FakeSocket[] = [],
    // Loose: events and snapshots are the client's output, which the tests read by property
    events: Loose[] = [],
    snapshots: Loose[] = [], // Loose: as above
    looks: LooksMessage[] = [],
    fetches: (RequestInfo | URL)[] = [];
  let drops = 0;
  function FakeSocket(this: FakeSocket, url = "") {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    this.closed = false;
    this.send = (m) => this.sent.push(m);
    this.close = () => {
      this.closed = true;
      this.readyState = 3;
    };
    sockets.push(this);
  }
  const client = createArenaClient({
    ...extra,
    channel: extra.channel ?? "nesszerra",
    onSnapshot: (s) => snapshots.push(s),
    onEvent: (e) => events.push(e),
    onLooks: (m) => looks.push(m),
    onDrop: () => drops++,
    fetchImpl: (url) => {
      fetches.push(url);
      return new Promise<Response>(() => {});
    },
    // a constructor function standing in for WebSocket: the client calls send and close and reads readyState
    WebSocketImpl: FakeSocket as unknown as SocketConstructor,
  });
  const open = () => {
    const ws = must(sockets.at(-1));
    ws.readyState = 1;
    ws.onopen();
  };
  // a close from the server with a code, as a real socket reports it (readyState 3 first, then onclose)
  const closeWith = (code: number) => {
    const ws = must(sockets.at(-1));
    ws.readyState = 3;
    ws.onclose({ code });
  };
  // a string goes out as it is (pong, broken JSON); anything else as JSON
  const send = (data: unknown) =>
    must(sockets.at(-1)).onmessage({ data: typeof data === "string" ? data : JSON.stringify(data) });
  return { client, sockets, events, snapshots, looks, fetches, open, closeWith, send, drops: () => drops };
}

test("arena client: a local clock 11 s ahead of the server still sees events as fresh", () => {
  const h = harness();
  const serverNow = Date.now() - 11_000;
  h.send({
    type: "snapshot",
    revision: 5,
    serverNow,
    chat: { connected: true, lastSeen: serverNow - 1000 },
    players: [
      { userId: "a", respawnAt: serverNow + 3000 },
      { userId: "b", respawnAt: 0 },
    ],
    events: [{ id: "5", type: "duel_completed", at: serverNow - 500, respawnAt: serverNow + 3000 }],
  });
  const e = h.events[0];
  assert.ok(Math.abs(Date.now() - 500 - e.at) < 200, "event time converted to the local clock");
  assert.ok(Math.abs(Date.now() + 3000 - e.respawnAt) < 200);
  const s = h.snapshots[0];
  assert.ok(Math.abs(Date.now() + 3000 - s.players[0].respawnAt) < 200);
  assert.equal(s.players[1].respawnAt, 0, "zero stays zero");
  assert.ok(Math.abs(Date.now() - 1000 - s.chat.lastSeen) < 200);
  h.client.disconnect();
});

test("arena client: a looks push goes to onLooks, not to events, and leaves the revision alone", () => {
  const h = harness();
  h.send({ type: "snapshot", revision: 7, players: [], events: [] });
  h.send({ type: "looks", looks: { cleo: null }, reset: true });
  h.send({ type: "looks" }); // no looks map: dropped
  assert.deepEqual(h.looks, [{ type: "looks", looks: { cleo: null }, reset: true }]);
  assert.equal(h.events.length, 0);
  h.send({ type: "event", revision: 7, event: { id: "8", type: "challenge_created", at: Date.now() } });
  assert.equal(h.events.length, 1, "an event at the same revision still plays");
  h.client.disconnect();
});

// Parsing (src/served/parse.ts): a malformed frame is dropped whole, after one warning per kind, and changes nothing.
test("arena client: malformed frames are dropped and leave the revision, seen events and clock alone", (t) => {
  resetWarnings();
  const warn = t.mock.method(console, "warn", () => {});
  const h = harness();
  const at = Date.now() - 2000;
  h.send({ type: "snapshot", revision: 5, players: [], events: [{ id: "5", type: "challenge_created", at }] });
  // a server clock a minute behind would shift event times, if this frame were taken
  h.send({
    type: "snapshot",
    revision: 9,
    serverNow: Date.now() - 60_000,
    players: "nobody",
    events: [{ id: "9", type: "challenge_created", at }],
  });
  h.send({ type: "snapshot", revision: 10, paused: "yes", players: [], events: [] });
  h.send("{not json");
  assert.equal(h.client.revision, 5, "the revision stays at the last good snapshot");
  assert.equal(h.snapshots.length, 1, "no snapshot reached the overlay");
  assert.equal(h.events.length, 1, "no event from a dropped frame played");
  assert.equal(warn.mock.callCount(), 2, "one warning for both bad snapshots, one for the broken JSON");
  assert.equal(h.drops(), 2, "each dropped snapshot tells the overlay, which then checks for a newer page");
  h.send({ type: "event", revision: 9, event: { id: "9", type: "challenge_created", at } });
  assert.equal(h.events.length, 2, "event 9 was never marked as seen, so it plays now");
  assert.equal(h.events[1].at, at, "the dropped frame's serverNow did not shift the clock");
  assert.equal(h.client.revision, 9);
  h.client.disconnect();
});

test("arena client: one bad event or player in a snapshot is dropped and the rest still play", (t) => {
  resetWarnings();
  const warn = t.mock.method(console, "warn", () => {});
  const h = harness();
  const at = Date.now() - 1000;
  h.send({
    type: "snapshot",
    revision: 3,
    players: [{ userId: "a", username: "a" }, { userId: "b", elo: "lots" }, "c"],
    events: [
      { id: "1", type: "challenge_created", at, a: "a", b: "b" },
      { id: "2", type: "duel_action", at, amount: "9" },
      { id: "3", type: "challenge_declined", at, declinedBy: "b" },
    ],
  });
  assert.deepEqual(
    h.events.map((e) => e.id),
    ["1", "3"],
  );
  assert.deepEqual(h.snapshots[0].players, [{ userId: "a", username: "a" }]);
  assert.equal(h.client.revision, 3);
  assert.equal(warn.mock.callCount(), 2, "one warning for players, one for events");
  h.client.disconnect();
});

// Ping and watchdog: the client sends "ping" every 20 s, the room's auto-response answers "pong", and a socket with no
// message at all for 45 s is half open, so it gets replaced. No /api/state polling.
test('arena client ping: an open socket sends "ping" every 20 s, and "pong" keeps it without polling /api/state', (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const h = harness();
  h.open();
  h.send({ type: "snapshot", revision: 5, players: [], events: [] });
  const fetched = h.fetches.length;
  for (let i = 0; i < 6; i++) {
    t.mock.timers.tick(20_000);
    h.send("pong");
  }
  assert.equal(must(h.sockets[0]).sent.filter((m) => m === "ping").length, 6, "one ping per 20 s");
  assert.equal(h.sockets.length, 1, "answered pings keep the socket");
  assert.equal(h.fetches.length, fetched, "no /api/state polling");
  assert.equal(h.snapshots.length, 1, "pong is not a snapshot");
  assert.equal(h.events.length, 0, "or an event");
  h.client.disconnect();
});

test("arena client watchdog: 45 s with no pong or message replaces the socket", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const h = harness();
  h.open();
  h.send({ type: "snapshot", revision: 5, players: [], events: [] });
  const fetched = h.fetches.length;
  // in two steps: the mock clock starts a timer set during a tick from the end of that tick
  t.mock.timers.tick(35_000);
  t.mock.timers.tick(9_999);
  assert.equal(h.sockets.length, 1, "unanswered pings are not yet 45 s");
  t.mock.timers.tick(1);
  assert.equal(h.sockets.length, 2, "a fresh socket was opened");
  assert.equal(must(h.sockets[0]).closed, true, "the silent one was dropped");
  assert.equal(
    h.fetches.length,
    fetched,
    "the watchdog itself fetches nothing; the new socket asks for state once it opens",
  );
  t.mock.timers.tick(20_000);
  assert.equal(must(h.sockets[0]).sent.length, 3, "two pings and the watchdog's own, then no more once dropped");
  assert.equal(must(h.sockets[1]).sent.length, 0, "a socket that is still connecting gets none either");
  h.client.disconnect();
});

test("arena client watchdog: every message restarts the 45 s wait, and disconnect stops pings and the watchdog", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const h = harness();
  h.open();
  t.mock.timers.tick(40_000);
  h.send({ type: "snapshot", revision: 5, players: [], events: [] });
  t.mock.timers.tick(40_000);
  assert.equal(h.sockets.length, 1, "40 s after the last message is not silence yet");
  h.client.disconnect();
  const sent = must(h.sockets[0]).sent.length;
  t.mock.timers.tick(200_000);
  assert.equal(h.sockets.length, 1, "no reconnect after disconnect");
  assert.equal(must(h.sockets[0]).sent.length, sent, "no pings after disconnect");
});

// Room full (1013): the room is at its socket cap, so a retry at 500 ms just evicts another viewer. The client waits
// 30 s, then doubles per repeat up to 150 s (150-300 s with jitter); a socket open 60 s ends the streak.
test("arena client: a room-full close (1013) waits at least 30 s before reconnecting", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  t.mock.method(Math, "random", () => 0);
  const h = harness();
  h.open();
  h.closeWith(1013);
  t.mock.timers.tick(29_999);
  assert.equal(h.sockets.length, 1, "no retry before 30 s");
  t.mock.timers.tick(1);
  assert.equal(h.sockets.length, 2, "retry at 30 s");
  h.client.disconnect();
});

test("arena client: repeated room-full closes wait 30, 60, 120 s, then 150 s", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  t.mock.method(Math, "random", () => 0);
  const h = harness();
  const waits: number[] = [];
  for (let i = 0; i < 6; i++) {
    h.open();
    h.closeWith(1013);
    let waited = 0;
    while (h.sockets.length === i + 1) {
      t.mock.timers.tick(1000);
      waited += 1000;
    }
    waits.push(waited);
  }
  assert.deepEqual(waits, [30_000, 60_000, 120_000, 150_000, 150_000, 150_000]);
  h.client.disconnect();
});

test("arena client: room-full waits stay at or under 300 s however many closes repeat", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  t.mock.method(Math, "random", () => 0.999);
  const h = harness();
  let last = 0;
  for (let i = 0; i < 8; i++) {
    h.open();
    h.closeWith(1013);
    let waited = 0;
    while (h.sockets.length === i + 1) {
      t.mock.timers.tick(1000);
      waited += 1000;
    }
    assert.ok(waited <= 300_000, `wait ${waited} ms is over 300 s`);
    last = waited;
  }
  assert.ok(last >= 150_000, "the capped wait is at least 150 s");
  h.client.disconnect();
});

test("arena client: a room-full streak restarts after a socket stays open 60 s", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  t.mock.method(Math, "random", () => 0);
  const h = harness();
  h.open();
  h.closeWith(1013);
  t.mock.timers.tick(30_000);
  assert.equal(h.sockets.length, 2);
  h.open();
  h.closeWith(1013);
  t.mock.timers.tick(59_000);
  assert.equal(h.sockets.length, 2, "a close right after a retry waits 60 s, not 30");
  t.mock.timers.tick(1000);
  assert.equal(h.sockets.length, 3);
  h.open();
  t.mock.timers.tick(30_000);
  h.send("pong");
  t.mock.timers.tick(30_000);
  h.send("pong");
  h.closeWith(1013);
  t.mock.timers.tick(29_999);
  assert.equal(h.sockets.length, 3, "after 60 s open the streak is over");
  t.mock.timers.tick(1);
  assert.equal(h.sockets.length, 4, "the next room-full wait is 30 s again");
  h.client.disconnect();
});

test("arena client watchdog: a room-full wait is not cut short by the 45 s watchdog", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  t.mock.method(Math, "random", () => 0.999);
  const h = harness();
  h.open();
  h.send({ type: "snapshot", revision: 5, players: [], events: [] });
  h.closeWith(1013);
  t.mock.timers.tick(45_000);
  assert.equal(h.sockets.length, 1, "no socket replacement while a room-full retry is pending");
  t.mock.timers.tick(14_970);
  assert.equal(h.sockets.length, 2, "the retry fires at 59.97 s");
  h.client.disconnect();
});

test("arena client watchdog: with the regular ping held back, its own answered ping keeps the socket", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const h = harness({ pingMs: 0 });
  h.open();
  for (let i = 1; i <= 5; i++) {
    t.mock.timers.tick(35_000);
    assert.equal(must(h.sockets[0]).sent.length, i, "the watchdog asks after 35 s of silence");
    h.send("pong");
  }
  assert.equal(h.sockets.length, 1);
  h.client.disconnect();
});

// Chromium can run a hidden page's timers as rarely as once a minute (after 5 minutes hidden), and OBS hides a source
// whose scene is off. In the worst case everything overdue runs in one go, before any answer can arrive.
test("arena client watchdog: a hidden page whose timers run once a minute keeps an answered socket", (t) => {
  type Timer = { run: () => void; due: number; every: number };
  const timers = new Map<number, Timer>();
  let now = 0,
    nextId = 1;
  const add = (run: () => void, ms: number, every: number) => {
    timers.set(nextId, { run, due: now + ms, every });
    return nextId++;
  };
  const clear = (id: number) => void timers.delete(id);
  // as: the client only hands these ids back to the clear functions, so numbers do for Node's timer objects
  t.mock.method(globalThis, "setTimeout", ((run: () => void, ms: number) => add(run, ms, 0)) as typeof setTimeout);
  // as: the same
  t.mock.method(globalThis, "setInterval", ((run: () => void, ms: number) => add(run, ms, ms)) as typeof setInterval);
  t.mock.method(globalThis, "clearTimeout", clear);
  t.mock.method(globalThis, "clearInterval", clear);
  const wake = () => {
    now += 60_000;
    const due = [...timers].filter(([, timer]) => timer.due <= now).sort((a, b) => a[1].due - b[1].due);
    for (const [id, timer] of due) {
      if (!timers.has(id)) continue; // an earlier one cleared it
      if (timer.every) timer.due = now + timer.every;
      else timers.delete(id);
      timer.run();
    }
  };
  const h = harness();
  h.open();
  h.send({ type: "snapshot", revision: 5, players: [], events: [] });
  const first = must(h.sockets[0]);
  for (let minute = 0; minute < 10; minute++) {
    const sent = first.sent.length;
    wake();
    if (first.sent.length > sent && !first.closed) h.send("pong"); // the room answers right after the timers ran
  }
  assert.equal(h.sockets.length, 1, "no reconnect while the room answers");
  wake();
  wake();
  assert.equal(h.sockets.length, 2, "a room that stops answering is still replaced");
  h.client.disconnect();
});

test("arena client: a welcome message plays the welcome, not a snapshot", () => {
  let welcomes = 0;
  const h = harness({ onWelcome: () => welcomes++ });
  h.send({ type: "welcome" });
  assert.equal(welcomes, 1);
  assert.equal(h.snapshots.length, 0);
  assert.equal(h.events.length, 0);
  h.client.disconnect();
});

test("arena client: the overlay role asks the server for an overlay socket; a blank role does not", () => {
  const overlay = harness({ role: "overlay" });
  assert.match(must(overlay.sockets.at(-1)).url, /\/api\/live\/nesszerra\?role=overlay&loot=delta$/);
  overlay.client.disconnect();
  const preview = harness({ role: "" });
  assert.match(
    must(preview.sockets.at(-1)).url,
    /\/api\/live\/nesszerra\?loot=delta$/,
    "preview is a viewer, not a counted overlay",
  );
  preview.client.disconnect();
});

test("arena client: an overlay key rides on the overlay socket URL; a preview never carries it", () => {
  const overlay = harness({ role: "overlay", key: "abc123" });
  assert.match(must(overlay.sockets.at(-1)).url, /\/api\/live\/nesszerra\?role=overlay&key=abc123&loot=delta$/);
  overlay.client.disconnect();
  const preview = harness({ role: "", key: "abc123" });
  assert.match(must(preview.sockets.at(-1)).url, /\/api\/live\/nesszerra\?loot=delta$/);
  preview.client.disconnect();
});

test("arena client: only the socket's own open and close change the look queue, not a chat that isn't connected", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const states: string[] = [],
    changes: string[] = [];
  const h = harness({
    onStatus(event) {
      states.push(event.state);
      const change = socketChange(event);
      if (change) changes.push(change);
    },
  });
  h.open();
  h.send({ type: "snapshot", revision: 1, chat: { connected: false }, players: [], events: [] });
  h.send({ type: "snapshot", revision: 2, chat: { connected: true }, players: [], events: [] });
  assert.ok(states.includes("degraded"), "the overlay still shows the chat problem");
  assert.deepEqual(changes, ["closed", "open"], "the socket stays open for the look queue");
  must(h.sockets.at(-1)).onclose({ code: 1006 });
  assert.equal(changes.at(-1), "closed", "a dropped socket goes back to the old timings");
  t.mock.timers.tick(1000);
  h.open();
  assert.equal(changes.at(-1), "open", "and a reconnect opens it again");
  h.client.disconnect();
});

test("arena client: a platform channel key keeps its colon and hyphen in the state and live URLs", () => {
  const h = harness({ channel: "kick:demo-ch" });
  assert.equal(
    h.fetches[0],
    "/api/state/kick%3Ademo-ch",
    "the state read names the Kick channel, not a stripped Twitch login",
  );
  assert.equal(
    h.sockets[0]?.url,
    "wss://test.example/api/live/kick%3Ademo-ch?loot=delta",
    "the live socket names the Kick channel",
  );
  h.client.disconnect();
});
