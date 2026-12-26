// "bun run check:changed": the quick check after editing a file or a few. Format, lint, types, strict-check and agent-rules
// run on the whole repo, as in "bun run check"; of the unit tests, only the ones the edited files can change
// (scripts/lib/changed-tests.ts). Edited files are the ones git sees as changed or new since the last commit. When it can't
// tell (a config, a deleted file, nothing edited, no git), it runs "bun run check". Run that one before you push.
// Usage: node scripts/check-changed.ts [--list]   --list prints the unit tests it would run, and runs nothing
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pickTests, type Pick } from "./lib/changed-tests.ts";

const ALL_TESTS = '"tests/*.test.ts"';

// The edited files, or why they can't be told.
function pick(): Pick {
  const git = spawnSync("git", ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { encoding: "utf8" });
  if (git.status !== 0) return { all: "git status failed" };
  const lines = git.stdout.split("\0").filter(Boolean);
  const other = lines.find((line) => !/^(?:[ AM][ M]|\?\?) /.test(line));
  if (other !== undefined) return { all: "a file was deleted, renamed or is in conflict" };
  return pickTests(lines.map((line) => line.slice(3)));
}

// The steps of a package.json script: its " && " parts, with each "bun run <name>" opened up, as scripts/check.ts does.
function steps(name: string): string[] {
  const text = scripts[name];
  if (text === undefined) throw new Error("package.json has no script " + name);
  return text.split(" && ").flatMap((part) => {
    const inner = /^bun run ([\w:-]+)$/.exec(part)?.[1];
    return inner === undefined ? [part] : steps(inner);
  });
}

function run(command: string): Promise<boolean> {
  const started = performance.now();
  return new Promise((resolve) => {
    const child = spawn(command, { shell: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.on("error", (error) => (output += error.message));
    child.on("close", (code) => {
      const seconds = ((performance.now() - started) / 1000).toFixed(1);
      const short = command.length > 90 ? command.slice(0, 87) + "..." : command;
      if (code !== 0) console.log(output.trimEnd());
      console.log((code === 0 ? "passed " : "FAILED ") + seconds + " s  " + short);
      resolve(code === 0);
    });
  });
}

// as: package.json is read as JSON; steps() checks that each script exists
const scripts = (JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> }).scripts;
const args = process.argv.slice(2);
const list = args[0] === "--list";
if (args.length > (list ? 1 : 0)) {
  console.error("usage: node scripts/check-changed.ts [--list]");
  process.exit(2);
}
const picked = pick();
if ("all" in picked) {
  console.log("check:changed: " + picked.all + ", so everything runs (bun run check)");
  process.exitCode = list ? 0 : (spawnSync("bun", ["run", "check"], { stdio: "inherit" }).status ?? 1);
} else {
  const { tests, total, stale } = picked;
  for (const note of stale) console.log("note: " + note);
  if (list) for (const test of tests) console.log(test);
  else {
    const unit = steps("test:unit:run");
    if (unit.length !== 1 || !unit[0]?.includes(ALL_TESTS))
      throw new Error("test:unit:run no longer ends in " + ALL_TESTS);
    const commands = steps("check:fast:run");
    if (tests.length > 0) commands.push(unit[0].replace(ALL_TESTS, tests.join(" ")));
    const results = await Promise.all(commands.map(run));
    const failed = results.filter((ok) => !ok).length;
    console.log(
      "check:changed: " +
        (failed === 0 ? "passed" : failed + " FAILED") +
        ", with " +
        tests.length +
        " of " +
        total +
        " unit test files; bun run check runs them all",
    );
    process.exitCode = failed === 0 ? 0 : 1;
  }
}
