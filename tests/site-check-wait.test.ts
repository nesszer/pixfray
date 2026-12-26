// Wait behaviour of tests/prod-check.ts and tests/staging-check.ts against the local fake site (tests/site-check-fake.ts).
// Covers: a changelog page that stays wrong, a changelog page that catches up, wrong health, a page with no version,
// and a --wait that runs out.
// Run with: node --import ./tests/register.ts --test tests/site-check-wait.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { COMMIT, PROD_CHECK, STAGING_CHECK, runSiteScript, startSite } from "./site-check-fake.ts";

const NEW = "0.34.9";
const OLD = "0.0.1";
const EXPECT = ["--expect-commit", COMMIT, "--expect-version", NEW];
const pageReads = (paths: string[]): number => paths.filter((p) => p === "GET /changelog/").length;

test("--page-wait 2 gives up after its whole 2 s when /changelog/ stays on the old version", async () => {
  const site = await startSite({ speed: 5, versionAt: () => NEW, changelogAt: () => OLD });
  try {
    const run = await runSiteScript(site, PROD_CHECK, [...EXPECT, "--page-wait", "2"]);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /page shows 0\.0\.1, expected 0\.34\.9/);
    assert.ok(pageReads(run.stats.paths) >= 2, "page read " + pageReads(run.stats.paths) + " times");
    assert.ok(run.ms >= 1900, "gave up after " + run.ms + " ms, want at least 1900");
  } finally {
    await site.close();
  }
});

test("--page-wait 2 passes when /changelog/ catches up at 1 s", async () => {
  const site = await startSite({ speed: 5, versionAt: () => NEW, changelogAt: (ms) => (ms < 1000 ? OLD : NEW) });
  try {
    const run = await runSiteScript(site, PROD_CHECK, [...EXPECT, "--page-wait", "2"]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.doesNotMatch(run.stdout, /FAIL/);
  } finally {
    await site.close();
  }
});

test("wrong health with no wait flag fails at once and reads the page once", async () => {
  const site = await startSite({ versionAt: () => OLD });
  try {
    const run = await runSiteScript(site, PROD_CHECK, EXPECT);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.equal(pageReads(run.stats.paths), 1);
  } finally {
    await site.close();
  }
});

test("a changelog page with no version fails at once and is read once", async () => {
  const site = await startSite({ versionAt: () => NEW, changelogAt: () => "" });
  try {
    const run = await runSiteScript(site, PROD_CHECK, EXPECT);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /no #current-version on \/changelog\//);
    assert.equal(pageReads(run.stats.paths), 1);
  } finally {
    await site.close();
  }
});

test("--wait that runs out fails with the seconds it waited", async () => {
  const site = await startSite({ speed: 5, versionAt: () => OLD });
  try {
    const run = await runSiteScript(site, PROD_CHECK, [...EXPECT, "--wait", "3"]);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /not live after 3 s/);
  } finally {
    await site.close();
  }
});

test("staging --wait that runs out fails with the seconds it waited", async () => {
  const site = await startSite({ speed: 5, versionAt: () => NEW });
  try {
    const run = await runSiteScript(site, STAGING_CHECK, [
      "--no-chat",
      "--wait",
      "3",
      "--expect-commit",
      "a".repeat(40),
    ]);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /not live after 3 s/);
  } finally {
    await site.close();
  }
});

test("a new changelog page without its promised headers fails, though the old page had them", async () => {
  const site = await startSite({
    speed: 5,
    versionAt: () => NEW,
    changelogAt: (ms) => (ms < 2000 ? OLD : NEW),
    changelogBareAt: (ms) => ms >= 2000,
  });
  try {
    const run = await runSiteScript(site, PROD_CHECK, EXPECT);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /FAIL {2}changelog #current-version.*content-security-policy/);
  } finally {
    await site.close();
  }
});
