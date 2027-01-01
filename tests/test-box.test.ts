// scripts/test-box.ts: runs the test suite on a cloud box. The tests put a fake "box" on PATH and check what it is asked.
// Run with: node --import ./tests/register.ts --test tests/test-box.test.ts
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..");
const SCRIPT = join(REPO, "scripts", "test-box.ts");
const SYSTEM_PATH = "/usr/bin:/bin";

// The fake box. It reads its rules from TB_DIR/rules.json; a rule matches when its key is a substring of the remote
// command (the last argument). It prints each echo line of the command (the "started" marker) unless the rule has
// noStart or the exit is 125 or 4, prints "line N" lines, records {cmd, start, end} in calls.log, and exits with the
// rule's code after delayMs (200 by default).
const BOX_SOURCE = String.raw`#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const dir = process.env.TB_DIR;
const rules = JSON.parse(fs.readFileSync(path.join(dir, "rules.json"), "utf8"));
const cmd = process.argv.slice(2).pop() || "";
const start = Date.now();
const key = Object.keys(rules).find((k) => cmd.includes(k));
const rule = key ? rules[key] : { code: 0 };
const code = rule.code ?? 0;
const delay = rule.delayMs ?? 200;
if (!(rule.noStart || code === 125 || code === 4)) {
  for (const raw of cmd.split(/\n|&&|;/)) {
    const s = raw.trim();
    if (s.startsWith("echo ") && !/[>|]/.test(s)) console.log(s.slice(5).replace(/["']/g, ""));
  }
}
for (let i = 0; i < (rule.lines ?? 0); i++) console.log("line " + i);
setTimeout(() => {
  fs.appendFileSync(path.join(dir, "calls.log"), JSON.stringify({ cmd, start, end: Date.now() }) + "\n");
  process.exit(code);
}, delay);
`;

type Rule = { code: number; lines?: number; delayMs?: number; noStart?: boolean };

// Makes a temp dir with bin/box (unless withBox is false). PATH for a run is only this bin plus the system dirs.
function fakeTools(t: TestContext, rules: Record<string, Rule>, { withBox = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "test-box-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(dir, "rules.json"), JSON.stringify(rules));
  if (withBox) {
    const box = join(bin, "box");
    writeFileSync(box, BOX_SOURCE);
    chmodSync(box, 0o755);
  }
  // node itself is on the fake PATH so the box's #!/usr/bin/env node line resolves
  symlinkSync(process.execPath, join(bin, "node"));
  return { dir, bin, log: join(dir, "calls.log") };
}

function runBox(tools: ReturnType<typeof fakeTools>, args: string[] = []) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: REPO,
    encoding: "utf8",
    env: { PATH: tools.bin + ":" + SYSTEM_PATH, TB_DIR: tools.dir, HOME: tools.dir },
    timeout: 120_000,
  });
}

// Each recorded box call: the remote command, and when it started and ended.
function calls(log: string): { cmd: string; start: number; end: number }[] {
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l));
}

const ALL_PASS: Record<string, Rule> = {
  "bun run check": { code: 0 },
  "build-versions": { code: 0 },
  "upload-workerd": { code: 0 },
  "e2e-local": { code: 0 },
  "dev-ui": { code: 0 },
  smoke: { code: 0 },
  "arena-browser": { code: 0 },
  "overlay-gpu-restart": { code: 0 },
  shaders: { code: 0 },
  "encode-failures": { code: 0 },
};

test("all pass: exit 0, every check runs on the box, and the summary shows seconds", (t) => {
  const tools = fakeTools(t, ALL_PASS);
  const r = runBox(tools);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const cmds = calls(tools.log)
    .map((c) => c.cmd)
    .join("\n");
  for (const name of Object.keys(ALL_PASS)) assert.ok(cmds.includes(name), name + " did not run on the box");
  assert.match(r.stdout, /\d+(\.\d+)? ?s\b/, "the summary shows seconds");
  assert.match(r.stdout, /not covered: ui\. Run it with bun run test:ui:box/);
});

test("every job starts without an old build or old test server state", (t) => {
  const tools = fakeTools(t, ALL_PASS);
  const r = runBox(tools);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const jobs = calls(tools.log);
  assert.ok(jobs.length > 0, "the box ran jobs");
  for (const { cmd } of jobs) {
    const wipe = cmd.indexOf("rm -rf .cloudflare/output .cloudflare/e2e-state");
    assert.ok(wipe >= 0, "no wipe in: " + cmd);
    assert.ok(wipe < cmd.indexOf("echo check:box: started"), "the wipe comes before the job");
  }
});

