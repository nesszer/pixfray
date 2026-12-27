// scripts/devtools.ts refuses to run against production whatever the spelling of its base: case, scheme or port.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const run = (base: string) =>
  spawnSync(process.execPath, ["--import", "./tests/register.ts", "scripts/devtools.ts", "help"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 60000,
    env: { ...process.env, MINI_DEVTOOLS_BASE: base },
  });

test("devtools refuses the production origin in exact, upper-case, http and port spellings", () => {
  for (const base of [
    "https://pixfray.xyz",
    "https://PIXFRAY.xyz",
    "http://pixfray.xyz",
    "https://pixfray.xyz:443",
    "https://pixfray.xyz.",
    "https://pixfray.xyz./",
  ]) {
    const r = run(base);
    assert.equal(r.status, 1, base + ": " + r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /refusing/, base);
  }
});
