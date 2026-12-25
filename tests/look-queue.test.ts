// The overlay's saved-look queue (src/served/look-queue.ts) under a fake clock: what it asks for and when.
import test from "node:test";
import assert from "node:assert/strict";
import { createLookQueue } from "../src/served/look-queue.ts";
import type { ArenaProfile } from "../src/served/parse.ts";

// A clock and timer list the test advances by hand.
function clock() {
  let now = 1_000_000;
  const timers: { at: number; run: () => void }[] = [];
  const asked: string[][] = [];
  let answer: (logins: string[]) => Promise<unknown> = async () => ({});
  const onLooks: string[][] = [];
  const lq = createLookQueue({
    now: () => now,
    later: (run, ms) => {
      timers.push({ at: now + ms, run });
      return timers.length;
    },
    canAsk: () => true,
    fetchLooks: (logins) => {
      asked.push(logins);
      return answer(logins);
    },
    onLook: (logins) => onLooks.push(logins),
  });
  // Runs every timer due within ms, in order, and lets pending promises settle.
  async function advance(ms: number) {
    const end = now + ms;
    for (;;) {
      const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1);
      now = due.at;
      due.run();
      await new Promise((resolve) => setImmediate(resolve));
    }
    now = end;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return {
    queue: lq.queue,
    accept: lq.accept,
    refresh: lq.refresh,
    socket: lq.socket,
    look: lq.look,
    advance,
    asked,
    onLooks,
    setAnswer: (fn: typeof answer) => (answer = fn),
    now: () => now,
  };
}

const look = (name: string): ArenaProfile => ({ username: name, registered: true, displayName: name, elo: 1200 });

test("a new chatter is asked within 2 s, once", async () => {
  const c = clock();
  c.queue("alice");
  c.queue("alice");
  await c.advance(1999);
  assert.deepEqual(c.asked, []);
  await c.advance(1);
  assert.deepEqual(c.asked, [["alice"]]);
});

test("a found look is not asked again for 5 minutes, a missing one for 60 s", async () => {
  const c = clock();
  c.setAnswer(async () => ({ alice: look("alice"), bob: null }));
  c.queue("alice");
  c.queue("bob");
  await c.advance(2000);
  assert.equal(c.asked.length, 1);
  await c.advance(60_000);
  c.queue("bob");
  await c.advance(2000);
  assert.equal(c.asked.length, 2, "bob (missing) is asked again after 60 s");
  c.queue("alice");
  await c.advance(2000);
  assert.equal(c.asked.length, 2, "alice (found) is still fresh at 60 s");
  await c.advance(240_000);
  c.queue("alice");
  await c.advance(2000);
  assert.deepEqual(c.asked.at(-1), ["alice"], "alice is asked again past 5 minutes");
});

test("batches hold 20 logins each", async () => {
  const c = clock();
  for (let i = 0; i < 45; i++) c.queue("user" + i);
  await c.advance(2000);
  await c.advance(2000);
  await c.advance(2000);
  assert.deepEqual(
    c.asked.map((b) => b.length),
    [20, 20, 5],
  );
});

test("an answer wears its looks through onLook", async () => {
  const c = clock();
  c.setAnswer(async () => ({ alice: look("alice") }));
  c.queue("alice");
  await c.advance(2000);
  assert.deepEqual(c.onLooks, [["alice"]]);
});

test("a failed request keeps the look and retries after 10 s", async () => {
  const c = clock();
  c.setAnswer(async () => ({ alice: look("alice") }));
  c.queue("alice");
  await c.advance(2000);
  await c.advance(300_000);
  c.setAnswer(async () => {
    throw new Error("429");
  });
  c.queue("alice");
  await c.advance(2000);
  assert.equal(c.asked.length, 2, "the failed request was sent");
  c.setAnswer(async () => ({ alice: look("alice") }));
  await c.advance(9_000);
  assert.equal(c.asked.length, 2, "no retry before 10 s");
  await c.advance(1_000);
  assert.equal(c.asked.length, 3, "retried after 10 s");
  assert.deepEqual(c.asked.at(-1), ["alice"]);
});

test("a push with reset marks every look stale, so the next queue asks again", async () => {
  const c = clock();
  c.setAnswer(async () => ({ alice: look("alice") }));
  c.queue("alice");
  await c.advance(2000);
  c.accept({ type: "looks", reset: true, looks: {} }, new Set());
  c.queue("alice");
  await c.advance(2000);
  assert.equal(c.asked.length, 2);
});

