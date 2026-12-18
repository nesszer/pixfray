// Local deploy wrapper around `bunx cf deploy` (docs/LIVE_FIX.md "How releases work today"):
//   node scripts/deploy.ts [--mode test] [--force] [--dry-run] [--message M] [--profile P]
// It refuses a dirty tree, tags the version `main-<sha7>` (or `branch-<sha7>`), and refuses when a live version's
// commit is not an ancestor of HEAD, so a deploy never silently undoes another session's work; --force overrides
// that and the production-from-main rule, never the dirty tree. It never passes --secrets-file and never runs
// wrangler. Worker names and origins come from site.config.js; pure helpers live in scripts/lib/deploy.ts.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { readFileSync } from "node:fs";
import site from "../site.config.js";
import {
  ancestry,
  branchRefusal,
  decide,
  defaultMessage,
  deployArgs,
  deployTag,
  dirtyFiles,
  liveCommit,
  parseDeployArgs,
  parseDeployments,
  parseVersion,
  type DeployOpts,
  type Git,
} from "./lib/deploy.ts";

const root = path.resolve(import.meta.dirname, "..");
const run = (cmd: string, args: string[]) => {
  const r = spawnSync(cmd, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
};
const git: Git = (args) => run("git", args);
function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
// `bunx cf ...` JSON output; its stderr is passed on only on failure (cf prints no tokens there).
function cfJson(args: string[]): string {
  const r = run("bunx", ["cf", ...args]);
  if (r.status !== 0) fail(`bunx cf ${args.join(" ")} failed (${r.status}):\n${r.stderr.trim()}`);
  return r.stdout;
}

function options(): DeployOpts {
  try {
    return parseDeployArgs(process.argv.slice(2), process.env);
  } catch (error) {
    fail(String(error instanceof Error ? error.message : error));
  }
}
const opts = options();
const worker = site.workers[opts.mode],
  origin = site.origins[opts.mode];
const label = opts.mode === "test" ? "staging" : "production";

// 1. a clean tree: tracked changes and untracked files that are not ignored would both reach the build
const dirty = dirtyFiles(git(["status", "--porcelain"]).stdout);
if (dirty.length) fail(`refusing: the tree has changes that would reach the build:\n  ${dirty.join("\n  ")}`);

// 2. HEAD and its tag
// A failed fetch (offline, no access) leaves local refs: a stale origin/main can only make the guard stricter
// (production refuses, staging tags branch-, a live commit git lacks refuses), so it warns and goes on.
if (git(["fetch", "--quiet", "origin"]).status !== 0)
  console.warn("warning: git fetch origin failed; using local refs (origin/main and commits may be stale)");
const head = git(["rev-parse", "HEAD"]).stdout.trim();
const onMain = git(["merge-base", "--is-ancestor", "HEAD", "origin/main"]).status === 0;
const tag = deployTag(head, onMain);
const version: string = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
const message = opts.message || defaultMessage(opts.mode, tag, version);
const notMain = branchRefusal(opts.mode, onMain, opts.force);
if (notMain) fail(notMain);
console.log(`${label} ${worker}: HEAD ${head} (${version}), tag ${tag}`);

// 3. what is live, per version in the current deployment
async function healthCommit(): Promise<string> {
  try {
    const r = await fetch(origin + "/api/health", { signal: AbortSignal.timeout(10_000) });
    const body: unknown = await r.json();
    return typeof body === "object" && body && "commit" in body && typeof body.commit === "string" ? body.commit : "";
  } catch {
    return "";
  }
}
const profile = ["--profile", opts.profile];
const deployment = parseDeployments(
  cfJson([...profile, "workers", "deployments", "list", "--worker", worker, "--per-page", "1"]),
);
const health = await healthCommit();
const live = (deployment?.versions || []).map((split) => {
  const info = parseVersion(cfJson([...profile, "workers", "versions", "get", split.versionId, "--worker-id", worker]));
  const commit = liveCommit(split, info, health, git);
  return { ...commit, ...ancestry(git, commit.commit, head) }; // a -dirty build is never an ancestor
});
if (!deployment) console.log("no live deployment yet");
for (const v of live)
  console.log(
    `live ${v.versionId} ${v.percentage}%: ${v.commit || "unknown commit"} (from ${v.source}), "${v.message}"`,
  );

// 4. the guard
const decision = decide(live, head, opts.force);
for (const line of decision.lines) (decision.go ? console.warn : console.error)(line);
if (!decision.go) process.exit(1);

// 5. deploy
const args = deployArgs(opts, tag, message);
if (opts.dryRun) {
  console.log(`dry run: would run bunx ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")}`);
  process.exit(0);
}
const deployed = spawnSync("bunx", args, { cwd: root, stdio: "inherit" });
if (deployed.status !== 0) fail(`bunx cf deploy failed (${deployed.status})`);

// 6. wait for the site to report HEAD
const until = Date.now() + 60_000;
for (;;) {
  const now = await healthCommit();
  if (now === head) {
    console.log(`${origin}/api/health reports ${head} (${version})`);
    break;
  }
  if (Date.now() > until) fail(`${origin}/api/health still reports ${now || "no commit"} after 60 s, not ${head}`);
  await new Promise((resolve) => setTimeout(resolve, 3000));
}
