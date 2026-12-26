// A sentry chat line reads at most 3 rows of sentry_streams, however many streams the channel has recorded. The
// chatter's own counts stay as they are. Run with: node --import ./tests/register.ts --test tests/sentry-line-reads.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { ChannelRoom } from "../server/channel.ts";
import { asEnv, fakeCtx, fakeSql } from "./fakes.ts";
import type { FakeSql, Loose } from "./fakes.ts";
import { INTERNAL, roomCall } from "./worker-fakes.ts";

const DEV = "x".repeat(40);
// The warm check (the count of sentry_streams) runs only for a line with rule features; these trip no rule.
const FEATURES = { link: false, letters: 0, upper: 0, emotes: 0, mentions: 0, hash: "00000001", badge: "" };
const SENTRY = JSON.stringify({ channels: ["nesszerra"] });

/** A room on fresh SQLite with the sentry list, and its live stream set to `streamId`. */
async function setup(streams: number, streamId: string) {
  const sql: FakeSql = fakeSql();
  const room = new ChannelRoom(
    fakeCtx({ sql }),
    asEnv({ INTERNAL_SECRET: INTERNAL, DEV_TOOLS_TOKEN: DEV, SENTRY_CONFIG: SENTRY }),
  );
  for (let i = 0; i < streams; i++)
    sql.exec("INSERT OR IGNORE INTO sentry_streams (stream_id, first_seen_at) VALUES (?, 0)", "old-" + i);
  await roomCall(room, "/dev-live", { method: "POST", body: { live: true, streamId } });
  return { room, sql };
}

/** Counts the rows of sentry_streams each statement visits: a COUNT with no LIMIT visits every row, one over a LIMIT what it counts, another SELECT what it returns. The INSERT's own key check is left out. */
function countVisits(sql: FakeSql) {
  const counter = { visits: 0 };
  const exec = sql.exec;
  sql.exec = (query, ...params) => {
    const cursor = exec(query, ...params);
    if (/sentry_streams/i.test(query)) {
      const rows = cursor.toArray();
      if (/^\s*INSERT/i.test(query)) return cursor; // its own key check is not part of the limit
      if (/COUNT\(/i.test(query) && !/LIMIT/i.test(query))
        counter.visits += Number(exec("SELECT COUNT(*) AS n FROM sentry_streams").toArray()[0]?.n ?? 0);
      else if (/COUNT\(/i.test(query)) counter.visits += Number(rows[0]?.n ?? 0);
      else counter.visits += rows.length;
    }
    return cursor;
  };
  return counter;
}

const say = (room: ChannelRoom, userId: string, login: string, messageId: string) =>
  roomCall(room, "/sentry/chat", { method: "POST", body: { messageId, userId, login, features: FEATURES } });

test("a sentry line visits at most 3 sentry_streams rows with 3 streams recorded", async () => {
  const { room, sql } = await setup(3, "live-1");
  const counter = countVisits(sql);
  const r = await say(room, "5", "viewer", "line-a");
  assert.equal(r.body.recorded, true);
  assert.ok(counter.visits <= 3, "visited " + counter.visits + " rows");
});

test("a sentry line visits at most 3 sentry_streams rows with 1000 streams recorded", async () => {
  const { room, sql } = await setup(1000, "live-2");
  const counter = countVisits(sql);
  const r = await say(room, "5", "viewer", "line-b");
  assert.equal(r.body.recorded, true);
  assert.ok(counter.visits <= 3, "visited " + counter.visits + " rows");
});

test("a sentry line still counts the chatter's messages and streams", async () => {
  const { room, sql } = await setup(3, "live-3");
  await say(room, "7", "newcomer", "line-c1");
  await say(room, "7", "newcomer", "line-c2");
  const [row] = sql
    .exec("SELECT messages, streams_seen AS seen FROM sentry_chatters WHERE user_id = '7'")
    .toArray() as Loose[]; // as: the columns named in the SELECT
  assert.deepEqual([row.messages, row.seen], [2, 1]);
});
