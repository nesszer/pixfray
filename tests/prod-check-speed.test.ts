// Speed and wait behaviour of tests/prod-check.ts against the local fake site (tests/site-check-fake.ts).
// Covers: a healthy site passes in under 0.8 s inside the edge limit; --page-wait keeps polling a changelog that still
// shows the old version; --wait keeps polling until the new version is up.
// Run with: node --import ./tests/register.ts --test tests/prod-check-speed.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { COMMIT, PROD_CHECK, runSiteScript, startSite } from "./site-check-fake.ts";

const NEW = "0.34.9";
const OLD = "0.0.1";

test("prod check of a healthy site finishes in under 0.8 s with 10 counted requests inside the edge limit", async () => {
  const site = await startSite({ versionAt: () => NEW });
  try {
    const run = await runSiteScript(site, PROD_CHECK, ["--expect-commit", COMMIT, "--expect-version", NEW]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /10 passed, 0 failed/);
    assert.equal(run.stats.counted, 10);
    assert.equal(run.stats.blocked, 0);
    assert.ok(run.stats.peak <= 20, "peak " + run.stats.peak);
    assert.ok(run.stats.maxInFlight >= 2, "requests ran one at a time: " + run.stats.maxInFlight);
    assert.ok(run.ms < 800, "took " + run.ms + " ms, want under 800");
  } finally {
    await site.close();
  }
});

test("--page-wait keeps polling a changelog that shows the old version for 2 s, then passes", async () => {
  const site = await startSite({ speed: 5, versionAt: () => NEW, changelogAt: (ms) => (ms < 2000 ? OLD : NEW) });
  try {
    const run = await runSiteScript(site, PROD_CHECK, [
      "--expect-commit",
      COMMIT,
      "--expect-version",
      NEW,
      "--page-wait",
      "10",
    ]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.doesNotMatch(run.stdout, /FAIL/);
    assert.equal(run.stats.blocked, 0);
  } finally {
    await site.close();
  }
});

test("--wait keeps polling until the new version is up, then passes", async () => {
  const site = await startSite({ speed: 5, versionAt: (ms) => (ms < 2000 ? OLD : NEW) });
  try {
    const run = await runSiteScript(site, PROD_CHECK, [
      "--expect-commit",
      COMMIT,
      "--expect-version",
      NEW,
      "--wait",
      "10",
    ]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.doesNotMatch(run.stdout, /FAIL/);
    assert.equal(run.stats.blocked, 0);
  } finally {
    await site.close();
  }
});
