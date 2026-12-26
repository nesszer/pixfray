// scripts/ui-box.ts: runs tests/ui.ts on cloud boxes, one box per shard, and reruns one test by its withPage line.
// The tests put a fake "box" on PATH that reports the tests it was asked to run. No real box, Chrome or dev server.
// Run with: node --import ./tests/register.ts --test tests/ui-box-flow.test.ts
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
const SYSTEM_PATH = "/usr/bin:/bin";
const SUCCESS = /^ui: \d+ of \d+ tests ran$/m;

// The fake box. It reads TB_DIR/rules.json: shards maps a shard number to a mode, lines sets the mode for UI_LINES runs.
// It answers with 20 invented tests whose source lines are 211, 248, ... (211 + 37 * index). Shard i runs the indexes
// with index % n === i - 1. Modes: ok, omit (drops its first index), dup (also reports index 0), noreport, badall
// (a different all list), nostart (no start line, exit 125), nosetup (no start line, exit 1), flood (200 numbered lines, a
// rerun hint, exit 1), empty. rules.chromium sets the mode of every shard that runs in Chromium.
const BOX_SOURCE = String.raw`#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const dir = process.env.TB_DIR;
const rules = JSON.parse(fs.readFileSync(path.join(dir, "rules.json"), "utf8"));
const cmd = process.argv.slice(2).pop() || "";
const start = Date.now();
const ALL = Array.from({ length: 20 }, (_, i) => 211 + i * 37);
const shard = /UI_SHARD=(\d+)\/(\d+)/.exec(cmd);
const lines = /UI_LINES=([\d,]+)/.exec(cmd);
let report = null;
let mode = "ok";
if (lines) {
  mode = rules.lines || "ok";
  report = { all: lines[1].split(",").map(Number), ran: mode === "empty" ? [] : [0] };
} else if (shard) {
  const i = Number(shard[1]);
  const n = Number(shard[2]);
  mode = (rules.shards || {})[String(i)] || "ok";
  if (cmd.includes("TEST_BROWSER=chromium")) mode = rules.chromium || mode;
  let ran = ALL.map((_, k) => k).filter((k) => k % n === i - 1);
  if (mode === "omit") ran = ran.slice(1);
  if (mode === "dup") ran = ran.concat([0]);
  const all = mode === "badall" ? ALL.map((x) => x + 1) : ALL;
  report = { all, ran };
}
const code = mode === "nostart" ? 125 : mode === "flood" || mode === "nosetup" ? 1 : 0;
if (mode !== "nostart" && mode !== "nosetup") console.log("check:box: started");
if (mode === "flood") {
  for (let i = 1; i <= 200; i++) console.log("line-" + String(i).padStart(3, "0"));
  console.log("Rerun only this test: bun run test:ui:box 1173");
} else if (report && mode !== "noreport" && code === 0) {
  console.log("ui-report " + JSON.stringify(report));
}
setTimeout(() => {
  fs.appendFileSync(path.join(dir, "calls.log"), JSON.stringify({ cmd, start, end: Date.now() }) + "\n");
  process.exit(code);
}, 300);
`;

type Mode = "ok" | "omit" | "dup" | "noreport" | "badall" | "nostart" | "nosetup" | "flood";
type Rules = { chromium?: Mode; shards?: Record<string, Mode>; lines?: "ok" | "empty" };

// Makes a temp dir with bin/box (unless withBox is false) and a node link. PATH for a run is only this bin plus the system dirs.
function fakeTools(t: TestContext, rules: Rules, { withBox = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ui-box-flow-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(dir, "rules.json"), JSON.stringify(rules));
  if (withBox) {
    const box = join(bin, "box");
    writeFileSync(box, BOX_SOURCE);
    chmodSync(box, 0o755);
  }
  symlinkSync(process.execPath, join(bin, "node"));
  return { dir, bin, log: join(dir, "calls.log") };
}

type Tools = ReturnType<typeof fakeTools>;

// The launcher is started as package.json defines it: scripts["test:ui:box"] must be "node <file>".
function launcherFile(): string {
  const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
  const script = pkg.scripts?.["test:ui:box"];
  assert.equal(typeof script, "string", "package.json has no test:ui:box script");
  const file = /^node (\S+)$/.exec(script)?.[1];
  assert.ok(file, "test:ui:box must be node <file>, got: " + script);
  assert.ok(existsSync(join(REPO, file)), "launcher file is missing: " + file);
  return join(REPO, file);
}

