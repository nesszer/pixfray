// The git hooks' pass record. It remembers which checks passed on exactly these files, one small file per pass in
// the shared git folder so every worktree sees it. When anything is in doubt there is no answer and the check runs.
// scripts/passes.ts asks for the hooks; scripts/check.ts and scripts/check-box.ts record their own passes.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

export type Check = "fast" | "unit";
export interface Snapshot {
  key: string;
  at: number;
  changed: number;
}

const MAX_AGE = 14 * 24 * 60 * 60 * 1000;
// The ignored paths that may exist, because no check reads them (the unit tests make an empty screenshots/). Any other,
// such as .env or .claude/, means run. So does a .ts file in one of them: agent-rules reads those.
const UNREAD = /^(?:(?:node_modules|\.cloudflare|screenshots)\/|\.dev\.vars[^/]*)$/;
const ENV = ["NODE_OPTIONS", "BUN_OPTIONS", "NODE_ENV", "NODE_TEST_CONTEXT", "TZ", "LANG", "LC_ALL"];

function git(...args: string[]): string {
  return execFileSync("git", ["--no-optional-locks", ...args], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

function entries(text: string): string[] {
  return text.split("\0").filter(Boolean);
}

// The installed packages: every file under node_modules with its size and mtime, a link with its target.
function installed(): string {
  const lines: string[] = [];
  const visit = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (folder === "node_modules" && /^(?:\.(?!bin$)|node_modules$)/.test(entry.name)) continue;
      const file = folder + "/" + entry.name;
      if (entry.isDirectory()) visit(file);
      else if (entry.isSymbolicLink()) {
        if (statSync(file, { throwIfNoEntry: false })?.isDirectory())
          throw new Error("a linked package can change unseen: " + file);
        lines.push(file + " " + readlinkSync(file));
      } else {
        const st = lstatSync(file);
        lines.push(file + " " + st.size + " " + st.mtimeMs);
      }
    }
  };
  visit("node_modules");
  return lines.sort().join("\n");
}

function line(check: Check, key: string, at: number): string {
  return check + " " + key + " " + at + "\n";
}

function recordPath(check: Check, key: string): string {
  const common = git("rev-parse", "--path-format=absolute", "--git-common-dir").trim();
  return path.join(common, "pixfray-passes", check + "-" + key);
}

// The state of the files now, or undefined when anything is in doubt (unstaged edits, untracked or unusual files).
export function snapshot(): Snapshot | undefined {
  const at = Date.now();
  try {
    const status = entries(
      git("status", "--porcelain", "-z", "--untracked-files=all", "--ignored=matching", "--no-renames"),
    );
    for (const entry of status) {
      if (/^[MTAD]  /.test(entry)) continue;
      if (entry.startsWith("!! ") && UNREAD.test(entry.slice(3)) && !entry.endsWith(".ts")) continue;
      return undefined;
    }
    if (status.includes("!! screenshots/")) {
      const names = readdirSync("screenshots", { encoding: "utf8", recursive: true });
      if (names.some((name) => name.endsWith(".ts"))) return undefined;
    }
    const tracked = entries(git("ls-files", "-v", "-s", "-z"));
    if (!tracked.every((item) => item.startsWith("H "))) return undefined;
    // Read before any bun call: a test with a fake bun and no node_modules must not see one.
    const packages = installed();
    // Another Bun than the pinned one can exit 0 without linting (1.4.4 does), so its runs never count.
    const bun = execFileSync("bun", ["--revision"], { encoding: "utf8" }).trim();
    // JSON.parse gives any; a missing or different value means run.
    const pinned = JSON.parse(readFileSync("package.json", "utf8")) as { packageManager?: string };
    if (pinned.packageManager !== "bun@" + bun.split("+")[0]) return undefined;
    let changed = 0;
    for (const item of tracked) {
      const file = item.slice(item.indexOf("\t") + 1);
      changed = Math.max(changed, lstatSync(file).ctimeMs);
    }
    const key = createHash("sha256")
      .update(
        JSON.stringify([
          tracked,
          packages,
          process.versions,
          process.platform,
          process.arch,
          bun,
          git("version"),
          ENV.map((name) => process.env[name] ?? null),
        ]),
      )
      .digest("hex");
    return { key, at, changed };
  } catch {
    return undefined;
  }
}

// Writes a record for each check, when the files still match the snapshot taken before the run.
export function recordPass(before: Snapshot | undefined, ...checks: Check[]): boolean {
  if (before === undefined) return false;
  try {
    const after = snapshot();
    if (after === undefined || after.key !== before.key || after.changed > before.at) return false;
    const folder = path.dirname(recordPath("fast", before.key));
    mkdirSync(folder, { recursive: true });
    for (const check of checks) {
      const file = recordPath(check, before.key);
      writeFileSync(file + "." + process.pid, line(check, before.key, before.at));
      renameSync(file + "." + process.pid, file);
    }
    for (const name of readdirSync(folder)) {
      const file = path.join(folder, name);
      const st = statSync(file, { throwIfNoEntry: false });
      if (st && Date.now() - st.mtimeMs > MAX_AGE) rmSync(file, { force: true });
    }
    return true;
  } catch {
    return false;
  }
}

// True only when these exact files, and each commit given, already passed the check, recently and undamaged.
export function hasPassed(check: Check, commits: string[] = []): boolean {
  try {
    const now = snapshot();
    if (now === undefined) return false;
    for (const commit of commits) git("diff-index", "--cached", "--quiet", commit, "--");
    const text = readFileSync(recordPath(check, now.key), "utf8");
    const at = Number(text.split(" ")[2]);
    return text === line(check, now.key, at) && at <= Date.now() && Date.now() - at < MAX_AGE;
  } catch {
    return false;
  }
}