test("all pass: the box runs checks in parallel, never more than 8 at once, and at least 2 at once", (t) => {
  const tools = fakeTools(t, ALL_PASS);
  const r = runBox(tools);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const spans = calls(tools.log);
  let max = 0;
  for (const s of spans) max = Math.max(max, spans.filter((o) => o.start <= s.start && o.end > s.start).length);
  assert.ok(max <= 8, "at most 8 overlap, got " + max);
  assert.ok(max >= 2, "at least 2 overlap, got " + max);
});

test("failure: smoke fails after 40 lines of output and the summary reads FAIL", (t) => {
  const tools = fakeTools(t, { ...ALL_PASS, smoke: { code: 1, lines: 40 } });
  const r = runBox(tools);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^(?=.*\bsmoke\b)(?=.*\bFAIL\b).*$/m);
  assert.match(r.stdout, /line 39/, "the last output line of smoke is shown");
});

test("a job that fails only in Blood Browser runs again in Chromium and passes, and the run says so", (t) => {
  const tools = fakeTools(t, {
    "PLAYWRIGHT_SKIP_NAVIGATION_CHECK=1 node scripts/test-all.ts smoke": { code: 1 },
  });
  const r = runBox(tools);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^did not pass in Blood Browser, so Chromium decided: smoke, encode-failures$/m);
  assert.equal(calls(tools.log).filter((c) => c.cmd.includes("TEST_BROWSER=chromium")).length, 1);
});

test("browser-match and the checks never run again in Chromium", (t) => {
  const tools = fakeTools(t, { "test-all.ts browser-match": { code: 1 }, "bun run check": { code: 1 } });
  const r = runBox(tools);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.doesNotMatch(
    calls(tools.log)
      .map((c) => c.cmd)
      .join("\n"),
    /TEST_BROWSER=chromium/,
  );
});

test("failure: a box that never prints the started line is not a pass", (t) => {
  const tools = fakeTools(t, { ...ALL_PASS, "e2e-local": { code: 0, noStart: true } });
  const r = runBox(tools);
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^(?=.*e2e-local)(?=.*NO BOX).*$/m);
  assert.doesNotMatch(r.stdout, /^(?=.*e2e-local)(?=.*PASS).*$/m);
});

test("failure: exit 125 from the box is a failure, not a pass", (t) => {
  const tools = fakeTools(t, { ...ALL_PASS, "e2e-local": { code: 125 } });
  const r = runBox(tools);
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^(?=.*e2e-local)(?=.*NO BOX).*$/m);
  assert.doesNotMatch(r.stdout, /^(?=.*e2e-local)(?=.*PASS).*$/m);
});

test("failure: no box on PATH shows NO BOX and exits non-zero", (t) => {
  const tools = fakeTools(t, {}, { withBox: false });
  const r = runBox(tools);
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /NO BOX/);
  assert.doesNotMatch(r.stdout, /PASS/);
});

test("secrets: no 64-character hex value appears in the output or in the commands sent to the box", (t) => {
  const tools = fakeTools(t, ALL_PASS);
  const r = runBox(tools);
  assert.doesNotMatch(r.stdout + r.stderr, /\b[0-9a-f]{64}\b/);
  assert.ok(calls(tools.log).length > 0, "the box was asked to run something");
  for (const c of calls(tools.log)) assert.doesNotMatch(c.cmd, /\b[0-9a-f]{64}\b/);
});

test("named mode: an unknown name exits 2, names the known tests, and runs no bun or bunx", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "test-all-named-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const log = join(dir, "calls.log");
  symlinkSync(process.execPath, join(bin, "node"));
  for (const name of ["bun", "bunx"]) {
    const p = join(bin, name);
    writeFileSync(p, `#!/bin/sh\necho ${name} >> "${log}"\nexit 0\n`);
    chmodSync(p, 0o755);
  }
  const r = spawnSync(process.execPath, [join(REPO, "scripts", "test-all.ts"), "nope"], {
    cwd: REPO,
    encoding: "utf8",
    env: { PATH: bin + ":" + SYSTEM_PATH, HOME: dir },
    timeout: 60_000,
  });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /nope/);
  assert.match(r.stdout + r.stderr, /smoke|shaders|ui/, "the known test names are listed");
  assert.equal(existsSync(log), false, "no bun or bunx call should happen");
});
