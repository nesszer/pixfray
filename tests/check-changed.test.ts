// Check-changed: "bun run check:changed" runs every step of check:fast, and only the unit tests an edit can affect, or
// every unit test when it cannot tell. Each case makes a small project in a temp folder (the repo's real scripts/ folder,
// its real check:changed, check and test:unit:run lines, fake steps and fake tests that append their names to one log
// kept outside the project), runs the command, and judges exit code, output and the log.
// Run with: node --import ./tests/register.ts --test tests/check-changed.test.ts
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";

// A git hook exports GIT_DIR and more. A child git that inherits them works on the real repo, not the scratch one.
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];

const REPO = resolve(import.meta.dirname, "..");
const CONCURRENT = { concurrency: true };
const TESTS = ["a.test.ts", "b.test.ts", "deep.test.ts", "reads.test.ts", "built.test.ts"];
const STEPS = ["format", "lint", "typecheck"];

// package.json is read as this shape: this file only uses its scripts.
const repoPackage = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as { scripts: Record<string, string> }; // as: the scripts field only

type Result = { status: number | null; output: string };
type Fixture = { dir: string; log: string };

const tail = (text: string) => text.slice(-3000);

// A real child, started without blocking the runner. NODE_TEST_CONTEXT goes: a nested node --test would skip its files
// and exit 0, which would look like a pass.
function run(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Promise<Result> {
  const full: NodeJS.ProcessEnv = { ...process.env, ...env };
  delete full.NODE_TEST_CONTEXT;
  return new Promise((done, fail) => {
    const child = spawn(cmd, args, { cwd, env: full, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.on("error", fail);
    child.on("close", (status) => done({ status, output }));
  });
}

function git(dir: string, args: string[]) {
  execFileSync(
    "git",
    [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "user.name=check",
      "-c",
      "user.email=check@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: dir, stdio: "pipe" },
  );
}

function put(dir: string, rel: string, content: string) {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), content);
}

// The check:changed, check and test:unit:run lines are the repo's own. A missing line fails here, by name.
function repoLine(name: string): string {
  const line: string | undefined = repoPackage.scripts[name];
  if (line === undefined)
    throw new Error("package.json has no " + name + " script: " + name + " is missing from the repo");
  return line;
}

function projectPackage(): string {
  const scripts = {
    "check:changed": repoLine("check:changed"),
    check: repoLine("check"),
    "test:unit:run": repoLine("test:unit:run"),
    "format:check": "node step.cjs format",
    lint: "node step.cjs lint",
    typecheck: "node step.cjs typecheck",
    "check:fast:run": "bun run format:check && bun run lint && bun run typecheck",
  };
  return JSON.stringify({ name: "check-changed-fixture", private: true, type: "module", scripts }, null, 2) + "\n";
}

// A fake step: appends its name to the log, and exits 1 when STEP_FAIL names it.
const STEP = [
  'const fs = require("node:fs");',
  "const name = process.argv[2];",
  'fs.appendFileSync(process.env.CHECK_LOG, name + "\\n");',
  "if (process.env.STEP_FAIL === name) {",
  '  console.error("step " + name + " failed: unique line of " + name);',
  "  process.exit(1);",
  "}",
  'console.log("step " + name + " ok");',
  "",
].join("\n");

// Added to the project's tests/register.ts, which is loaded into every test. The fake tests log through it: one that
// imported node:fs itself would count as a test that opens files, and would rightly run after every edit.
const LOG_RAN = [
  "",
  'import { appendFileSync } from "node:fs";',
  'globalThis.logRan = (name) => appendFileSync(process.env.CHECK_LOG, name + "\\n");',
  "",
].join("\n");

// A fake test: logs its name when the file loads, then runs its body.
function fakeTest(name: string, head: string, body: string): string {
  return [
    'import assert from "node:assert/strict";',
    'import { test } from "node:test";',
    head,
    'globalThis.logRan("' + name + '");',
    'test("' + name + '", async () => {',
    body,
    "});",
    "",
  ].join("\n");
}

const TEST_FILES: Record<string, string> = {
  "a.test.ts": fakeTest(
    "a.test.ts",
    'import { a } from "../src/a.ts";',
    '  assert.equal(a, "a", "a.test.ts own message: src/a.ts must export a");',
  ),
  "b.test.ts": fakeTest("b.test.ts", 'import { b } from "../src/b.ts";', '  assert.equal(b, "b");'),
  "deep.test.ts": fakeTest("deep.test.ts", 'import { top } from "../server/top.ts";', '  assert.equal(top, "low");'),
  "reads.test.ts": fakeTest(
    "reads.test.ts",
    'import { readFileSync } from "node:fs";',
    '  assert.ok(readFileSync("docs/note.md", "utf8").length > 0);',
  ),
  "built.test.ts": fakeTest(
    "built.test.ts",
    "",
    '  const mod = await import(["..", "src", "built.ts"].join("/"));\n  assert.equal(mod.built, "built");',
  ),
};

// A small project with a git commit: the repo's real scripts, fake steps and five fake tests.
function fixture(t: TestContext): Fixture {
  const root = mkdtempSync(join(tmpdir(), "check-changed-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "project");
  mkdirSync(dir);
  cpSync(join(REPO, "scripts"), join(dir, "scripts"), { recursive: true });
  put(dir, "tests/register.ts", readFileSync(join(REPO, "tests/register.ts"), "utf8") + LOG_RAN);
  put(dir, "tests/cloudflare-test-loader.ts", readFileSync(join(REPO, "tests/cloudflare-test-loader.ts"), "utf8"));
  put(dir, "package.json", projectPackage());
  put(dir, "step.cjs", STEP);
  put(dir, ".gitignore", "node_modules\n");
  put(dir, "node_modules/typescript/package.json", "{}\n");
  put(dir, "node_modules/cf/package.json", "{}\n");
  put(dir, "src/a.ts", 'export const a = "a";\n');
  put(dir, "src/b.ts", 'export const b = "b";\n');
  put(dir, "src/built.ts", 'export const built = "built";\n');
  put(dir, "server/low.ts", 'export const low = "low";\n');
  put(dir, "server/top.ts", 'import { low } from "./low.ts";\nexport const top = low;\n');
  put(dir, "docs/note.md", "note\n");
  put(dir, "docs/spare.md", "spare\n");
  for (const [name, text] of Object.entries(TEST_FILES)) put(dir, "tests/" + name, text);
  git(dir, ["init", "-q"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "fixture"]);
  return { dir, log: join(root, "steps.log") };
}

function checkChanged(f: Fixture, env: NodeJS.ProcessEnv = {}): Promise<Result> {
  return run("bun", ["run", "check:changed"], f.dir, { CHECK_LOG: f.log, ...env });
}

function ranLog(f: Fixture): string[] {
  if (!existsSync(f.log)) return [];
  return readFileSync(f.log, "utf8")
    .split("\n")
    .filter((line) => line.length > 0);
}

function expectRan(f: Fixture, result: Result, names: string[]) {
  const log = ranLog(f);
  for (const name of names)
    assert.ok(log.includes(name), name + " did not run. log: " + log.join(" ") + "\n" + tail(result.output));
}

function expectSkipped(f: Fixture, result: Result, names: string[]) {
  const log = ranLog(f);
  for (const name of names)
    assert.ok(!log.includes(name), name + " ran but should not. log: " + log.join(" ") + "\n" + tail(result.output));
}

function expectEverything(f: Fixture, result: Result) {
  assert.equal(result.status, 0, tail(result.output));
  expectRan(f, result, [...TESTS, ...STEPS]);
}

test("package.json has a check:changed script", () => {
  assert.ok(repoLine("check:changed").length > 0);
});

test("the leaf: an edit to src/a.ts runs a.test.ts only, and every fake step", CONCURRENT, async (t) => {
  const f = fixture(t);
  put(f.dir, "src/a.ts", 'export const a = "a";\n// edited\n');
  const result = await checkChanged(f);
  assert.equal(result.status, 0, tail(result.output));
  expectRan(f, result, ["a.test.ts", ...STEPS]);
  expectSkipped(f, result, ["b.test.ts", "deep.test.ts"]);
});

test("the deep import: an edit to server/low.ts runs deep.test.ts, not a.test.ts", CONCURRENT, async (t) => {
  const f = fixture(t);
  put(f.dir, "server/low.ts", 'export const low = "low";\n// edited\n');
  const result = await checkChanged(f);
  assert.equal(result.status, 0, tail(result.output));
  expectRan(f, result, ["deep.test.ts"]);
  expectSkipped(f, result, ["a.test.ts"]);
});

test("own file and new file: an edit to b.test.ts and an untracked c.test.ts run both", CONCURRENT, async (t) => {
  const f = fixture(t);
  put(f.dir, "tests/b.test.ts", TEST_FILES["b.test.ts"] + "// edited\n");
  put(f.dir, "tests/c.test.ts", fakeTest("c.test.ts", "", "  assert.equal(1, 1);"));
  const result = await checkChanged(f);
  assert.equal(result.status, 0, tail(result.output));
  expectRan(f, result, ["b.test.ts", "c.test.ts"]);
});

for (const name of ["odd name.test.ts", "[odd].test.ts", "odd$name.test.ts"]) {
  test("odd file name: a failing untracked " + name + " fails the check", CONCURRENT, async (t) => {
    const f = fixture(t);
    put(f.dir, "tests/" + name, fakeTest(name, "", '  assert.fail("odd name own message");'));
    const result = await checkChanged(f);
    assert.notEqual(result.status, 0, tail(result.output));
    assert.ok(result.output.includes("odd name own message"), tail(result.output));
  });
}

test("a comment with 'import type' in it doesn't hide the import below it", CONCURRENT, async (t) => {
  const f = fixture(t);
  const head = '// The value here, not import type names, is real\nimport { a } from "../src/a.ts";';
  put(f.dir, "tests/note.test.ts", fakeTest("note.test.ts", head, '  assert.equal(a, "a");'));
  git(f.dir, ["add", "-A"]);
  git(f.dir, ["commit", "-q", "-m", "note"]);
  put(f.dir, "src/a.ts", 'export const a = "a";\n// edited\n');
  const result = await checkChanged(f);
  assert.equal(result.status, 0, tail(result.output));
  expectRan(f, result, ["note.test.ts"]);
});

test("two edits: src/a.ts and server/low.ts run a.test.ts and deep.test.ts", CONCURRENT, async (t) => {
  const f = fixture(t);
  put(f.dir, "src/a.ts", 'export const a = "a";\n// edited\n');
  put(f.dir, "server/low.ts", 'export const low = "low";\n// edited\n');
  const result = await checkChanged(f);
  assert.equal(result.status, 0, tail(result.output));
  expectRan(f, result, ["a.test.ts", "deep.test.ts"]);
});

test("opened by path: an edit to docs/note.md runs reads.test.ts", CONCURRENT, async (t) => {
  const f = fixture(t);
  put(f.dir, "docs/note.md", "note, edited\n");
  const result = await checkChanged(f);
  assert.equal(result.status, 0, tail(result.output));
  expectRan(f, result, ["reads.test.ts"]);
});

test("computed import: an edit to the module behind it runs built.test.ts", CONCURRENT, async (t) => {
  const f = fixture(t);
  put(f.dir, "src/built.ts", 'export const built = "built";\n// edited\n');
  const result = await checkChanged(f);
  assert.equal(result.status, 0, tail(result.output));
  expectRan(f, result, ["built.test.ts"]);
});

test(
  "a failing a.test.ts after an edit to src/a.ts: exit is not 0 and the output has its message",
  CONCURRENT,
  async (t) => {
    const f = fixture(t);
    put(f.dir, "src/a.ts", 'export const a = "broken";\n');
    const result = await checkChanged(f);
    assert.notEqual(result.status, 0, tail(result.output));
    assert.ok(result.output.includes("a.test.ts own message"), tail(result.output));
  },
);

for (const step of STEPS) {
  test("a failing " + step + " step: exit is not 0 and the output names it", CONCURRENT, async (t) => {
    const f = fixture(t);
    put(f.dir, "src/a.ts", 'export const a = "a";\n// edited\n');
    const result = await checkChanged(f, { STEP_FAIL: step });
    assert.notEqual(result.status, 0, tail(result.output));
    assert.ok(result.output.includes("step " + step + " failed"), tail(result.output));
  });
}

// Each of these is an edit or state the rules send to the full run.
const EVERYTHING: [string, (f: Fixture) => void][] = [
  [
    "an unused key added to package.json",
    (f) => {
      const pkg = JSON.parse(readFileSync(join(f.dir, "package.json"), "utf8")) as Record<string, unknown>; // as: the fixture's own package.json
      pkg.unusedKey = "not a script";
      put(f.dir, "package.json", JSON.stringify(pkg, null, 2) + "\n");
    },
  ],
  ["a tsconfig.json added", (f) => put(f.dir, "tsconfig.json", "{}\n")],
  [
    "src/b.ts deleted, with b.test.ts kept loadable",
    (f) => {
      rmSync(join(f.dir, "src/b.ts"));
      put(f.dir, "tests/b.test.ts", fakeTest("b.test.ts", "", "  assert.ok(true);"));
    },
  ],
  ["docs/spare.md renamed with git mv", (f) => git(f.dir, ["mv", "docs/spare.md", "docs/spare-renamed.md"])],
  ["no edit", () => {}],
  ["no git", (f) => rmSync(join(f.dir, ".git"), { recursive: true, force: true })],
];

for (const [label, change] of EVERYTHING) {
  test("everything runs when: " + label, CONCURRENT, async (t) => {
    const f = fixture(t);
    change(f);
    const result = await checkChanged(f);
    expectEverything(f, result);
  });
}

test("no edit and a failing test committed: the full run exits non-zero", CONCURRENT, async (t) => {
  const f = fixture(t);
  put(f.dir, "src/a.ts", 'export const a = "broken";\n');
  git(f.dir, ["add", "-A"]);
  git(f.dir, ["commit", "-q", "-m", "broken"]);
  const result = await checkChanged(f);
  assert.notEqual(result.status, 0, tail(result.output));
  assert.ok(ranLog(f).includes("a.test.ts"), tail(result.output));
});

test("no memory: the same edit twice runs a.test.ts twice", CONCURRENT, async (t) => {
  const f = fixture(t);
  put(f.dir, "src/a.ts", 'export const a = "a";\n// edited\n');
  const first = await checkChanged(f);
  assert.equal(first.status, 0, tail(first.output));
  const second = await checkChanged(f);
  assert.equal(second.status, 0, tail(second.output));
  assert.equal(ranLog(f).filter((name) => name === "a.test.ts").length, 2);
});

const paragraphs = (text: string) => text.split(/\n\s*\n/);

test("docs: DEVELOPMENT.md says when to use check:changed and that check:box is needed before a push", () => {
  const dev = readFileSync(join(REPO, "docs/DEVELOPMENT.md"), "utf8");
  assert.ok(
    paragraphs(dev).some((p) => p.includes("check:changed")),
    "docs/DEVELOPMENT.md does not name check:changed",
  );
  assert.ok(
    paragraphs(dev).some(
      (p) => p.includes("check:changed") && /everything|whole repo|full run|runs all|every/i.test(p),
    ),
    "docs/DEVELOPMENT.md does not say when check:changed runs everything",
  );
  assert.ok(
    paragraphs(dev).some((p) => p.includes("check:box") && /push/i.test(p)),
    "docs/DEVELOPMENT.md does not say check:box is still needed before a push",
  );
});

test("docs: AGENTS.md names check:changed and stays at 8,192 bytes or less", () => {
  const agents = readFileSync(join(REPO, "AGENTS.md"), "utf8");
  assert.ok(agents.includes("check:changed"), "AGENTS.md does not name check:changed");
  const bytes = Buffer.byteLength(agents);
  assert.ok(bytes <= 8192, "AGENTS.md is " + bytes + " bytes, over 8,192");
});
