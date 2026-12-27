// A client that ignores the room's close must not keep running the room (server/stray-sockets.ts).
import assert from "node:assert/strict";
import test from "node:test";
import { MAX_STRAYS, RESET_WAIT_MS, STRAY_BLOCK_MS, strayBlocked } from "../server/stray-sockets.ts";
import { asEnv, fakeCtx } from "./fakes.ts";
import {
  SECRET,
  TestRoom,
  chatter,
  fakeSocket,
  newBotRoom,
  room,
  sleep,
  upgradeAt,
  withFakePair,
} from "./channel-room.ts";
import type { FakeSocket } from "./channel-room.ts";

const FLOODER = "203.0.113.7";
async function open(r: TestRoom, ip: string, overlay = false): Promise<FakeSocket> {
  await withFakePair(() => upgradeAt(r, ip, overlay));
  return r.ctx.sockets.at(-1) as FakeSocket; // as: withFakePair hands the room a FakeSocket
}
// as: the room uses only the calls FakeSocket has
const send = (r: TestRoom, ws: FakeSocket) => r.webSocketMessage(ws as unknown as WebSocket);

test("one stray message closes its socket and resets nothing", async () => {
  const r = room();
  const ws = await open(r, FLOODER);
  await send(r, ws);
  assert.deepEqual(ws.closed, [1008, "Read-only socket"]);
  assert.deepEqual(r.ctx.aborted, []);
  assert.equal(strayBlocked(r, "ip:" + FLOODER, Date.now()), false);
});

test("a client that keeps sending after the close is dropped by one room reset, and its network is refused", async () => {
  const r = room();
  const ws = await open(r, FLOODER);
  await Promise.all(Array.from({ length: MAX_STRAYS + 50 }, () => send(r, ws)));
  assert.equal(r.ctx.aborted.length, 1);
  const before = r.ctx.sockets.length;
  const refused = await r.upgrade(
    new Request("https://room/live", { headers: { Upgrade: "websocket", "X-Mini-Client-Ip": FLOODER } }),
    "live",
    "nesszerra",
    true,
  );
  assert.equal(refused.status, 429);
  assert.equal(r.ctx.sockets.length, before);
  await open(r, "198.51.100.4");
  assert.equal(r.ctx.sockets.length, before + 1, "other networks still connect");
  assert.equal(strayBlocked(r, "ip:" + FLOODER, Date.now() + STRAY_BLOCK_MS + 1), false, "the refusal ends");
});

test("a socket with no network tag is still dropped, and refuses nobody", async () => {
  const r = newBotRoom();
  const ws = fakeSocket({ kind: "live", channel: "nesszerra" }, "live");
  r.ctx.sockets.push(ws);
  for (let i = 0; i <= MAX_STRAYS; i++) await send(r, ws);
  assert.equal(r.ctx.aborted.length, 1);
  assert.deepEqual(r.sql("SELECT * FROM socket_blocks"), []);
});

// Floods the room until it decides to reset; resolves when the reset ran.
async function flood(r: TestRoom): Promise<void> {
  const ws = await open(r, FLOODER);
  for (let i = 0; i < MAX_STRAYS; i++) await send(r, ws);
  await send(r, ws);
}

test("a reset waits for a running chat command, and refuses a new one so that its redelivery still plays", async () => {
  const r = room();
  await r.saveAll("alice", "bob");
  let finish = () => {};
  const handled = r.handleEventsub.bind(r);
  r.handleEventsub = async (...args) => {
    await new Promise<void>((ok) => (finish = ok)); // as when Twitch answers slowly
    assert.deepEqual(r.ctx.aborted, [], "not cut off while it waits");
    return handled(...args);
  };
  const first = r.chat("u1", "alice", "!fight @bob", { messageId: "running" });
  await sleep(5);
  const reset = flood(r);
  await sleep(20);
  const late = await r.chat("u2", "bob", "!accept", { messageId: "late" });
  assert.equal(late.status, 503);
  assert.equal((await r.call("/state")).status, 200, "reads go on");
  finish(); // the first command goes on
  assert.equal((await first).status, 200);
  await reset;
  assert.equal(r.ctx.aborted.length, 1);
  const restarted = new TestRoom(fakeCtx({ sql: r.ctx.storage.sql }), asEnv({ INTERNAL_SECRET: SECRET }));
  const event = { broadcaster_user_login: "nesszerra", ...chatter("u2", "bob"), message: { text: "!accept" } };
  const again = await restarted.notify("notification", { messageId: "late", event });
  assert.equal(again.status, 200);
  assert.notEqual(again.body.duplicate, true, "the refused command was never recorded");
});

test("a write that never ends, or a failed save, delays the reset but can't stop it", async () => {
  const r = room();
  r.handleEventsub = () => new Promise(() => {});
  r.ctx.storage.sync = async () => {
    throw new Error("disk");
  };
  void r.chat("7", "ana", "!daily");
  await sleep(5);
  const began = Date.now();
  await flood(r);
  assert.equal(r.ctx.aborted.length, 1);
  assert.ok(Date.now() - began < RESET_WAIT_MS + 1_000);
});

test("a room that can't save the network's refusal still resets", async () => {
  const r = room();
  const ws = await open(r, FLOODER);
  for (let i = 0; i < MAX_STRAYS; i++) await send(r, ws);
  r.ctx.storage.sql.exec("DROP TABLE socket_blocks");
  await assert.rejects(send(r, ws), /socket_blocks/);
  assert.equal(r.ctx.aborted.length, 1);
});
