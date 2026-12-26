// Asks whether these exact files already passed a check, and runs a check and records a full pass.
// Usage: node scripts/passes.ts run <fast|unit> [args]     runs the check and records a full pass; never skips
//        node scripts/passes.ts has <fast|unit> [commit...] exits 0 only when these files, and each commit, already passed it
// There is NO main-file guard on purpose: a wrong guess would exit 0 and skip a check.
import { spawnSync } from "node:child_process";
import { hasPassed, recordPass, snapshot } from "./lib/pass-record.ts";

const [verb, check, ...rest] = process.argv.slice(2);
if ((verb !== "run" && verb !== "has") || (check !== "fast" && check !== "unit")) {
  console.error("usage: node scripts/passes.ts run <fast|unit> [args]");
  console.error("       node scripts/passes.ts has <fast|unit> [commit...]");
  process.exit(2);
}

if (verb === "has") {
  process.exitCode = hasPassed(check, rest) ? 0 : 1;
} else {
  // A run with arguments is a partial run: it records nothing.
  const before = rest.length > 0 ? undefined : snapshot();
  const script = check === "fast" ? "check:fast:run" : "test:unit:run";
  const status = spawnSync("bun", ["run", script, ...rest], { stdio: "inherit" }).status;
  if (status === 0) recordPass(before, check);
  process.exitCode = status ?? 1;
}
