// Keeps format, lint and type checks on Bun's built-in tools at one pinned version (docs/DEVELOPMENT.md, "Format, lint
// and types"). .oxlintrc.json and .oxfmtrc.json must stay at the repo root: without them bun lint and bun fmt look
// up parent folders and could use another project's config.
// Run with: node --import ./tests/register.ts --test tests/toolchain.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { URL as NodeURL } from "node:url";

interface Repo {
  root: string[];
  files: Record<string, string>;
}

const RETIRED_PACKAGE = /^(?:oxfmt|oxlint|oxlint-tsgolint|prettier|eslint|eslint-.+|@typescript-eslint\/.+)$/;
const RETIRED_COMMAND = /(?:^|[\s;&|("'`/])(oxfmt|oxlint|prettier|eslint|tsc)(?=$|[\s;&|)"'`@<>])/m;
const BUN_TOOL = /\bbunx?\s+(?:--\S+\s+)*(fmt|lint|check)(?=$|[\s)"'`<>])/;
const OTHER_CONFIG = /^(?:\.prettierrc|\.eslintrc|eslint\.config\.|prettier\.config\.)/;
const CIRCLECI = ".circleci/config.yml";
const CONFIGS = [".oxlintrc.json", ".oxfmtrc.json"];
// Comments do not count: a # at the start of a line or after a space, outside quotes, runs to the end of the line.
const COMMENT = /^((?:[^"'#\n]|"(?:\\.|[^"\\\n])*"|'[^'\n]*'|(?<!^)(?<![ \t])#)*)(?<=^|[ \t])#.*$/gm;

function problems({ root, files }: Repo): string[] {
  const found: string[] = [];
  // as: package.json's shape; a missing field reads as undefined
  const pkg = JSON.parse(files["package.json"] ?? "{}") as {
    packageManager?: string;
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
  };
  const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies };
  for (const name of Object.keys(deps))
    if (RETIRED_PACKAGE.test(name)) found.push(`package.json: ${name} is a retired package`);

  const [, exact, major, minor] = /^bun@((\d+)\.(\d+)\.\d+)$/.exec(pkg.packageManager ?? "") ?? [];
  const pinned = Number(major) > 1 || (Number(major) === 1 && Number(minor) >= 5) ? exact : undefined;
  if (!pinned) found.push("package.json: packageManager must be an exact bun@1.5.0 or newer");

  // Everything that runs a command: package.json scripts, then hooks and workflows without their comment lines.
  const commands: [where: string, text: string][] = Object.entries(pkg.scripts ?? {}).map(([name, run]) => [
    `package.json script ${name}`,
    run,
  ]);
  let setups = 0;
  for (const [file, text] of Object.entries(files)) {
    if (file === "package.json") continue;
    const code = text.replace(COMMENT, "$1");
    commands.push([file, code]);
    for (const step of code.split(/^\s*- /m).filter((s) => s.includes("oven-sh/setup-bun@"))) {
      setups++;
      const version = /^\s*bun-version:\s*["']?([^"'\s#]+)/m.exec(step)?.[1];
      if (!version || version !== pinned)
        found.push(`${file}: setup-bun needs bun-version equal to packageManager, got ${version ?? "none"}`);
    }
  }
  if (setups === 0) found.push(".github/workflows: no setup-bun step found");
  const circleBun = /^\s*BUN_VERSION:\s*["']?([^"'\s#]+)/m.exec(files[CIRCLECI] ?? "")?.[1];
  if (!circleBun || circleBun !== pinned)
    found.push(`${CIRCLECI}: BUN_VERSION must equal packageManager, got ${circleBun ?? "none"}`);

  for (const [where, text] of commands) {
    const retired = RETIRED_COMMAND.exec(text)?.[1];
    if (retired) found.push(`${where}: runs the retired command ${retired}`);
    for (const part of text.split(/&&|\|\||[;&|\n]/)) {
      const tool = BUN_TOOL.exec(part)?.[1];
      if (!tool) continue;
      if (!/\s--no-script(?=$|[\s)"'`<>])/.test(part)) found.push(`${where}: bun ${tool} needs --no-script`);
      const threads = Number(/\s--threads=(\d+)(?=$|[\s)"'`<>])/.exec(part)?.[1]);
      if (tool === "lint" && !(threads >= 1 && threads <= 4)) found.push(`${where}: bun lint needs --threads=1 to 4`);
    }
  }

  for (const name of root) if (OTHER_CONFIG.test(name)) found.push(`${name}: prettier and eslint configs are retired`);
  for (const name of CONFIGS) if (!root.includes(name)) found.push(`${name}: must stay at the repo root`);
  return found;
}

const base = new NodeURL("../", import.meta.url);
const list = (dir: string) => readdirSync(new NodeURL(dir, base));
const paths = [
  "package.json",
  CIRCLECI,
  ...list(".githooks/").map((name) => ".githooks/" + name),
  ...list(".github/workflows/").map((name) => ".github/workflows/" + name),
];
const repo: Repo = {
  root: list("./"),
  files: Object.fromEntries(paths.map((file) => [file, readFileSync(new NodeURL(file, base), "utf8")])),
};

test("format, lint and type checks stay on the pinned Bun tools", () => {
  assert.deepEqual(problems(repo), []);
});

test("each way back to the old tools is named", () => {
  const swap = (file: string, from: string, to: string): Repo => {
    const text = repo.files[file] ?? "";
    assert.ok(text.includes(from), `${file} holds ${from}`);
    return { ...repo, files: { ...repo.files, [file]: text.replace(from, to) } };
  };
  const ci = ".github/workflows/ci.yml";
  const hook = ".githooks/pre-push";
  const without = (gone: string): Repo => ({ ...repo, root: repo.root.filter((name) => name !== gone) });
  const cases: [Repo, RegExp][] = [
    [swap("package.json", '"vite":', '"eslint-plugin-x": "1", "vite":'), /eslint-plugin-x is a retired package/],
    [swap("package.json", "bun scripts/strict-check.ts", "tsc -p x.json"), /retired command tsc/],
    [swap(ci, "run: bun run check", "run: bunx oxlint"), /retired command oxlint/],
    [swap(ci, "bun-version: 1.5.0", "bun-version: latest"), /setup-bun needs bun-version/],
    [swap(ci, "bun-version: 1.5.0", "bun-version: 1.5.1"), /setup-bun needs bun-version/],
    [swap("package.json", "bun@1.5.0", "bun@1.4.2"), /packageManager must be/],
    [swap("package.json", '"vite":', '"oxfmt": "1", "vite":'), /oxfmt is a retired package/],
    [
      swap("package.json", '"vite":', '"@typescript-eslint/parser": "1", "vite":'),
      /@typescript-eslint\/parser is a retired package/,
    ],
    [
      swap(hook, "bun run --silent test:unit", "bunx prettier --check ."),
      /pre-push: runs the retired command prettier/,
    ],
    [swap(ci, "bun-version: 1.5.0", ""), /setup-bun needs bun-version equal to packageManager, got none/],
    [swap(CIRCLECI, "BUN_VERSION: 1.5.0", "BUN_VERSION: 1.5.1"), /BUN_VERSION must equal packageManager, got 1\.5\.1/],
    [swap(CIRCLECI, "BUN_VERSION: 1.5.0", ""), /BUN_VERSION must equal packageManager, got none/],
    [swap("package.json", "bun@1.5.0", "bun@^1.5.0"), /packageManager must be/],
    [swap("package.json", "--threads=4", "--threads=8"), /needs --threads=1 to 4/],
    [swap("package.json", "--threads=4 ", ""), /needs --threads=1 to 4/],
    [swap("package.json", "bun lint --no-script", "bun lint"), /bun lint needs --no-script/],
    [swap("package.json", "bun fmt --no-script", "bun fmt"), /bun fmt needs --no-script/],
    [swap("package.json", "bun check --no-script", "bun check"), /bun check needs --no-script/],
    [{ ...repo, root: [...repo.root, "eslint.config.js"] }, /eslint\.config\.js/],
    [{ ...repo, root: [...repo.root, ".prettierrc"] }, /\.prettierrc/],
    [without(".oxlintrc.json"), /\.oxlintrc\.json: must stay/],
    [without(".oxfmtrc.json"), /\.oxfmtrc\.json: must stay/],
  ];
  for (const [broken, message] of cases) assert.match(problems(broken).join("\n"), message);
});

test("comments and a newer pinned Bun are accepted", () => {
  const commented = (repo.files[".githooks/pre-push"] ?? "").replace("set -e", "set -e # not tsc");
  assert.deepEqual(problems({ ...repo, files: { ...repo.files, ".githooks/pre-push": commented + "# eslint\n" } }), []);
  const newer = Object.fromEntries(
    Object.entries(repo.files).map(([file, text]) => [
      file,
      text
        .replaceAll("bun@1.5.0", "bun@1.6.0")
        .replaceAll("bun-version: 1.5.0", "bun-version: 1.6.0")
        .replaceAll("BUN_VERSION: 1.5.0", "BUN_VERSION: 1.6.0"),
    ]),
  );
  assert.deepEqual(problems({ ...repo, files: newer }), []);
});

test("quoted, substituted and redirected commands are still read, and quoted comments are not", () => {
  const hook = ".githooks/pre-push";
  const plus = (line: string) =>
    problems({ ...repo, files: { ...repo.files, [hook]: (repo.files[hook] ?? "") + line + "\n" } }).join("\n");
  for (const line of ['run: "bun lint"', "run: 'bun fmt'", "out=$(bun check)", "bun lint>log"])
    assert.match(plus(line), /needs --no-script/, line);
  assert.match(plus("tsc>log"), /retired command tsc/);
  assert.match(plus('echo "a #b" && tsc'), /retired command tsc/);
  for (const line of ["set -e # don't run tsc here", 'bun run check # was "tsc"', "# isn't oxlint"])
    assert.equal(plus(line), "", line);
});