function runLauncher(tools: Tools, args: string[] = [], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [launcherFile(), ...args], {
    cwd: REPO,
    encoding: "utf8",
    env: { PATH: tools.bin + ":" + SYSTEM_PATH, TB_DIR: tools.dir, HOME: tools.dir, ...env },
    timeout: 150_000,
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

function maxOverlap(cs: { start: number; end: number }[]): number {
  let max = 0;
  for (const c of cs) max = Math.max(max, cs.filter((d) => d.start <= c.start && c.start < d.end).length);
  return max;
}

// The first withPage call in tests/ui.ts, as a 1-based line number.
function firstWithPageLine(): number {
  const lines = readFileSync(join(REPO, "tests", "ui.ts"), "utf8").split("\n");
  const idx = lines.findIndex((l) => /^\s*await withPage\(/.test(l));
  assert.ok(idx >= 0, "tests/ui.ts has no withPage call");
  return idx + 1;
}

const FIRST_LINE = 211;

test("all shards pass: exit 0, one success line with the real count, each shard asked once, at most 8 boxes", (t) => {
  const tools = fakeTools(t, {});
  const r = runLauncher(tools);
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 0, out);
  assert.match(out, /^ui: 20 of 20 tests ran$/m, out);
  assert.equal(out.match(/^ui: \d+ of \d+ tests ran$/gm)?.length, 1, out);
  const cs = calls(tools.log);
  assert.ok(cs.length > 0, "no box call was made");
  const shards = cs.map((c) => /UI_SHARD=(\d+)\/(\d+)/.exec(c.cmd));
  for (const m of shards) assert.ok(m, "a box call has no UI_SHARD");
  const ns = new Set(shards.map((m) => m?.[2]));
  assert.equal(ns.size, 1, "shards disagree on n: " + [...ns].join(","));
  const n = Number([...ns][0]);
  const ids = shards.map((m) => Number(m?.[1])).sort((a, b) => a - b);
  assert.deepEqual(
    ids,
    Array.from({ length: n }, (_, i) => i + 1),
    "each shard 1..n must be asked exactly once",
  );
  for (const c of cs) {
    assert.ok(c.cmd.includes("TEST_BROWSER=blood"), "command lacks TEST_BROWSER=blood");
    assert.ok(c.cmd.length < 4000, "command is " + c.cmd.length + " characters");
  }
  assert.ok(maxOverlap(cs) <= 8, "more than 8 boxes open at once: " + maxOverlap(cs));
});

test("one shard leaves out one index but exits 0: non-zero exit, no success line, the missing test's line is shown", (t) => {
  const tools = fakeTools(t, { shards: { "1": "omit" } });
  const r = runLauncher(tools);
  const out = r.stdout + r.stderr;
  assert.notEqual(r.status, 0, out);
  assert.doesNotMatch(out, SUCCESS);
  assert.match(out, new RegExp("\\b" + FIRST_LINE + "\\b"), out);
});

test("one index reported by two shards: non-zero exit and no success line", (t) => {
  const tools = fakeTools(t, { shards: { "2": "dup" } });
  const r = runLauncher(tools);
  const out = r.stdout + r.stderr;
  assert.notEqual(r.status, 0, out);
  assert.doesNotMatch(out, SUCCESS);
});

test("one shard exits 0 without a report: non-zero exit and no success line", (t) => {
  const tools = fakeTools(t, { shards: { "2": "noreport" } });
  const r = runLauncher(tools);
  const out = r.stdout + r.stderr;
  assert.notEqual(r.status, 0, out);
  assert.doesNotMatch(out, SUCCESS);
});

test("one shard reports a different all list: non-zero exit", (t) => {
  const tools = fakeTools(t, { shards: { "2": "badall" } });
  const r = runLauncher(tools);
  const out = r.stdout + r.stderr;
  assert.notEqual(r.status, 0, out);
  assert.doesNotMatch(out, SUCCESS);
});

test("a box that never starts is shown as NO BOX and the run exits non-zero", (t) => {
  const tools = fakeTools(t, { shards: { "2": "nostart" } });
  const r = runLauncher(tools);
  const out = r.stdout + r.stderr;
  assert.notEqual(r.status, 0, out);
  assert.match(out, /NO BOX/, out);
});

test("no box program on PATH at all: NO BOX and a non-zero exit", (t) => {
  const tools = fakeTools(t, {}, { withBox: false });
  const r = runLauncher(tools);
  const out = r.stdout + r.stderr;
  assert.notEqual(r.status, 0, out);
  assert.match(out, /NO BOX/, out);
});

test("a failing shard prints its last lines and the rerun command for that test", (t) => {
  const tools = fakeTools(t, { shards: { "1": "flood" } });
  const r = runLauncher(tools);
  const out = r.stdout + r.stderr;
  assert.notEqual(r.status, 0, out);
  assert.ok(out.includes("line-200"), "the last numbered line is missing");
  assert.ok(!out.includes("line-001"), "the first numbered line should be cut off");
  assert.ok(out.includes("bun run test:ui:box 1173"), out);
});

const inChromium = (tools: Tools) => calls(tools.log).filter((c) => c.cmd.includes("TEST_BROWSER=chromium"));

test("a shard that fails or cannot be set up in Blood Browser runs again in Chromium, and the run says so", (t) => {
  for (const mode of ["flood", "nosetup"] as const) {
    const tools = fakeTools(t, { shards: { "2": mode }, chromium: "ok" });
    const r = runLauncher(tools);
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 0, out);
    assert.match(out, /^ui: 20 of 20 tests ran$/m, out);
    assert.match(out, /^did not pass in Blood Browser, so Chromium decided: shard 2\/7$/m, out);
    if (mode === "flood") assert.ok(out.includes("line-200"), "Blood's last lines are missing");
    const again = inChromium(tools);
    assert.equal(again.length, 1, "only the failed shard runs again");
    assert.ok(again[0]?.cmd.includes("UI_SHARD=2/7"));
  }
});

test("no second run in Chromium when TEST_BROWSER names a browser or there was no box", (t) => {
  const named = fakeTools(t, { shards: { "2": "flood" }, chromium: "ok" });
  assert.notEqual(runLauncher(named, [], { TEST_BROWSER: "blood" }).status, 0);
  assert.equal(inChromium(named).length, 0);
  const noBox = fakeTools(t, { shards: { "2": "nostart" }, chromium: "ok" });
  assert.notEqual(runLauncher(noBox).status, 0);
  assert.equal(inChromium(noBox).length, 0);
});

test("a test line reruns only that test: one box call with UI_LINES, for the line and the line after it", (t) => {
  const L = firstWithPageLine();
  for (const line of [L, L + 1]) {
    const tools = fakeTools(t, {});
    const r = runLauncher(tools, [String(line)]);
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 0, out);
    const cs = calls(tools.log);
    assert.equal(cs.length, 1, "expected one box call for line " + line + ", got " + cs.length);
    assert.ok(cs[0]?.cmd.includes("UI_LINES=" + L), "command lacks UI_LINES=" + L);
    assert.ok(!cs[0]?.cmd.includes("UI_SHARD="), "a line run must not set UI_SHARD");
    assert.doesNotMatch(out, SUCCESS, out);
  }
});

