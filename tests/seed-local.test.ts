// The local test sessions go into the AuthStore object that holds sessions, whatever other objects are in the folder.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { seed, users } from "./seed-local.ts";

test("seed writes the sessions into the 'auth' object, not into a rate-limit object listed before it", (t) => {
  const state = mkdtempSync(join(tmpdir(), "seed-local-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const dir = join(state, "v3", "do", "nesszerra-mini-chat-AuthStore");
  mkdirSync(dir, { recursive: true });
  const make = (file: string, name: string) => {
    const db = new DatabaseSync(join(dir, file));
    db.exec("CREATE TABLE __miniflare_do_name (id INTEGER PRIMARY KEY, name TEXT)");
    db.prepare("INSERT INTO __miniflare_do_name VALUES (1, ?)").run(name);
    db.exec("CREATE TABLE entries (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires INTEGER NOT NULL)");
    db.close();
  };
  const count = (file: string) => {
    const db = new DatabaseSync(join(dir, file));
    const n = db.prepare("SELECT COUNT(*) AS n FROM entries").get()?.n;
    db.close();
    return n;
  };
  make("1.sqlite", "auth:7");
  assert.throws(() => seed(state), /No local AuthStore yet/);
  make("2.sqlite", "auth");
  new DatabaseSync(join(dir, "metadata.sqlite")).close();
  seed(state);
  assert.equal(count("1.sqlite"), 0);
  assert.equal(count("2.sqlite"), Object.keys(users).length + 1);
});
