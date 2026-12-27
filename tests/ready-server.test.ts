// scripts/lib/ready-server.ts: which edits need a new dev server, and how the record of the last one is read.
// Run with: node --import ./tests/register.ts --test tests/ready-server.test.ts
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readRecord, readyKey } from "../scripts/lib/ready-server.ts";

function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "ready-server-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("an edit the dev server could serve or run needs a new server; an edit to a test or a doc does not", (t) => {
  const dir = folder(t);
  const put = (file: string, text: string) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  put("src/a.ts", "1");
  put("src/tests/b.ts", "1");
  put("bun.lock", "1");
  let key = readyKey(dir);
  assert.equal(readyKey(dir), key, "the same files give the same key");
  for (const file of ["tests/ui.ts", "docs/A.md", "changes/a.md", "screenshots/a.png", "node_modules/a.js"]) {
    put(file, "new");
    assert.equal(readyKey(dir), key, file);
  }
  for (const file of ["src/a.ts", "src/tests/b.ts", "bun.lock", ".dev.vars", "server/new.ts", "newfolder/a.txt"]) {
    put(file, "new");
    const next = readyKey(dir);
    assert.notEqual(next, key, file);
    key = next;
  }
  renameSync(join(dir, "src/a.ts"), join(dir, "src/c.ts"));
  assert.notEqual(readyKey(dir), key, "a renamed file");
  key = readyKey(dir);
  rmSync(join(dir, "src/c.ts"));
  assert.notEqual(readyKey(dir), key, "a deleted file");
});

test("a missing, broken or odd record counts as no server", (t) => {
  const file = join(folder(t), "server.json");
  assert.equal(readRecord(file), null);
  for (const text of ["", "{", "null", "{}", '{"key":"a"}', '{"key":"a","pid":1}', '{"key":"a","pid":-5}']) {
    writeFileSync(file, text);
    assert.equal(readRecord(file), null, text);
  }
  writeFileSync(file, '{"key":"a","pid":77}');
  assert.deepEqual(readRecord(file), { key: "a", pid: 77 });
});
