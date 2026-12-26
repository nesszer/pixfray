// The pages' fetch helper (api() in src/api.ts, re-exported by src/ui.ts) when Cloudflare's edge rate limit answers
// instead of the Worker (docs/CONTRACTS.md §2): its HTML 429 or 403 becomes a 429 with a plain "wait and try again"
// message, while the Worker's own JSON 403 and 429 pass through as sent.
import test from "node:test";
import assert from "node:assert/strict";
import { edgeLimited } from "../src/served/parse.ts";
import { api, errorText } from "../src/api.ts";

const HTML_PAGE =
  "<!DOCTYPE html><title>Access denied | staging.pixfray.xyz used Cloudflare to restrict access</title>";
function answer(t: test.TestContext, status: number, body: string, headers: Record<string, string>) {
  t.mock.method(globalThis, "fetch", async () => new Response(body, { status, headers }));
}

test("edge HTML 429 on a POST: a 429 that tells the mod to wait the Retry-After seconds", async (t) => {
  answer(t, 429, HTML_PAGE, { "Content-Type": "text/html; charset=UTF-8", "Retry-After": "10" });
  const r = await api("/api/admin/nesszerra", { method: "POST", body: { action: "giftDollars" } });
  assert.equal(r.ok, false);
  assert.equal(r.status, 429);
  assert.equal(r.data.reason, "edge_rate_limited");
  assert.equal(errorText(r), "Too many requests in a few seconds. Wait 10 seconds and try again");
});

test("edge HTML 403 is reported as the rate limit, not as lost access", async (t) => {
  answer(t, 403, HTML_PAGE, { "Content-Type": "text/html" });
  const r = await api("/api/admin/nesszerra", { method: "POST", body: { action: "resetRank" } });
  assert.equal(r.status, 429); // the mod page gates on 401 and 403 ("Your access changed")
  assert.equal(errorText(r), "Too many requests in a few seconds. Wait 10 seconds and try again");
});

test("the Worker's own JSON 429 and 403 pass through unchanged", async (t) => {
  const limited = { error: "Too many changes in a minute. Try again in 60 s.", reason: "rate_limited", retryAfter: 60 };
  answer(t, 429, JSON.stringify(limited), { "Content-Type": "application/json", "Retry-After": "60" });
  const r = await api("/api/admin/nesszerra", { method: "POST", body: {} });
  assert.equal(r.status, 429);
  assert.deepEqual(r.data, limited);
  t.mock.restoreAll();
  answer(t, 403, JSON.stringify({ error: "Mods only" }), { "Content-Type": "application/json" });
  const denied = await api("/api/admin/nesszerra", { method: "POST", body: {} });
  assert.equal(denied.status, 403);
  assert.equal(errorText(denied), "Mods only");
});

/** Answers each fetch from `replies` in turn (the last one repeats) and records the waits instead of taking them. */
function reads(t: test.TestContext, replies: [number, string, Record<string, string>][]) {
  const waits: number[] = [];
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    const [status, body, headers] = replies[Math.min(calls++, replies.length - 1)]!; // !: replies is never empty
    return new Response(body, { status, headers });
  });
  t.mock.method(globalThis, "setTimeout", (fn: () => void, ms: number) => {
    waits.push(ms);
    queueMicrotask(fn);
  });
  return { waits, calls: () => calls };
}
const OK: [number, string, Record<string, string>] = [200, '{"user":null}', { "Content-Type": "application/json" }];

test("a read blocked at the edge waits out the whole block, then answers", async (t) => {
  for (const status of [429, 403]) {
    const seen = reads(t, [[status, HTML_PAGE, { "Content-Type": "text/html", "Retry-After": "10" }], OK]);
    const r = await api("/api/session");
    assert.deepEqual([r.ok, r.status, r.data], [true, 200, { user: null }]);
    assert.deepEqual(seen.waits, [10_500]);
    t.mock.restoreAll();
  }
});

test("a read still blocked after two waits says so; the Worker's own 429 waits at most 4 s; a JSON 403 never waits", async (t) => {
  const blocked = reads(t, [[429, "error code: 1015", { "Content-Type": "text/plain", "Retry-After": "5" }]]);
  assert.equal((await api("/api/session")).data.reason, "edge_rate_limited");
  assert.deepEqual([blocked.waits, blocked.calls()], [[5500, 5500], 3]);
  t.mock.restoreAll();
  const limited = reads(t, [[429, "{}", { "Content-Type": "application/json", "Retry-After": "60" }], OK]);
  assert.equal((await api("/api/session")).ok, true);
  assert.deepEqual(limited.waits, [4000]);
  t.mock.restoreAll();
  const denied = reads(t, [[403, "{}", { "Content-Type": "application/json" }]]);
  assert.equal((await api("/api/session")).status, 403);
  assert.deepEqual([denied.waits, denied.calls()], [[], 1]);
});

test("a write blocked at the edge is never sent twice", async (t) => {
  const seen = reads(t, [[429, HTML_PAGE, { "Content-Type": "text/html", "Retry-After": "10" }]]);
  assert.equal((await api("/api/profile/nesszerra", { method: "POST", body: {} })).status, 429);
  assert.deepEqual([seen.waits, seen.calls()], [[], 1]);
});

test("edgeLimited: only a non-JSON 403 or 429, and a sane wait", () => {
  assert.equal(edgeLimited(429, "application/json", "60"), null);
  assert.equal(edgeLimited(500, "text/html", null), null);
  assert.equal(edgeLimited(404, "text/html", null), null);
  assert.equal(edgeLimited(429, null, "7")?.retryAfter, 7);
  assert.equal(edgeLimited(429, "text/html", "abc")?.retryAfter, 10);
  assert.equal(edgeLimited(429, "text/html", "3600")?.retryAfter, 10);
});
