// Runs `bun run check` on a cloud box (the `box` command) so the work stays off this machine. Without `box`, or when the
// box itself fails before the check starts, it runs the check here. Exits with the check's status.
// Usage: bun run check:box
import { spawnSync } from "node:child_process";

// box sends the files without .git, and the check lists files through git, so the box gets a throwaway repo.
const REMOTE = [
  "set -e",
  "command -v bun >/dev/null || npm i -g bun >/dev/null",
  "[ -d .git ] || git init -q .",
  "git add -A",
  "git -c user.name=box -c user.email=box@example.invalid commit -q --no-verify --allow-empty -m box",
  "bun install --frozen-lockfile",
  "bun run check",
].join("\n");
// box's own failures: over budget, no container free, could not run the command
const BOX_FAILED = [3, 4, 125];

const box = spawnSync("box", ["run", REMOTE], { stdio: "inherit" });
if (!box.error && box.status !== null && !BOX_FAILED.includes(box.status)) process.exit(box.status);
if (box.signal) process.exit(130);
console.log("check:box: no box (" + (box.error?.message ?? "exit " + box.status) + "), running the check here");
const local = spawnSync("bun run check", { stdio: "inherit", shell: true });
process.exit(local.status ?? 1);
