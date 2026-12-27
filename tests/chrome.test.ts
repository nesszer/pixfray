import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { leftoverPort, modeFlags, removeLeftovers, takeTurn } from "./chrome.ts";

const DAY = 86_400_000;

function listen() {
  return new Promise<net.Server>((resolve) => {
    const server = net.createServer();
    server.once("listening", () => resolve(server));
    server.listen(0, "127.0.0.1");
  });
}

function close(server: net.Server) {
  return new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

test("Chrome is hidden unless HEADLESS=0", () => {
  for (const value of [undefined, "", "1"]) assert.deepEqual(modeFlags(value), ["--headless=new"]);
  assert.deepEqual(modeFlags("0"), []);
});

test("a leftover is an exact profile name older than a day", () => {
  const now = Date.now();
  const old = now - 2 * DAY;
  assert.equal(leftoverPort("pixfray-test-chrome-49235", old, now), 49235);
  assert.equal(leftoverPort("pixfray-test-chrome-49235", now - 3_600_000, now), null);
  for (const name of [
    "pixfray-test-chrome-",
    "pixfray-test-chrome-49235-old",
    "x-pixfray-test-chrome-49235",
    "pixfray-test-chrome-99999",
    "pixfray-other-49235",
  ])
    assert.equal(leftoverPort(name, old, now), null, name);
});

test("cleanup removes old folders nothing listens on, and keeps the rest", async (t) => {
  const live = await listen();
  const stale = await listen();
  const fresh = await listen();
  const file = await listen();
  // as: a listening TCP server's address is an AddressInfo
  const port = (server: net.Server) => (server.address() as net.AddressInfo).port;
  const ports = { live: port(live), stale: port(stale), fresh: port(fresh), file: port(file) };
  await close(stale);
  await close(fresh);
  await close(file);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pf-profiles-"));
  t.after(async () => {
    await close(live);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const then = new Date(Date.now() - 2 * DAY);
  const folders = [
    "pixfray-test-chrome-" + ports.live,
    "pixfray-test-chrome-" + ports.stale,
    "pixfray-test-chrome-" + ports.fresh,
    "pixfray-test-chrome-" + ports.stale + "-old",
  ];
  for (const name of folders) {
    fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(path.join(dir, name, "Local State"), "{}");
  }
  fs.writeFileSync(path.join(dir, "pixfray-test-chrome-" + ports.file), "not a folder");
  // every entry except the fresh folder is two days old
  for (const name of folders.filter((n) => n !== "pixfray-test-chrome-" + ports.fresh))
    fs.utimesSync(path.join(dir, name), then, then);
  fs.utimesSync(path.join(dir, "pixfray-test-chrome-" + ports.file), then, then);
  await removeLeftovers(dir);
  assert.deepEqual(
    fs.readdirSync(dir).toSorted(),
    [
      "pixfray-test-chrome-" + ports.live,
      "pixfray-test-chrome-" + ports.fresh,
      "pixfray-test-chrome-" + ports.stale + "-old",
      "pixfray-test-chrome-" + ports.file,
    ].toSorted(),
  );
});

test("a second browser test waits for the first, and gives up after its limit", async (t) => {
  const logged = t.mock.method(console, "log", () => {}); // takeTurn says when it starts to wait
  const probe = await listen();
  const { port } = probe.address() as net.AddressInfo; // a listening TCP server's address is an AddressInfo
  await close(probe);
  const leave = await takeTurn(port, 1000, 10);
  await assert.rejects(takeTurn(port, 50, 10), /still taken/);
  const told = logged.mock.callCount();
  let entered = false;
  const settled = () => entered || logged.mock.callCount() > told;
  const next = takeTurn(port, 5000, 10).then((done) => {
    entered = true;
    return done;
  });
  const end = Date.now() + 2000;
  while (!settled()) {
    assert.ok(Date.now() < end, "the second test asked for the port within 2 s");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(entered, false, "it waits while the first holds the port");
  await leave();
  const done = await next;
  await done();
  assert.equal(entered, true);
});
