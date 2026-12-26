// !charac with two viewer accounts under one login: the mod can't tell which character is meant, so chat changes nothing.
// Run with: node --import ./tests/register.ts --test tests/charac-two-accounts.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { makePng, b64 } from "./upload-helpers.ts";
import { shortWaits } from "./short-waits.ts";
import { botRoom } from "./channel-room.ts";

shortWaits();

const TWO = "Two accounts used the name @alice. Review them on the mod page's Characters tab.";

async function setup() {
  const r = await botRoom({}, "alice", "bob");
  const send = (userId: string) =>
    r.post("/sprites", {
      userId,
      username: "alice",
      displayName: "alice",
      label: "Knight",
      image: b64(makePng(64, 96)),
    });
  const mod = (text: string) => r.line("u9", "modmia", text, { mod: true });
  const statuses = () => r.sql("SELECT user_id AS userId, status FROM viewer_sprites ORDER BY user_id");
  return { r, send, mod, statuses };
}

test("!charac approve, reject and remove change nothing when two accounts used the same login", async () => {
  const { r, send, mod, statuses } = await setup();
  await send("u1");
  await send("u3");
  assert.equal(await mod("!charac approve @alice"), TWO);
  assert.equal(await mod("!charac approve @alice New Name"), TWO);
  assert.equal(await mod("!charac reject @alice"), TWO);
  assert.deepEqual(statuses(), [
    { userId: "u1", status: "pending" },
    { userId: "u3", status: "pending" },
  ]);
  r.sql("UPDATE viewer_sprites SET status = 'live'");
  assert.equal(await mod("!charac remove @alice"), TWO);
  assert.deepEqual(statuses(), [
    { userId: "u1", status: "live" },
    { userId: "u3", status: "live" },
  ]);
});

test("!charac approves as before when one account owns the login", async () => {
  const { r, send, mod, statuses } = await setup();
  const id = (await send("u1")).body.pending.id;
  await r.call("/sprites/png/" + id); // the mod opens it on the mod page first
  assert.match(await mod("!charac approve @alice"), /^Approved @alice's character/);
  assert.deepEqual(statuses(), [{ userId: "u1", status: "live" }]);
});