test("with the socket up, a quiet stage asks once, then about every 15 min", async () => {
  const c = clock();
  c.setAnswer(async () => ({ alice: null }));
  c.socket("open", ["alice"]);
  for (let minute = 0; minute < 60; minute++) {
    c.refresh(["alice"]);
    await c.advance(60_000);
  }
  assert.equal(c.asked.length, 4, "asks at about 0, 16, 32 and 48 min");
});

test("chat within 15 min asks nothing with the socket up, then asks again", async () => {
  const c = clock();
  c.setAnswer(async () => ({ alice: null }));
  c.socket("open");
  c.queue("alice");
  await c.advance(2000);
  assert.equal(c.asked.length, 1);
  await c.advance(600_000);
  c.queue("alice");
  await c.advance(2000);
  assert.equal(c.asked.length, 1, "a repeat chat at 10 min is still fresh");
  await c.advance(300_000);
  c.queue("alice");
  await c.advance(2000);
  assert.equal(c.asked.length, 2, "asked again past 15 min");
});

test("with the socket down, the old timings hold", async () => {
  const c = clock();
  c.socket("open");
  c.socket("closed");
  c.setAnswer(async () => ({ bob: null, alice: look("alice") }));
  c.queue("bob");
  c.queue("alice");
  await c.advance(2000);
  assert.equal(c.asked.length, 1);
  await c.advance(60_000);
  c.queue("bob");
  await c.advance(2000);
  assert.equal(c.asked.length, 2, "a missing look is asked again after 60 s");
  c.queue("alice");
  await c.advance(2000);
  assert.equal(c.asked.length, 2, "a found look is fresh for 5 min");
  await c.advance(300_000);
  c.queue("alice");
  await c.advance(2000);
  assert.deepEqual(c.asked.at(-1), ["alice"], "a found look is asked again past 5 min");
});

test("a socket open asks on-stage players again, and off-stage ones only when they chat", async () => {
  const c = clock();
  c.setAnswer(async () => ({ alice: null, carol: null }));
  c.socket("open");
  c.queue("carol");
  await c.advance(2000);
  assert.deepEqual(c.asked, [["carol"]]);
  c.socket("closed");
  c.socket("open", ["alice"]);
  await c.advance(2000);
  assert.deepEqual(c.asked.at(-1), ["alice"], "the on-stage player is asked on reconnect");
  assert.equal(c.asked.length, 2, "carol is not asked on reconnect");
  c.queue("carol");
  await c.advance(2000);
  assert.deepEqual(c.asked.at(-1), ["carol"], "carol is asked when she chats again");
  assert.equal(c.asked.length, 3);
});

test("a push that lands during a request wins over the answer", async () => {
  const c = clock();
  let resolve: (value: unknown) => void = () => {};
  c.setAnswer(() => new Promise((r) => (resolve = r)));
  c.socket("open");
  c.queue("alice");
  await c.advance(2000);
  c.accept({ type: "looks", looks: { alice: { ...look("alice"), displayName: "Pushed" } } }, new Set());
  resolve({ alice: null });
  await c.advance(2000);
  assert.equal(c.look("alice")?.displayName, "Pushed");
});

test("a reset during a request uses the answer but asks again", async () => {
  const c = clock();
  let resolve: (value: unknown) => void = () => {};
  c.setAnswer(() => new Promise((r) => (resolve = r)));
  c.socket("open");
  c.queue("alice");
  await c.advance(2000);
  c.accept({ type: "looks", reset: true, looks: {} }, new Set());
  resolve({ alice: look("alice") });
  await c.advance(0); // lets the answer land and schedule the retry 2 s out
  await c.advance(2000);
  assert.equal(c.look("alice")?.displayName, "alice", "the answer is used");
  assert.equal(c.asked.length, 2);
  assert.deepEqual(c.asked.at(-1), ["alice"]);
});

test("more than 20 logins from a stage refresh split into batches", async () => {
  const c = clock();
  c.socket(
    "open",
    Array.from({ length: 29 }, (_, i) => "user" + i),
  );
  await c.advance(2000);
  await c.advance(2000);
  assert.deepEqual(
    c.asked.map((b) => b.length),
    [20, 9],
  );
});
