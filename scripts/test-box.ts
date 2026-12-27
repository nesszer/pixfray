// Runs the test suite on cloud boxes: one box per job (scripts/lib/test-box.ts), at most 8 at once, with one summary.
// Usage: bun run test:all:box      in Blood Browser, and a job that does not pass runs again in Chromium
//        --no-check leaves the check job out (scripts/ci-all-box.ts, where ci:box runs it)
//        TEST_BROWSER=chromium or TEST_BROWSER=blood in front uses only that browser
// A box that cannot start its job (no `box` command, or it never printed the start line) is NO BOX and fails the run.
// Nothing runs on this machine. tests/ui.ts is not covered: run `node scripts/test-all.ts ui` here.
import { spawn, type ChildProcess } from "node:child_process";
import { fallbackNote, fallsBack, readBrowser, type BoxBrowser } from "./lib/box-browser.ts";
import { JOBS, jobRemote, jobVerdict, summary, type Job, type Row, type Verdict } from "./lib/test-box.ts";

const LIMIT = 8;
const jobs = process.argv.includes("--no-check") ? JOBS.filter((job) => job.name !== "check") : JOBS;
const browser = readBrowser(process.env.TEST_BROWSER);
console.log("browser: " + browser);
type Result = Row & { output: string; code: number | null };
const children = new Set<ChildProcess>();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    for (const child of children) child.kill();
    process.exit(130);
  });
}

const ranAgain: string[] = [];
async function runJob(job: Job): Promise<Result> {
  const first = await startJob(job, job.name, browser);
  if (!job.fallback || !fallsBack(process.env.TEST_BROWSER, first.status === "PASS", first.code)) return first;
  ranAgain.push(job.name);
  printFailure(first);
  return startJob(job, job.name + " Chromium", "chromium");
}

function printFailure(result: Result) {
  console.log("=== " + result.name + ": last lines");
  console.log(result.output.trimEnd().split("\n").slice(-25).join("\n"));
}

function startJob(job: Job, name: string, browser: BoxBrowser): Promise<Result> {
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
      resolve({ name, status, seconds, output, code });
    };
    let child: ChildProcess;
    try {
      child = spawn("box", ["run", jobRemote(job, browser)], { stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      output += String(error);
      finish(null);
      return;
    }
    children.add(child);
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    // A missing box command is an error event (no shell, so no fallback to running the test here).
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

const queue = jobs.slice();
const done: Result[] = [];
async function worker() {
  for (let job = queue.shift(); job; job = queue.shift()) done.push(await runJob(job));
}
await Promise.all(Array.from({ length: Math.min(LIMIT, jobs.length) }, worker));

for (const result of done) if (result.status !== "PASS") printFailure(result);
const { text, code } = summary(done);
console.log(text);
if (ranAgain.length > 0) console.log(fallbackNote(ranAgain));
process.exitCode = code;
