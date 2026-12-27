// scripts/lib/deploy.ts: the local deploy wrapper's rules (scripts/deploy.ts, docs/LIVE_FIX.md).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ancestry,
  branchRefusal,
  decide,
  defaultMessage,
  deployArgs,
  deployTag,
  dirtyFiles,
  FETCH_TIMEOUT_MS,
  fetchOrigin,
  liveCommit,
  localRefusal,
  parseDeployArgs,
  parseDeployments,
  parseVersion,
  shaFromTag,
  type Ancestry,
  type Git,
  type LiveCommit,
  type Runner,
} from "../scripts/lib/deploy.ts";

const A = "45dcb99e31a6e10840204dd5342d9aa7521f9bf0";
const B = "3c2652a0000000000000000000000000000000aa";

// The real shapes, recorded from `bunx cf --profile ness workers deployments list --worker nesszerra-mini-chat-test
// --per-page 1` and `workers versions get b27b9bb9-... --worker-id nesszerra-mini-chat-test` (trimmed).
const DEPLOYMENTS = JSON.stringify({
  deployments: [
    {
      id: "ff011ae4-cd13-4824-9f62-a9873afd36e0",
      source: "cf_cli",
      strategy: "percentage",
      author_email: "someone@example.com",
      annotations: { "workers/message": "staging: main 45dcb99 (0.18.14)", "workers/triggered_by": "upload" },
      versions: [{ version_id: "b27b9bb9-aeb3-4227-ba1e-e8d430991b22", percentage: 100 }],
      created_on: "2026-12-18T07:50:14.487868Z",
    },
  ],
});
const versionJson = (env: object, tag = "main-45dcb99", bindings: object[] = []) =>
  JSON.stringify({
    id: "b27b9bb9-aeb3-4227-ba1e-e8d430991b22",
    number: 305,
    annotations: {
      "workers/message": "staging: main 45dcb99 (0.18.14)",
      "workers/tag": tag,
      "workers/triggered_by": "upload",
    },
    bindings,
    env: { AUTH_SECRET: { type: "secret_text" }, PUBLIC_ORIGIN: { type: "plain_text", text: "https://x" }, ...env },
  });

test("arguments: mode, flags, message and the profile default", () => {
  assert.deepEqual(parseDeployArgs([]), {
    mode: "production",
    force: false,
    dryRun: false,
    message: "",
    profile: "ness",
  });
  assert.deepEqual(parseDeployArgs(["--mode", "test", "--force", "--dry-run", "--message", "hi there"]), {
    mode: "test",
    force: true,
    dryRun: true,
    message: "hi there",
    profile: "ness",
  });
  assert.equal(parseDeployArgs([], { CF_PROFILE: "other" }).profile, "other");
  assert.equal(parseDeployArgs(["--profile", "mine"], { CF_PROFILE: "other" }).profile, "mine");
  assert.throws(() => parseDeployArgs(["--mode", "staging"]), /--mode is test or production/);
  assert.throws(() => parseDeployArgs(["--mode"]), /needs a value/);
  assert.throws(() => parseDeployArgs(["--message", "--force"]), /needs a value/);
  assert.throws(() => parseDeployArgs(["--secrets-file", "x"]), /unknown argument/);
  assert.throws(() => parseDeployArgs(["--profile", "a b"]), /profile name/);
});

test("a tracked change or an untracked, not ignored file makes the tree dirty", () => {
  assert.deepEqual(dirtyFiles(""), []);
  assert.deepEqual(dirtyFiles("\n"), []);
  assert.deepEqual(dirtyFiles(" M server/worker.ts\n?? notes.txt\nA  scripts/new.ts\n"), [
    "server/worker.ts",
    "notes.txt",
    "scripts/new.ts",
  ]);
});

