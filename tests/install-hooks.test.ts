// The git hooks that `bun install` sets up (scripts/install-hooks.ts). Every case runs real git in temp repos made by
// mkdtemp: the installer is copied in, and fake hooks append to a marker file outside the repo. A fail flag file
// outside the repo makes the fake hooks exit 1. No case touches this checkout's git config or hooks.
import { describe, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..");
const SKIP = process.platform === "win32" ? "the hooks are sh scripts; POSIX only" : false;
// A GIT_* variable from an outer git hook (GIT_DIR, GIT_INDEX_FILE, ...) would point these repos at the outer one.
const DROP = /^GIT_/;
const CHILD_ENV = Object.fromEntries(Object.entries(process.env).filter(([key]) => !DROP.test(key)));

type Fixture = { root: string; repo: string; marker: string; fail: string; origin: string };

function fixture(t: TestContext): Fixture {
  const root = mkdtempSync(join(tmpdir(), "install-hooks-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return {
    root,
    repo: join(root, "repo"),
    marker: join(root, "marker.txt"),
    fail: join(root, "fail"),
    origin: join(root, "origin.git"),
  };
}

function git(cwd: string, args: string[]): SpawnSyncReturns<string> {
  return spawnSync("git", args, { cwd, encoding: "utf8", env: CHILD_ENV });
}

function gitOk(cwd: string, args: string[]): string {
  const result = git(cwd, args);
  assert.equal(result.status, 0, "git " + args.join(" ") + ": " + result.stderr);
  return result.stdout.trim();
}

function install(cwd: string): void {
  const result = spawnSync(process.execPath, ["scripts/install-hooks.ts"], { cwd, encoding: "utf8", env: CHILD_ENV });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
}

function writeHook(dir: string, name: string, body: string): void {
  const path = join(dir, ".githooks", name);
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

// Each fake hook records its name in the marker; pre-push also records its arguments and stdin lines.
function writeFakeHooks(f: Fixture): void {
  writeHook(
    f.repo,
    "pre-commit",
    "#!/bin/sh\necho pre-commit >> '" +
      f.marker +
      "'\n" +
      "if [ -e '" +
      f.fail +
      "' ]; then echo 'pre-commit blocked' >&2; exit 1; fi\nexit 0\n",
  );
  writeHook(
    f.repo,
    "pre-push",
    '#!/bin/sh\necho "pre-push $1 $2" >> \'' +
      f.marker +
      "'\ncat >> '" +
      f.marker +
      "'\n" +
      "if [ -e '" +
      f.fail +
      "' ]; then echo 'pre-push blocked' >&2; exit 1; fi\nexit 0\n",
  );
}

function newRepo(t: TestContext): Fixture {
  const f = fixture(t);
  mkdirSync(join(f.repo, "scripts"), { recursive: true });
  mkdirSync(join(f.repo, ".githooks"));
  writeFileSync(join(f.repo, "package.json"), '{"type":"module"}\n');
  copyFileSync(join(REPO, "scripts", "install-hooks.ts"), join(f.repo, "scripts", "install-hooks.ts"));
  writeFakeHooks(f);
  writeFileSync(join(f.repo, "file.txt"), "one\n");
  gitOk(f.repo, ["init", "-b", "main"]);
  gitOk(f.repo, ["config", "user.name", "hooks test"]);
  gitOk(f.repo, ["config", "user.email", "hooks@example.invalid"]);
  gitOk(f.repo, ["config", "commit.gpgsign", "false"]);
  // Until the installer runs, hooks point at a folder that does not exist, so no global hook runs on these commits.
  gitOk(f.repo, ["config", "core.hooksPath", join(f.root, "no-hooks")]);
  gitOk(f.repo, ["add", "-A"]);
  gitOk(f.repo, ["commit", "-m", "initial"]);
  return f;
}

function markerLines(f: Fixture): string[] {
  return existsSync(f.marker) ? readFileSync(f.marker, "utf8").split("\n").filter(Boolean) : [];
}

const hooksFolder = (repo: string): string => join(repo, ".git", "pixfray-hooks");

// The folder's real path, which is what git reports for the common dir of a repo under a symlinked tmpdir.
const expectedHooksPath = (f: Fixture): string => join(realpathSync(f.repo), ".git", "pixfray-hooks");

function folderState(repo: string): string[] {
  return readdirSync(hooksFolder(repo))
    .sort()
    .map((name) => {
      const path = join(hooksFolder(repo), name);
      return name + " " + (statSync(path).mode & 0o777).toString(8) + "\n" + readFileSync(path, "utf8");
    });
}

describe("scripts/install-hooks.ts", { skip: SKIP }, () => {
  test("a checkout of a branch that adds post-checkout, post-merge or reference-transaction runs none of them", (t) => {
    const f = newRepo(t);
    install(f.repo);
    gitOk(f.repo, ["checkout", "-b", "feature"]);
    writeHook(f.repo, "post-checkout", "#!/bin/sh\necho post-checkout >> '" + f.marker + "'\n");
    writeHook(f.repo, "post-merge", "#!/bin/sh\necho post-merge >> '" + f.marker + "'\n");
    writeHook(f.repo, "reference-transaction", "#!/bin/sh\necho reference-transaction >> '" + f.marker + "'\n");
    gitOk(f.repo, ["add", "-A"]);
    gitOk(f.repo, ["commit", "-m", "add hook files"]);
    gitOk(f.repo, ["checkout", "main"]);
    rmSync(f.marker, { force: true });
    gitOk(f.repo, ["checkout", "feature"]);
    assert.ok(existsSync(join(f.repo, ".githooks", "post-checkout")));
    assert.deepEqual(markerLines(f), []);
  });

  test("a commit runs the checked-out pre-commit, and a failing one blocks the commit", (t) => {
    const f = newRepo(t);
    install(f.repo);
    writeFileSync(join(f.repo, "file.txt"), "two\n");
    gitOk(f.repo, ["add", "-A"]);
    gitOk(f.repo, ["commit", "-m", "two"]);
    assert.deepEqual(markerLines(f), ["pre-commit"]);
    writeFileSync(f.fail, "");
    writeFileSync(join(f.repo, "file.txt"), "three\n");
    gitOk(f.repo, ["add", "-A"]);
    const blocked = git(f.repo, ["commit", "-m", "three"]);
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /pre-commit blocked/);
    assert.equal(gitOk(f.repo, ["rev-list", "--count", "HEAD"]), "2");
  });

  test("a push to a local remote runs pre-push with its arguments and ref lines, and a failing one blocks the push", (t) => {
    const f = newRepo(t);
    install(f.repo);
    gitOk(f.root, ["init", "--bare", "-b", "main", f.origin]);
    gitOk(f.repo, ["remote", "add", "origin", f.origin]);
    const firstSha = gitOk(f.repo, ["rev-parse", "HEAD"]);
    gitOk(f.repo, ["push", "origin", "main"]);
    assert.deepEqual(markerLines(f), [
      "pre-push origin " + f.origin,
      "refs/heads/main " + firstSha + " refs/heads/main " + "0".repeat(40),
    ]);
    writeFileSync(join(f.repo, "file.txt"), "two\n");
    gitOk(f.repo, ["add", "-A"]);
    gitOk(f.repo, ["commit", "-m", "two"]);
    const secondSha = gitOk(f.repo, ["rev-parse", "HEAD"]);
    writeFileSync(f.fail, "");
    const blocked = git(f.repo, ["push", "origin", "main"]);
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /pre-push blocked/);
    assert.equal(gitOk(f.origin, ["rev-parse", "main"]), firstSha);
    assert.notEqual(secondSha, firstSha);
  });

  test("a commit in a linked worktree runs that worktree's own checked-out pre-commit", (t) => {
    const f = newRepo(t);
    install(f.repo);
    const linked = join(f.root, "linked");
    gitOk(f.repo, ["worktree", "add", "-b", "wt", linked]);
    writeHook(linked, "pre-commit", "#!/bin/sh\necho worktree-pre-commit >> '" + f.marker + "'\n");
    writeFileSync(join(linked, "file.txt"), "linked\n");
    gitOk(linked, ["add", "-A"]);
    gitOk(linked, ["commit", "-m", "from the worktree"]);
    assert.deepEqual(markerLines(f), ["worktree-pre-commit"]);
    assert.equal(gitOk(linked, ["config", "--get", "core.hooksPath"]), expectedHooksPath(f));
  });

  test("a branch without .githooks can commit", (t) => {
    const f = newRepo(t);
    install(f.repo);
    gitOk(f.repo, ["checkout", "-b", "bare"]);
    gitOk(f.repo, ["rm", "-r", "-q", ".githooks"]);
    gitOk(f.repo, ["commit", "-m", "drop the hooks"]);
    rmSync(f.marker, { force: true });
    writeFileSync(join(f.repo, "file.txt"), "two\n");
    gitOk(f.repo, ["add", "-A"]);
    const result = git(f.repo, ["commit", "-m", "two"]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(markerLines(f), []);
  });

  test("the installer run twice, or over an old core.hooksPath of .githooks, ends in the same state", (t) => {
    const f = newRepo(t);
    install(f.repo);
    const first = folderState(f.repo);
    assert.deepEqual(readdirSync(hooksFolder(f.repo)).sort(), ["pre-commit", "pre-push"]);
    install(f.repo);
    assert.deepEqual(folderState(f.repo), first);
    gitOk(f.repo, ["config", "core.hooksPath", ".githooks"]);
    install(f.repo);
    assert.equal(gitOk(f.repo, ["config", "--get", "core.hooksPath"]), expectedHooksPath(f));
    assert.deepEqual(folderState(f.repo), first);
    // The installer writes its two files and deletes nothing.
    writeFileSync(join(hooksFolder(f.repo), "notes.txt"), "kept\n");
    install(f.repo);
    assert.deepEqual(readdirSync(hooksFolder(f.repo)).sort(), ["notes.txt", "pre-commit", "pre-push"]);
  });

  test("outside a git checkout the installer exits 0 and creates nothing", (t) => {
    const f = fixture(t);
    const plain = join(f.root, "plain");
    mkdirSync(join(plain, "scripts"), { recursive: true });
    copyFileSync(join(REPO, "scripts", "install-hooks.ts"), join(plain, "scripts", "install-hooks.ts"));
    writeFileSync(join(plain, "package.json"), '{"type":"module"}\n');
    install(plain);
    assert.deepEqual(readdirSync(plain).sort(), ["package.json", "scripts"]);
    assert.deepEqual(readdirSync(join(plain, "scripts")).sort(), ["install-hooks.ts"]);
  });
});
