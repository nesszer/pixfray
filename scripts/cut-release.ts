#!/usr/bin/env node
// The release cut (docs/LIVE_FIX.md "Versions"): rolls every changes/*.md fragment into package.json, CHANGELOG.md,
// changelog/index.html and server/release.ts, bumps the version once and deletes the fragments it used.
//   bun run release:cut [-- --dry-run] [-- --date YYYY-MM-DD]
// --dry-run prints the result and writes nothing. --date overrides today (UTC). It never commits, pushes or deploys:
// commit the result on a release branch and open its PR.
import { spawnSync } from "node:child_process";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cutRelease, pendingFragments, type ReleaseFiles } from "./lib/changes.ts";
import { terminalSafe } from "./lib/terminal-text.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FILES: Record<keyof ReleaseFiles, string> = {
  packageJson: "package.json",
  changelogMd: "CHANGELOG.md",
  changelogHtml: "changelog/index.html",
  releaseTs: "server/release.ts",
};

function main(argv: string[]): number {
  let dryRun = false;
  let date = new Date().toISOString().slice(0, 10);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--date") date = argv[++i] ?? "";
    else if (arg === "--") continue;
    else {
      console.error(`unknown argument ${arg}; use --dry-run and --date YYYY-MM-DD`);
      return 2;
    }
  }
  const dir = path.join(root, "changes");
  let names: string[];
  try {
    names = pendingFragments(dir);
  } catch (e) {
    console.error(terminalSafe(e instanceof Error ? e.message : String(e)));
    return 1;
  }
  if (names.length === 0) {
    console.error("no fragments in changes/, so nothing to release");
    return 1;
  }
  if (!dryRun) {
    const status = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
    if (status.status !== 0) {
      console.error("git status failed: " + status.stderr.trim());
      return 1;
    }
    if (status.stdout.trim()) {
      console.error("the working tree has uncommitted changes; commit or stash them, then cut the release");
      return 1;
    }
  }
  const read = (file: string) => readFileSync(path.join(root, file), "utf8");
  const before: ReleaseFiles = {
    packageJson: read(FILES.packageJson),
    changelogMd: read(FILES.changelogMd),
    changelogHtml: read(FILES.changelogHtml),
    releaseTs: read(FILES.releaseTs),
  };
  let cut: ReturnType<typeof cutRelease>;
  try {
    cut = cutRelease({
      ...before,
      fragments: names.map((name) => ({ name, text: read(path.join("changes", name)) })),
      date,
    });
  } catch (e) {
    console.error(terminalSafe(e instanceof Error ? e.message : String(e)));
    return 1;
  }
  // as: Object.keys loses the key type; FILES has exactly the ReleaseFiles keys
  const keys = Object.keys(FILES) as (keyof ReleaseFiles)[];
  const changed = keys.filter((k) => cut.files[k] !== before[k]);
  const verb = dryRun ? "would change" : "changed";
  console.log(`release ${cut.version} - ${date} from ${names.length} fragment(s): ${names.join(", ")}`);
  if (cut.latestRelease) console.log(`page release: ${cut.version} ${terminalSafe(cut.latestRelease.name)}`);
  else console.log("no page release (code-only); the page's #current-version still moves");
  console.log(`${verb}: ${changed.map((k) => FILES[k]).join(", ")}`);
  const same = keys.filter((k) => !changed.includes(k));
  if (same.length) console.log(`unchanged: ${same.map((k) => FILES[k]).join(", ")}`);
  console.log(`${dryRun ? "would delete" : "deleted"}: ${names.map((n) => "changes/" + n).join(", ")}`);
  if (dryRun) {
    const md = cut.files.changelogMd;
    const start = md.indexOf(`## ${cut.version} - `);
    const end = md.indexOf("\n## ", start + 1);
    // per line, so the entry keeps its line breaks and each line is escaped on its own
    const entry = md
      .slice(start, end < 0 ? undefined : end)
      .trimEnd()
      .split("\n")
      .map(terminalSafe)
      .join("\n");
    console.log("\nCHANGELOG.md entry:\n\n" + entry);
    return 0;
  }
  for (const k of changed) writeFileSync(path.join(root, FILES[k]), cut.files[k]);
  for (const name of names) unlinkSync(path.join(dir, name));
  console.log("\nNext: bun run check, commit on a release branch and open its PR. Production deploys after it merges.");
  return 0;
}

process.exitCode = main(process.argv.slice(2));
