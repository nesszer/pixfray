// A fresh checkout's first dev server gets throwaway secrets (scripts/lib/dev-vars.ts); an existing file is kept.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureDevVars } from "../scripts/lib/dev-vars.ts";

test("writes the four values once, random each time, and never touches an existing file", () => {
  const root = mkdtempSync(join(tmpdir(), "dev-vars-"));
  const file = join(root, ".dev.vars");
  const write = () => {
    rmSync(file, { force: true });
    assert.equal(ensureDevVars(root), true);
    return readFileSync(file, "utf8");
  };
  try {
    const first = write();
    assert.match(
      first,
      /^AUTH_SECRET=[0-9a-f]{64}\nINTERNAL_SECRET=[0-9a-f]{64}\nTWITCH_CLIENT_ID=.+\nTWITCH_CLIENT_SECRET=.+\n$/,
    );
    assert.notEqual(write(), first);
    writeFileSync(file, "AUTH_SECRET=mine\n");
    assert.equal(ensureDevVars(root), false);
    assert.equal(readFileSync(file, "utf8"), "AUTH_SECRET=mine\n");
  } finally {
    rmSync(root, { recursive: true });
  }
});
