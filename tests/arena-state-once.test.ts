// Arena client: the overlay reads /api/state once per page load.
// Run with: node --import ./tests/register.ts --test tests/arena-state-once.test.ts
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Loose } from "./fakes.ts";

// The client module is loaded by URL so the test does not depend on the working directory.
const mod: Loose = await import(new URL("../src/served/arena-client.ts", import.meta.url).href);
const createArenaClient: Loose = mod.createArenaClient;

type Deferred = { promise: Promise<Loose>; resolve(body: Loose): void; reject(error: Error): void };

// A fetch the test answers by hand: resolve it with a body, or reject it.
function deferred(): Deferred {
  let resolve: (body: Loose) => void = () => {};
  let reject: (error: Error) => void = () => {};
  const promise = new Promise<Loose>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

const snapshot = (revision: number, extra: Loose = {}): Loose => ({
  type: "snapshot",
  revision,
  serverNow: Date.now(),
  players: [],
  duels: [],
  events: [],
  ...extra,
});

const tick = (ms = 5) => new Promise((ok) => setTimeout(ok, ms));
/** Lets every promise already under way finish, without a timer. */
const settle = () => new Promise((ok) => setImmediate(ok));

function setup(t: TestContext, opts: Loose = {}) {
  Object.defineProperty(globalThis, "location", {
    value: {
      href: "https://test.example/overlay?channel=nesszerra",
      search: "?channel=nesszerra",
      protocol: "https:",
      host: "test.example",
    },
    configurable: true,
  });
  const urls: Loose[] = [];
  const pending: Loose[] = [];
  const sockets: Loose[] = [];
  const snapshots: Loose[] = [];
  const fetchImpl = (url: string) => {
    urls.push(url);
    const d = deferred();
    pending.push(d);
    return d.promise.then((body) => ({ ok: true, status: 200, json: async () => body }));
  };
  // Called with new: a plain function, so the client's new WebSocketImpl(url) works.
  function WebSocketImpl(this: Loose, url: string) {
    this.url = url;
    this.readyState = 0;
    this.send = () => {};
    this.close = () => {
      this.readyState = 3;
    };
    sockets.push(this);
  }
  const client = createArenaClient({
    channel: "nesszerra",
    fetchImpl,
    WebSocketImpl,
    pingMs: 0,
    watchdogMs: 0,
    onSnapshot: (s: Loose) => snapshots.push(s),
    ...opts,
  });
  t.after(() => client.disconnect());
  return { client, urls, pending, sockets, snapshots };
}

function open(socket: Loose) {
  socket.readyState = 1;
  socket.onopen?.({});
}

test("close and reopen asks for nothing more: the new socket sends a full snapshot", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { pending, sockets, urls, snapshots } = setup(t);
  await settle();
  pending[0].resolve(snapshot(1));
  open(sockets[0]);
  await settle();
  sockets[0].onclose?.({});
  t.mock.timers.tick(800); // the first reconnect waits about 500 to 666 ms
  await settle();
  assert.equal(sockets.length, 2, "a reconnect opened a second socket");
  open(sockets[1]);
  sockets[1].onmessage?.({ data: JSON.stringify(snapshot(2)) });
  await settle();
  assert.equal(urls.length, 1, "the reopened socket does not ask for the page again");
  assert.equal(snapshots.at(-1)?.revision, 2, "the socket snapshot is delivered");
});

test("a first read that fails after the socket opened, with no frame yet, is asked again", async (t) => {
  const { pending, sockets, urls, snapshots } = setup(t);
  await tick();
  open(sockets[0]);
  await tick();
  assert.equal(urls.length, 1);
  pending[0].reject(new Error("network down"));
  await tick();
  assert.equal(urls.length, 2, "the failed read is asked again");
  pending[1].resolve(snapshot(1));
  await tick();
  assert.equal(snapshots.length, 1);
});

