// scripts/sprite-score-tap.ts builds a route's body before it writes the 200 status, so a body that cannot be read gets
// the 404 instead of a second header write. The script starts Chrome when it runs, so this reads its source.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

test("sprite score tap builds the body before writing the 200 status", () => {
  const src = readFileSync(path.resolve(import.meta.dirname, "../scripts/sprite-score-tap.ts"), "utf8");
  const built = src.indexOf("const payload = body(m);");
  assert.ok(built > 0, "the body is not built into a variable first");
  assert.ok(src.indexOf("res.writeHead(200") > built, "res.writeHead(200 must come after the body is built");
  assert.ok(src.includes("res.end(payload)"));
});
