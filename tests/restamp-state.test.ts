// restampState changes only a numeric serverNow on a cached JSON object, in place, keeping the body's other bytes and
// the response's status and headers.
// Run with: node --import ./tests/register.ts --test tests/restamp-state.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { restampState } from "../server/edge-cache.ts";

const NOW = 1_700_000_123_456;
const make = (body: string, init: ResponseInit = {}) =>
  new Response(body, {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-PixFray-Edge": "hit" },
    ...init,
  });

test("restampState replaces a numeric serverNow and keeps status and headers", async (t) => {
  t.mock.method(Date, "now", () => NOW);
  const cached = make('{"revision":4,"serverNow":5,"tail":true}', { status: 200 });
  const out = await restampState(cached);
  assert.equal(await out.text(), `{"revision":4,"serverNow":${NOW},"tail":true}`);
  assert.equal(out.status, 200);
  assert.equal(out.headers.get("Content-Type"), "application/json");
  assert.equal(out.headers.get("Cache-Control"), "no-store");
  assert.equal(out.headers.get("X-PixFray-Edge"), "hit");
});

test("restampState leaves a body without serverNow unchanged", async () => {
  const body = '{"revision":4,"players":[]}';
  assert.equal(await (await restampState(make(body))).text(), body);
});

test("restampState leaves a string serverNow unchanged", async () => {
  const body = '{"serverNow":"123","revision":4}';
  assert.equal(await (await restampState(make(body))).text(), body);
});

test("restampState leaves malformed and non-object bodies unchanged", async () => {
  for (const body of ["{not json", "[1,2]", "null", "plain text", ""]) {
    const out = await restampState(make(body));
    assert.equal(await out.text(), body, `unchanged: ${body}`);
  }
});
