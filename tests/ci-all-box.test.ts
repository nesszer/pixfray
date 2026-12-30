// bun run ci:all:box: one result for ci:box, test:all:box and test:ui:box. Fake box, bun, bunx and gitleaks on PATH; no
// network. Run with: node --import ./tests/register.ts --test tests/ci-all-box.test.ts
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { finalLines, githubRepo } from "../scripts/lib/ci-all-box.ts";
import { CLA_REPO, signers, unsigned } from "../scripts/lib/cla.ts";

// A git hook exports GIT_DIR and more. A child git that inherits them works on the real repo, not the scratch one.
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];

const SCRIPT = resolve(import.meta.dirname, "..", "scripts", "ci-all-box.ts");
const UNIX = { skip: process.platform === "win32" ? "shell fakes do not run on win32" : false };

// Prints the start line, reports the page tests of its shard, records the call, and fails when the command holds $BOX_FAIL.
const BOX = `#!/usr/bin/env node
const cmd = process.argv.at(-1);
require("fs").appendFileSync(process.env.FAKE_LOG, JSON.stringify({ cmd, slots: process.env.BOX_SLOTS }) + "\\n");
console.log("check:box: started");
const shard = /UI_SHARD=(\\d+)/.exec(cmd);
if (shard) console.log("ui-report " + JSON.stringify({ all: [10, 20, 30, 40, 50, 60, 70], ran: [Number(shard[1]) - 1] }));
if (process.env.BOX_TOUCH) require("fs").writeFileSync("new.txt", "");
process.exit(process.env.BOX_FAIL && cmd.includes(process.env.BOX_FAIL) ? 1 : 0);
`;

// Records the call; answers as GitHub does for a commit it doesn't have when $GH_MISSING is set. $GH_AUTHORS and $GH_OPENERS
// are the JSON lists of who wrote the commits and who opened the pull request.
const GH = `#!/usr/bin/env node
require("fs").appendFileSync(process.env.GH_LOG, process.argv.slice(2).join(" ") + "\\n");
if (process.env.GH_MISSING) { console.error("gh: No commit found for SHA: abc (HTTP 422)"); process.exit(1); }
const path = process.argv[3] ?? "";
if (path.includes("/compare/")) {
  if (!process.env.GH_AUTHORS) { console.error("gh: Server Error (HTTP 502)"); process.exit(1); }
  console.log(process.env.GH_AUTHORS);
}
if (path.endsWith("/pulls")) console.log(process.env.GH_OPENERS ?? "[]");
`;

// With again, the same commit is run a second time, after it is on GitHub.
function runAll(t: TestContext, env: Record<string, string> = {}, dirty = false, again = false) {
  const dir = mkdtempSync(join(tmpdir(), "ci-all-box-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  const repo = join(dir, "repo");
  const log = join(dir, "calls.log");
  for (const folder of [bin, repo]) mkdirSync(folder);
  writeFileSync(log, "");
  const ghLog = join(dir, "gh.log");
  writeFileSync(ghLog, "");
  for (const name of ["bun", "bunx", "gitleaks"])
    writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(bin, "box"), BOX, { mode: 0o755 });
  writeFileSync(join(bin, "gh"), GH, { mode: 0o755 });
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: repo });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "one");
  if (env.SIGNED !== undefined) {
    mkdirSync(join(repo, "docs"));
    writeFileSync(join(repo, "docs", "CLA_SIGNATURES.md"), env.SIGNED);
    git("add", "-A");
    git("commit", "-q", "-m", "signatures");
  }
  git("remote", "add", "origin", `https://github.com/${env.SIGNED === undefined ? "some/repo" : CLA_REPO}.git`);
  if (dirty) writeFileSync(join(repo, "edit.txt"), "");
  const { TEST_BROWSER: _, ...inherited } = process.env;
  const start = (extra: Record<string, string>) =>
    spawnSync(process.execPath, [SCRIPT], {
      cwd: repo,
      encoding: "utf8",
      env: { ...inherited, ...extra, FAKE_LOG: log, GH_LOG: ghLog, PATH: bin + delimiter + (process.env.PATH ?? "") },
      timeout: 120_000,
    });
  const run = start(env);
  const second = again ? start({}) : undefined;
  const posts = readFileSync(ghLog, "utf8").split("\n").filter(Boolean);
  const calls: { cmd: string; slots?: string }[] = readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  return { ...run, calls, posts, second, last: run.stdout.trimEnd().split("\n").at(-1) ?? "" };
}

test("all pass: 15 boxes, the unit tests once, and the last line names the commit", UNIX, (t) => {
  const run = runAll(t);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.last, /^ci:all:box: [0-9a-f]+ passed in \d+ s$/);
  assert.match(run.stdout, /^ci:box: [0-9a-f]+ passed on a box$/m);
  assert.equal(run.calls.length, 15);
  assert.ok(run.calls.every((call) => call.slots === "16"));
  assert.equal(run.calls.filter((call) => call.cmd.includes("bun run check")).length, 3, "only ci:box runs the check");
  assert.equal(run.calls.filter((call) => call.cmd.includes("twitch-loop")).length, 1);
  assert.equal(run.posts.length, 1);
  assert.match(run.posts[0] ?? "", /repos\/some\/repo\/statuses\/[0-9a-f]{40} -f state=success -f context=box tests /);
});

