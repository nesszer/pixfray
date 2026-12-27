// Runs on `bun install` (the prepare script). Points git at a hooks folder inside the git directory,
// <git dir>/pixfray-hooks/, which holds two shims, pre-commit and pre-push. Each shim runs the matching
// .githooks/<name> file of the checkout being committed or pushed: gitleaks plus `bun run check:fast` (format,
// lint and types) before each commit, and gitleaks over the pushed commits plus `bun run test:unit` before each push.
// The folder is fixed instead of .githooks/ because git runs whatever hook files a checkout brings: a branch that
// adds .githooks/post-checkout would run it on checkout. Outside a git checkout, such as an unpacked tarball, it
// does nothing. If a step fails it prints one line and leaves core.hooksPath unchanged.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HOOKS = ["pre-commit", "pre-push"];

const shim = (name: string): string => `#!/bin/sh
if [ -x ./.githooks/${name} ]; then exec ./.githooks/${name} "$@"; fi
exit 0
`;

function git(args: string[]): string {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${result.stderr.trim() || "no output"}`);
  }
  return result.stdout.trim();
}

const inside = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { encoding: "utf8" });
if (inside.status === 0 && inside.stdout.trim() === "true") {
  try {
    const folder = join(git(["rev-parse", "--path-format=absolute", "--git-common-dir"]), "pixfray-hooks");
    mkdirSync(folder, { recursive: true });
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isFile() && !HOOKS.includes(entry.name)) rmSync(join(folder, entry.name));
    }
    for (const name of HOOKS) {
      const temp = join(folder, `${name}.${process.pid}.tmp`);
      writeFileSync(temp, shim(name));
      chmodSync(temp, 0o755);
      renameSync(temp, join(folder, name));
    }
    git(["config", "core.hooksPath", folder.replace(/\\/g, "/")]);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`install-hooks: could not set up the git hooks (${reason}); core.hooksPath unchanged`);
  }
}
