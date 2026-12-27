// bun run ci:all:box: one result for ci:box, test:all:box and test:ui:box. Fake box, bun, bunx and gitleaks on PATH; no
// network. Run with: node --import ./tests/register.ts --test tests/ci-all-box.test.ts
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { finalLines } from "../scripts/lib/ci-all-box.ts";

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

function runAll(t: TestContext, env: Record<string, string> = {}, dirty = false) {
  const dir = mkdtempSync(join(tmpdir(), "ci-all-box-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  const repo = join(dir, "repo");
  const log = join(dir, "calls.log");
  for (const folder of [bin, repo]) mkdirSync(folder);
  writeFileSync(log, "");
  for (const name of ["bun", "bunx", "gitleaks"])
    writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(bin, "box"), BOX, { mode: 0o755 });
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: repo });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "one");
  if (dirty) writeFileSync(join(repo, "edit.txt"), "");
  const { TEST_BROWSER: _, ...inherited } = process.env;
  const run = spawnSync(process.execPath, [SCRIPT], {
    cwd: repo,
    encoding: "utf8",
    env: { ...inherited, ...env, FAKE_LOG: log, PATH: bin + delimiter + (process.env.PATH ?? "") },
    timeout: 120_000,
  });
  const calls: { cmd: string; slots?: string }[] = readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  return { ...run, calls, last: run.stdout.trimEnd().split("\n").at(-1) ?? "" };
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
  });

test("a file that changes during the run is not a pass", UNIX, (t) => {
  const run = runAll(t, { BOX_TOUCH: "1" });
  assert.equal(run.status, 1);
  assert.match(run.last, /FAILED/);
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