test("tags: main-<sha7> on origin/main, branch-<sha7> otherwise, within 25 characters", () => {
  assert.equal(deployTag(A, true), "main-45dcb99");
  assert.equal(deployTag(A, false), "branch-45dcb99");
  assert.ok(deployTag(A, false).length <= 25);
  assert.throws(() => deployTag("45dcb99", true), /not a commit sha/);
  assert.equal(shaFromTag("main-45dcb99"), "45dcb99");
  assert.equal(shaFromTag("branch-45dcb99"), "45dcb99");
  assert.equal(shaFromTag("gh-45dcb99"), "");
  assert.equal(shaFromTag("main-xyz"), "");
});

test("the deploy command is bunx cf deploy with the tag and message, never a secrets file", () => {
  const tag = deployTag(A, true);
  const message = defaultMessage("test", tag, "0.18.14");
  assert.equal(message, "staging: main 45dcb99 (0.18.14)");
  assert.equal(defaultMessage("production", tag, "0.18.14"), "production: main 45dcb99 (0.18.14)");
  assert.deepEqual(deployArgs({ mode: "test", profile: "ness" }, tag, message), [
    "cf",
    "--profile",
    "ness",
    "deploy",
    "--mode",
    "test",
    "--tag",
    "main-45dcb99",
    "--message",
    message,
  ]);
  const prod = deployArgs({ mode: "production", profile: "ness" }, tag, "m");
  assert.ok(!prod.includes("--mode") && !prod.includes("--secrets-file") && !prod.includes("wrangler"));
});

test("production deploys only commits on origin/main unless --force; staging takes branches", () => {
  assert.match(branchRefusal("production", false, false), /origin\/main only/);
  assert.equal(branchRefusal("production", false, true), "");
  assert.equal(branchRefusal("production", true, false), "");
  assert.equal(branchRefusal("test", false, false), "");
});

