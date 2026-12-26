// Speed and wait behaviour of tests/staging-check.ts against the local fake site (tests/site-check-fake.ts).
// Covers: the full run under 15 s and --no-chat under 2 s, both inside the edge limit; a stale state read that is
// kept 2 s by the edge; a channel with real chat answers 409 and the fake bots are not used; --wait polls until the
// new version is up.
// The restore step is left out: the fake site has no point-in-time restore, and the step waits over a minute.
// Run with: node --import ./tests/register.ts --test tests/staging-check-speed.test.ts
import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { COMMIT, FAKE_TOKEN, STAGING_CHECK, runSiteScript, startSite } from "./site-check-fake.ts";

const VERSION = "0.34.9";

test("staging --no-chat passes in under 2 s with no chat posts", async () => {
  const site = await startSite({ versionAt: () => VERSION });
  try {
    const run = await runSiteScript(site, STAGING_CHECK, ["--no-restore", "--no-chat"]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /13 passed, 0 failed, 2 skipped/);
    assert.equal(run.stats.chatPosts, 0);
    assert.equal(run.stats.blocked, 0);
    assert.ok(run.ms < 2000, "took " + run.ms + " ms, want under 2000");
  } finally {
    await site.close();
  }
});

// Each case waits out the 10.5 s edge window on its own fake site, so they run side by side on a faster clock.
describe("staging checks that wait", { concurrency: true }, () => {
  test("staging full check passes in under 15 s with the edge limit respected", async () => {
    // 2x, not 5x: the pacer's 500 ms margin must stay wider than a busy machine's jitter
    const site = await startSite({ speed: 2, versionAt: () => VERSION });
    try {
      const run = await runSiteScript(site, STAGING_CHECK, ["--no-restore"]);
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.match(run.stdout, /21 passed, 0 failed/);
      assert.equal(run.stats.blocked, 0, "edge blocked " + run.stats.blocked + " requests");
      // The edge's own limit. The pacer sends at most 18 (tests/site-check.test.ts, on a fake clock), but a busy machine
      // can deliver the last sends of one window together with the first of the next.
      assert.ok(run.stats.peak <= 20, "peak " + run.stats.peak);
      assert.ok(run.stats.maxInFlight >= 2, "requests ran one at a time: " + run.stats.maxInFlight);
      assert.ok(run.ms < 15000, "took " + run.ms + " ms, want under 15000");
    } finally {
      await site.close();
    }
  });

  test("staging full check passes when a 2 s old copy of /api/state hides the new duel", async () => {
    const site = await startSite({ speed: 5, versionAt: () => VERSION, staleDuel: true });
    try {
      const run = await runSiteScript(site, STAGING_CHECK, ["--no-restore"]);
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.match(run.stdout, /21 passed, 0 failed/);
      assert.equal(run.stats.blocked, 0);
    } finally {
      await site.close();
    }
  });

  test("staging chat that is connected to real Twitch chat answers 409 once and posts no fake bot lines", async () => {
    const site = await startSite({ speed: 5, versionAt: () => VERSION, realChat: true });
    try {
      const run = await runSiteScript(site, STAGING_CHECK, ["--no-restore"]);
      assert.doesNotMatch(run.stdout + run.stderr, /Unhandled|TypeError/);
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stdout, /FAIL-SAFE: .*409 real_chat_connected/);
      assert.equal(run.stats.chatPosts, 1);
      const saved = run.stats.paths.filter((p) => /^POST \/api\/devtools\/[^/]+\/profile$/.test(p)).length;
      const removed = run.stats.paths.filter((p) => p.startsWith("POST /api/admin/")).length;
      assert.ok(saved >= 1, "no bot was saved");
      assert.equal(removed, saved, "every saved bot is removed");
      assert.match(run.stdout, /PASS {2}fake chat: clean up the test bots/);
      assert.ok(!(run.stdout + run.stderr).includes(FAKE_TOKEN), "the token is in the output");
      assert.ok(run.ms < 15000, "took " + run.ms + " ms, want under 15000");
    } finally {
      await site.close();
    }
  });

  test("staging --wait keeps polling until the new version is up, then passes", async () => {
    // 2x: the repeat read of /api/state must land inside the edge's 2 s copy, also on a busy machine
    const site = await startSite({ speed: 2, versionAt: () => VERSION, healthReadyMs: 2000 });
    try {
      const run = await runSiteScript(site, STAGING_CHECK, [
        "--no-restore",
        "--no-chat",
        "--wait",
        "10",
        "--expect-commit",
        COMMIT,
      ]);
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.doesNotMatch(run.stdout, /FAIL/);
      assert.equal(run.stats.blocked, 0);
    } finally {
      await site.close();
    }
  });
});