test("a newer socket snapshot is not replaced by a slower older first read", async (t) => {
  const { pending, sockets, snapshots } = setup(t);
  await tick();
  open(sockets[0]);
  sockets[0].onmessage?.({ data: JSON.stringify(snapshot(9)) });
  await tick();
  pending[0].resolve(snapshot(1));
  await tick();
  const last = snapshots[snapshots.length - 1];
  assert.equal(last?.revision, 9, "revision 9 must be the last snapshot delivered");
  const after9 = snapshots.slice(snapshots.findIndex((s) => s.revision === 9) + 1);
  assert.equal(after9.filter((s) => s.revision < 9).length, 0, "nothing older after revision 9");
});

test("first state given: no fetch, and respawnAt is shifted to the local clock", async (t) => {
  const at = Date.now() - 5_000;
  const serverNow = at + 20_000;
  const first = {
    state: {
      type: "snapshot",
      revision: 3,
      serverNow,
      players: [{ userId: "a", respawnAt: serverNow + 60_000 }],
      duels: [],
      events: [],
    },
    at,
  };
  const { urls, sockets, snapshots } = setup(t, { first });
  await tick();
  open(sockets[0]);
  await tick();
  assert.equal(urls.length, 0, "no fetch when a first state is supplied");
  assert.equal(snapshots.length, 1);
  const respawn = snapshots[0].players[0].respawnAt;
  assert.ok(Math.abs(respawn - (at + 60_000)) < 1000, "respawnAt was " + respawn);
});

test("unreadable first.state makes the client fetch once the socket opens", async (t) => {
  const first = { state: "not json {", at: Date.now() };
  const { pending, sockets, urls } = setup(t, { first });
  await tick();
  open(sockets[0]);
  await tick();
  assert.equal(urls.length, 1);
  pending[0].resolve(snapshot(1));
  await tick();
});

/** Opens a first socket, delivers revision 1 over HTTP, closes and reconnects; returns the open second socket. */
async function reconnectToSecondSocket(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const env = setup(t);
  await settle();
  env.pending[0].resolve(snapshot(1));
  open(env.sockets[0]);
  await settle();
  assert.equal(env.snapshots.at(-1)?.revision, 1);
  env.sockets[0].onclose?.({});
  t.mock.timers.tick(800); // the first reconnect waits about 500 to 666 ms
  await settle();
  assert.equal(env.sockets.length, 2, "a reconnect opened a second socket");
  open(env.sockets[1]);
  return env;
}

test("reconnect whose first snapshot frame never arrives falls back to one HTTP read", async (t) => {
  const { pending, urls, snapshots } = await reconnectToSecondSocket(t);
  assert.equal(urls.length, 1, "no read before the fallback timer");
  t.mock.timers.tick(1500);
  await settle();
  assert.equal(urls.length, 2, "the missing frame triggers exactly one fallback read");
  pending[1].resolve(snapshot(2));
  await settle();
  assert.equal(snapshots.at(-1)?.revision, 2, "the fallback snapshot is delivered");
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(urls.length, 2, "the fallback read is not repeated");
});

test("reconnect whose snapshot frame arrives before the fallback timer does not fetch", async (t) => {
  const { sockets, urls, snapshots } = await reconnectToSecondSocket(t);
  sockets[1].onmessage?.({ data: JSON.stringify(snapshot(2)) });
  await settle();
  assert.equal(snapshots.at(-1)?.revision, 2, "the socket snapshot is delivered");
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(urls.length, 1, "a delivered frame clears the fallback timer");
});

test("a reconnect snapshot delivered late but before 1500 ms clears the fallback timer", async (t) => {
  const { sockets, urls, snapshots } = await reconnectToSecondSocket(t);
  t.mock.timers.tick(1000);
  sockets[1].onmessage?.({ data: JSON.stringify(snapshot(2)) });
  await settle();
  assert.equal(snapshots.at(-1)?.revision, 2);
  t.mock.timers.tick(2000);
  await settle();
  assert.equal(urls.length, 1, "no fetch after the snapshot was delivered");
});
