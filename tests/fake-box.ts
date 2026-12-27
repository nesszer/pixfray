import type { TestContext } from "node:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Makes a temp dir with rules.json, a bin dir with a node link (the box's #!/usr/bin/env node line resolves through it)
// and bin/box holding boxSource unless withBox is false. Removed after the test.
export function makeFakeBox(t: TestContext, prefix: string, boxSource: string, rules: unknown, withBox = true) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(dir, "rules.json"), JSON.stringify(rules));
  if (withBox) {
    const box = join(bin, "box");
    writeFileSync(box, boxSource);
    chmodSync(box, 0o755);
  }
  symlinkSync(process.execPath, join(bin, "node"));
  return { dir, bin };
}
