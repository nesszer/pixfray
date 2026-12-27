// Everything a pull request needs, on cloud boxes with one command: ci:box, test:all:box and test:ui:box side by side.
// Usage: bun run ci:all:box        needs a clean tree, so the result is about the commit
// Passes only when all three pass and the files stayed the same. TEST_BROWSER works as in test:all:box.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { BOXES, RUNS, finalLines, type Done, type Run } from "./lib/ci-all-box.ts";

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
const state = () => git("rev-parse", "HEAD") + "\n" + git("status", "--porcelain");

if (git("status", "--porcelain")) {
  console.error("ci:all:box: commit or remove your changes first, so the result is about a commit");
  process.exit(1);
}
const before = state();
const commit = git("rev-parse", "--short", "HEAD");
const began = Date.now();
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
console.log(lines.join("\n"));
process.exitCode = code;
