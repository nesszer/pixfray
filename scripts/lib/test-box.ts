// The cloud-box run of the test suite: the jobs, the remote command for each, the verdict and the summary. Pure: no
// process or file access here (scripts/test-box.ts does that).
import { BOX_PRELUDE, STARTED } from "./check-box.ts";

export type Job = { name: string; command: string };
export type Verdict = "PASS" | "FAIL" | "NO BOX";
export type Row = { name: string; status: Verdict; seconds: number };

// Tests that need the seeded server start it on their own box (scripts/test-all.ts <name>).
const SERVED = ["e2e-local", "dev-ui", "smoke", "arena-browser", "overlay-gpu-restart", "shaders encode-failures"];
// Exactly 8 jobs. tests/ui.ts is not here: it did not finish within 280 s on a box.
export const JOBS: Job[] = [
  { name: "check", command: "bun run check" },
  { name: "build-versions, upload-workerd", command: "node scripts/test-all.ts build-versions upload-workerd" },
  ...SERVED.map((name) => ({ name, command: `node scripts/test-all.ts ${name}` })),
];

// Writes a throwaway .dev.vars on the box. Two different random secrets, prints nothing.
const SCRIPT =
  'const c=require("node:crypto");const h=()=>c.randomBytes(32).toString("hex");' +
  'const v=["AUTH_SECRET="+h(),"INTERNAL_SECRET="+h(),"TWITCH_CLIENT_ID=local-dev-client-id","TWITCH_CLIENT_SECRET=local-dev-client-secret"];' +
  'require("node:fs").writeFileSync(".dev.vars",v.map((x)=>x+String.fromCharCode(10)).join(""))';
export const DEV_VARS_LINE = "node -e '" + SCRIPT + "'";

// The whole remote command for one job: setup, the .dev.vars line, the start marker, then the job under a time limit.
export function jobRemote(job: Job): string {
  return [...BOX_PRELUDE, DEV_VARS_LINE, "echo " + STARTED, "timeout 480 " + job.command].join("\n");
}

// PASS only when the box started the job and it exited 0. A box that never started it, or exited 125 or 4, is NO BOX.
export function jobVerdict(output: string, status: number | null): Verdict {
  if (!output.split(/\r?\n/).includes(STARTED)) return "NO BOX";
  if (status === null || status === 125 || status === 4) return "NO BOX";
  return status === 0 ? "PASS" : "FAIL";
}

// The summary lines and the exit code: 0 only when every job is PASS.
export function summary(rows: Row[]): { text: string; code: number } {
  const lines = ["=== summary", ...rows.map((r) => r.status.padEnd(7) + r.name.padEnd(32) + r.seconds + " s")];
  lines.push(
    "not covered: ui. node tests/ui.ts still has to run on this machine: node scripts/test-all.ts ui builds, starts the server and runs it.",
  );
  return { text: lines.join("\n"), code: rows.every((r) => r.status === "PASS") ? 0 : 1 };
}
