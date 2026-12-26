// scripts/imac-test.sh sends the branch name to another machine's shell, so a name with shell characters is refused before
// anything is sent. Fake `ssh` and `scp` only log; the fake ssh hands its command to a shell, as a real server does.
// Run with: node --import ./tests/register.ts --test tests/imac-test-branch.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../scripts/imac-test.sh");
const SKIP = { skip: process.platform === "win32" ? "shebang fakes do not run on win32" : false };

function run(branch: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "imac-branch-"));
  try {
    const bin = path.join(dir, "bin"),
      repo = path.join(dir, "repo"),
      home = path.join(dir, "home"),
      sent = path.join(dir, "sent.log");
    for (const folder of [bin, repo, home]) fs.mkdirSync(folder);
    const fake = (name: string, body: string) =>
      fs.writeFileSync(path.join(bin, name), "#!/bin/sh\necho " + name + ' "$@" >> "$SENT"\n' + body, { mode: 0o755 });
    fake("ssh", 'shift\ncd "$HOME" && exec sh -c "$*"\n');
    fake("scp", "exit 0\n");
    const env: NodeJS.ProcessEnv = {
      PATH: bin + path.delimiter + process.env.PATH,
      HOME: home,
      TMPDIR: dir,
      SENT: sent,
      GIT_CONFIG_NOSYSTEM: "1",
    };
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, env, stdio: "pipe" });
    git("init", "-q");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "first");
    git("checkout", "-q", "-b", branch);
    const r = spawnSync("bash", [script], { cwd: repo, env, encoding: "utf8", timeout: 20_000 });
    return {
      status: r.status,
      stderr: r.stderr,
      sent: fs.existsSync(sent) ? fs.readFileSync(sent, "utf8") : "",
      ran: fs.existsSync(path.join(home, "MARK")),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

for (const branch of [
  "x$(touch${IFS}MARK)",
  "x`touch${IFS}MARK`",
  "x;touch${IFS}MARK",
  "x&touch${IFS}MARK",
  "x'y",
  "caf\u00e9",
]) {
  test("a branch name with other characters is refused and nothing is sent: " + branch, SKIP, () => {
    const r = run(branch);
    assert.equal(r.ran, false, "the name ran as a command");
    assert.equal(r.sent, "");
    assert.equal(r.status, 2);
    assert.match(r.stderr, /rename the branch/);
  });
}

for (const branch of ["main-2", "t3/10sh-Fix_a.b", "live-fix/2026-12-26"]) {
  test("an ordinary branch name still goes to the iMac: " + branch, SKIP, () => {
    const r = run(branch);
    assert.match(r.sent, /^scp /m);
    assert.ok(r.sent.includes("ssh imac bash -s -- " + branch.replaceAll("/", "-") + " " + branch), r.sent);
    assert.equal(r.status, 3, "the fake iMac has no repo, so the remote part stops there");
  });
}
