// Which unit tests an edit can change, for scripts/check-changed.ts. A test runs when the edit is in its import graph, or
// when it could open the edited file in another way: it (or a file it imports) reads files, starts programs or builds an
// import path, so its imports don't show everything it uses. OPENS narrows the slow ones of those. An edit this file
// can't follow gives a reason to run everything instead.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

// Edits whose effect the import graph and OPENS cover. Anything else (package.json, a config, a picture) runs everything.
const FOLLOWED = /^(?:(?:server|src|types|scripts|tests)\/.+\.ts|(?:[\w-]+\/)*[\w-]+\.(?:md|html|css))$/;
// Loaded into every test, or part of this check.
const RUNS_ALL = new Set([
  "tests/register.ts",
  "tests/cloudflare-test-loader.ts",
  "scripts/check-changed.ts",
  "scripts/lib/changed-tests.ts",
]);
const READS_FILES = /["'](?:node:)?(?:fs|fs\/promises|child_process|worker_threads)["']/;
// A whole type-only import at the start of a line. Looser, a comment with these words would hide the import below it.
const TYPE_IMPORT = /^(?:import|export)\s+type\s+(?:\{[^{}]*\}|\w+|\*(?:\s+as\s+\w+)?)\s+from\s*["'][^"']+["']/gm;
const BUILT_IMPORT = /\bimport\(\s*(?!["'][^"']+["']\s*[,)])/;

// Slow tests that open or start files by path: what each opens beyond its imports ("dir/" is everything under it; the
// imports of a .ts file count too). An entry holds only for the code with this hash (see hashOf): after an edit the test
// runs every time, until someone checks the entry and updates the hash.
export const OPENS: Record<string, { hash: string; opens: string[] }> = {
  "tests/agent-rules.test.ts": { hash: "f11031ffa225", opens: ["scripts/agent-rules.ts"] },
  "tests/channel.test.ts": { hash: "41bac217d4a1", opens: ["server/"] },
  "tests/check-changed.test.ts": {
    hash: "c71e4fbfec9f",
    opens: ["scripts/", "docs/DEVELOPMENT.md", "AGENTS.md"],
  },
  "tests/check-box-parts.test.ts": { hash: "a84b860d7129", opens: ["scripts/check-box.ts"] },
  "tests/check-box.test.ts": { hash: "c7a108fa21e4", opens: ["scripts/check-box.ts"] },
  "tests/chrome.test.ts": { hash: "a81e5b69f9a7", opens: [] },
  "tests/cutout-score.test.ts": { hash: "c70320f03385", opens: ["tests/fixtures/"] },
  "tests/faster-box.test.ts": {
    hash: "685e922c5066",
    opens: [
      "scripts/",
      "scripts/check-box.ts",
      "scripts/test-all.ts",
      "scripts/test-box.ts",
      "tests/arena-browser.ts",
      "tests/build-versions.ts",
      "tests/dev-ui.ts",
      "tests/encode-failures.ts",
      "tests/seed-local.ts",
      "tests/smoke.ts",
    ],
  },
  "tests/idle-pictures.test.ts": { hash: "12ac95341be0", opens: ["public/"] },
  "tests/pass-record.test.ts": { hash: "7a81b9b78eb6", opens: ["scripts/"] },
  "tests/shots-box.test.ts": { hash: "c0f1d8225e0a", opens: ["docs/DEVELOPMENT.md", "scripts/shots-box.ts"] },
  "tests/strict-check.test.ts": { hash: "ebadf000260e", opens: ["scripts/strict-check.ts"] },
  "tests/test-box.test.ts": {
    hash: "c4511f612258",
    opens: ["scripts/test-all.ts", "scripts/test-box.ts", "tests/seed-local.ts"],
  },
  "tests/thumbs.test.ts": { hash: "eec27cbde998", opens: ["public/"] },
  "tests/tool-speed.test.ts": { hash: "d0ec89711854", opens: ["scripts/devtools.ts", "scripts/ops.ts"] },
  "tests/ui-box-flow.test.ts": {
    hash: "816bc0b61ccd",
    opens: ["AGENTS.md", "docs/DEVELOPMENT.md", "scripts/ui-box.ts", "tests/ui.ts"],
  },
};

const read = (file: string): string => readFileSync(file, "utf8");

// Whether a file reads files, starts programs or builds an import path, so its imports don't show everything it uses.
function opensFiles(file: string): boolean {
  if (!/\.[jt]s$/.test(file)) return false;
  const code = read(file);
  return READS_FILES.test(code) || BUILT_IMPORT.test(code);
}

// The hash of all code that decides what a test opens: the test, and each file that opens files among its imports and
// among those of the .ts files in its OPENS entry.
export function hashOf(test: string, opens: string[]): string {
  const code = new Set([test]);
  for (const start of [test, ...opens.filter((open) => open.endsWith(".ts"))])
    for (const file of graphOf(start)) if (opensFiles(file)) code.add(file);
  const hash = createHash("sha256");
  for (const file of [...code].sort()) hash.update(file + "\0" + read(file) + "\0");
  return hash.digest("hex").slice(0, 12);
}

const graphs = new Map<string, Set<string>>();
// A file and everything it imports, directly or not. Any relative path in quotes counts as an import, so new URL() and
// import() do too. Type-only imports don't: Node drops them before the test runs.
function graphOf(start: string): Set<string> {
  const known = graphs.get(start);
  if (known) return known;
  const seen = new Set([start]);
  for (const file of seen) for (const next of importsOf(file)) seen.add(next); // a Set visits what is added on the way
  graphs.set(start, seen);
  return seen;
}
const direct = new Map<string, string[]>();
function importsOf(file: string): string[] {
  const known = direct.get(file);
  if (known) return known;
  const found: string[] = [];
  if (/\.[jt]s$/.test(file)) {
    const code = read(file).replace(TYPE_IMPORT, "");
    for (const match of code.matchAll(/["'`](\.\.?\/[^"'`\n?#$]*)/g)) {
      const target = path.posix.join(path.posix.dirname(file), match[1] ?? "");
      if (/\.\w+$/.test(target) && !target.startsWith("..") && existsSync(target)) found.push(target);
    }
  }
  direct.set(file, found);
  return found;
}

export type Pick = { all: string } | { tests: string[]; total: number; stale: string[] };

// edited: paths from the repo root, with / between folders. Run it from the repo root.
export function pickTests(edited: string[]): Pick {
  if (edited.length === 0) return { all: "no edited file" };
  const lost = edited.find((file) => !FOLLOWED.test(file) || RUNS_ALL.has(file));
  if (lost !== undefined) return { all: lost + " can change any result" };
  const files = readdirSync("tests")
    .filter((name) => name.endsWith(".test.ts"))
    .map((name) => "tests/" + name)
    .sort();
  const stale: string[] = [];
  const tests = files.filter((test) => {
    const graph = graphOf(test);
    if (edited.some((file) => graph.has(file))) return true;
    if (![...graph].some(opensFiles)) return false;
    const entry = OPENS[test];
    if (!entry) return true;
    const hash = hashOf(test, entry.opens);
    if (entry.hash !== hash) {
      stale.push(test + " or a file it uses changed, so it runs every time; check its OPENS entry, then set " + hash);
      return true;
    }
    return entry.opens.some((open) =>
      edited.some((file) => (open.endsWith("/") ? file.startsWith(open) : graphOf(open).has(file))),
    );
  });
  // Node reads each name as a pattern, after the shell: one with a space, "$" or "[" would run nothing.
  const odd = tests.find((test) => !/^[\w./-]+$/.test(test));
  if (odd !== undefined) return { all: odd + " has a name that can't be passed on" };
  return { tests, total: files.length, stale };
}