// Before this, only `rollout start` refused pending fragments, so `bun run deploy:prod` from a main with merged PRs but
// no release cut shipped an unbumped version (review 2026-12-18-224806, issue 1).
test("the full deploy's local checks: a dirty tree, then pending fragments on production, neither forceable", () => {
  assert.match(localRefusal("production", "", ["gradual-rollout.md"]), /changes\/ still has 1 fragment.*release:cut/);
  assert.equal(localRefusal("test", "", ["gradual-rollout.md"]), "");
  assert.equal(localRefusal("production", "", []), "");
  assert.match(
    localRefusal("production", " M server/worker.ts\n", ["a.md"]),
    /tree has changes[\s\S]*server\/worker\.ts/,
  );
  // the wrapper's guard (run by the full deploy and by rollout start) is where the check runs, before any network call
  const source = readFileSync("scripts/deploy.ts", "utf8");
  const guard = /async function guard\([\s\S]*?\n}\n/.exec(source)?.[0] || "";
  assert.match(guard, /localRefusal\(\s*opts\.mode,[\s\S]*pendingFragments\(/);
  assert.ok(guard.indexOf("localRefusal(") < guard.indexOf("fetchOrigin("), "local checks come before the fetch");
  assert.match(/async function fullDeploy\([\s\S]*?\n}\n/.exec(source)?.[0] || "", /await guard\(opts\)/);
});

// Git asks for credentials on /dev/tty, not stdin, so the fetch must fail instead of waiting on a prompt (issue 5).
test("the origin fetch can't prompt and has a time limit", () => {
  const calls: Parameters<Runner>[] = [];
  const ok: Runner = (...args) => (calls.push(args), { status: 0 });
  assert.equal(fetchOrigin(ok, { PATH: "/bin", GIT_TERMINAL_PROMPT: "1" }), true);
  const [cmd, args, o] = calls[0] ?? [];
  assert.equal(cmd, "git");
  assert.deepEqual(args, ["fetch", "--quiet", "origin"]);
  assert.equal(o?.env.GIT_TERMINAL_PROMPT, "0");
  assert.equal(o?.env.GCM_INTERACTIVE, "never");
  assert.equal(o?.env.PATH, "/bin");
  assert.equal(o?.timeoutMs, FETCH_TIMEOUT_MS);
  assert.ok(FETCH_TIMEOUT_MS > 0 && FETCH_TIMEOUT_MS <= 60_000);
  // a timed-out fetch (spawnSync status null) counts as failed, so the guard warns and uses local refs
  assert.equal(
    fetchOrigin(() => ({ status: null }), {}),
    false,
  );
  assert.equal(
    fetchOrigin(() => ({ status: 128 }), {}),
    false,
  );
});

test("reads the deployments list and versions get output shapes", () => {
  assert.deepEqual(parseDeployments(DEPLOYMENTS), {
    id: "ff011ae4-cd13-4824-9f62-a9873afd36e0",
    message: "staging: main 45dcb99 (0.18.14)",
    versions: [{ versionId: "b27b9bb9-aeb3-4227-ba1e-e8d430991b22", percentage: 100 }],
  });
  assert.equal(parseDeployments(JSON.stringify({ deployments: [] })), null);
  assert.throws(() => parseDeployments("{}"), /no deployments array/);
  assert.throws(() => parseDeployments(JSON.stringify({ deployments: [{ versions: [{}] }] })), /version split/);
  // before this change: no BUILD_COMMIT binding
  assert.deepEqual(parseVersion(versionJson({})), {
    id: "b27b9bb9-aeb3-4227-ba1e-e8d430991b22",
    commit: "",
    tag: "main-45dcb99",
    message: "staging: main 45dcb99 (0.18.14)",
  });
  assert.equal(parseVersion(versionJson({ BUILD_COMMIT: { type: "plain_text", text: A } })).commit, A);
  assert.equal(parseVersion(versionJson({}, "", [{ name: "BUILD_COMMIT", type: "plain_text", text: B }])).commit, B);
  assert.throws(() => parseVersion("[]"), /unreadable version/);
});

const split = { versionId: "v1", percentage: 100 };
const noGit: Git = () => ({ status: 1, stdout: "" });

test("a live version's commit: binding, then health for a whole deployment, then its tag, else unknown", () => {
  const known: Git = (args) =>
    args[0] === "rev-parse" && args[3] === "45dcb99^{commit}" ? { status: 0, stdout: A + "\n" } : noGit(args);
  const bound = parseVersion(versionJson({ BUILD_COMMIT: { type: "plain_text", text: B } }));
  assert.deepEqual(
    [liveCommit(split, bound, A, known).commit, liveCommit(split, bound, A, known).source],
    [B, "binding"],
  );
  const old = parseVersion(versionJson({}));
  assert.equal(liveCommit(split, old, B, known).source, "health");
  // in a split, /api/health may come from the other version, so it is not used
  const tenth = liveCommit({ versionId: "v1", percentage: 10 }, old, B, known);
  assert.deepEqual([tenth.commit, tenth.source], [A, "tag"]);
  assert.equal(liveCommit(split, old, "unknown", known).source, "tag");
  assert.deepEqual(liveCommit(split, old, "", noGit), {
    versionId: "v1",
    percentage: 100,
    message: "staging: main 45dcb99 (0.18.14)",
    commit: "",
    source: "unknown",
  });
  assert.equal(liveCommit(split, parseVersion(versionJson({}, "gh-1234567")), "", known).source, "unknown");
});

const live = (commit: string, ancestor: boolean, undone: string[] = [], percentage = 100): LiveCommit & Ancestry => ({
  versionId: "v-" + (commit.slice(0, 4) || "none"),
  percentage,
  message: "m",
  commit,
  source: commit ? "binding" : "unknown",
  ancestor,
  undone,
});

test("the guard: ancestors go, anything else refuses unless --force", () => {
  assert.deepEqual(decide([live(A, true)], B, false), { go: true, lines: [] });
  assert.deepEqual(decide([], B, false), { go: true, lines: [] }); // first deploy of a Worker
  const refused = decide([live(A, false, ["45dcb99 fix: theirs"])], B, false);
  assert.equal(refused.go, false);
  assert.match(refused.lines.join("\n"), new RegExp(`${A}, which is not an ancestor of HEAD ${B}`));
  assert.match(refused.lines.join("\n"), /would undo:\n {4}45dcb99 fix: theirs/);
  assert.match(refused.lines.at(-1) || "", /refusing.*--force/);
  const forced = decide([live(A, false, ["45dcb99 fix: theirs"])], B, true);
  assert.equal(forced.go, true);
  assert.match(forced.lines.at(-1) || "", /--force: deploying anyway/);
  const unknown = decide([live("", false)], B, false);
  assert.equal(unknown.go, false);
  assert.match(unknown.lines[0] || "", /unknown commit/);
  assert.equal(decide([live("", false)], B, true).go, true);
  // a split with one bad version refuses
  assert.equal(decide([live(A, true, [], 90), live(B, false, [], 10)], B, false).go, false);
  assert.match(decide([live(A + "-dirty", false)], B, false).lines[0] || "", /local changes/);
});

// A scratch repo with the parent's GIT_* variables stripped (they point at this repo when run from a hook).
function gitFreeEnv(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...from };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  return env;
}

test("ancestry against real git: older, newer, sideways, dirty and unknown commits", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pixfray-deploy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = {
    ...gitFreeEnv(),
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const sh = (...args: string[]) => execFileSync("git", args, { cwd: dir, env, encoding: "utf8" }).trim();
  const git: Git = (args) => {
    const r = spawnSync("git", args, { cwd: dir, env, encoding: "utf8" });
    return { status: r.status, stdout: r.stdout };
  };
  const commit = (name: string) => {
    writeFileSync(path.join(dir, name), name);
    sh("add", name);
    sh("commit", "-q", "-m", "add " + name);
    return sh("rev-parse", "HEAD");
  };
  sh("init", "-q", "-b", "main");
  const one = commit("one"),
    two = commit("two");
  sh("checkout", "-q", "-b", "other", one);
  const side = commit("side");
  assert.deepEqual(ancestry(git, one, two), { ancestor: true, undone: [] });
  assert.deepEqual(ancestry(git, two, two), { ancestor: true, undone: [] });
  // deploying `one` while `two` is live would undo two
  const back = ancestry(git, two, one);
  assert.equal(back.ancestor, false);
  assert.equal(back.undone.length, 1);
  assert.match(back.undone[0] || "", /add two$/);
  assert.match(ancestry(git, side, two).undone[0] || "", /add side$/);
  assert.deepEqual(ancestry(git, two + "-dirty", two), { ancestor: false, undone: [] });
  assert.deepEqual(ancestry(git, "", two), { ancestor: false, undone: [] });
  assert.deepEqual(ancestry(git, "f".repeat(40), two), { ancestor: false, undone: [] });
  // an old version's tag resolves through git
  const old = parseVersion(versionJson({}, "main-" + one.slice(0, 7)));
  assert.deepEqual([liveCommit(split, old, "", git).commit, liveCommit(split, old, "", git).source], [one, "tag"]);
});

test("logs: a cf answer with no JSON says so, without a parse error", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "logs-cf-"));
  try {
    writeFileSync(path.join(dir, "bunx"), "#!/bin/sh\necho 'You are not signed in'\n", { mode: 0o755 });
    const run = spawnSync(process.execPath, ["scripts/logs.ts", "--mode", "test"], {
      cwd: path.resolve("."),
      env: { ...process.env, PATH: dir + path.delimiter + (process.env.PATH ?? "") },
      encoding: "utf8",
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /no JSON/);
    assert.doesNotMatch(run.stderr, /SyntaxError/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dirty files: a rename names the new path", () => {
  assert.deepEqual(dirtyFiles("R  scripts/old.ts -> scripts/new.ts\n"), ["scripts/new.ts"]);
  assert.deepEqual(dirtyFiles(" M server/auth.ts\n"), ["server/auth.ts"]);
  assert.deepEqual(dirtyFiles(" M a -> b.ts\n"), ["a -> b.ts"]);
});
