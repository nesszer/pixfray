// Runs `bun run check` on a cloud box (the `box` command) so the work stays off this machine. Without `box`, or when the
// box itself fails before the check starts, it runs the check here. Exits with the check's status.
// Usage: bun run check:box
//        bun run ci:box   every pull request check: also the build, the audit and a secret scan of the branch's history.
//                         Needs a clean tree, so the result is about the commit. The scan runs here: a box gets no history.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { STARTED, boxVerdict } from "./lib/check-box.ts";

const ci = process.argv.includes("--ci");
const CHECKS = ci ? ["bun run check", "bunx cf build", "bun run audit"] : ["bun run check"];
if (ci) {
  if (execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim()) {
    console.error("ci:box: commit or remove your changes first, so the result is about a commit");
    process.exit(1);
  }
  const scan = ["git", "--config", ".gitleaks.toml", "--redact", "--no-banner", "--log-opts=HEAD", "."];
  if (spawnSync("gitleaks", scan, { stdio: "inherit" }).status !== 0) {
    console.error("ci:box: the secret scan failed, or gitleaks is not installed");
    process.exit(1);
  }
}

// box sends the files without .git, and the check lists files through git, so the box gets a throwaway repo. The box
// ships its own Bun, so when it differs from package.json's packageManager the pinned one is installed under $HOME
// (`npm i -g` has no permission there). A box started from a saved copy can hold a .git with no HEAD, so the
// throwaway repo is made new each time.
const REMOTE = [
  "set -e",
  'want=$(node -p \'require("./package.json").packageManager.split("@")[1]\')',
  'if [ "$(bun --version 2>/dev/null)" != "$want" ]; then',
  '  npm i --no-save --prefix "$HOME/.pixfray-bun" "bun@$want" >/dev/null',
  '  export PATH="$HOME/.pixfray-bun/node_modules/.bin:$PATH"',
  "fi",
  "rm -rf .git",
  "git init -q .",
  "git add -A",
  "git -c user.name=box -c user.email=box@example.invalid commit -q --no-verify --allow-empty -m box",
  "bun install --frozen-lockfile",
  "echo " + STARTED,
  ...CHECKS,
].join("\n");
const box = spawn("box", ["run", REMOTE], { stdio: ["ignore", "pipe", "inherit"] });
let output = "";
box.stdout.setEncoding("utf8").on("data", (chunk: string) => {
  output += chunk;
  process.stdout.write(chunk);
});
const status = await new Promise<number | null>((resolve) => {
  box.once("error", () => resolve(null)); // no box command on this machine
  box.once("close", resolve);
});
const verdict = boxVerdict(output, status);
if (verdict === "run here") {
  console.log("check:box: the check did not start on a box, running it here");
  process.exitCode = spawnSync(CHECKS.join(" && "), { stdio: "inherit", shell: true }).status ?? 1;
} else process.exitCode = verdict;
if (ci) {
  const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  const where = verdict === "run here" ? "on this machine, not a box" : "on a box";
  console.log(`ci:box: ${commit} ${process.exitCode === 0 ? "passed" : "FAILED"} ${where}`);
}
