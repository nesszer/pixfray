// The git hooks' pass record. A push or commit whose identical content already passed skips the checks it
// covers, and every other case runs them. The hooks run for real in a scratch clone: real git, bun and node, with
// a stub gitleaks and fake check scripts that count their runs in a folder outside the clone.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..");
const SKIP = process.platform === "win32" ? "the hooks are sh scripts; POSIX only" : false;
// Whole-second mtime for every file under the fixture's node_modules.
const FIXED_MTIME = new Date(1_767_225_600_000);
// The real bun, found before the fixture changes PATH. The bun wrapper execs it.
// Bun's own path. The bun on PATH may be a wrapper that looks bun up on PATH again; it would find the fake one, forever.
const REAL_BUN = SKIP ? "" : spawnSync("bun", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim();
// Env names that would leak a hook run or a test run into the child processes.
const DROP = /^(GIT_|NODE_TEST_CONTEXT$|COUNT$|FAIL$|TOUCH$|LEAK$|BOX_(DOWN|TOUCH|KILL|FAIL)$|OTHER_BUN$)/;

const GITLEAKS_STUB = `#!/bin/sh
echo scan >> "$COUNT/scan"
if [ -n "$LEAK" ]; then echo "gitleaks: leak found" >&2; exit 1; fi
exit 0
`;

// Fake box: "box run <remote text>". It runs none of the remote commands. BOX_DOWN makes the box of a part unreachable
// (exit 125, no output), BOX_TOUCH edits note.txt and puts it back, then the start line prints, then BOX_KILL kills the
// shell and BOX_FAIL exits 1 when the remote text contains the given text.
const BOX_STUB = `#!/bin/sh
remote="$2"
has() { [ -n "$1" ] && case "$remote" in *"$1"*) true ;; *) false ;; esac; }
if has "$BOX_DOWN"; then exit 125; fi
if [ -n "$BOX_TOUCH" ]; then
  saved=$(mktemp)
  cp note.txt "$saved"
  echo "edited during the box run" > note.txt
  cp "$saved" note.txt
  rm -f "$saved"
fi
echo "check:box: started"
if has "$BOX_KILL"; then kill -9 $$; fi
if has "$BOX_FAIL"; then exit 1; fi
exit 0
`;

// Fake bun: OTHER_BUN makes "bun --version" report another version; everything else runs the real bun.
const bunStub = (real: string): string => `#!/bin/sh
if [ -n "$OTHER_BUN" ] && { [ "$1" = --version ] || [ "$1" = --revision ]; }; then echo 9.9.9; exit 0; fi
exec ${JSON.stringify(real)} "$@"
`;

// Fixture unit test command: counts its runs, can fail, and can edit note.txt while it runs. A shell script, because
// starting the real test runner for each of the many runs here costs far more than the hooks under test.
const UNIT_STUB = `#!/bin/sh
echo run >> "$COUNT/unit"
if [ -n "$FAIL" ]; then echo "FAIL is set" >&2; exit 1; fi
if [ -n "$TOUCH" ]; then
  saved=$(cat note.txt)
  echo "edited during the run" > note.txt
  printf '%s\\n' "$saved" > note.txt
fi
exit 0
`;

type Run = { status: number; out: string };
type Extra = Record<string, string>;

type Fixture = {
  dir: string;
  root: string;
  git: (args: string[], extra?: Extra, cwd?: string) => Promise<Run>;
  sh: (cmd: string, args: string[], extra?: Extra, cwd?: string) => Promise<Run>;
  write: (file: string, text: string) => void;
  commit: (message: string, opts?: { noVerify?: boolean; amend?: boolean; extra?: Extra }) => Promise<Run>;
  push: (refspec: string, extra?: Extra, force?: boolean) => Promise<Run>;
  passed: (extra?: Extra) => Promise<boolean>;
  remoteSha: (branch: string) => Promise<string>;
  runs: (name: string) => number;
  cleanup: () => void;
};

function ok(r: Run, what: string): Run {
  assert.equal(r.status, 0, what + " failed:\n" + r.out);
  return r;
}

function lineCount(file: string): number {
  try {
    return readFileSync(file, "utf8").split("\n").filter(Boolean).length;
  } catch (e) {
    // A stub that never ran leaves no count file: that is zero runs.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return 0; // reason: Node's error type carries the code
    throw e;
  }
}

// Every file under the shared git folder, except objects, refs, logs, hooks and the index.
function gitFiles(gitDir: string): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (folder: string): void => {
    for (const name of readdirSync(folder)) {
      const p = join(folder, name);
      const rel = p.slice(gitDir.length + 1);
      if (/^(objects|refs|logs|hooks)(\/|$)|^index$/.test(rel)) continue;
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else found.set(p, st.size + ":" + st.mtimeMs);
    }
  };
  walk(gitDir);
  return found;
}

