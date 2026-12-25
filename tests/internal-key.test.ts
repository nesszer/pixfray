// The internal secret's header rename (server/internal-key.ts): receivers take both names, so versions can mix in a rollout.
// Run with: node --import ./tests/register.ts --test tests/internal-key.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { AuthStore } from "../server/auth.ts";
import { INTERNAL_HEADER, OLD_INTERNAL_HEADER, SEND_HEADER } from "../server/internal-key.ts";
import { asEnv, fakeCtx } from "./fakes.ts";
import { room, SECRET } from "./channel-room.ts";

test("a room and AuthStore take the internal secret under its old and new header name, and refuse a wrong or missing one", async () => {
  const r = room(),
    store = new AuthStore(fakeCtx(), asEnv({ INTERNAL_SECRET: SECRET }));
  const cases: [Record<string, string>, boolean][] = [
    [{ [OLD_INTERNAL_HEADER]: SECRET }, true],
    [{ [INTERNAL_HEADER]: SECRET }, true],
    [{ [OLD_INTERNAL_HEADER]: "wrong" }, false],
    [{ [INTERNAL_HEADER]: "wrong" }, false],
    [{}, false],
  ];
  for (const [headers, allowed] of cases) {
    const about = JSON.stringify(Object.keys(headers)) + " allowed: " + allowed;
    assert.equal(r.authorized(new Request("https://room/state", { headers })), allowed, "room " + about);
    const answer = await store.fetch(new Request("https://auth/entry?key=none", { headers }));
    assert.equal(answer.status !== 403, allowed, "AuthStore " + about);
  }
});

test("the new header name has a word Workers Logs hides, and senders still use the old one until both versions take the new", () => {
  assert.match(INTERNAL_HEADER, /auth|jwt|key|secret|token/i);
  assert.equal(SEND_HEADER, OLD_INTERNAL_HEADER);
});
