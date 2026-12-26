// !charac approve puts a picture on stream, so it approves only the picture a mod opened on the mod page.
// Run with: node --import ./tests/register.ts --test tests/charac-swap.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { makePng, b64 } from "./upload-helpers.ts";
import { shortWaits } from "./short-waits.ts";
import { botRoom } from "./channel-room.ts";

shortWaits();

const UNSEEN = "Open @alice's character on the mod page's Characters tab first, then approve it.";

async function setup() {
  const r = await botRoom({}, "alice", "bob");
  const send = async (height: number): Promise<string> =>
    (
      await r.post("/sprites", {
        userId: "u1",
        username: "alice",
        displayName: "alice",
        label: "Knight",
        image: b64(makePng(64, height)),
      })
    ).body.pending.id;
  const status = (id: string) => r.sql("SELECT status FROM viewer_sprites WHERE id = ?", id)[0]?.status;
  const look = (id: string) => r.call("/sprites/png/" + id);
  const mod = (text: string) => r.line("u9", "modmia", text, { mod: true });
  return { r, send, status, look, mod };
}

test("a picture swapped after the mod looked is not approved from chat", async () => {
  const { r, send, status, look, mod } = await setup();
  const seen = await send(96);
  assert.equal((await look(seen)).status, 200);
  const swapped = await send(80);
  assert.equal(await mod("!charac approve @alice"), UNSEEN);
  assert.equal(status(swapped), "pending");
  assert.equal(r.player("u1").avatar, "player", "nothing new reaches the stream");
  // Once a mod has opened the new picture, chat approves it.
  await look(swapped);
  assert.match(await mod("!charac approve @alice"), /^Approved @alice's character/);
  assert.equal(status(swapped), "live");
});

test("taking the seen picture back and sending another is refused too", async () => {
  const { r, send, status, look, mod } = await setup();
  await look(await send(96));
  await r.call("/sprites/mine?kind=pending&userId=u1", { method: "DELETE" });
  const next = await send(80);
  assert.equal(await mod("!charac approve @alice New Name"), UNSEEN);
  assert.equal(status(next), "pending");
});

test("the list and the viewer's own preview don't count as a mod looking", async () => {
  const { r, send, status, mod } = await setup();
  const id = await send(96);
  await r.call("/sprites/list");
  assert.equal((await r.call("/sprites/png/pending?userId=u1")).status, 200);
  const mine = await r.call("/sprites/mine?userId=u1");
  assert.ok(!JSON.stringify(mine.body).includes("seen"), "the viewer isn't told when a mod looked");
  assert.equal(await mod("!charac approve @alice"), UNSEEN);
  assert.equal(status(id), "pending");
});

test("reject and the mod page's own approve need no earlier look", async () => {
  const { r, send, status, mod } = await setup();
  await send(96);
  assert.equal(await mod("!charac reject @alice"), "Rejected @alice's character.");
  const id = await send(96);
  const out = await r.post("/sprites/review", { id, action: "approve", actorId: "m", actorName: "M" });
  assert.equal(out.status, 200);
  assert.equal(status(id), "live");
});
