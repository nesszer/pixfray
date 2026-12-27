// Unit tests for scripts/lib/site-check.ts: ordered printing, the request pacer, the build wait and the flags
// that tests/prod-check.ts reads. A fake clock stands in for time, so nothing here sleeps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { edgeCounted, orderedChecks, requestPacer, secondsFlag, waitForBuild } from "../scripts/lib/site-check.ts";
import { parseProdArgs } from "../scripts/lib/prod-check.ts";
import { parseFlags } from "../scripts/lib/staging-check.ts";

function fakeClock() {
  let t = 0;
  return {
    now: () => t,
    sleep: (ms: number): Promise<unknown> => {
      t += ms;
      return Promise.resolve();
    },
  };
}

test("lines print in declared order even when a later check ends first", async () => {
  const printed: string[] = [];
  const { check, results } = orderedChecks((line) => printed.push(line));
  const slow = check("first", () => new Promise<string>((ok) => setTimeout(() => ok("a"), 30)));
  const fast = check("second", async () => "b");
  assert.deepEqual(await Promise.all([slow, fast]), [true, true]);
  assert.equal(printed.length, 2);
  assert.match(printed[0] ?? "", /first/);
  assert.match(printed[1] ?? "", /second/);
  assert.deepEqual(
    results.map((r) => r.name),
    ["first", "second"],
  );
});

test("a failing check does not stop the others, and a sync throw is a FAIL", async () => {
  const printed: string[] = [];
  const { check } = orderedChecks((line) => printed.push(line));
  const results = await Promise.all([
    check("bad", async () => {
      throw new Error("boom");
    }),
    check("throws at once", () => {
      throw new Error("sync");
    }),
    check("good", async () => "fine"),
  ]);
  assert.deepEqual(results, [false, false, true]);
  assert.match(printed[0] ?? "", /^FAIL.*bad.*boom/);
  assert.match(printed[1] ?? "", /^FAIL.*throws at once.*sync/);
  assert.match(printed[2] ?? "", /^PASS.*good.*fine/);
});

test("the pacer lets 18 counted paths through at once and holds the 19th until 10,500 ms after the first", async () => {
  const clock = fakeClock();
  const pace = requestPacer({ now: clock.now, sleep: clock.sleep });
  const times: number[] = [];
  const sends = Array.from({ length: 19 }, () => pace("/api/picker").then(() => times.push(clock.now())));
  await Promise.all(sends);
  assert.deepEqual(times.slice(0, 18), Array(18).fill(0));
  assert.equal(times[18], 10_500);
});

test("the pacer never holds /assets/ or /overlay", async () => {
  const clock = fakeClock();
  const pace = requestPacer({ now: clock.now, sleep: clock.sleep });
  for (let i = 0; i < 18; i++) void pace("/api/picker");
  await pace("/assets/adventurer.png");
  await pace("/overlay.html");
  assert.equal(clock.now(), 0);
});

test("any rolling 10 s holds at most 18 counted sends for 60 calls made together", async () => {
  const clock = fakeClock();
  const pace = requestPacer({ now: clock.now, sleep: clock.sleep });
  const times: number[] = [];
  await Promise.all(Array.from({ length: 60 }, () => pace("/api/catalog/main").then(() => times.push(clock.now()))));
  times.sort((a, b) => a - b);
  for (const start of times) {
    const inWindow = times.filter((t) => t >= start && t < start + 10_000).length;
    assert.ok(inWindow <= 18, `${inWindow} sends in 10 s from ${start}`);
  }
});

test("edgeCounted follows the edge rule, ignoring the query", () => {
  const counted = [
    "/api/picker",
    "/api/picker?x=1",
    "/auth/login",
    "/api/eventsub",
    "/api/eventsub/x",
    "/",
    "/index.html",
    "/robots.txt",
    "/sitemap.xml",
    "/admin/",
    "/start",
    "/play/",
    "/changelog/",
    "/privacy",
    "/terms",
    "/intro",
  ];
  const uncounted = ["/api/eventsub/" + "0a".repeat(16), "/assets/adventurer.png", "/overlay.html", "/overlay"];
  for (const p of counted) assert.equal(edgeCounted(p), true, p);
  for (const p of uncounted) assert.equal(edgeCounted(p), false, p);
});

