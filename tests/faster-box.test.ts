// Faster box: what `bun run check`, `ci:box` and `test:all:box` do, seen from outside. Each case starts the real
// command with fakes on PATH (box, bun, bunx, gitleaks, node), or with a small project of fake steps, and reads exit
// codes, output and a log of what ran. No network and no real box. The cases with shebang fakes are skipped on win32.
// Run with: node --import ./tests/register.ts --test tests/faster-box.test.ts
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { after, before, describe, test, type TestContext } from "node:test";

// A git hook exports GIT_DIR and more. A child git that inherits them works on the real repo, not the scratch one.
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];

const REPO = resolve(import.meta.dirname, "..");
const WIN = process.platform === "win32";
const CONCURRENT = { concurrency: true };
const FAKES = { concurrency: true, skip: WIN ? "shebang fakes do not run on win32" : false };
const FOUR = ["format", "lint", "types-a", "types-b"];
const UNITS = ["unit-a", "unit-b", "unit-c", "unit-d"];
const CHECKS = ["bun run check", "bunx cf build", "bun run audit"];

type Result = { status: number | null; signal: string | null; stdout: string; stderr: string };
type Step = { name: string; start: number; end: number };
type Call = {
  cmd: string;
  start: number;
  end: number;
  onBox?: boolean;
  remote?: string;
  exit?: number | string | null;
};

// A real child, started without blocking the runner. NODE_TEST_CONTEXT goes: a nested node --test would skip its files
// and exit 0, which would look like a pass.
function run(cmd: string, args: string[], cwd: string, env: Record<string, string> = {}): Promise<Result> {
  const full: Record<string, string | undefined> = { ...process.env, ...env };
  delete full.NODE_TEST_CONTEXT;
  return new Promise((done, fail) => {
    const child = spawn(cmd, args, { cwd, env: full, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", fail);
    child.on("close", (status, signal) => done({ status, signal, stdout, stderr }));
  });
}

function readLines<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as T); // as: each caller names the shape its own fake or step wrote
}

const lastLine = (text: string) => text.trim().split("\n").at(-1) ?? "";

function maxOverlap(spans: { start: number; end: number }[]): number {
  let max = 0;
  for (const s of spans) max = Math.max(max, spans.filter((o) => o.start <= s.start && s.start < o.end).length);
  return max;
}

function writeExecutable(file: string, body: string) {
  writeFileSync(file, body, { mode: 0o755 });
  chmodSync(file, 0o755);
}

function logFile(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "faster-box-log-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "steps.log");
}

// Setup A: a small project. Its steps sleep STEP_MS (50 ms by default), log name and times to STEP_LOG, and fail or kill themselves when
// STEP_FAIL or STEP_KILL names them.
const STEP = String.raw`const fs = require("node:fs");
function step(name) {
  const start = Date.now();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.STEP_MS || 50));
  const end = Date.now();
  fs.appendFileSync(process.env.STEP_LOG, JSON.stringify({ name, start, end }) + "\n");
  if (process.env.STEP_KILL === name) process.kill(process.pid, "SIGKILL");
  if (process.env.STEP_FAIL === name) throw new Error("step " + name + " failed: unique line of " + name);
  console.log("unique line of " + name);
}
module.exports = { step };
if (require.main === module) step(process.argv[2]);
`;

function makeProject(): string {
  const dir = mkdtempSync(join(tmpdir(), "faster-box-project-"));
  cpSync(join(REPO, "scripts"), join(dir, "scripts"), { recursive: true });
  // as: this repo's own package.json, which has a scripts object
  const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as { scripts: Record<string, string> };
  pkg.scripts["format:check"] = "node step.cjs format";
  pkg.scripts.lint = "node step.cjs lint";
  pkg.scripts.typecheck = "node step.cjs types-a && node step.cjs types-b";
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg, null, 2));
  for (const name of ["typescript", "cf"]) {
    mkdirSync(join(dir, "node_modules", name), { recursive: true });
    writeFileSync(join(dir, "node_modules", name, "package.json"), JSON.stringify({ name, version: "0.0.0" }));
  }
  mkdirSync(join(dir, "tests"));
  writeFileSync(join(dir, "tests", "register.ts"), "export {};\n");
  for (const name of UNITS) {
    writeFileSync(
      join(dir, "tests", name + ".test.ts"),
      'import { test } from "node:test";\nimport { step } from "../step.cjs";\ntest("' +
        name +
        '", () => step("' +
        name +
        '"));\n',
    );
  }
  writeFileSync(join(dir, "step.cjs"), STEP);
  return dir;
}