for (const [what, part] of [
  ["a check", "--shard=2/3"],
  ["an end-to-end test", "e2e-local"],
  ["a page test", "UI_SHARD=3/7"],
] as const)
  test(`${what} that fails makes the whole run FAILED`, UNIX, (t) => {
    const run = runAll(t, { BOX_FAIL: part });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.last, /^ci:all:box: [0-9a-f]+ FAILED in/);
    assert.equal(run.posts.length, 1);
    assert.match(run.posts[0] ?? "", /state=failure/);
  });

test("a pass before the push is posted by a second run, which tests nothing", UNIX, (t) => {
  const run = runAll(t, { GH_MISSING: "1" }, false, true);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^not posted: the commit is not on GitHub yet/m);
  assert.equal(run.second?.status, 0);
  assert.match(run.second?.stdout ?? "", /^posted to GitHub/m);
  assert.equal(run.calls.length, 15);
  assert.match(run.posts[1] ?? "", /state=success/);
});

test("a failed commit is tested again, not taken as passed", UNIX, (t) => {
  const run = runAll(t, { BOX_FAIL: "e2e-local" }, false, true);
  assert.equal(run.status, 1);
  assert.equal(run.second?.status, 0);
  assert.ok(run.calls.length >= 30); // and the failed job once more in Chromium
});

test("the repository comes from a GitHub address only", () => {
  for (const url of [
    "https://github.com/some/repo.git",
    "git@github.com:some/repo.git\n",
    "https://github.com/some/repo",
  ])
    assert.equal(githubRepo(url), "some/repo");
  assert.equal(githubRepo("/tmp/repo"), undefined);
});

test("a file that changes during the run is not a pass", UNIX, (t) => {
  const run = runAll(t, { BOX_TOUCH: "1" });
  assert.equal(run.status, 1);
  assert.match(run.last, /FAILED/);
  assert.match(run.posts[0] ?? "", /state=failure/);
});

test("uncommitted changes stop it before any box starts", UNIX, (t) => {
  const run = runAll(t, {}, true);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /commit or remove your changes first/);
  assert.equal(run.calls.length, 0);
});

test("a killed command fails the run, and what passed only in Chromium is repeated at the end", () => {
  const ok = { name: "ci:box", output: "ci:box: abc passed partly on a box", code: 0 };
  const note = "did not pass in Blood Browser, so Chromium decided: smoke";
  const all = { name: "test:all:box", output: "x\n" + note, code: 0 };
  assert.ok(finalLines("abc", [ok, all, { ...ok, name: "test:ui:box" }], false, 9).lines.includes(note));
  assert.equal(finalLines("abc", [ok, all, { name: "test:ui:box", output: "", code: null }], false, 9).code, 1);
});

const SIGNED = "| GitHub username | Date | Version |\n|---|---|---|\n| @Ann-1 | 2026-12-30 | 1.0 |\n";

test("contributor agreement: only full signature lines count, in any letter case", () => {
  assert.deepEqual([...signers(SIGNED)], ["ann-1"]);
  assert.equal(signers("| @bob | | 1.0 |\n| @cat | 2026-12-30 | 0.9 |\ndan signed\n").size, 0);
  assert.deepEqual(unsigned(["Finesssee", "ANN-1", "bob", "bob"], SIGNED), ["@bob"]);
  assert.deepEqual(unsigned([null], SIGNED), ["a commit author without a GitHub account"]);
});

for (const [what, authors, openers] of [
  ["wrote a commit", '["Finesssee","bob"]', '["Finesssee"]'],
  ["opened the pull request with the owner's email on the commits", '["Finesssee"]', '["bob"]'],
] as const)
  test(`contributor agreement: tests pass, but bob, who ${what}, has not signed`, UNIX, (t) => {
    const run = runAll(t, { SIGNED, GH_AUTHORS: authors, GH_OPENERS: openers });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.last, /^ci:all:box: [0-9a-f]+ FAILED: the contributor agreement is not signed$/);
    assert.match(run.stdout, /not signed \(CLA\.md\): @bob$/m);
    assert.doesNotMatch(run.stdout, /ci:all:box: [0-9a-f]+ passed/);
    assert.match(run.posts.at(-1) ?? "", /state=failure -f context=box tests /);
  });

test("contributor agreement: the owner and people who signed get a pass", UNIX, (t) => {
  const run = runAll(t, { SIGNED, GH_AUTHORS: '["Finesssee","ann-1"]', GH_OPENERS: '["ann-1"]' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.last, / passed in \d+ s$/);
  assert.match(run.posts.at(-1) ?? "", /state=success/);
});

test("contributor agreement: no pass is posted when GitHub can't say who wrote the commits", UNIX, (t) => {
  const run = runAll(t, { SIGNED });
  assert.match(run.stdout, /^not posted, run this again: could not read who wrote the commits$/m);
  assert.ok(run.posts.every((call) => !call.includes("/statuses/")));
});
