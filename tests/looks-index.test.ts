// The /looks lookup (server/room-routes.ts): profiles are found through the case-insensitive unique index, not by a scan.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, URL as NodeURL } from "node:url";
import { PROFILES_TABLE } from "../server/channel.ts";
import { PROFILE_COLUMNS } from "../server/room-shared.ts";

const ROUTES_SOURCE = readFileSync(fileURLToPath(new NodeURL("../server/room-routes.ts", import.meta.url)), "utf8");

// The "GET /looks" query as the route builds it: the column list filled in, one "?" per login.
function looksSql(logins: number): string {
  const handler = /"GET \/looks": \(room[\s\S]*?\n  \},/.exec(ROUTES_SOURCE)?.[0] ?? "";
  const template = /`(SELECT \$\{PROFILE_COLUMNS\} FROM profiles WHERE [^`]+)`/.exec(handler)?.[1];
  assert.ok(template, "the /looks query is in server/room-routes.ts");
  return template
    .replace("${PROFILE_COLUMNS}", PROFILE_COLUMNS)
    .replace('${logins.map(() => "?").join(",")}', Array(logins).fill("?").join(","));
}

// The real profiles table and its case-insensitive unique index, with the columns the room adds later.
function looksDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(PROFILES_TABLE);
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_ci ON profiles(username COLLATE NOCASE)");
  db.exec(
    "CREATE TABLE custom_pets (id TEXT PRIMARY KEY, tier TEXT NOT NULL, stat TEXT NOT NULL, stat2 TEXT NOT NULL DEFAULT '')",
  );
  db.exec(
    "CREATE TABLE owned_items (user_id TEXT NOT NULL, kind TEXT NOT NULL, item_id TEXT NOT NULL, roll TEXT NOT NULL DEFAULT '', PRIMARY KEY (user_id, kind, item_id))",
  );
  const base = new Set((PROFILES_TABLE.match(/\(([^)]*)\)/)?.[1] ?? "").split(",").map((c) => c.trim().split(" ")[0]));
  for (const column of PROFILE_COLUMNS.split(", ")) {
    const name = column.trim();
    if (/^[a-z_]+$/.test(name) && !base.has(name))
      db.exec(`ALTER TABLE profiles ADD COLUMN ${name} INTEGER NOT NULL DEFAULT 0`);
  }
  return db;
}

test("the /looks query finds profiles through profiles_username_ci, not a scan of profiles", () => {
  const db = looksDb();
  const plan = db
    .prepare(`EXPLAIN QUERY PLAN ${looksSql(3)}`)
    .all("alice", "bob", "carol")
    .map((row) => String(row.detail))
    .join("\n");
  assert.match(plan, /SEARCH profiles USING INDEX profiles_username_ci/);
  assert.doesNotMatch(plan, /SCAN profiles/);
});

test("the /looks query matches each login in any letter case and leaves other names out", () => {
  const db = looksDb();
  db.exec(
    "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses) VALUES ('u1', 'Alice', 'Alice', '', '', '', 1000, 0, 0), ('u2', 'BOB', 'BOB', '', '', '', 1000, 0, 0), ('u3', 'dave', 'dave', '', '', '', 1000, 0, 0)",
  );
  const names = db
    .prepare(looksSql(2))
    .all("alice", "bob")
    .map((row) => String(row.username))
    .sort();
  assert.deepEqual(names, ["Alice", "BOB"]);
});