// Setup B: fakes for bun, bunx, gitleaks and node. Each logs its command with start and end times to FAKE_LOG, and
// waits FAKE_MS (600 by default; ci cases set FAKE_MS to 50, and the overlap case to 1000). FAKE_FAIL names a command that fails with exit 1, or with SIGKILL under FAKE_KILL.
const TOOL = String.raw`#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const cmd = [path.basename(process.argv[1]), ...args].join(" ");
const start = Date.now();
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.FAKE_MS || 600));
const fail = Boolean(process.env.FAKE_FAIL) && cmd.includes(process.env.FAKE_FAIL);
const onBox = process.env.FAKE_ON_BOX === "1";
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ cmd, start, end: Date.now(), onBox, fail }) + "\n");
if (fail) {
  console.log("UNIQUE-LINE " + cmd + " failed");
  if (process.env.FAKE_KILL) process.kill(process.pid, "SIGKILL");
  process.exit(1);
}
console.log("fake ok " + cmd);
`;

// The fake box: runs the remote text from its first echo line on, with sh -e, as the real box does. FAKE_BOX is down
// (exit 125 before the start line), die (start line, then exit 125) or signal (start line, then SIGTERM).
// FAKE_WRITES adds a new file to the repo first; FAKE_FIRST_DOWN makes only the first box call down.
const BOX = String.raw`#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");
const start = Date.now();
const remote = process.argv[process.argv.length - 1] || "";
const lines = remote.split("\n");
const at = lines.findIndex((l) => l.startsWith("echo "));
const mode = process.env.FAKE_BOX || "";
const log = (entry) =>
  fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ cmd: "box", remote, start, end: Date.now(), ...entry }) + "\n");
if (process.env.FAKE_WRITES) fs.writeFileSync(path.join(process.cwd(), "new-file.txt"), "x");
let first = false;
if (process.env.FAKE_FIRST_DOWN) {
  try {
    fs.writeFileSync(path.join(process.env.FAKE_DIR, "first-box"), "", { flag: "wx" });
    first = true;
  } catch {}
}
if (mode === "down" || first) {
  log({ exit: 125 });
  process.exit(125);
}
if (mode === "die" || mode === "signal") {
  console.log(lines[at].slice(5).replace(/["']/g, ""));
  if (mode === "die") {
    log({ exit: 125 });
    process.exit(125);
  }
  log({ exit: "SIGTERM" });
  process.kill(process.pid, "SIGTERM");
}
const r = cp.spawnSync("sh", ["-e"], {
  input: lines.slice(at).join("\n"),
  stdio: ["pipe", "inherit", "inherit"],
  env: { ...process.env, FAKE_ON_BOX: "1" },
});
log({ exit: r.status, signal: r.signal });
if (r.signal) process.kill(process.pid, r.signal);
process.exit(r.status ?? 1);
`;

type Fixture = { dir: string; bin: string; repo: string; log: string };
function fixture(t: TestContext): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "faster-box-ci-"));
  // a stand-in tool may still be writing its last line when the run ends, so a "not empty" answer is tried again
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const bin = join(dir, "bin");
  const repo = join(dir, "repo");
  mkdirSync(bin);
  mkdirSync(repo);
  for (const name of ["bun", "bunx", "gitleaks"]) writeExecutable(join(bin, name), TOOL);
  writeExecutable(join(bin, "box"), BOX);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: repo });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "one");
  return { dir, bin, repo, log: join(dir, "calls.log") };
}

const CI_DEFAULTS = { FAKE_FAIL: "", FAKE_KILL: "", FAKE_BOX: "", FAKE_WRITES: "", FAKE_FIRST_DOWN: "", FAKE_MS: "50" };
function ci(f: Fixture, env: Record<string, string> = {}) {
  return run(process.execPath, [join(REPO, "scripts", "check-box.ts"), "--ci"], f.repo, {
    ...CI_DEFAULTS,
    FAKE_LOG: f.log,
    FAKE_DIR: f.dir,
    PATH: f.bin + delimiter + (process.env.PATH ?? ""),
    ...env,
  });
}
const isBox = (c: Call) => c.cmd === "box";
const boxCalls = (calls: Call[]) => calls.filter(isBox);
// Commands that ran on this machine (not inside a box), in start order.
const ranHere = (calls: Call[]) =>
  calls.filter((c) => !isBox(c) && !c.onBox && !c.cmd.startsWith("gitleaks")).sort((a, b) => a.start - b.start);
