// scripts/strict-check.ts, run in a scratch git repo with the five strict programs: a TypeScript file that no program
// lists fails the check, and the check passes once every file is in one.
import assert from "node:assert/strict";
import { spawnSync, execFileSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const SCRIPT = path.resolve("scripts/strict-check.ts");
const STRICT = {
  strict: true,
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true,
  verbatimModuleSyntax: true,
  erasableSyntaxOnly: true,
  noEmit: true,
  types: [],
};

// Git hooks export GIT_DIR, GIT_INDEX_FILE and more. The pre-push hook strips them before it runs these tests, but a
// hook or tool that doesn't would leak them here. A child git that
// inherits them works on the repo being committed, not the scratch folder: from a linked worktree, `git init` wrote
// core.bare = true into the real repo's config. Every git call here, direct or through strict-check, gets this env.
function gitFreeEnv(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...from };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  return env;
}

// A scratch git repo with the five programs listing listed.ts, plus a stray.ts that none lists. `parentEnv` is the
// env this test process would hand down, which is a git hook's env during a commit.
function scratchRepo(parentEnv: NodeJS.ProcessEnv = process.env) {
  const dir = mkdtempSync(path.join(tmpdir(), "strict-check-"));
  const write = (name: string, data: unknown) =>
    writeFileSync(path.join(dir, name), typeof data === "string" ? data : JSON.stringify(data));
  for (const name of ["worker", "web", "node", "node-dom", "node-all"])
    write(`tsconfig.${name}.json`, { compilerOptions: STRICT, files: ["listed.ts"] });
  write("listed.ts", "export const listed = 1;\n");
  write("stray.ts", "export const stray = 1;\n");
  const env = gitFreeEnv(parentEnv);
  execFileSync("git", ["init", "-q"], { cwd: dir, env });
  const check = () => spawnSync(process.execPath, [SCRIPT], { cwd: dir, env, encoding: "utf8" });
  return { dir, write, check };
}

function assertStrayFails(failed: SpawnSyncReturns<string>, label = "") {
  assert.equal(failed.status, 1, `${label}strict-check fails on stray.ts`);
  assert.match(failed.stderr, /^stray\.ts is not in any of tsconfig\.worker\.json/m);
  assert.doesNotMatch(failed.stderr, /listed\.ts/);
}

test("strict-check fails a TypeScript file outside the strict programs and passes a listed one", () => {
  const { dir, write, check } = scratchRepo();
  assert.ok(existsSync(path.join(dir, ".git")), "git init set up the scratch folder");
  assertStrayFails(check());
  write("tsconfig.web.json", { compilerOptions: STRICT, files: ["listed.ts", "stray.ts"] });
  const passed = check();
  assert.deepEqual([passed.status, passed.stderr], [0, ""]);
});

test("strict-check test leaves the repo alone when run from a git hook in a linked worktree", () => {
  // A throwaway repo with a linked worktree stands in for the developer's repo during a commit.
  const root = mkdtempSync(path.join(tmpdir(), "strict-check-hook-"));
  const repo = path.join(root, "repo");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: gitFreeEnv() });
  git(root, "init", "-q", "repo");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "x");
  git(repo, "worktree", "add", "-q", path.join(root, "wt"));
  const config = path.join(repo, ".git", "config");
  const before = readFileSync(config, "utf8");
  const gitDir = path.join(repo, ".git", "worktrees", "wt");
  // What git exports to a pre-commit hook in a linked worktree, then the same with a work tree named too. The damage
  // happens at `git init`; one strict-check run per env then shows `git ls-files` listed the scratch folder.
  const hookEnvs = [
    { GIT_DIR: gitDir, GIT_INDEX_FILE: path.join(gitDir, "index") },
    { GIT_DIR: gitDir, GIT_INDEX_FILE: path.join(gitDir, "index"), GIT_WORK_TREE: path.join(root, "wt") },
  ];
  for (const hookEnv of hookEnvs) {
    const names = Object.keys(hookEnv).join(", ");
    const { dir, check } = scratchRepo({ ...process.env, ...hookEnv });
    assert.equal(readFileSync(config, "utf8"), before, `${names}: repo config unchanged`);
    assert.ok(existsSync(path.join(dir, ".git")), `${names}: git init set up the scratch folder`);
    assertStrayFails(check(), `${names}: `);
  }
});
