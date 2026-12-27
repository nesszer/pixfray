import test from "node:test";
import assert from "node:assert/strict";
import { AuthStore } from "../server/auth.ts";
import { recordBotModerated } from "../server/bot-lines.ts";
import { asEnv, fakeCtx, fakeSql, rpcOf, type FakeSql } from "./fakes.ts";
import { SECRETS } from "./worker-fakes.ts";

const NOW = 1800000000000;
const HOUR = 60 * 60 * 1000;

/** A new handle on the same rows, as a new AuthStore over the same storage would see them. */
const handle = (db: FakeSql): FakeSql => ({ exec: (query, ...params) => db.exec(query, ...params) });

const storeOver = (sql: FakeSql) =>
  rpcOf(new AuthStore(fakeCtx({ sql }), asEnv({ INTERNAL_SECRET: SECRETS.INTERNAL_SECRET })));

test("T9 a new store over the same rows still treats the channel as moderated", async () => {
  const db = fakeSql();
  await storeOver(db).botModerated({ channel: "mod", moderated: true });
  const later = storeOver(handle(db));
  let accepted = 0;
  for (let i = 0; i < 80; i++) if ((await later.botLine({ channel: "mod", system: false })).ok) accepted++;
  assert.equal(accepted, 75);
});

test("T10 a newer report replaces the saved map, so a channel that is no longer reported is forgotten", () => {
  const db = fakeSql();
  db.exec("CREATE TABLE entries (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires INTEGER NOT NULL)");
  recordBotModerated(db, { channel: "old", moderated: true }, NOW);
  recordBotModerated(db, { channel: "new", moderated: false }, NOW + 2 * HOUR);
  const row = db.exec("SELECT value FROM entries WHERE key = ?", "bot-moderated").toArray()[0];
  // as: the saved map is JSON that recordBotModerated wrote; the test reads its keys, not its values
  const saved = JSON.parse(String(row?.value)) as Record<string, unknown>;
  assert.equal("old" in saved, false);
  assert.equal("new" in saved, true);
});
