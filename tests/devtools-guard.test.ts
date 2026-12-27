// scripts/devtools.ts refuses to run against production whatever the spelling of its base: case, scheme or port.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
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

test("devtools prints a test-site error body with its escape codes escaped, not raw", async () => {
  const server = createServer((_req, res) => {
    res.writeHead(500, { "Content-Type": "text/plain" });
    res.end("boom \u001b[31mred\u001b[0m");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const dir = mkdtempSync(path.join(os.tmpdir(), "devtools-err-"));
  try {
    const secrets = path.join(dir, "secrets.json");
    writeFileSync(secrets, JSON.stringify({ DEV_TOOLS_TOKEN: "test-token" }));
    // as: a server listening on port 0 always reports an AddressInfo
    const port = (server.address() as AddressInfo).port;
    const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ["--import", "./tests/register.ts", "scripts/devtools.ts", "say", "a", "hello"],
        {
          cwd: ROOT,
          env: { ...process.env, MINI_DEVTOOLS_BASE: `http://127.0.0.1:${port}`, MINI_SECRETS: secrets },
        },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk));
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /500 boom \\u001b\[31mred/);
    assert.doesNotMatch(result.stderr, /\x1b/);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
