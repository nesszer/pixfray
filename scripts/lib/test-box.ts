// The cloud-box run of the test suite: the jobs, the remote command for each, the verdict and the summary. Pure: no
// process or file access here (scripts/test-box.ts does that).
import { BOX_PRELUDE, STARTED } from "./check-box.ts";

export type Job = { name: string; command: string };
export type Verdict = "PASS" | "FAIL" | "NO BOX";
export type Row = { name: string; status: Verdict; seconds: number };

// The test jobs, one box each, in this order. Each is the names scripts/test-all.ts runs in that job. e2e-local is the
// slowest, so the others are grouped to end before it. Only the job whose tests read the build output builds (the
// others set noBuild in scripts/test-all.ts). tests/ui.ts is not here: it did not finish within 280 s on a box.
const TEST_JOBS = [
  "e2e-local",
  "dev-ui arena-browser",
  "encode-failures",
  "smoke",
  "build-versions upload-workerd overlay-gpu-restart shaders",
];
// Six jobs: the test jobs, then the checks.
export const JOBS: Job[] = [
  ...TEST_JOBS.map((names) => ({ name: names.split(" ").join(", "), command: `node scripts/test-all.ts ${names}` })),
  { name: "check", command: "bun run check" },
];

// Writes a throwaway .dev.vars on the box. Two different random secrets, prints nothing.
const SCRIPT =
  'const c=require("node:crypto");const h=()=>c.randomBytes(32).toString("hex");' +
  'const v=["AUTH_SECRET="+h(),"INTERNAL_SECRET="+h(),"TWITCH_CLIENT_ID=local-dev-client-id","TWITCH_CLIENT_SECRET=local-dev-client-secret"];' +
  'require("node:fs").writeFileSync(".dev.vars",v.map((x)=>x+String.fromCharCode(10)).join(""))';
export const DEV_VARS_LINE = "node -e '" + SCRIPT + "'";

// The whole remote command for one job: setup, the .dev.vars line, the start marker, then the job under a time limit.
// The rm: a box can keep an old build, or start from a saved copy that has one, and that would hide a test that needs
// a build it did not make.
export function jobRemote(job: Job): string {
  return [
    ...BOX_PRELUDE,
    DEV_VARS_LINE,
    "rm -rf .cloudflare/output",
    "echo " + STARTED,
    "timeout 480 " + job.command,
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
  const lines = ["=== summary", ...rows.map((r) => r.status.padEnd(7) + r.name.padEnd(62) + r.seconds + " s")];
  lines.push(
    "not covered: ui. node tests/ui.ts still has to run on this machine: node scripts/test-all.ts ui builds, starts the server and runs it.",
  );
  return { text: lines.join("\n"), code: rows.every((r) => r.status === "PASS") ? 0 : 1 };
}
