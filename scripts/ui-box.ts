// Runs tests/ui.ts on cloud boxes: 7 shards, one box each, and proves that every test ran exactly once. With line
// numbers it runs only the tests at those lines, on one box.
// Usage: bun run test:ui:box          every test
//        bun run test:ui:box <line>   the test whose withPage call is on that line of tests/ui.ts, or holds it
//        They run in Blood Browser, and a box that does not pass runs again in Chromium. TEST_BROWSER=chromium or
//        TEST_BROWSER=blood in front of either uses only that browser
// A box that cannot start its shard (no `box` command, or it never printed the start line) is NO BOX and fails the run.
// Nothing runs on this machine.
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SHARDS,
  chooseLines,
  coverage,
  linesRun,
  missedLines,
  readReport,
  rerunLines,
  shardRun,
  uiSummary,
  wrongSeconds,
} from "./lib/ui-box.ts";
import { fallbackNote, fallsBack, readBrowser, type BoxBrowser } from "./lib/box-browser.ts";
import { jobVerdict, type Row, type Verdict } from "./lib/test-box.ts";

type Result = Row & { output: string; code: number | null; browser: BoxBrowser };
const children = new Set<ChildProcess>();
const began = Date.now();
const browser = readBrowser(process.env.TEST_BROWSER);
console.log("browser: " + browser);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    for (const child of children) child.kill();
    process.exit(130);
  });
}

const ranAgain: string[] = [];
async function runBox(name: string, args: (browser: BoxBrowser) => string[]): Promise<Result> {
  const first = await startBox(name, args(browser), browser);
  if (!fallsBack(process.env.TEST_BROWSER, first.status === "PASS", first.code)) return first;
  ranAgain.push(name);
  printFailures([first]);
  return startBox(name + " Chromium", args("chromium"), "chromium");
}

function startBox(name: string, args: string[], browser: BoxBrowser): Promise<Result> {
  const started = Date.now();
  return new Promise((resolve) => {
    let output = "";
    let settled = false;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      const seconds = Math.round((Date.now() - started) / 1000);
      const status: Verdict = jobVerdict(output, code);
      console.log(status.padEnd(7) + " " + name + " " + seconds + " s");
      resolve({ name, status, seconds, output, code, browser });
    };
    let child: ChildProcess;
    try {
      child = spawn("box", args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      output += String(error);
      finish(null);
      return;
    }
    children.add(child);
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    // A missing box command is an error event (no shell, so no fallback to running the tests here).
    child.on("error", (error) => {
      output += "\n" + error.message;
      children.delete(child);
      finish(null);
    });
    child.on("close", (code) => {
      children.delete(child);
      finish(code);
    });
  });
}

// The last lines of every box that did not pass.
function printFailures(results: Result[]) {
  for (const result of results) {
    if (result.status === "PASS") continue;
    console.log("=== " + result.name + ": last lines");
    console.log(result.output.trimEnd().split("\n").slice(-40).join("\n"));
  }
}

function printReruns(results: Result[]) {
  for (const line of rerunLines(results.map((r) => r.output).join("\n")))
    console.log("Rerun only this test: bun run test:ui:box " + line);
}

async function runLines(starts: number[]) {
  const result = await runBox("line " + starts.join(", "), (b) => linesRun(starts, b));
  printFailures([result]);
  const report = readReport(result.output);
  const pass = result.status === "PASS" && report !== null && missedLines(starts, report).length === 0;
  if (pass) console.log(`ui: ${report.ran.length} test(s) at line ${starts.join(", ")} ran, not the whole suite`);
  else console.log(`ui: FAILED, the tests at line ${starts.join(", ")} did not all pass`);
  if (!pass) printReruns([result]);
  return pass ? 0 : 1;
}

async function runAll() {
  const results = await Promise.all(
    Array.from({ length: SHARDS }, (_, i) => runBox(`shard ${i + 1}/${SHARDS}`, (b) => shardRun(i + 1, b))),
  );
  printFailures(results);
  const { text, code } = uiSummary(results, coverage(results.map((r) => readReport(r.output))));
  console.log(text);
  // the numbers are for Blood Browser
  const blood = results.filter((r) => r.browser === "blood");
  for (const line of wrongSeconds(blood.map((r) => r.output).join("\n"))) console.log(line);
  printReruns(results.filter((r) => r.status !== "PASS"));
  return code;
}

let starts: number[] = [];
try {
  starts = chooseLines(process.argv.slice(2), readFileSync(join(import.meta.dirname, "..", "tests", "ui.ts"), "utf8"));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(2);
}
const code = await (starts.length > 0 ? runLines(starts) : runAll());
if (ranAgain.length > 0) console.log(fallbackNote(ranAgain));
console.log("total " + Math.round((Date.now() - began) / 1000) + " s");
process.exitCode = code;
