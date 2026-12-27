// Runs the tests at the given lines of tests/ui.ts against a dev server that stays on between runs, so a rerun skips the
// setup. scripts/ui-box.ts starts it on a cloud box, which sleeps a few minutes after the last run and ends the server.
// The server is used again only while every file it could serve or run is the same (scripts/lib/ready-server.ts); any
// other edit starts a new one with empty state. It has its own port and state folder, away from scripts/test-all.ts.
// With UI_SHARD=<n>/<total> it runs that shard of the tests instead, always against a new server.
// Usage: node scripts/ui-ready.ts <line>...
import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { readyKey, readRecord } from "./lib/ready-server.ts";

const root = resolve(import.meta.dirname, "..");
const folder = join(root, ".cloudflare", "ui-ready");
const record = join(folder, "server.json");
const log = join(folder, "server.log");
const port = "5299";
const base = "http://127.0.0.1:" + port;

const healthy = async () => {
  try {
    return (await fetch(base + "/api/health", { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
};

// Ends the last run's server, when that process is still ours: after a sleep the number can belong to another one.
async function end(pid: number) {
  const ours = () => {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("cf");
    } catch {
      return false;
    }
  };
  if (!ours()) return;
  process.kill(-pid, "SIGKILL"); // its whole group; its state is thrown away
  while (ours()) await sleep(20);
}

async function ready() {
  const key = readyKey(root);
  const last = readRecord(record);
  if (!process.env.UI_SHARD && last?.key === key && (await healthy())) return "the server from the last run";
  if (last) await end(last.pid);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const out = openSync(log, "w");
  const server = spawn(join(root, "node_modules", ".bin", "cf"), ["dev"], {
    cwd: root,
    detached: true, // its own group, so it outlives this run and end() stops its workerd too
    stdio: ["ignore", out, out],
    env: { ...process.env, MINI_PORT: port, MINI_PERSIST: ".cloudflare/ui-ready/state", MINI_LOCAL_TEST: "1" },
  });
  closeSync(out);
  if (server.pid === undefined) throw new Error("the dev server did not start");
  server.unref();
  for (const until = Date.now() + 60_000; Date.now() < until && server.exitCode === null; await sleep(50))
    if (await healthy()) {
      writeFileSync(record, JSON.stringify({ key, pid: server.pid }));
      return "a new server";
    }
  await end(server.pid);
  throw new Error("the dev server did not answer on " + base + ":\n" + readFileSync(log, "utf8").slice(-3000));
}

const began = Date.now();
const which = await ready();
console.log(`ui-ready: ${which}, ready in ${((Date.now() - began) / 1000).toFixed(1)} s`);
const run = spawnSync(process.execPath, ["tests/ui.ts", ...process.argv.slice(2)], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, MINI_BASE_URL: base },
});
process.exitCode = run.status ?? 1;
