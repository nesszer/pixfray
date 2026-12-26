// Runs the check on cloud boxes (the `box` command) so the work stays off this machine. The check is split over PARTS boxes
// that run side by side; without `box`, or when a box fails before the check starts, the part runs here. Exits 0 only when
// every part passed. When every part passed and nothing changed meanwhile, the pass counts for the git hooks.
// Usage: bun run check:box
//        bun run ci:box   every pull request check: also the build, the audit and a secret scan of the branch's history.
//                         Needs a clean tree, so the result is about the commit. The scan runs here: a box gets no history.
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { PARTS, boxCommands, boxRemote, boxVerdict, STARTED } from "./lib/check-box.ts";
import { recordPass, snapshot } from "./lib/pass-record.ts";

const ci = process.argv.includes("--ci");
const boxes = boxCommands(ci);
const startedAt = Date.now();
const children = new Set<ChildProcess>();

function killAll(): void {
  for (const child of children) child.kill();
}
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    killAll();
    process.exit(130);
  });
}

// The commit and the working tree. A box gets the files when it starts, so a change after that would be checked too.
function state(): string {
  return (
    execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }) +
    execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" })
  );
}

if (ci) {
  if (execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim()) {
    console.error("ci:box: commit or remove your changes first, so the result is about a commit");
    process.exit(1);
  }
}
const before = ci ? state() : "";
const commit = ci ? execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim() : "";
const files = snapshot(); // taken before any box gets the files; undefined when the tree is not clean

// Stops the run when the files changed since the start, so the result is not about one commit.
function stopIfChanged(): void {
  if (ci && state() !== before) {
    console.error(
      "ci:box: files changed before every box had them, so the result is not about one commit; run it again",
    );
    killAll();
    process.exit(1);
  }
}

// Starts the secret scan here, held until it ends. A failed scan (or no gitleaks) ends the run at once.
function secretScan(): Promise<void> {
  const scan = ["git", "--config", ".gitleaks.toml", "--redact", "--no-banner", "--log-opts=HEAD", "."];
  return new Promise((resolve) => {
    let output = "";
    const child = spawn("gitleaks", scan, { stdio: ["ignore", "pipe", "pipe"] });
    children.add(child);
    const collect = (chunk: string) => (output += chunk);
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);
    const fail = () => {
      killAll();
      console.log(output.trimEnd());
      console.error("ci:box: the secret scan failed, or gitleaks is not installed");
      process.exit(1);
    };
    child.on("error", fail);
    child.on("close", (code) => {
      children.delete(child);
      if (code === 0) resolve();
      else fail();
    });
  });
}

type Box = { commands: string[]; output: string; status: number | null };

// Runs one box's remote text. The first time its start line shows, the tree must still be the one that was checked.
function runBox(commands: string[]): Promise<Box> {
  return new Promise((resolve) => {
    const child = spawn("box", ["run", boxRemote(commands)], { stdio: ["ignore", "pipe", "pipe"] });
    children.add(child);
    let output = "";
    let seen = false;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
      if (ci && !seen && output.split(/\r?\n/).includes(STARTED)) {
        seen = true;
        stopIfChanged();
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    child.once("error", () => {
      children.delete(child);
      resolve({ commands, output, status: null }); // no box command on this machine
    });
    child.once("close", (status) => {
      children.delete(child);
      resolve({ commands, output, status });
    });
  });
}

const boxRuns = Promise.all(boxes.map((commands) => runBox(commands)));
const [results] = await Promise.all([boxRuns, ci ? secretScan() : undefined]);
const started = results.filter((box) => boxVerdict(box.output, box.status) !== "run here").length;

// Each part's output, in box order: the text after the start line when it started, all of it otherwise.
results.forEach((box, i) => {
  const lines = box.output.split(/\r?\n/);
  const at = lines.indexOf(STARTED);
  console.log("=== box " + (i + 1) + " of " + PARTS);
  console.log((at === -1 ? box.output : lines.slice(at + 1).join("\n")).trimEnd());
});

let exit = 0;
if (started === 0) {
  console.log("check:box: the check did not start on a box, running it here");
  stopIfChanged();
  const serial = ci ? ["bun run check", "bunx cf build", "bun run audit"] : ["bun run check"];
  exit = spawnSync(serial.join(" && "), { stdio: "inherit", shell: true }).status ?? 1;
} else {
  for (const [i, box] of results.entries()) {
    const verdict = boxVerdict(box.output, box.status);
    if (verdict !== "run here") {
      exit = exit || verdict;
      continue;
    }
    console.log("check:box: box " + (i + 1) + " of " + PARTS + " did not start, running its part here");
    stopIfChanged();
    const code = spawnSync(box.commands.join(" && "), { stdio: "inherit", shell: true }).status ?? 1;
    exit = exit || code;
  }
}
process.exitCode = exit;
if (exit === 0 && recordPass(files, "fast", "unit"))
  console.log("check:box: recorded, so the commit and push hooks skip these exact files");
const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
if (ci) {
  console.log("check:box: " + seconds + " s");
  const where = started === PARTS ? "on a box" : started === 0 ? "on this machine, not a box" : "partly on a box";
  console.log("ci:box: " + commit + " " + (exit === 0 ? "passed" : "FAILED") + " " + where);
}
