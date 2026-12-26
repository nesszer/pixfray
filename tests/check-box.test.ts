import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { test } from "node:test";
import { STARTED, boxVerdict } from "../scripts/lib/check-box.ts";

// A git hook exports GIT_DIR and more. A child git that inherits them works on the real repo, not the scratch one.
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];

test("check:box passes on the check's own status once it started on the box", () => {
  for (const status of [0, 1, 2, 4, 125]) assert.equal(boxVerdict("4\n" + STARTED + "\nok\n", status), status);
  assert.equal(boxVerdict(STARTED + "\n", null), 1, "a killed run is a failure");
});

test("check:box runs the check here when it never started on the box", () => {
  for (const status of [null, 0, 2, 4, 125]) assert.equal(boxVerdict("box: could not start\n", status), "run here");
});

test(
  "ci:box needs a clean tree and every check to pass, and says where it ran",
  { skip: process.platform === "win32" },
  (t) => {
    const bin = mkdtempSync(join(tmpdir(), "ci-box-bin-"));
    const repo = mkdtempSync(join(tmpdir(), "ci-box-repo-"));
    t.after(() => [bin, repo].forEach((dir) => rmSync(dir, { recursive: true, force: true })));
    // FAIL names the command that fails; BOX=down is a box that never starts the check.
    const step = 'case "$FAIL" in "") ;; *) case "${0##*/} $*" in *"$FAIL"*) exit 1 ;; esac ;; esac\n';
    for (const name of ["bun", "bunx", "gitleaks"])
      writeFileSync(join(bin, name), "#!/bin/sh\n" + step, { mode: 0o755 });
    const box = '#!/bin/sh\n[ "$BOX" = down ] && exit 125\nprintf "%s\\n" "$2" | sed -n "/^echo /,\\$p" | sh -e\n';
    writeFileSync(join(bin, "box"), box, { mode: 0o755 });
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: repo });
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "one");
    const ci = (env: Record<string, string> = {}) => {
      const PATH = bin + delimiter + process.env.PATH;
      const run = spawnSync(process.execPath, [resolve("scripts/check-box.ts"), "--ci"], {
        cwd: repo,
        env: { ...process.env, FAIL: "", BOX: "", ...env, PATH },
        encoding: "utf8",
      });
      return { status: run.status, last: run.stdout.trim().split("\n").at(-1) ?? "", err: run.stderr };
    };
    const good = ci();
    assert.equal(good.status, 0, good.err);
    assert.match(good.last, /^ci:box: [0-9a-f]+ passed on a box$/);
    assert.match(ci({ BOX: "down" }).last, /passed on this machine, not a box$/);
    for (const FAIL of ["run check", "cf build", "run audit"]) {
      const bad = ci({ FAIL });
      assert.equal(bad.status, 1, FAIL);
      assert.match(bad.last, /FAILED on a box$/, FAIL);
    }
    const leak = ci({ FAIL: "gitleaks" });
    assert.equal(leak.status, 1);
    assert.doesNotMatch(leak.last, /passed/);
    writeFileSync(join(repo, "new.txt"), "x");
    const dirty = ci();
    assert.equal(dirty.status, 1);
    assert.match(dirty.err, /commit or remove your changes first/);
  },
);
