// Parts of ci:box: a failed part among side-by-side parts fails the run, and a change that lands while the boxes run
// stops it. Cases B and C start scripts/check-box.ts with fake bun, bunx, gitleaks and box on PATH. No network, no real box.
// Run with: node --import ./tests/register.ts --test tests/check-box-parts.test.ts
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { sideBySide } from "../scripts/lib/check-box.ts";

// A git hook exports GIT_DIR and more. A child git that inherits them works on the real repo, not the scratch one.
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];

const SCRIPT = resolve(import.meta.dirname, "..", "scripts", "check-box.ts");
const UNIX = { skip: process.platform === "win32" ? "shell fakes do not run on win32" : false };

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

// Waits until check() is true, for up to 20 s.
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !check(); i++) await sleep(50);
  assert.ok(check(), "timed out waiting for the fake boxes");
}

// A box that prints its start line, writes a marker, and exits 0 once the folder has a file named go.
const WAIT_FOR_GO = [
  "#!/bin/sh",
  'echo "check:box: started"',
  ': > "$FAKE/started.$$"',
  'while [ ! -e "$FAKE/go" ]; do sleep 0.05; done',
  "exit 0",
  "",
].join("\n");

// The first box to start (atomic mkdir) waits until all 3 have markers, then adds a file and exits 125 with no start line.
const FIRST_CHANGES = [
  "#!/bin/sh",
  'if mkdir "$FAKE/first" 2>/dev/null; then',
  ': > "$FAKE/started.$$"',
  'while [ "$(ls "$FAKE" | grep -c "^started[.]")" -lt 3 ]; do sleep 0.05; done',
  "sleep 1",
  'echo changed > "$PWD/new.txt"',
  ': > "$FAKE/go"',
  "exit 125",
  "fi",
  'echo "check:box: started"',
  ': > "$FAKE/started.$$"',
  'while [ ! -e "$FAKE/go" ]; do sleep 0.05; done',
  "exit 0",
  "",
].join("\n");

// A temp repo with one commit, and the fake commands on PATH.
function setup(t: TestContext, box: string) {
  const dir = mkdtempSync(join(tmpdir(), "check-box-parts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  const repo = join(dir, "repo");
  const fake = join(dir, "fake");
  for (const folder of [bin, repo, fake]) mkdirSync(folder);
  for (const name of ["bun", "bunx", "gitleaks"])
    writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(bin, "box"), box, { mode: 0o755 });
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
      cwd: repo,
      encoding: "utf8",
    });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "one");
  return { bin, repo, fake, git };
}

type Run = { status: number | null; stdout: string; stderr: string };

// Starts ci:box with spawn, so the test can act while it runs.
function startCi(s: { bin: string; repo: string; fake: string }): Promise<Run> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [SCRIPT, "--ci"], {
      cwd: s.repo,
      env: { ...process.env, FAKE: s.fake, PATH: s.bin + delimiter + (process.env.PATH ?? "") },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("close", (status) => done({ status, stdout, stderr }));
  });
}

const markers = (fake: string) => readdirSync(fake).filter((name) => name.startsWith("started.")).length;
const lastLine = (stdout: string) => stdout.trimEnd().split("\n").at(-1) ?? "";

test("a failed part among side-by-side parts fails the run, and it says it never finished", UNIX, () => {
  const script = ["set -e", ...sideBySide(["echo one", "sh -c 'kill -9 $PPID'", "echo three"])].join("\n");
  const run = spawnSync("sh", [], { input: script, encoding: "utf8" });
  assert.equal(run.status, 1, run.stderr);
  const lines = run.stdout.split("\n");
  assert.ok(lines.includes("passed echo one"), run.stdout);
  assert.ok(lines.includes("passed echo three"), run.stdout);
  const failed = lines.find((line) => line.startsWith("FAILED sh -c"));
  assert.ok(failed?.includes("never finished"), run.stdout);
});

test("ci:box names the commit it started on, when a commit lands while the boxes run", UNIX, async (t) => {
  const s = setup(t, WAIT_FOR_GO);
  const first = s.git("rev-parse", "--short", "HEAD").trim();
  const run = startCi(s);
  await until(() => markers(s.fake) === 3);
  await sleep(1000);
  s.git("commit", "-q", "--allow-empty", "-m", "two");
  writeFileSync(join(s.fake, "go"), "");
  const result = await run;
  assert.equal(result.status, 0, result.stderr);
  assert.equal(lastLine(result.stdout), "ci:box: " + first + " passed on a box");
});

test("ci:box stops when a box's files change before another box has them", UNIX, async (t) => {
  const s = setup(t, FIRST_CHANGES);
  const run = await startCi(s);
  assert.equal(run.status, 1, run.stderr);
  assert.doesNotMatch(lastLine(run.stdout), /passed/);
  assert.match(run.stderr, /files changed before every box had them/);
});