test("waitForBuild accepts 5 matches in a row and returns whole seconds", async () => {
  const clock = fakeClock();
  let reads = 0;
  const out = await waitForBuild({
    read: async () => {
      reads++;
      return "";
    },
    seconds: 60,
    now: clock.now,
    sleep: clock.sleep,
  });
  assert.equal(out, "live after 4 s");
  assert.equal(reads, 5);
});

test("waitForBuild resets on an odd read and on a throw", async () => {
  const clock = fakeClock();
  const answers: (string | Error)[] = ["", "", "odd", "", "", "", "", ""];
  let i = 0;
  const out = await waitForBuild({
    read: async () => {
      const a = answers[i++];
      if (a instanceof Error) throw a;
      return a ?? "";
    },
    seconds: 60,
    now: clock.now,
    sleep: clock.sleep,
  });
  assert.equal(out, "live after 8 s");
  assert.equal(i, 8);

  const clock2 = fakeClock();
  const seq2: (string | Error)[] = ["", "", new Error("boom"), "", "", "", "", ""];
  let j = 0;
  const out2 = await waitForBuild({
    read: async () => {
      const a = seq2[j++];
      if (a instanceof Error) throw a;
      return a ?? "";
    },
    seconds: 60,
    now: clock2.now,
    sleep: clock2.sleep,
  });
  assert.equal(out2, "live after 8 s");
  assert.equal(j, 8);
});

test("waitForBuild rejects at the deadline and never sleeps past it", async () => {
  const clock = fakeClock();
  await assert.rejects(waitForBuild({ read: async () => "bad", seconds: 5, now: clock.now, sleep: clock.sleep }), {
    message: "not live after 5 s: bad",
  });
  assert.equal(clock.now(), 5_000);
});

test("secondsFlag accepts whole numbers in range and rejects the rest", () => {
  assert.equal(secondsFlag("--wait", "30", 1, 600), 30);
  assert.throws(() => secondsFlag("--wait", "601", 1, 600), /--wait wants whole seconds from 1 to 600, got "601"/);
  assert.throws(() => secondsFlag("--wait", "1.5", 1, 600), /got "1.5"/);
});

test("parseProdArgs reads --wait and --page-wait", () => {
  assert.equal(parseProdArgs(["--wait"]).wait, 120);
  assert.equal(parseProdArgs(["--wait", "30"]).wait, 30);
  assert.equal(parseProdArgs(["--wait=30"]).wait, 30);
  const next = parseProdArgs(["--wait", "--expect-version", "1.2.3"]);
  assert.equal(next.wait, 120);
  assert.equal(next.expectVersion, "1.2.3");
  assert.equal(parseProdArgs(["--page-wait", "0"]).pageWait, 0);
  assert.throws(() => parseProdArgs(["--page-wait", "601"]), /--page-wait wants whole seconds/);
  assert.throws(() => parseProdArgs(["--wait", "--no-expect"]), /--wait needs an expected build; drop --no-expect/);
  assert.equal("wait" in parseProdArgs([]), false);
});

test("staging flags: --wait takes seconds, bare means 120, and --expect-commit needs --wait", () => {
  assert.equal(parseFlags(["--wait"], "ch").wait, 120);
  assert.equal(parseFlags(["--wait", "30"], "ch").wait, 30);
  assert.equal(parseFlags(["--wait=30"], "ch").wait, 30);
  const bare = parseFlags(["--wait", "--no-chat"], "ch");
  assert.equal(bare.wait, 120);
  assert.equal(bare.noChat, true);
  assert.throws(() => parseFlags(["--wait", "0"], "ch"));
  assert.throws(() => parseFlags(["--expect-commit", "a".repeat(40)], "ch"), /only used with --wait/);
  assert.throws(() => parseFlags(["--wait", "--expect-commit", "xyz"], "ch"));
  assert.equal(parseFlags(["--wait", "--expect-commit", "ABCDEF1"], "ch").expectCommit, "abcdef1");
});
