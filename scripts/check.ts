// `bun run check` runs its steps side by side: format, lint, the type checks, strict-check, agent-rules and the unit
// tests. The steps come from package.json (check:fast:run, then test:unit:run). A passing step is one line; each failed step is
// named and its whole output is printed at the end. Exit 0 only when every step passed.
// A full pass without a shard counts for the git hooks (scripts/lib/pass-record.ts); a sharded run records nothing.
// Usage: node scripts/check.ts [--shard=<i>/<n>]
//   With a shard, the unit tests run only shard i of n (node --test-shard). Shard 1 also runs every other step; shards
//   2 and up run only their unit tests. scripts/lib/check-box.ts sends the three shards to three boxes.
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { recordPass, snapshot } from "./lib/pass-record.ts";

// package.json is read as JSON; expand() and script() check that each script they use exists.
const scripts = (JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> }).scripts;

function script(name: string): string {
  const text = scripts[name];
  if (text === undefined) throw new Error("package.json has no script " + name);
  return text;
}

// The steps of a script: its ` && ` parts, each `bun run <script>` part expanded again. Any other part is one step.
export function expand(name: string): string[] {
  return script(name)
    .split(" && ")
    .flatMap((part) => {
      const inner = /^bun run ([\w:-]+)$/.exec(part)?.[1];
      return inner !== undefined && scripts[inner] !== undefined ? expand(inner) : [part];
    });
}

const USAGE = "usage: node scripts/check.ts [--shard=<i>/<n>]";
const [arg = ""] = process.argv.slice(2);
const shardArg = /^--shard=(\d+)\/(\d+)$/.exec(arg);
const shard = shardArg ? { index: Number(shardArg[1]), count: Number(shardArg[2]) } : undefined;
if (process.argv.length > 3 || (arg !== "" && (!shard || shard.index < 1 || shard.index > shard.count))) {
  console.error(USAGE);
  process.exit(2);
}

// The unit test command, with the shard and the worker count after `--test` when sharded.
function unitCommand(): string {
  const unit = script("test:unit:run");
  if (!shard) return unit;
  const flag = " --test ";
  if (!unit.includes(flag)) throw new Error("test:unit:run has no` --test ` to shard");
  return unit.replace(
    flag,
    flag + "--test-concurrency=" + availableParallelism() + " --test-shard=" + shard.index + "/" + shard.count + " ",
  );
}

const steps = !shard || shard.index === 1 ? [...expand("check:fast:run"), unitCommand()] : [unitCommand()];

type Result = { command: string; ok: boolean; output: string };
const children = new Set<ChildProcess>();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    for (const child of children) child.kill();
    process.exit(130);
  });
}

// Starts one step with its output held. Records its result once: the first of close or error decides it.
function runStep(command: string): Promise<Result> {
  const started = Date.now();
  return new Promise((resolve) => {
    let output = "";
    let settled = false;
    const end = (exit: string, ok: boolean) => {
      if (settled) return;
      settled = true;
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      console.log(
        ok ? "passed " + seconds + " s  " + command : "FAILED " + seconds + " s  " + command + " (exit " + exit + ")",
      );
      resolve({ command, ok, output });
    };
    let child: ChildProcess;
    try {
      child = spawn(command, { shell: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      output += String(error);
      end("error", false);
      return;
    }
    children.add(child);
    const collect = (chunk: string) => (output += chunk);
    child.stdout?.setEncoding("utf8").on("data", collect);
    child.stderr?.setEncoding("utf8").on("data", collect);
    child.on("error", (error) => {
      output += "\n" + error.message;
      children.delete(child);
      end("error", false);
    });
    child.on("close", (code, signal) => {
      children.delete(child);
      end(String(code ?? signal ?? "error"), code === 0);
    });
  });
}

const before = shard ? undefined : snapshot();
const results = await Promise.all(steps.map(runStep));
const failed = results.filter((r) => !r.ok);
for (const result of failed) {
  console.log("=== FAILED: " + result.command);
  console.log(result.output.trimEnd());
}
const passed = results.length - failed.length;
console.log(
  "check: " +
    passed +
    " of " +
    results.length +
    " steps passed" +
    (failed.length > 0 ? "; failed: " + failed.map((r) => r.command).join(", ") : ""),
);
process.exitCode = results.length > 0 && failed.length === 0 ? 0 : 1;
if (process.exitCode === 0) recordPass(before, "fast", "unit");
