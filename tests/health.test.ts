import assert from "node:assert/strict";
import { test } from "node:test";
import { healthRead, healthStreak, pinnedReadFailure, type HealthDeps } from "../scripts/lib/health.ts";

const PIN = "Cloudflare-Workers-Version-Overrides";

// A fake site. Each read answers the next entry of `answers` (the last one repeats); null means the read fails.
// Sleeps move the clock, so the 60 s limit runs without waiting.
function fakeSite(answers: (string | null)[], date: string | null = "Sun, 27 Dec 2026 00:00:00 GMT") {
  let t = Date.UTC(2026, 11, 27);
  const start = t;
  const pins: (string | null)[] = [];
  const deps: HealthDeps = {
    fetch: async (_url, init) => {
      const answer = answers[Math.min(pins.length, answers.length - 1)];
      pins.push(new Headers(init.headers).get(PIN));
      if (answer === null) throw new Error("unreachable");
      const headers = date === null ? {} : { date };
      return new Response(JSON.stringify({ commit: answer }), { headers });
    },
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
  };
  return { deps, pins, elapsed: () => t - start };
}

test("every soak read sends the version pin", async () => {
  const site = fakeSite(["c", "c", "c"]);
  const r = await healthStreak("https://w.example", "c", 3, { [PIN]: "v1-override" }, site.deps);
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(site.pins, ["v1-override", "v1-override", "v1-override"]);
});

test("the soak needs 3 matches in a row, and a miss starts the count again", async () => {
  const site = fakeSite(["c", "c", "x", "c", "c", "c"]);
  const r = await healthStreak("https://w.example", "c", 3, { [PIN]: "v1" }, site.deps);
  assert.deepEqual(r, { ok: true });
  assert.equal(site.pins.length, 6);
});

test("two matches and then a miss never pass; the soak stops after 60 s with the newest answer", async () => {
  const site = fakeSite(["c", "c", "x"]);
  const r = await healthStreak("https://w.example", "c", 3, { [PIN]: "v1" }, site.deps);
  assert.deepEqual(r, { ok: false, last: "x" });
  assert.ok(site.elapsed() > 60_000, "gave up before 60 s");
  assert.ok(site.elapsed() <= 63_000, "ran past 60 s");
  assert.ok(site.pins.every((p) => p === "v1"));
});

test("the 60 s failure reports no commit when every read is unreadable", async () => {
  const site = fakeSite([null]);
  const r = await healthStreak("https://w.example", "c", 3, { [PIN]: "v1" }, site.deps);
  assert.deepEqual(r, { ok: false, last: "" });
});

test("the soak failure message is the same as before the change", () => {
  assert.equal(
    pinnedReadFailure("v1", "a".repeat(40), "b".repeat(40)),
    `v1 did not report ${"a".repeat(40)} 3 times in a row within 60 s (last answer: ${"b".repeat(40)})`,
  );
  assert.equal(
    pinnedReadFailure("v1", "abc", ""),
    "v1 did not report abc 3 times in a row within 60 s (last answer: no commit)",
  );
});

test("a read without a Date header is stamped with the local clock", async () => {
  const site = fakeSite(["c"], null);
  const read = await healthRead("https://w.example", {}, site.deps);
  assert.equal(read.commit, "c");
  assert.equal(read.date, new Date(site.deps.now()).toUTCString());
});

test("a read keeps the server's Date header", async () => {
  const site = fakeSite(["c"], "Sun, 27 Dec 2026 01:02:03 GMT");
  const read = await healthRead("https://w.example", {}, site.deps);
  assert.deepEqual(read, { commit: "c", date: "Sun, 27 Dec 2026 01:02:03 GMT" });
});
