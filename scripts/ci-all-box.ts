// Everything a pull request needs, on cloud boxes with one command: ci:box, test:all:box and test:ui:box side by side.
// Usage: bun run ci:all:box        needs a clean tree, so the result is about the commit
// Passes only when all three pass and the files stayed the same. TEST_BROWSER works as in test:all:box.
// The result goes on the commit on GitHub, where main requires a pass. A commit that already passed is not tested again:
// a second run only posts the pass, for a commit that was pushed after its run.
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BOXES, RUNS, STATUS, finalLines, githubRepo, type Done, type Run } from "./lib/ci-all-box.ts";

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
const state = () => git("rev-parse", "HEAD") + "\n" + git("status", "--porcelain");

if (git("status", "--porcelain")) {
  console.error("ci:all:box: commit or remove your changes first, so the result is about a commit");
  process.exit(1);
}
const before = state();
const commit = git("rev-parse", "--short", "HEAD");
const sha = git("rev-parse", "HEAD");
const began = Date.now();

// Puts the result on the commit on GitHub and says how that went. The run's own result doesn't depend on it.
function post(pass: boolean): string {
  const remote = spawnSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).stdout;
  const repo = githubRepo(remote);
  if (!repo) return "not posted: origin is not on GitHub";
  const fields = ["state=" + (pass ? "success" : "failure"), "context=" + STATUS, "description=bun run ci:all:box"];
  const args = ["api", "--silent", `repos/${repo}/statuses/${sha}`, ...fields.flatMap((field) => ["-f", field])];
  const gh = spawnSync("gh", args, { encoding: "utf8", timeout: 30_000 });
  if (gh.status === 0) return `posted to GitHub as "${STATUS}"`;
  if (/No commit found/i.test(gh.stderr ?? ""))
    return "not posted: the commit is not on GitHub yet. Push it, then run this again" + (pass ? " (no retest)" : "");
  return "not posted, run this again: " + (gh.error?.message ?? gh.stderr.trim());
}

// One empty file per commit that passed, next to the git hooks' records, which are deleted after 14 days.
const passed = join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), "pixfray-passes", "ci-all-" + sha);
if (existsSync(passed)) {
  console.log(post(true));
  console.log(`ci:all:box: ${commit} passed in an earlier run`);
  process.exit(0);
}
const children = new Set<ChildProcess>();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    for (const child of children) child.kill();
    process.exit(130);
  });
}

// One of the three commands. Its output is held until it ends, so the three don't mix.
function start(run: Run): Promise<Done> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(import.meta.dirname, run.script), ...run.args], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, BOX_SLOTS: String(BOXES) },
    });
    children.add(child);
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.on("close", (code) => {
      children.delete(child);
      console.log("=== " + run.name + "\n" + output.trimEnd() + "\n");
      resolve({ name: run.name, output, code });
    });
  });
}

const done = await Promise.all(RUNS.map(start));
const seconds = Math.round((Date.now() - began) / 1000);
const { lines, code } = finalLines(commit, done, state() !== before, seconds);
if (code === 0) {
  try {
    mkdirSync(dirname(passed), { recursive: true });
    writeFileSync(passed, "");
  } catch {
    // no record: a second run tests again
  }
}
lines.splice(-1, 0, post(code === 0)); // the last line stays the one for the pull request
console.log(lines.join("\n"));
process.exitCode = code;
