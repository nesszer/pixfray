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

test("a land answer wears its looks through onLook", async () => {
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
