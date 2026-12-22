// Preflight for `bun run check` and `bun run test:unit`: the packages they call are in node_modules and Node is new
// enough. Prints one line per issue with its fix and exits 1; prints nothing and exits 0 when all is fine.
// `--json` prints {ok, issues} instead.
import { existsSync } from "node:fs";
import path from "node:path";

interface Issue {
  issue: string;
  fix: string;
}

const issues: Issue[] = [];
for (const name of ["typescript", "cf"]) {
  if (!existsSync(path.join(process.cwd(), "node_modules", name, "package.json")))
    issues.push({ issue: name + " is not in node_modules", fix: "run bun install" });
}
const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18))
  issues.push({ issue: "Node " + process.versions.node + " is older than 22.18", fix: "install Node 22.18 or newer" });

if (process.argv.includes("--json")) console.log(JSON.stringify({ ok: issues.length === 0, issues }));
else for (const { issue, fix } of issues) console.log(issue + ": " + fix);
process.exit(issues.length === 0 ? 0 : 1);
