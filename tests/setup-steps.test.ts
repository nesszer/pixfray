// Sign-up step counts (server/setup-steps.ts): which page opens count, the daily totals and their cap, and each room's marks.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { addStep, countStep, markStep, readSteps, STEP_DAILY_CAP, STEP_DAYS, sumSteps } from "../server/setup-steps.ts";
import { asEnv, asExecutionContext, fakeCtx } from "./fakes.ts";
import { ORIGIN, OWNER, SECRETS, call, namespace, realRooms, signIn, sqliteAuth } from "./worker-fakes.ts";
import type { GameState } from "../server/model.ts";

const DAY = 86400000;
function environment() {
  const { store, ctx, calls, AUTH } = sqliteAuth();
  const env = asEnv({
    ...SECRETS,
    OWNER_TWITCH_ID: "1",
    AUTH,
    ROOMS: namespace(realRooms().fetch),
    ASSETS: {
      fetch: async (q: Request) =>
        q.headers.has("If-None-Match") ? new Response(null, { status: 304 }) : new Response("page"),
    },
  });
  return { env, store, ctx, calls };
}
/** Loads `path`, waits for what the Worker left running, and returns the response. */
async function load(env: ReturnType<typeof environment>["env"], path: string, headers = {}, method = "GET") {
  const left: Promise<unknown>[] = [];
  const ctx = asExecutionContext({ waitUntil: (p) => void left.push(p) });
  const request = new Request(ORIGIN + path, { method, headers });
  const response = await worker.fetch(request, env, ctx);
  await Promise.all(left);
  return response;
}
/** Opens `path` the way a browser loads a page, waits for what the Worker left running, and returns the response. */
const open = (env: ReturnType<typeof environment>["env"], path: string, headers = {}, method = "GET") =>
  load(env, path, { "Sec-Fetch-Dest": "document", ...headers }, method);

test("only a person opening the sign-up page counts", async () => {
  const { env, store, calls, ctx } = environment();
  const start = await open(env, "/start/");
  assert.equal(start.status, 302);
  assert.equal(start.headers.get("Location"), ORIGIN + "/");
  const ref = await open(env, "/start/?ref=discord", { "If-None-Match": '"etag"' });
  assert.equal(ref.status, 302, "a repeat visit redirects too");
  assert.equal(ref.headers.get("Location"), ORIGIN + "/?ref=discord");
  assert.deepEqual([store.sumSteps().start, ctx.storage.alarm !== null], [2, true], "and an alarm is scheduled");
  for (const q of ["error=review", "confirm=1", "switch=1"]) {
    const r = await open(env, "/start/?" + q); // back from Twitch or Stream setup
    assert.equal(r.status, 200, q);
  }
  assert.equal((await open(env, "/start/", { "Sec-Fetch-Dest": "empty" })).status, 302); // a script's fetch
  assert.equal((await open(env, "/start/", { "Sec-Purpose": "prefetch;prerender" })).status, 302);
  assert.equal((await open(env, "/start/", {}, "HEAD")).status, 302);
  assert.equal((await open(env, "/privacy/")).status, 200);
  assert.equal((await load(env, "/start/")).status, 302, "a crawler sends no Sec-Fetch-Dest");
  assert.equal(store.sumSteps().start, 2);
  assert.ok(
    calls.filter((c) => c.includes("addStep")).every((c) => c === "steps addStep start"),
    "counted apart from the sign-ins",
  );
});

test("a count that fails never reaches the visitor", async (t) => {
  const { env } = environment();
  const warned = t.mock.method(console, "warn", () => {});
  env.AUTH = namespace(async () => {
    throw new Error("down");
  });
  const stub = env.AUTH.get(env.AUTH.idFromName("steps"));
  env.AUTH.get = () => Object.assign(stub, { addStep: () => Promise.reject(new Error("no such method")) });
  assert.equal((await open(env, "/start/")).status, 302);
  assert.equal(warned.mock.callCount(), 1);
});

test("steps add up per UTC day over 30 days, and from is the first count kept", () => {
  const { sql } = environment().ctx.storage,
    now = Date.parse("2026-12-23T10:00:00Z");
  assert.deepEqual(sumSteps(sql, now), { from: 0, start: 0, signin: 0 });
  addStep(sql, "start", now);
  addStep(sql, "signin", now + 5);
  addStep(sql, "start", now + DAY);
  assert.deepEqual(sumSteps(sql, now + DAY), { from: now, start: 2, signin: 1 });
  assert.deepEqual(
    sumSteps(sql, now + STEP_DAYS * DAY),
    { from: now + DAY, start: 1, signin: 0 },
    "day 1 left the window",
  );
});

test("a step stops counting at its daily cap, and the Worker stops asking", async () => {
  const { env, store, ctx, calls } = environment();
  store.addStep("start");
  ctx.storage.sql.exec("UPDATE entries SET value=?", JSON.stringify({ at: Date.now(), start: STEP_DAILY_CAP - 1 }));
  for (let i = 0; i < 4; i++) assert.equal((await open(env, "/start/")).status, 302);
  assert.equal(store.sumSteps().start, STEP_DAILY_CAP);
  assert.equal(calls.filter((c) => c === "steps addStep start").length, 2, "one counted, one refused, then none asked");
  countStep(env, "signin");
  await new Promise((done) => setImmediate(done));
  assert.equal(store.sumSteps().signin, 1, "the other step still counts");
});

test("a room keeps the first time of each step, across restarts", () => {
  const { room } = realRooms(),
    first = room("nesszerra");
  assert.deepEqual(readSteps(first), { firstOverlayAt: 0, firstDuelAt: 0 });
  markStep(first, "overlay", 1000);
  markStep(first, "overlay", 2000);
  const again = { ctx: fakeCtx({ sql: first.ctx.storage.sql }) }; // a new instance remembers nothing in memory
  markStep(again, "overlay", 3000);
  assert.deepEqual(readSteps(again), { firstOverlayAt: 1000, firstDuelAt: 0 });
  const events = [
    { id: 1, type: "duel_started" },
    { id: 2, type: "duel_completed" },
  ];
  const state = { events } as unknown as GameState; // traceEvents reads only the events
  first.traceEvents("nesszerra", state, 2);
  assert.equal(readSteps(first).firstDuelAt, 0, "an event seen before doesn't count");
  first.traceEvents("nesszerra", state, 0);
  assert.ok(readSteps(first).firstDuelAt > 0);
});

test("GET /api/dev/signups answers the owner with the totals", async () => {
  const { env, store } = environment();
  store.addStep("signin");
  const owner = await signIn(env, OWNER);
  const { status, body } = await call(env, "/api/dev/signups", "GET", undefined, owner);
  assert.equal(status, 200);
  assert.deepEqual([body.days, body.start, body.signin, body.from > 0], [30, 0, 1, true]);
});
