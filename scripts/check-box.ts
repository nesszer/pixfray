// Runs `bun run check` on a cloud box (the `box` command) so the work stays off this machine. Without `box`, or when the
// box itself fails before the check starts, it runs the check here. Exits with the check's status.
// Usage: bun run check:box
import { spawn, spawnSync } from "node:child_process";
import { STARTED, boxVerdict } from "./lib/check-box.ts";

// box sends the files without .git, and the check lists files through git, so the box gets a throwaway repo.
const REMOTE = [
  "set -e",
  "command -v bun >/dev/null || npm i -g bun >/dev/null",
  "[ -d .git ] || git init -q .",
  "git add -A",
  "git -c user.name=box -c user.email=box@example.invalid commit -q --no-verify --allow-empty -m box",
  "bun install --frozen-lockfile",
  "echo " + STARTED,
  "bun run check",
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
  process.exitCode = spawnSync("bun run check", { stdio: "inherit", shell: true }).status ?? 1;
} else process.exitCode = verdict;