async function makeFixture(): Promise<Fixture> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pixfray-pass-")));
  const dir = join(root, "clone");
  const bare = join(root, "remote.git");
  const count = join(root, "count");
  const bin = join(root, "bin");
  mkdirSync(dir);
  mkdirSync(count);
  mkdirSync(bin);
  writeFileSync(join(bin, "gitleaks"), GITLEAKS_STUB);
  chmodSync(join(bin, "gitleaks"), 0o755);
  writeFileSync(join(bin, "box"), BOX_STUB);
  chmodSync(join(bin, "box"), 0o755);
  writeFileSync(join(bin, "bun"), bunStub(REAL_BUN));
  chmodSync(join(bin, "bun"), 0o755);

  // Copy the hook inputs with their modes (copyFileSync keeps the mode).
  for (const d of [".githooks", "scripts"]) cpSync(join(REPO, d), join(dir, d), { recursive: true });
  for (const f of [".gitignore", "package.json", "tests/register.ts", "tests/cloudflare-test-loader.ts"]) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    copyFileSync(join(REPO, f), join(dir, f));
  }
  for (const h of ["pre-commit", "pre-push"])
    assert.ok((statSync(join(dir, ".githooks", h)).mode & 0o111) !== 0, h + " is not executable in the copy");

  // Replace the three slow checks with counters, and drop the install hook.
  const pkgPath = join(dir, "package.json");
  // JSON.parse gives any; the asserts below check the three scripts exist before they are replaced.
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { scripts: Record<string, string> };
  for (const name of ["format:check", "lint", "typecheck"]) {
    assert.ok(pkg.scripts[name] !== undefined, "package.json has no " + name + " script to replace");
    pkg.scripts[name] = 'echo x >> "$COUNT/fast"';
  }
  // Keeps the text ` --test `, which scripts/check.ts needs to add a shard.
  assert.match(pkg.scripts["test:unit:run"] ?? "", / --test /, "package.json has no test:unit:run to replace");
  pkg.scripts["test:unit:run"] = 'sh tests/unit.sh --test "tests/*.test.ts"';
  pkg.scripts["audit"] = "true";
  delete pkg.scripts["prepare"];
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

  // Fake installed packages: the doctor only checks that these two exist, and the record keys on their files.
  const nm = join(dir, "node_modules");
  mkdirSync(join(nm, "typescript"), { recursive: true });
  mkdirSync(join(nm, "cf"), { recursive: true });
  writeFileSync(join(nm, "typescript", "package.json"), JSON.stringify({ name: "typescript", version: "7.0.2" }));
  writeFileSync(join(nm, "cf", "package.json"), JSON.stringify({ name: "cf", version: "1.0.0-beta.9" }));
  writeFileSync(join(nm, "cf", "index.js"), "module.exports = {};\n");
  for (const rel of readdirSync(nm, { recursive: true })) {
    const p = join(nm, String(rel));
    if (statSync(p).isFile()) utimesSync(p, FIXED_MTIME, FIXED_MTIME);
  }

  writeFileSync(join(dir, "tests", "unit.sh"), UNIT_STUB);
  writeFileSync(join(dir, "note.txt"), "first\n");

  const env = (extra: Extra): NodeJS.ProcessEnv => {
    const base: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !DROP.test(k)) base[k] = v;
    return { ...base, PATH: bin + ":" + (process.env["PATH"] ?? ""), COUNT: count, ...extra };
  };
  // Started without blocking, so the tests of this file run side by side.
  const sh = (cmd: string, args: string[], extra: Extra = {}, cwd = dir): Promise<Run> =>
    new Promise((done, fail) => {
      const child = spawn(cmd, args, { cwd, env: env(extra), stdio: ["ignore", "pipe", "pipe"], timeout: 300_000 });
      let out = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
      child.on("error", fail);
      child.on("close", (status) => done({ status: status ?? -1, out }));
    });
  const git = (args: string[], extra: Extra = {}, cwd = dir): Promise<Run> => sh("git", args, extra, cwd);

  ok(await git(["init", "-q", "-b", "main"]), "git init");
  ok(await git(["config", "user.name", "Fixture"]), "user.name");
  ok(await git(["config", "user.email", "fixture@example.invalid"]), "user.email");
  ok(await git(["config", "commit.gpgsign", "false"]), "commit.gpgsign");
  ok(await git(["config", "core.hooksPath", ".githooks"]), "core.hooksPath");
  ok(await sh("git", ["init", "-q", "--bare", bare], {}, root), "bare remote");
  ok(await git(["remote", "add", "origin", bare]), "remote add");
  ok(await git(["add", "-A"]), "stage the copied files for the first commit");

  return {
    dir,
    root,
    git,
    sh,
    write: (file, text) => writeFileSync(join(dir, file), text),
    commit: (message, opts = {}) =>
      git(
        ["commit", ...(opts.noVerify ? ["--no-verify"] : []), ...(opts.amend ? ["--amend"] : []), "-m", message],
        opts.extra ?? {},
      ),
    push: (refspec, extra = {}, force = false) => git(["push", ...(force ? ["-f"] : []), "origin", refspec], extra),
    // What the hooks ask: exit 0 only when these exact files and HEAD already passed the unit tests.
    passed: async (extra = {}) => (await sh("node", ["scripts/passes.ts", "has", "unit", "HEAD"], extra)).status === 0,
    remoteSha: async (branch) => {
      const out = (await git(["ls-remote", "origin", "refs/heads/" + branch])).out.trim();
      return out === "" ? "" : (out.split(/\s+/)[0] ?? "");
    },
    runs: (name) => lineCount(join(count, name)),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

const fixtureTests: { name: string; body: (fx: Fixture) => Promise<void> }[] = [];
function fixtureTest(name: string, body: (fx: Fixture) => Promise<void>): void {
  fixtureTests.push({ name, body });
}
async function runFixture(body: (fx: Fixture) => Promise<void>): Promise<void> {
  const fx = await makeFixture();
  try {
    await body(fx);
  } finally {
    fx.cleanup();
  }
}

// Each test starts from a clean clone with one commit that the hooks have not seen.
fixtureTest("1. identical content pushed again runs no unit test", async (fx) => {
  ok(await fx.commit("init", { noVerify: true }), "first commit");
  ok(await fx.push("HEAD:refs/heads/main"), "first push");
  assert.equal(fx.runs("unit"), 1, "the first push should run the unit test once");
  const scans = fx.runs("scan");

  ok(await fx.commit("other", { noVerify: true, amend: true }), "amend with the same tree");
  const r = await fx.push("HEAD:refs/heads/main", {}, true);
  assert.equal(r.status, 0, "the identical push was refused:\n" + r.out);
  assert.equal(fx.runs("unit"), 1, "unit tests ran again for content that already passed");
  assert.ok(fx.runs("scan") > scans, "gitleaks did not scan the pushed commit");
  assert.match(r.out, /already passed/);
});

fixtureTest("3. changed content runs the unit tests, and a failed run is not recorded", async (fx) => {
  ok(await fx.commit("init", { noVerify: true }), "first commit");
  ok(await fx.push("HEAD:refs/heads/main"), "first push");
  const firstSha = await fx.remoteSha("main");

  fx.write("note.txt", "second\n");
  ok(await fx.git(["add", "note.txt"]), "stage note.txt");
  ok(await fx.commit("second"), "commit with hooks");
  const failed = await fx.push("HEAD:refs/heads/main", { FAIL: "1" });
  assert.notEqual(failed.status, 0, "a failing unit test did not refuse the push");
  assert.equal(await fx.remoteSha("main"), firstSha, "the refused commit reached the remote");
  assert.equal(fx.runs("unit"), 2, "the failing push did not run the unit tests");

  const before = fx.runs("unit");
  ok(await fx.push("HEAD:refs/heads/main"), "the same commit without FAIL");
  assert.equal(fx.runs("unit"), before + 1, "a failed content was recorded and skipped");
});

fixtureTest("4. a tree that is not clean always runs the unit tests", async (fx) => {
  ok(await fx.commit("init", { noVerify: true }), "first commit");
  ok(await fx.push("HEAD:refs/heads/main"), "record a pass for HEAD");
  assert.equal(fx.runs("unit"), 1);

  const cases: { name: string; setup: () => unknown; undo: () => unknown }[] = [
    {
      name: "unstaged edit",
      setup: () => fx.write("note.txt", "unstaged\n"),
      undo: async () => ok(await fx.git(["checkout", "--", "note.txt"]), "undo unstaged edit"),
    },
    {
      name: "untracked file",
      setup: () => fx.write("tests/two.test.ts", "// untracked\n"),
      undo: () => rmSync(join(fx.dir, "tests", "two.test.ts")),
    },
    {
      name: "ignored .env",
      setup: () => fx.write(".env", "HARMLESS=1\n"),
      undo: () => rmSync(join(fx.dir, ".env")),
    },
    {
      name: "a .ts file in screenshots/, which agent-rules reads",
      setup: () => {
        mkdirSync(join(fx.dir, "screenshots"));
        fx.write("screenshots/x.ts", "export const a = 1;\n");
      },
      undo: () => rmSync(join(fx.dir, "screenshots"), { recursive: true }),
    },
    {
      name: "edit hidden with assume-unchanged",
      setup: async () => {
        fx.write("note.txt", "hidden\n");
        ok(await fx.git(["update-index", "--assume-unchanged", "note.txt"]), "assume-unchanged");
      },
      undo: async () => {
        ok(await fx.git(["update-index", "--no-assume-unchanged", "note.txt"]), "undo assume-unchanged");
        ok(await fx.git(["checkout", "--", "note.txt"]), "undo hidden edit");
      },
    },
  ];
  for (const [i, c] of cases.entries()) {
    await c.setup();
    assert.ok(!(await fx.passed()), c.name + " would skip the unit tests");
    // One of them as a real push; the hook does what passed() answers.
    if (i > 0) {
      await c.undo();
      continue;
    }
    const before = fx.runs("unit");
    const r = await fx.push("HEAD:refs/heads/case-" + i);
    assert.equal(r.status, 0, c.name + ": push failed:\n" + r.out);
    assert.equal(fx.runs("unit"), before + 1, c.name + " did not run the unit tests");
    await c.undo();
  }

  const before = fx.runs("unit");
  ok(await fx.push("HEAD:refs/heads/clean-again"), "push after the undo");
  assert.equal(fx.runs("unit"), before, "the record for HEAD was lost by the dirty runs");
});

fixtureTest("5. a damaged record makes the next push run the unit tests", async (fx) => {
  ok(await fx.commit("init", { noVerify: true }), "first commit");
  const gitDir = join(fx.dir, ".git");
  const before = gitFiles(gitDir);
  ok(await fx.push("HEAD:refs/heads/main"), "the passing push");
  const after = gitFiles(gitDir);
  const record = [...after.keys()].filter((p) => before.get(p) !== after.get(p));
  assert.ok(record.length > 0, "a passing run wrote no file under the git folder, so there is no record to damage");

  for (const [i, file] of record.entries()) {
    const good = readFileSync(file, "utf8");
    // The same record written again, with another age in its third field.
    const aged = (days: number): string => good.replace(/\d+\n$/, Date.now() - days * 86_400_000 + "\n");
    writeFileSync(file, aged(13));
    assert.ok(await fx.passed(), "a 13 day old record " + file + " was not used");
    for (const [name, text] of [
      ["15 day old", aged(15)],
      ["empty", ""],
      ["cut off", good.slice(0, 40)],
      ["damaged", randomBytes(24).toString()],
    ] as const) {
      writeFileSync(file, text);
      assert.ok(!(await fx.passed()), "a record that is " + name + " was trusted: " + file);
    }
    const runs = fx.runs("unit");
    const r = await fx.push("HEAD:refs/heads/junk-" + i);
    assert.equal(r.status, 0, "push with a damaged record " + file + " failed:\n" + r.out);
    assert.equal(fx.runs("unit"), runs + 1, "a damaged record " + file + " was trusted");
  }
});

fixtureTest("6. a changed dependency makes the next push run the unit tests", async (fx) => {
  ok(await fx.commit("init", { noVerify: true }), "first commit");
  ok(await fx.push("HEAD:refs/heads/main"), "record a pass");
  assert.equal(fx.runs("unit"), 1);

  writeFileSync(join(fx.dir, "node_modules", "cf", "index.js"), "module.exports = { changed: true };\n");
  ok(await fx.push("HEAD:refs/heads/dep-1"), "push after cf changed");
  assert.equal(fx.runs("unit"), 2, "a changed node_modules/cf/index.js did not run the unit tests");
  assert.ok(await fx.passed(), "the run after the change did not record a pass");

  writeFileSync(
    join(fx.dir, "node_modules", "typescript", "package.json"),
    JSON.stringify({ name: "typescript", version: "7.0.3" }),
  );
  assert.ok(!(await fx.passed()), "a changed typescript version would skip the unit tests");
  ok(await fx.push("HEAD:refs/heads/dep-2"), "push after typescript changed");
  assert.equal(fx.runs("unit"), 3, "a changed typescript version did not run the unit tests");
  assert.ok(await fx.passed(), "the run after the typescript change did not record a pass");
  assert.ok(!(await fx.passed({ OTHER_BUN: "1" })), "a different Bun version would skip the unit tests");
});

fixtureTest("7. another worktree of the same clone shares the record", async (fx) => {
  ok(await fx.commit("init", { noVerify: true }), "first commit");
  ok(await fx.push("HEAD:refs/heads/main"), "record a pass in the first folder");
  assert.equal(fx.runs("unit"), 1);

  const wt = join(fx.root, "wt");
  ok(await fx.git(["worktree", "add", "--detach", wt, "HEAD"]), "worktree add");
  cpSync(join(fx.dir, "node_modules"), join(wt, "node_modules"), { recursive: true, preserveTimestamps: true });
  const same = await fx.sh("git", ["push", "origin", "HEAD:refs/heads/from-wt"], {}, wt);
  assert.equal(same.status, 0, "push from the other worktree failed:\n" + same.out);
  assert.equal(fx.runs("unit"), 1, "the other worktree ran the unit tests for content that already passed");
  assert.match(same.out, /already passed/);

  // A commit whose tree is not on disk in the first folder: its content differs from the files on disk.
  writeFileSync(join(wt, "note.txt"), "other\n");
  ok(await fx.git(["add", "note.txt"], {}, wt), "stage in worktree");
  ok(await fx.git(["commit", "--no-verify", "-m", "other"], {}, wt), "commit in worktree");
  const other = (await fx.git(["rev-parse", "HEAD"], {}, wt)).out.trim();
  const r = await fx.push(other + ":refs/heads/other");
  assert.equal(r.status, 0, "push of the other tree failed:\n" + r.out);
  assert.equal(fx.runs("unit"), 2, "a commit that differs from the files on disk did not run the unit tests");
});

fixtureTest("8. a file edited and put back during the run leaves no record", async (fx) => {
  ok(await fx.commit("init", { noVerify: true }), "first commit");
  fx.write("note.txt", "v2\n");
  ok(await fx.git(["add", "note.txt"]), "stage v2");
  ok(await fx.commit("v2"), "commit with hooks");

  const touched = await fx.push("HEAD:refs/heads/touch-1", { TOUCH: "1" });
  assert.equal(touched.status, 0, "push with an edit during the run failed:\n" + touched.out);
  assert.equal(fx.runs("unit"), 1);

  const again = await fx.push("HEAD:refs/heads/touch-2");
  assert.equal(again.status, 0, "second push failed:\n" + again.out);
  assert.equal(fx.runs("unit"), 2, "a record was written for a run that saw an edit");
});

fixtureTest("9. a secret finding refuses a push and a commit", async (fx) => {
  ok(await fx.commit("init", { noVerify: true }), "first commit");
  ok(await fx.push("HEAD:refs/heads/main"), "record a pass");
  const head = (await fx.git(["rev-parse", "HEAD"])).out.trim();

  const leakPush = await fx.push("HEAD:refs/heads/leak", { LEAK: "1" });
  assert.notEqual(leakPush.status, 0, "a push with a secret finding was accepted");
  assert.equal(await fx.remoteSha("leak"), "", "the leaking push reached the remote");

  fx.write("note.txt", "leak\n");
  ok(await fx.git(["add", "note.txt"]), "stage leak");
  const leakCommit = await fx.commit("leak", { extra: { LEAK: "1" } });
  assert.notEqual(leakCommit.status, 0, "a commit with a secret finding was accepted");
  assert.equal((await fx.git(["rev-parse", "HEAD"])).out.trim(), head, "the leaking commit was made");
});

fixtureTest("10. the commit hook skips identical content and runs for changed content", async (fx) => {
  ok(await fx.commit("init", { noVerify: true }), "first commit");

  fx.write("note.txt", "c1\n");
  ok(await fx.git(["add", "note.txt"]), "stage c1");
  ok(await fx.commit("c1"), "commit c1");
  assert.equal(fx.runs("fast"), 3, "a staged change should run the three fast steps");

  const amended = await fx.commit("again", { amend: true });
  ok(amended, "amend with the same tree");
  assert.equal(fx.runs("fast"), 3, "amend with the same tree ran the fast steps");
  assert.match(amended.out, /already passed/);

  fx.write("note.txt", "c2\n");
  ok(await fx.git(["add", "note.txt"]), "stage c2");
  ok(await fx.commit("c2"), "commit c2");
  assert.equal(fx.runs("fast"), 6, "a new staged change did not run the fast steps");

  fx.write("note.txt", "c3\n");
  ok(await fx.git(["add", "note.txt"]), "stage c3");
  fx.write("note.txt", "c4 unstaged\n");
  ok(await fx.commit("again2", { amend: true }), "amend with an unstaged edit left over");
  assert.equal(fx.runs("fast"), 9, "a staged change with an unstaged edit did not run the fast steps");
});

fixtureTest(
  "11. hand runs: test:unit never skips, a full check records a pass, a sharded check records nothing",
  async (fx) => {
    ok(await fx.commit("init", { noVerify: true }), "first commit");
    ok(await fx.sh("bun", ["run", "test:unit"]), "first test:unit");
    ok(await fx.sh("bun", ["run", "test:unit"]), "second test:unit");
    assert.equal(fx.runs("unit"), 2, "test:unit skipped on a clean committed tree");
    ok(await fx.push("HEAD:refs/heads/hand"), "push after test:unit");
    assert.equal(fx.runs("unit"), 2, "the push after test:unit ran the unit test again");

    fx.write("note.txt", "check\n");
    ok(await fx.git(["add", "note.txt"]), "stage new content");
    ok(await fx.commit("check", { noVerify: true }), "commit new content with --no-verify");
    const full = ok(await fx.sh("bun", ["run", "check"]), "bun run check");
    assert.match(full.out, /4 of 4 steps passed/);
    assert.equal(fx.runs("fast"), 3, "bun run check did not run the three fast steps");
    assert.equal(fx.runs("unit"), 3, "bun run check did not run the unit tests once");
    ok(await fx.push("HEAD:refs/heads/check"), "push after bun run check");
    assert.equal(fx.runs("unit"), 3, "the push after a full check ran the unit tests again");
    ok(await fx.commit("again", { amend: true }), "amend with the hook");
    assert.equal(fx.runs("fast"), 3, "an amend of the same content ran the fast steps");
    ok(await fx.sh("bun", ["run", "check"]), "second bun run check");
    assert.equal(fx.runs("fast"), 6, "a second bun run check skipped the fast steps");
    assert.equal(fx.runs("unit"), 4, "a second bun run check skipped the unit tests");

    fx.write("note.txt", "sharded\n");
    ok(await fx.git(["add", "note.txt"]), "stage sharded content");
    ok(await fx.commit("sharded", { noVerify: true }), "commit sharded content with --no-verify");
    ok(await fx.sh("bun", ["run", "check", "--shard=1/3"]), "bun run check --shard=1/3");
    const beforeShardPush = fx.runs("unit");
    ok(await fx.push("HEAD:refs/heads/sharded"), "push after a sharded check");
    assert.equal(fx.runs("unit"), beforeShardPush + 1, "the push after a sharded check ran no unit test");
  },
);

fixtureTest("13. a passing ci:box counts: the push, an amend and a later commit skip what it covers", async (fx) => {
  ok(await fx.commit("init", { noVerify: true }), "first commit");
  fx.write("note.txt", "box\n");
  ok(await fx.git(["add", "note.txt"]), "stage box content");
  ok(await fx.commit("box", { noVerify: true }), "commit box content with --no-verify");
  const fast = fx.runs("fast");
  const unit = fx.runs("unit");

  const boxed = await fx.sh("bun", ["run", "ci:box"]);
  assert.equal(boxed.status, 0, "ci:box failed:\n" + boxed.out);
  assert.match(boxed.out, /^ci:box: \S+ passed on a box$/m, "ci:box did not say it passed on a box");
  assert.equal(fx.runs("fast"), fast, "ci:box ran the fast steps here");
  assert.equal(fx.runs("unit"), unit, "ci:box ran the unit tests here");

  const scans = fx.runs("scan");
  const pushed = await fx.push("HEAD:refs/heads/box");
  assert.equal(pushed.status, 0, "push after ci:box failed:\n" + pushed.out);
  assert.equal(fx.runs("unit"), unit, "the push after a passing ci:box ran the unit tests");
  assert.match(pushed.out, /already passed/);
  assert.ok(fx.runs("scan") > scans, "the push after ci:box was not scanned");

  ok(await fx.commit("again", { amend: true }), "amend with the hook");
  assert.equal(fx.runs("fast"), fast, "an amend after ci:box ran the fast steps");

  fx.write("note.txt", "next\n");
  ok(await fx.git(["add", "note.txt"]), "stage a new edit");
  ok(await fx.sh("bun", ["run", "check:box"]), "check:box with a staged edit");
  const fast2 = fx.runs("fast");
  const unit2 = fx.runs("unit");
  ok(await fx.commit("next"), "commit with the hook");
  ok(await fx.push("HEAD:refs/heads/next"), "push after check:box");
  assert.equal(fx.runs("fast"), fast2, "the commit after check:box ran the fast steps");
  assert.equal(fx.runs("unit"), unit2, "the push after check:box ran the unit tests");
});

fixtureTest("14. a box run that is not a full pass records nothing", async (fx) => {
  ok(await fx.commit("init", { noVerify: true }), "first commit");
  const cases: { name: string; args: string[]; env: Extra; exit: "fail" | "any" | "ok"; untracked?: boolean }[] = [
    { name: "a part fails", args: ["ci:box"], env: { BOX_FAIL: "--shard=2/3" }, exit: "fail" },
    { name: "a part is killed", args: ["ci:box"], env: { BOX_KILL: "--shard=3/3" }, exit: "fail" },
    { name: "a secret finding", args: ["ci:box"], env: { LEAK: "1" }, exit: "fail" },
    { name: "a file edited during the run", args: ["ci:box"], env: { BOX_TOUCH: "1" }, exit: "any" },
    {
      name: "a part not started, then failed here",
      args: ["check:box"],
      env: { BOX_DOWN: "--shard=1/3", FAIL: "1" },
      exit: "fail",
    },
    { name: "an untracked file", args: ["check:box"], env: {}, exit: "ok", untracked: true },
  ];
  for (const c of cases) {
    fx.write("note.txt", c.name + "\n");
    ok(await fx.git(["add", "note.txt"]), c.name + ": stage");
    ok(await fx.commit(c.name, { noVerify: true }), c.name + ": commit with --no-verify");
    if (c.untracked) fx.write("extra.txt", "untracked\n");
    const r = await fx.sh("bun", ["run", ...c.args], c.env);
    if (c.exit === "fail") assert.notEqual(r.status, 0, c.name + ": the box run exited 0");
    if (c.exit === "ok") assert.equal(r.status, 0, c.name + ": check:box failed:\n" + r.out);
    rmSync(join(fx.dir, "extra.txt"), { force: true });
    assert.ok(!(await fx.passed()), c.name + ": a run that was not a full pass left a record");
  }
});

fixtureTest("12. a push that only deletes a branch runs neither the scan nor the unit test", async (fx) => {
  ok(await fx.commit("init", { noVerify: true }), "first commit");
  ok(await fx.push("HEAD:refs/heads/gone"), "push a branch to delete");
  const scans = fx.runs("scan");
  const units = fx.runs("unit");
  const r = await fx.git(["push", "origin", ":refs/heads/gone"]);
  assert.equal(r.status, 0, "deleting a branch failed:\n" + r.out);
  assert.equal(fx.runs("scan"), scans, "a delete-only push was scanned");
  assert.equal(fx.runs("unit"), units, "a delete-only push ran the unit tests");
});

// Side by side, because one run of the hooks is mostly waiting for one small process after another.
describe("the git hooks' pass record", { concurrency: 7, skip: SKIP }, () => {
  for (const { name, body } of fixtureTests) test(name, () => runFixture(body));
});