const one = (calls: Call[], cmd: string) => {
  const found = calls.find((c) => c.cmd === cmd);
  assert.ok(found, cmd + " did not run");
  return found;
};

// Setup C: a fake box that only records the remote text it is sent, prints its start lines and passes.
const TEST_BOX = String.raw`#!${process.execPath}
const fs = require("node:fs");
const start = Date.now();
const remote = process.argv[process.argv.length - 1] || "";
for (const line of remote.split("\n")) if (line.startsWith("echo ")) console.log(line.slice(5).replace(/["']/g, ""));
setTimeout(() => {
  fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ cmd: "box", remote, start, end: Date.now(), exit: 0 }) + "\n");
  process.exit(0);
}, 100);
`;

function testBoxFixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "faster-box-tb-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeExecutable(join(bin, "box"), TEST_BOX);
  return { bin, log: join(dir, "calls.log") };
}
function testBox(fx: { bin: string; log: string }) {
  return run(process.execPath, [join(REPO, "scripts", "test-box.ts")], REPO, {
    PATH: fx.bin + delimiter + "/usr/bin:/bin",
    FAKE_LOG: fx.log,
  });
}

// Setup C, test-all: fake bunx and node that only log what they are asked (FAKE_FAIL fails one command).
function allFixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "faster-box-all-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeExecutable(join(bin, "bunx"), TOOL);
  writeExecutable(join(bin, "node"), TOOL);
  return { bin, log: join(dir, "calls.log") };
}
function runAll(fx: { bin: string; log: string }, names: string[], env: Record<string, string> = {}) {
  return run(process.execPath, [join(REPO, "scripts", "test-all.ts"), ...names], REPO, {
    PATH: fx.bin + delimiter + "/usr/bin:/bin",
    FAKE_LOG: fx.log,
    FAKE_MS: "100",
    FAKE_FAIL: "",
    FAKE_KILL: "",
    MINI_BASE_URL: "http://127.0.0.1:9",
    ...env,
  });
}