test("a test line that the box reports as ran nothing: non-zero exit", (t) => {
  const L = firstWithPageLine();
  const tools = fakeTools(t, { lines: "empty" });
  const r = runLauncher(tools, [String(L)]);
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
});

test("a line without a test, or a bad argument: non-zero exit, names the argument, no box call", (t) => {
  for (const arg of ["3", "abc"]) {
    const tools = fakeTools(t, {});
    const r = runLauncher(tools, [arg]);
    const out = r.stdout + r.stderr;
    assert.notEqual(r.status, 0, out);
    assert.ok(out.includes(arg), "the message does not name " + arg + ": " + out);
    assert.equal(calls(tools.log).length, 0, "a box was called for argument " + arg);
  }
});

test("tests/ui.ts with a line that has no test, a bad selection, or an impossible shard fails fast and starts no Chrome", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ui-box-flow-chrome-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const marker = join(dir, "chrome-started");
  const chrome = join(dir, "chrome.sh");
  writeFileSync(chrome, "#!/bin/sh\n: > '" + marker + "'\nexit 1\n");
  chmodSync(chrome, 0o755);
  const runs: [string[], Record<string, string>][] = [
    [["3"], {}],
    [["abc"], {}],
    [[], { UI_SHARD: "9/7" }],
  ];
  for (const [args, extra] of runs) {
    const r = spawnSync(process.execPath, [join(REPO, "tests", "ui.ts"), ...args], {
      cwd: REPO,
      encoding: "utf8",
      env: { PATH: SYSTEM_PATH, HOME: dir, CHROME_PATH: chrome, ...extra },
      timeout: 15_000,
    });
    assert.equal(r.error, undefined, "tests/ui.ts " + args.join(" ") + " did not exit within 15 s");
    assert.notEqual(r.status, 0, r.stdout + r.stderr);
    if (args[0] === "3") assert.match(r.stdout + r.stderr, /no test at line 3/);
  }
  assert.equal(existsSync(marker), false, "Chrome was started");
});

test("no secret leaves the Mac: no box command and no launcher output holds a 64-digit hex string", (t) => {
  const tools = fakeTools(t, {});
  const r = runLauncher(tools);
  const out = r.stdout + r.stderr;
  const cmds = calls(tools.log)
    .map((c) => c.cmd)
    .join("\n");
  assert.doesNotMatch(cmds, /[0-9a-f]{64}/i);
  assert.doesNotMatch(out, /[0-9a-f]{64}/i);
});

test("docs name test:ui:box as the way to run tests/ui.ts, and AGENTS.md stays within 8,192 bytes", () => {
  const dev = readFileSync(join(REPO, "docs", "DEVELOPMENT.md"), "utf8");
  const agents = readFileSync(join(REPO, "AGENTS.md"), "utf8");
  assert.ok(dev.includes("test:ui:box"), "docs/DEVELOPMENT.md does not name test:ui:box");
  assert.ok(!dev.includes("has not finished on a box"), "docs/DEVELOPMENT.md still has the old wording");
  assert.ok(agents.includes("test:ui:box"), "AGENTS.md does not name test:ui:box");
  assert.ok(Buffer.byteLength(agents, "utf8") <= 8192, "AGENTS.md is " + Buffer.byteLength(agents, "utf8") + " bytes");
});
