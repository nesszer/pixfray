// The cloud-box run of the test suite: the jobs, the remote command for each, the verdict and the summary. Pure: no
// process or file access here (scripts/test-box.ts does that).
import { browserEnv, setupLine, type BoxBrowser } from "./box-browser.ts";
import { BOX_PRELUDE, STARTED } from "./check-box.ts";

// fallback: the job may run again in Chromium when it does not pass in Blood Browser.
export type Job = { name: string; command: string; browser: boolean; fallback: boolean };
export type Verdict = "PASS" | "FAIL" | "NO BOX";
export type Row = { name: string; status: Verdict; seconds: number };

// The test jobs, one box each, in this order. Each is the names scripts/test-all.ts runs in that job. browser-match and
// e2e-local are the slowest, so each has a box of its own. Only the job whose tests read the build output builds (the
// others set noBuild in scripts/test-all.ts). tests/ui.ts is not here: scripts/ui-box.ts splits it over its own boxes.
const TEST_JOBS = [
  "e2e-local",
  "dev-ui arena-browser",
  "browser-match",
  "smoke encode-failures",
  "build-versions upload-workerd overlay-gpu-restart shaders twitch-loop",
];
// Six jobs: the test jobs, then the checks.
export const JOBS: Job[] = [
  ...TEST_JOBS.map((names) => ({
    name: names.split(" ").join(", "),
    command: `node scripts/test-all.ts ${names}`,
    browser: true,
    // browser-match compares the two browsers, and a run with TEST_BROWSER=chromium skips it
    fallback: names !== "browser-match",
  })),
  { name: "check", command: "bun run check", browser: false, fallback: false },
];

// Writes a throwaway .dev.vars on the box. Two different random secrets, prints nothing.
const SCRIPT =
  'const c=require("node:crypto");const h=()=>c.randomBytes(32).toString("hex");' +
  'const v=["AUTH_SECRET="+h(),"INTERNAL_SECRET="+h(),"TWITCH_CLIENT_ID=local-dev-client-id","TWITCH_CLIENT_SECRET=local-dev-client-secret"];' +
  'require("node:fs").writeFileSync(".dev.vars",v.map((x)=>x+String.fromCharCode(10)).join(""))';
export const DEV_VARS_LINE = "node -e '" + SCRIPT + "'";

// The whole remote command for one job: setup, the .dev.vars line, the start marker, then the job under a time limit.
// The rm: a box can keep an old build, or start from a saved copy that has one, and that would hide a test that needs
// a build it did not make. It also drops the local test server's state (scripts/test-all.ts), or the daily limits of
// earlier runs on the same box would fail e2e-local.
export function jobRemote(job: Job, browser: BoxBrowser): string {
  return [
    ...BOX_PRELUDE,
    DEV_VARS_LINE,
    ...(job.browser ? [setupLine(browser)] : []),
    "rm -rf .cloudflare/output .cloudflare/e2e-state",
    "echo " + STARTED,
    "timeout 480 " + (job.browser ? "env " + browserEnv(browser) + " " : "") + job.command,
  ].join("\n");
}

// PASS only when the box started the job and it exited 0. A box that never started it, or exited 125 or 4, is NO BOX.
export function jobVerdict(output: string, status: number | null): Verdict {
  if (!output.split(/\r?\n/).includes(STARTED)) return "NO BOX";
  if (status === null || status === 125 || status === 4) return "NO BOX";
  return status === 0 ? "PASS" : "FAIL";
}

// The summary lines and the exit code: 0 only when every job is PASS.
export function summary(rows: Row[]): { text: string; code: number } {
  const lines = ["=== summary", ...rows.map((r) => r.status.padEnd(7) + r.name.padEnd(84) + r.seconds + " s")];
  lines.push("not covered: ui. Run it with bun run test:ui:box.");
  return { text: lines.join("\n"), code: rows.every((r) => r.status === "PASS") ? 0 : 1 };
}