describe("faster box", { concurrency: true }, () => {
  let project = "";
  before(() => {
    project = makeProject();
  });
  after(() => rmSync(project, { recursive: true, force: true }));

  const check = (log: string, env: Record<string, string> = {}) =>
    run("bun", ["run", "check"], project, { STEP_LOG: log, STEP_FAIL: "", STEP_KILL: "", ...env });

  test(
    "bun run check runs format, lint, types-a and types-b side by side, and each unit file once",
    CONCURRENT,
    async (t) => {
      const log = logFile(t);
      const r = await check(log, { STEP_MS: "1000" });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const steps = readLines<Step>(log);
      assert.deepEqual(steps.map((s) => s.name).sort(), [...FOUR, ...UNITS].sort());
      const four = steps.filter((s) => FOUR.includes(s.name));
      assert.ok(
        Math.max(...four.map((s) => s.start)) < Math.min(...four.map((s) => s.end)),
        "format, lint, types-a and types-b overlap in time",
      );
    },
  );

  for (const failing of ["lint", "types-b", "unit-b"]) {
    test(
      "bun run check exits non-zero when only " + failing + " fails, names it, and the other steps still run",
      CONCURRENT,
      async (t) => {
        const log = logFile(t);
        const r = await check(log, { STEP_FAIL: failing });
        assert.notEqual(r.status, 0, r.stdout + r.stderr);
        const out = r.stdout + r.stderr;
        assert.ok(out.includes(failing), "output names " + failing);
        assert.ok(out.includes("unique line of " + failing), "output holds its unique line");
        const names = readLines<Step>(log).map((s) => s.name);
        for (const name of [...FOUR, ...UNITS]) assert.ok(names.includes(name), name + " did not run");
      },
    );
  }

  for (const killed of ["lint", "unit-c"]) {
    test(killed + " that kills itself with SIGKILL makes bun run check exit non-zero", CONCURRENT, async (t) => {
      const r = await check(logFile(t), { STEP_KILL: killed });
      assert.notEqual(r.status, 0, r.stdout + r.stderr);
    });
  }

  test(
    "ci:box, all pass: exit 0, checks run on the box side by side, and the box starts before the secret scan ends",
    FAKES,
    async (t) => {
      const f = fixture(t);
      const r = await ci(f, { FAKE_MS: "1000" });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(lastLine(r.stdout), /^ci:box: [0-9a-f]+ passed on a box$/);
      const calls = readLines<Call>(f.log);
      const build = one(calls, "bunx cf build");
      const audit = one(calls, "bun run audit");
      assert.ok(
        calls.some((c) => c.onBox && /^bun run check( |$)/.test(c.cmd)),
        "bun run check did not run on a box",
      );
      assert.ok(build.start < audit.end && audit.start < build.end, "cf build and run audit overlap");
      const scan = calls.find((c) => c.cmd.startsWith("gitleaks"));
      assert.ok(scan, "gitleaks did not run");
      assert.ok(
        Math.min(...boxCalls(calls).map((b) => b.start)) < scan.end,
        "the first box call starts before gitleaks ends",
      );
    },
  );

  test(
    "ci:box: cf build that fails (exit 1) or kills itself makes the run FAILED and names cf build",
    FAKES,
    async (t) => {
      const failed = await ci(fixture(t), { FAKE_FAIL: "cf build" });
      assert.notEqual(failed.status, 0, failed.stdout + failed.stderr);
      assert.match(lastLine(failed.stdout), /FAILED/);
      assert.match(failed.stdout, /cf build/);
      assert.match(failed.stdout, /UNIQUE-LINE bunx cf build failed/);
      const killed = await ci(fixture(t), { FAKE_FAIL: "cf build", FAKE_KILL: "1" });
      assert.notEqual(killed.status, 0, killed.stdout + killed.stderr);
      assert.match(lastLine(killed.stdout), /FAILED/);
      assert.match(killed.stdout, /cf build/);
    },
  );

  test("ci:box: gitleaks fails while the box passes: exit 1 and no passed", FAKES, async (t) => {
    const r = await ci(fixture(t), { FAKE_FAIL: "gitleaks" });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.doesNotMatch(lastLine(r.stdout), /passed/);
  });

  test(
    "ci:box: a box that prints the start line and then dies (exit 125 or a signal) is not a pass",
    FAKES,
    async (t) => {
      for (const mode of ["die", "signal"]) {
        const r = await ci(fixture(t), { FAKE_BOX: mode });
        assert.notEqual(r.status, 0, mode + ": " + r.stdout + r.stderr);
        assert.doesNotMatch(lastLine(r.stdout), /passed/, mode);
      }
    },
  );

  test(
    "ci:box: no box starts, so the checks run here in order and the last line says on this machine",
    FAKES,
    async (t) => {
      const f = fixture(t);
      const r = await ci(f, { FAKE_BOX: "down" });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(lastLine(r.stdout), /passed on this machine, not a box$/);
      const here = ranHere(readLines<Call>(f.log)).map((c) => c.cmd);
      assert.deepEqual(here, CHECKS);
      const failing = await ci(fixture(t), { FAKE_BOX: "down", FAKE_FAIL: "cf build" });
      assert.notEqual(failing.status, 0, failing.stdout + failing.stderr);
    },
  );

  test(
    "ci:box: only the first box fails to start, and exit 0 needs the commands of that call run here",
    FAKES,
    async (t) => {
      const f = fixture(t);
      const r = await ci(f, { FAKE_FIRST_DOWN: "1" });
      const calls = readLines<Call>(f.log);
      const down = boxCalls(calls).find((b) => b.exit === 125);
      assert.ok(down, "one box call did not start");
      const wanted = CHECKS.filter((c) => (down.remote ?? "").includes(c));
      const here = ranHere(calls).map((c) => c.cmd);
      for (const cmd of wanted)
        assert.ok(
          here.some((c) => (c === cmd || c.startsWith(cmd + " ")) && (down.remote ?? "").includes(c)),
          cmd + " was not run here",
        );
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const failing = await ci(fixture(t), { FAKE_FIRST_DOWN: "1", FAKE_FAIL: "cf build" });
      assert.notEqual(failing.status, 0, failing.stdout + failing.stderr);
    },
  );

  test(
    "ci:box: every bun run check sent to a box, run in project A, covers each unit file once and each step",
    FAKES,
    async (t) => {
      const f = fixture(t);
      const r = await ci(f);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const checks = readLines<Call>(f.log)
        .filter((c) => c.onBox && /^bun run check( |$)/.test(c.cmd))
        .map((c) => c.cmd);
      assert.ok(checks.length > 0, "no bun run check was sent to a box");
      const stepLog = logFile(t);
      for (const cmd of checks) {
        const ran = await run("sh", ["-c", cmd], project, { STEP_LOG: stepLog, STEP_FAIL: "", STEP_KILL: "" });
        assert.equal(ran.status, 0, cmd + "\n" + ran.stdout + ran.stderr);
      }
      const names = readLines<Step>(stepLog).map((s) => s.name);
      for (const unit of UNITS) assert.equal(names.filter((n) => n === unit).length, 1, unit + " runs exactly once");
      for (const name of FOUR) assert.ok(names.includes(name), name + " runs");
    },
  );

  test(
    "ci:box: a file written into the repo by a box makes the run fail, and the last line is not passed",
    FAKES,
    async (t) => {
      const r = await ci(fixture(t), { FAKE_WRITES: "1" });
      assert.notEqual(r.status, 0, r.stdout + r.stderr);
      assert.doesNotMatch(lastLine(r.stdout), /passed/);
    },
  );

  test(
    "test:all:box: names cover the eleven tests once, bun run check runs, at most 8 calls overlap, and each job clears old build output first",
    CONCURRENT,
    async (t) => {
      const fx = testBoxFixture(t);
      const r = await testBox(fx);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /not covered: ui\. Run it with bun run test:ui:box/);
      const calls = readLines<Call>(fx.log);
      const named: string[] = [];
      for (const call of calls) {
        for (const line of (call.remote ?? "").split("\n")) {
          const m = /node scripts\/test-all\.ts(.*)$/.exec(line);
          if (m) named.push(...(m[1] ?? "").trim().split(/\s+/).filter(Boolean));
        }
        const lines = (call.remote ?? "").split("\n");
        const timeout = lines.findIndex((l) => l.includes("timeout 480"));
        assert.ok(timeout > 0, "a job line with timeout 480");
        assert.ok(
          lines.slice(0, timeout).some((l) => /^rm -rf (?!\.git$)/.test(l.trim())),
          "a job deletes old build output before it starts: " + lines[timeout],
        );
      }
      for (const name of [
        "build-versions",
        "upload-workerd",
        "smoke",
        "dev-ui",
        "arena-browser",
        "encode-failures",
        "browser-match",
        "overlay-gpu-restart",
        "shaders",
        "twitch-loop",
        "e2e-local",
      ]) {
        assert.equal(named.filter((n) => n === name).length, 1, name + " runs exactly once");
      }
      assert.ok(
        calls.some((c) => /bun run check/.test(c.remote ?? "")),
        "bun run check runs on a box",
      );
      assert.ok(maxOverlap(calls) <= 8, "at most 8 calls overlap, got " + maxOverlap(calls));
    },
  );

  test(
    "test:all: names run cf build and cf build --mode test before the first test, and a failing build fails",
    FAKES,
    async (t) => {
      for (const names of [["build-versions"], ["smoke", "build-versions"]]) {
        const fx = allFixture(t);
        const r = await runAll(fx, names);
        assert.equal(r.status, 0, names.join(" ") + ": " + r.stdout + r.stderr);
        const calls = readLines<Call>(fx.log);
        const builds = calls.filter((c) => c.cmd.startsWith("bunx cf build"));
        assert.deepEqual(builds.map((c) => c.cmd).sort(), ["bunx cf build", "bunx cf build --mode test"]);
        const firstTest = Math.min(...calls.filter((c) => c.cmd.startsWith("node tests/")).map((c) => c.start));
        for (const build of builds) assert.ok(build.end <= firstTest, build.cmd + " ends before the first test");
        const bad = await runAll(allFixture(t), names, { FAKE_FAIL: "cf build" });
        assert.notEqual(bad.status, 0, names.join(" ") + " with a failing build: " + bad.stdout + bad.stderr);
      }
    },
  );

  for (const name of ["smoke", "dev-ui", "arena-browser", "encode-failures"]) {
    test("test:all " + name + " alone runs its file with no cf build, and exits 0", FAKES, async (t) => {
      const fx = allFixture(t);
      const r = await runAll(fx, [name]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const cmds = readLines<Call>(fx.log).map((c) => c.cmd);
      assert.ok(cmds.includes("node tests/" + name + ".ts"), name + " file ran");
      assert.ok(!cmds.some((c) => c.startsWith("bunx cf build")), "no cf build for " + name);
    });
  }
});
