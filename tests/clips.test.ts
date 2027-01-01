// /assets/clips/*: iPhone Safari plays a video only from a server that answers byte ranges (server/clips.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../server/worker.ts";
import { asEnv } from "./fakes.ts";
import { SECRETS, memoryAuth } from "./worker-fakes.ts";

const BODY = "0123456789";
const env = asEnv({
  ...SECRETS,
  AUTH: memoryAuth(),
  ASSETS: {
    fetch: async (r: Request) => {
      assert.equal(r.headers.get("Range"), null, "the assets layer is asked for the whole file");
      if (r.headers.get("If-None-Match") === '"v1"')
        return new Response(null, { status: 304, headers: { ETag: '"v1"' } });
      if (!r.url.endsWith("/duel.mp4")) return new Response("missing", { status: 404 });
      return new Response(BODY, { headers: { "Content-Type": "video/mp4", ETag: '"v1"' } });
    },
  },
});
const get = (headers: Record<string, string> = {}, name = "duel.mp4", method = "GET") =>
  worker.fetch(new Request("https://pixfray.test/assets/clips/" + name, { method, headers }), env);

test("a byte range gets 206 with exactly those bytes", async () => {
  for (const [range, body, sent] of [
    ["bytes=0-1", "01", "bytes 0-1/10"],
    ["bytes=4-", "456789", "bytes 4-9/10"],
    ["bytes=-3", "789", "bytes 7-9/10"],
    ["bytes=-99", BODY, "bytes 0-9/10"],
    ["bytes=8-99", "89", "bytes 8-9/10"],
  ] as const) {
    const r = await get({ Range: range });
    assert.equal(r.status, 206, range);
    assert.equal(r.headers.get("Content-Range"), sent, range);
    assert.equal(r.headers.get("Content-Length"), String(body.length), range);
    assert.equal(r.headers.get("Content-Type"), "video/mp4", range);
    assert.equal(await r.text(), body, range);
  }
});

test("a range outside the file gets 416", async () => {
  for (const range of ["bytes=10-", "bytes=-0"]) {
    const r = await get({ Range: range });
    assert.equal(r.status, 416, range);
    assert.equal(r.headers.get("Content-Range"), "bytes */10", range);
  }
});

test("no range, a range it can't read and a changed file get the whole clip", async () => {
  for (const headers of [
    {},
    { Range: "bytes=0-1,4-5" },
    { Range: "bytes=5-2" },
    { Range: "bytes=-" },
    { Range: "bytes=0-1", "If-Range": '"old"' },
  ]) {
    const r = await get(headers);
    assert.equal(r.status, 200, JSON.stringify(headers));
    assert.equal(r.headers.get("Accept-Ranges"), "bytes");
    assert.equal(await r.text(), BODY);
  }
  assert.equal((await get({ Range: "bytes=0-1", "If-Range": '"v1"' })).status, 206);
});

test("clips keep the site's security headers, 304 and 404", async () => {
  const r = await get();
  assert.equal(r.headers.get("X-Content-Type-Options"), "nosniff");
  assert.match(r.headers.get("Strict-Transport-Security") ?? "", /max-age=31536000/);
  assert.match(r.headers.get("Cache-Control") ?? "", /max-age=86400/);
  assert.equal((await get({ "If-None-Match": '"v1"' })).status, 304);
  assert.equal((await get({ Range: "bytes=0-1" }, "none.mp4")).status, 404);
  assert.equal((await get({ Range: "bytes=0-1" }, "duel.mp4", "HEAD")).status, 200);
});

test("the clips folder goes through the Worker", () => {
  assert.match(readFileSync("cloudflare.config.ts", "utf8"), /"\/assets\/clips\/\*"/);
});

test("docs/CONTRACTS.md says the edge rate-limit rule must cover /assets/clips/ and /stream-avatars-alternative", () => {
  const docs = readFileSync("docs/CONTRACTS.md", "utf8");
  const rule = /Edge rate limit \(Cloudflare WAF\)[\s\S]*?\n\n/.exec(docs)?.[0] ?? "";
  assert.match(rule, /\/assets\/clips\//, "the rule must cover clips");
  assert.match(rule, /\/stream-avatars-alternative/, "the rule must cover the comparison page");
});
