// Everything a pull request needs, on cloud boxes with one command: ci:box, test:all:box and test:ui:box side by side.
// Usage: bun run ci:all:box        needs a clean tree, so the result is about the commit
// Passes only when all three pass and the files stayed the same. TEST_BROWSER works as in test:all:box.
// The result goes on the commit on GitHub, where main requires a pass. A commit that already passed is not tested again:
// a second run only posts the pass, for a commit that was pushed after its run. A commit with work from someone who has not
// signed the contributor agreement (CLA.md) is posted as a failure.
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BOXES, RUNS, STATUS, finalLines, githubRepo, type Done, type Run } from "./lib/ci-all-box.ts";
import { CLA_REPO, unsigned } from "./lib/cla.ts";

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

const NOT_PUSHED = "not posted: the commit is not on GitHub yet. Push it, then run this again";
const gh = (args: string[]) => spawnSync("gh", args, { encoding: "utf8", timeout: 30_000 });

// Who wrote the commits main doesn't have, and who opened their pull requests. A commit's email can be made up, so both count.
function authors(repo: string): (string | null)[] | string {
  const people: (string | null)[] = [];
  for (const [path, jq] of [
    [`compare/main...${sha}`, "if .total_commits == (.commits | length) then [.commits[].author.login] else error end"],
    [`commits/${sha}/pulls`, "[.[].user.login]"],
  ] as const) {
    const answer = gh(["api", `repos/${repo}/${path}`, "--jq", jq]);
    if (/Not Found|No commit found/i.test(answer.stderr ?? "")) return NOT_PUSHED;
    if (answer.status !== 0) return "not posted, run this again: could not read who wrote the commits";
    // both jq filters above print a list of logins, with null for an author without an account
    people.push(...(JSON.parse(answer.stdout) as (string | null)[]));
  }
  return people;
}

// Puts the result on the commit on GitHub and says how that went. blocked: the tests don't matter, someone has to sign first.
function post(pass: boolean): { line: string; blocked: boolean } {
  const remote = spawnSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).stdout;
  const repo = githubRepo(remote);
  if (!repo) return { line: "not posted: origin is not on GitHub", blocked: false };
  let missing: string[] = [];
  if (pass && repo.toLowerCase() === CLA_REPO) {
    const people = authors(repo);
    if (typeof people === "string") return { line: people, blocked: false };
    missing = unsigned(people, readFileSync("docs/CLA_SIGNATURES.md", "utf8"));
  }
  const blocked = missing.length > 0;
  const fields = [
    "state=" + (pass && !blocked ? "success" : "failure"),
    "context=" + STATUS,
    "description=" + (blocked ? "Contributor agreement not signed, see CLA.md" : "bun run ci:all:box"),
  ];
  const args = ["api", "--silent", `repos/${repo}/statuses/${sha}`, ...fields.flatMap((field) => ["-f", field])];
  const answer = gh(args);
  const why = blocked ? "; not signed (CLA.md): " + missing.join(", ") : "";
  if (answer.status === 0) return { line: `posted to GitHub as "${STATUS}"` + why, blocked };
  if (/No commit found/i.test(answer.stderr ?? "")) return { line: NOT_PUSHED + (pass ? " (no retest)" : ""), blocked };
  return { line: "not posted, run this again: " + (answer.error?.message ?? answer.stderr.trim()) + why, blocked };
}
const SIGN_FIRST = `ci:all:box: ${commit} FAILED: the contributor agreement is not signed`;

// One empty file per commit that passed, next to the git hooks' records, which are deleted after 14 days.
const passed = join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), "pixfray-passes", "ci-all-" + sha);
if (existsSync(passed)) {
  const { line, blocked } = post(true);
  console.log(line);
  console.log(blocked ? SIGN_FIRST : `ci:all:box: ${commit} passed in an earlier run`);
  process.exit(blocked ? 1 : 0);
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
const { line, blocked } = post(code === 0);
lines.splice(-1, blocked ? 1 : 0, line, ...(blocked ? [SIGN_FIRST] : [])); // the last line stays the one for the pull request
console.log(lines.join("\n"));
process.exitCode = blocked ? 1 : code;
