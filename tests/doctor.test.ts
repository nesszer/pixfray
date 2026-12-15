// scripts/doctor.ts: the preflight that check and test:unit run first.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const doctor = path.join(root, "scripts", "doctor.ts");

test("doctor reports a clone with no install, with its fix, and exits 1", () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-"));
  try {
    const r = spawnSync(process.execPath, [doctor], { cwd: empty, encoding: "utf8" });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stdout, /bun install/);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test("doctor exits 0 and prints nothing in the repo", () => {
  const r = spawnSync(process.execPath, [doctor], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, "");
});
