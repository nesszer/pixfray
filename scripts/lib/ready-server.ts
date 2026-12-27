// When a dev server left on by scripts/ui-ready.ts may be used again.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The only things a dev server never serves or runs. Every other file counts, so a new folder is safe by itself.
const NOT_SERVED = new Set([
  ".git",
  ".github",
  ".circleci",
  ".cloudflare",
  "node_modules",
  "screenshots",
  "tests",
  "docs",
  "changes",
]);

/** A hash of the names and contents of every file in `root` that the dev server could serve or run. */
export function readyKey(root: string): string {
  const hash = createHash("sha256");
  const add = (folder: string) => {
    const entries = readdirSync(join(root, folder), { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of entries) {
      const path = join(folder, entry.name);
      if (NOT_SERVED.has(path)) continue;
      if (entry.isDirectory()) add(path);
      else if (entry.isFile()) {
        const bytes = readFileSync(join(root, path));
        hash.update(`${path}\0${bytes.length}\0`).update(bytes);
      }
    }
  };
  add("");
  return hash.digest("hex");
}

/** The server the last run left on, or null when there is no readable record of one. */
export function readRecord(file: string): { key: string; pid: number } | null {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof value !== "object" || value === null || !("key" in value) || !("pid" in value)) return null;
    const { key, pid } = value;
    return typeof key === "string" && typeof pid === "number" && Number.isInteger(pid) && pid > 1 ? { key, pid } : null;
  } catch {
    return null;
  }
}
