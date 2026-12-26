// Server errors to Sentry (server/error-report.ts): what is sent, what is left out, and how often.
// Run with: node --import ./tests/register.ts --test tests/error-report.test.ts
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { HOURLY_CAP, REPEAT_MS, forgetReports, reportError, scrub } from "../server/error-report.ts";
import { logRoomError, logWorkerError } from "../server/developer.ts";
import { asEnv, fakeCtx } from "./fakes.ts";
import site from "../site.config.js";

const DSN = "https://publickey@o1.ingest.us.sentry.io/42";
const env = (more = {}) =>
  asEnv({
    ERROR_REPORT_DSN: DSN,
    PUBLIC_ORIGIN: site.origins.test,
    BUILD_VERSION: "1.2.3",
    BUILD_COMMIT: "a".repeat(40),
    ...more,
  });

function sentry(t: TestContext, answer: () => Response = () => new Response("{}")) {
  forgetReports();
  t.mock.method(console, "error", () => {});
  const sent: { url: string; body: string }[] = [];
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init: RequestInit = {}) => {
    // the reporter always posts a text envelope to a string URL
    sent.push({ url: url as string, body: init.body as string });
    return answer();
  });
  return sent;
}
// An envelope is JSON lines: its header, the item header, the event.
const eventOf = (body: string | undefined) => JSON.parse((body ?? "").split("\n")[2] ?? "null");

test("an error is sent with its stack, release, environment and tags", async (t) => {
  const sent = sentry(t);
  await reportError(env(), new Error("boom"), { source: "room", path: "/live", method: "GET" });
  assert.equal(sent.length, 1);
  assert.match(sent[0]?.url ?? "", /^https:\/\/o1\.ingest\.us\.sentry\.io\/api\/42\/envelope\//);
  const event = eventOf(sent[0]?.body);
  const [thrown] = event.exception.values;
  assert.deepEqual([thrown.type, thrown.value], ["Error", "boom"]);
  assert.ok(thrown.stacktrace.frames.some((f: { filename?: string }) => f.filename?.includes("error-report.test")));
  assert.deepEqual([event.release, event.environment], ["pixfray@1.2.3", "staging"]);
  assert.equal(event.sdk.settings.infer_ip, "never");
  assert.deepEqual(event.tags, { source: "room", commit: "a".repeat(40), path: "/live", method: "GET" });
  await reportError(env({ PUBLIC_ORIGIN: site.origins.production }), new Error("live"), { source: "worker" });
  assert.equal(eventOf(sent[1]?.body).environment, "production");
});

test("a malformed DSN sends nothing and is never printed", async (t) => {
  const sent = sentry(t);
  const printed = t.mock.method(console, "error", () => {});
  const bad = ["https://secretkey@o1.ingest.us.sentry.io/", `"${DSN}"`, "https://secretkey@o1.ingest.us.sentry.io/x"];
  for (const [i, dsn] of bad.entries())
    await reportError(env({ ERROR_REPORT_DSN: dsn }), new Error("bad " + "abc"[i]), { source: "worker" });
  assert.equal(sent.length, 0);
  assert.deepEqual(
    printed.mock.calls.map((c) => c.arguments),
    bad.map(() => ["ERROR_REPORT_DSN is not a Sentry DSN"]),
  );
});

test("viewer ids, quoted input and log context never leave", async (t) => {
  const sent = sentry(t);
  assert.equal(
    scrub('Unexpected token \'h\', "hi "bob"..." is not valid JSON'),
    "Unexpected token 'h', <input> is not valid JSON",
  );
  // the private webhook address goes whole, before the id rule can cut into it
  const hex = "41fba9358f2a3874d70da5d47df12345";
  for (const at of ["/api/eventsub/" + hex, "%2Fapi%2Feventsub%2F" + hex.toUpperCase()])
    assert.equal(
      scrub("Twitch failed at https://x.example" + at + " (500)"),
      "Twitch failed at https://x.example/api/eventsub/<private> (500)",
    );
  const ctx = fakeCtx();
  logRoomError({ ctx, env: env() }, new Error("no row for 445610108"), {
    path: "/profile/445610108",
    login: "viewer_bob",
  });
  await Promise.all(ctx.waited);
  await logWorkerError(env(), new Error("down"), { path: "/api/x", failed: [{ channel: "viewer_bob" }] });
  assert.equal(sent.length, 2);
  for (const { body } of sent) assert.doesNotMatch(body, /445610108|viewer_bob/);
  assert.equal(eventOf(sent[0]?.body).tags.path, "/profile/<id>");
  // a message line that looks like a stack frame is not sent as one
  for (const text of ["hi\nat viewer_bob", "hi\n    at viewer_bob (x.js:1:2)"]) {
    const quoted = new SyntaxError(`Unexpected token 'h', "${text}" is not valid JSON`);
    await reportError(env(), quoted, { source: "room", path: text.length > 20 ? "/b" : "/a" });
    const last = sent.at(-1)?.body;
    assert.doesNotMatch(last ?? "", /viewer_bob/);
    assert.ok(eventOf(last).exception.values[0].stacktrace.frames.length > 0);
  }
  assert.equal(sent.length, 4);
});

test("a repeat waits, and one isolate sends at most HOURLY_CAP an hour", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const sent = sentry(t);
  const fail = (message: string) => reportError(env(), new Error(message), { source: "room", path: "alarm" });
  await fail("same");
  await fail("same");
  assert.equal(sent.length, 1);
  t.mock.timers.tick(REPEAT_MS);
  await fail("same");
  assert.equal(sent.length, 2);
  for (let i = 0; i < HOURLY_CAP + 5; i++) await fail("error " + String.fromCharCode(97 + i));
  assert.equal(sent.length, HOURLY_CAP);
  t.mock.timers.tick(3_600_000);
  await fail("later");
  assert.equal(sent.length, HOURLY_CAP + 1);
});

test("no DSN sends nothing; an unreachable or refusing Sentry never throws", async (t) => {
  const sent = sentry(t, () => {
    throw new Error("offline");
  });
  await reportError(env({ ERROR_REPORT_DSN: undefined }), new Error("a"), { source: "worker" });
  assert.equal(sent.length, 0);
  await reportError(env(), new Error("b"), { source: "worker" });
  await reportError(env(), null, { source: "worker" });
  await reportError(env({ ERROR_REPORT_DSN: "not a dsn" }), new Error("c"), { source: "worker" });
  assert.equal(sent.length, 2);
});
