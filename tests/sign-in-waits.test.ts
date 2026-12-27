// Sign-in through /auth/login and /auth/callback, driven through worker.fetch. Counts the outside steps (AuthStore and
// Twitch) and how many run one after another, and proves the owner, identity and session checks refuse with nothing stored.
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { CONNECT_SCOPES, digest, record, type Session } from "../server/auth.ts";
import type { Env } from "../server/env.ts";
import { asEnv, asExecutionContext, fakeCtx, must, type Loose } from "./fakes.ts";
import {
  ORIGIN,
  OWNER,
  SECRETS,
  VIEWER,
  namespace,
  realRooms,
  req,
  signIn,
  sqliteAuth,
  type User,
} from "./worker-fakes.ts";

const CHANNEL = "streamer_a";
const STREAMER: User = { id: "77", login: CHANNEL, displayName: CHANNEL };
const DAY = 86400000;
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Each outside call takes a few milliseconds. A call's depth is 1 plus the largest depth of the calls already finished,
// so calls made one after another get depths 1, 2, 3... and calls made together share one.
function depthLog() {
  const log = {
    maxDone: 0,
    // as: starts empty, so its type is given here
    entries: [] as { kind: "auth" | "twitch"; depth: number; what: string }[],
    async run<T>(kind: "auth" | "twitch", what: string, f: () => Promise<T>): Promise<T> {
      const depth = log.maxDone + 1;
      log.entries.push({ kind, depth, what });
      try {
        await delay(3);
        return await f();
      } finally {
        log.maxDone = Math.max(log.maxDone, depth);
      }
    },
    reset() {
      log.maxDone = 0;
      log.entries.length = 0;
    },
  };
  return log;
}
type Log = ReturnType<typeof depthLog>;

// An AuthStore whose calls go through the log, and whose writes or reads the test can make fail for some keys.
function timedAuth(
  auth: ReturnType<typeof sqliteAuth>,
  log: Log,
  broken: (method: string, key: string) => boolean = () => false,
) {
  return {
    idFromName: (x: string) => x,
    get: (name: string) => {
      const s = auth.AUTH.get(name);
      const timed =
        <A extends unknown[], R>(method: string, f: (...a: A) => Promise<R>) =>
        (...a: A) => {
          const key = String(a[0]);
          return log.run("auth", method + " " + key, async () => {
            if (broken(method, key)) throw new Error("AuthStore down for " + key);
            return f(...a);
          });
        };
      return {
        fetch: s.fetch,
        read: timed("read", s.read),
        readSignedIn: timed("readSignedIn", s.readSignedIn),
        write: timed("write", s.write),
        remove: timed("remove", s.remove),
        take: timed("take", s.take),
        hit: timed("hit", s.hit),
        daily: timed("daily", s.daily),
        list: timed("list", s.list),
        addStep: timed("addStep", s.addStep),
        sumSteps: timed("sumSteps", s.sumSteps),
      };
    },
  } as Loose; // as: the Worker calls only these RPC methods on the binding
}

type Twitch = {
  as?: User;
  validateAs?: string;
  /** The app the token was made for, as validate answers it. */
  clientId?: string;
  scopes?: string[];
  owner?: User | "fail" | "down";
};
// Twitch as the sign-in calls it, each call logged. The owner lookup answers `owner`, a failure, or a rejected fetch.
function twitch(
  t: TestContext,
  log: Log,
  { as = VIEWER, validateAs, clientId = SECRETS.TWITCH_CLIENT_ID, scopes = [], owner = OWNER }: Twitch,
) {
  const helix = (u: User) => Response.json({ data: [{ id: u.id, login: u.login, display_name: u.displayName }] });
  t.mock.method(globalThis, "fetch", (url: RequestInfo | URL) => {
    const u = String(url);
    if (!u.includes("id.twitch.tv") && !u.includes("api.twitch.tv")) throw new Error("unexpected fetch " + u);
    return log.run("twitch", u.replace(/^https:\/\/[^/]+/, ""), async () => {
      if (u.endsWith("/oauth2/token")) return Response.json({ access_token: "user-token", refresh_token: "refresh-1" });
      if (u.endsWith("/oauth2/validate"))
        return Response.json({ client_id: clientId, user_id: validateAs ?? as.id, scopes });
      if (u.includes("users?login=" + OWNER.login)) {
        if (owner === "down") throw new Error("owner lookup rejected");
        if (owner === "fail") return new Response("nope", { status: 500 });
        return helix(owner);
      }
      return helix(as);
    });
  });
}

// The sign-in's first answer (/auth/login), then its callback with the state the first answer carried.
async function signInFlow(env: Env, query: string, log?: Log) {
  const login = await worker.fetch(req("/auth/login" + (query ? "?" + query : "")), env, asExecutionContext(fakeCtx()));
  const state = new URL(must(login.headers.get("Location")), ORIGIN).searchParams.get("state");
  log?.reset();
  return worker.fetch(
    new Request(ORIGIN + "/auth/callback?code=c&state=" + state, { headers: { Cookie: "__Host-mini_oauth=" + state } }),
    env,
    asExecutionContext(fakeCtx()),
  );
}
const cookieOf = (r: Response) => must(must(r.headers.get("set-cookie")).split(";")[0]);
const writesTo = (calls: string[], prefix: string) => calls.filter((c) => c.includes(" write " + prefix));

function world(auth = sqliteAuth(), log = depthLog()) {
  const env = asEnv({
    ...SECRETS,
    OWNER_TWITCH_ID: OWNER.id,
    AUTH: timedAuth(auth, log),
    ROOMS: namespace(realRooms().fetch),
  });
  return { env, auth, log };
}

test("plain sign-in waits for 4 outside steps in a row and 2 Twitch rounds, and the cookie works", async (t) => {
  const w = world();
  twitch(t, w.log, {});
  const r = await signInFlow(w.env, "", w.log);
  assert.equal(r.status, 303);
  const cookie = cookieOf(r);
  assert.match(cookie, /^__Host-mini_session=/);
  const entries = w.log.entries;
  const twitchCalls = entries.filter((e) => e.kind === "twitch");
  const authCalls = entries.filter((e) => e.kind === "auth");
  assert.equal(twitchCalls.length, 4, JSON.stringify(entries));
  // The daily sign-in cap (signin:<id>) is one more auth call, made after the owner lookup and before the session write.
  assert.equal(authCalls.length, 4, JSON.stringify(entries));
  const deepest = Math.max(...entries.map((e) => e.depth));
  // That cap adds one step to the chain, so the session write now sits at depth 5.
  assert.ok(deepest <= 5, "outside steps in a row: " + deepest + " " + JSON.stringify(entries));
  assert.equal(new Set(twitchCalls.map((e) => e.depth)).size, 2, "Twitch rounds: " + JSON.stringify(twitchCalls));
  const me = await worker.fetch(req("/api/session", "GET", undefined, cookie), w.env, asExecutionContext(fakeCtx()));
  assert.equal(me.status, 200);
  assert.match(await me.text(), /"2"|viewer/);
});

test("a session from before a sign-out everywhere is refused, and a new sign-in works at once", async (t) => {
  const w = world();
  const old = await signIn(w.env, VIEWER);
  await record(w.env, "sessgen:" + VIEWER.id, { gen: Date.now() + 1 }, Date.now() + DAY);
  twitch(t, w.log, {});
  const r = await signInFlow(w.env, "");
  assert.equal(r.status, 303);
  const fresh = cookieOf(r);
  const ask = (c: string) =>
    worker.fetch(req("/api/session", "GET", undefined, c), w.env, asExecutionContext(fakeCtx()));
  // /api/session answers 200 to everybody; user is null when the cookie signs nobody in
  assert.equal((await (await ask(fresh)).json<Loose>()).user?.id, VIEWER.id);
  assert.equal((await (await ask(old)).json<Loose>()).user, null);
});

test("a new session keeps the account's stored sign-out generation, and 0 without one", async (t) => {
  for (const gen of [0, Date.now() - DAY]) {
    const w = world();
    if (gen) await record(w.env, "sessgen:" + VIEWER.id, { gen }, Date.now() + DAY);
    twitch(t, w.log, {});
    const key = must(cookieOf(await signInFlow(w.env, "")).split("=")[1]);
    const made = await record<Session | null>(w.env, "session:" + (await digest(key)));
    assert.equal(made?.gen, gen);
    t.mock.restoreAll();
  }
});

test("a validate answer naming another user or another app, or an owner id other than OWNER_TWITCH_ID, gives 403 and stores no session", async (t) => {
  for (const [name, tw] of [
    ["identity", { validateAs: "9" }],
    ["client", { clientId: "another-app" }],
    ["both", { validateAs: "9", owner: { ...OWNER, id: "999" } }],
  ] as const) {
    const w = world();
    twitch(t, w.log, tw);
    const r = await signInFlow(w.env, "");
    assert.equal(r.status, 403, name);
    assert.equal(r.headers.get("set-cookie"), null, name + " sent a session cookie");
    // the log lists a write when it is asked for, so one nobody waited for counts too
    const asked = w.log.entries.map((e) => " " + e.what);
    assert.deepEqual(writesTo(asked, "session:"), [], name);
    assert.deepEqual(writesTo(asked, "owner:"), [], name);
    t.mock.restoreAll();
  }
});

test("an owner id other than OWNER_TWITCH_ID doesn't stop a plain sign-in, and writes no owner record", async (t) => {
  const w = world();
  twitch(t, w.log, { owner: { ...OWNER, id: "999" } });
  const r = await signInFlow(w.env, "");
  assert.equal(r.status, 303);
  const asked = w.log.entries.map((e) => " " + e.what);
  assert.notDeepEqual(writesTo(asked, "session:"), []);
  assert.deepEqual(writesTo(asked, "owner:"), []);
  t.mock.restoreAll();
});

test("a failed owner lookup still signs a viewer in, keeps the owner record, and refuses connect=1 with 502", async (t) => {
  const w = world();
  await record(w.env, "owner:" + OWNER.login, { id: OWNER.id }, Date.now() + DAY * 90);
  for (const fail of ["fail", "down"] as const) {
    twitch(t, w.log, { owner: fail });
    const r = await signInFlow(w.env, "");
    assert.equal(r.status, 303, fail);
    assert.match(cookieOf(r), /^__Host-mini_session=/, fail);
    assert.deepEqual(await record(w.env, "owner:" + OWNER.login), { id: OWNER.id }, fail);
    t.mock.restoreAll();
    twitch(t, w.log, { owner: fail });
    assert.equal((await signInFlow(w.env, "connect=1")).status, 502, fail + " connect=1");
    t.mock.restoreAll();
  }
});

test("a failed owner record write gives 503 with no session and no cookie, and so does a failed sessgen read", async (t) => {
  const failOwner = world(sqliteAuth(), depthLog());
  const broken = timedAuth(failOwner.auth, failOwner.log, (m, k) => m === "write" && k.startsWith("owner:"));
  twitch(t, failOwner.log, {});
  const env1 = asEnv({ ...SECRETS, OWNER_TWITCH_ID: OWNER.id, AUTH: broken, ROOMS: namespace(realRooms().fetch) });
  const r1 = await signInFlow(env1, "");
  assert.equal(r1.status, 503);
  assert.equal(r1.headers.get("set-cookie"), null);
  assert.deepEqual(writesTo(failOwner.auth.calls, "session:"), []);
  t.mock.restoreAll();

  const failSess = world(sqliteAuth(), depthLog());
  const brokenRead = timedAuth(failSess.auth, failSess.log, (m, k) => m === "read" && k.startsWith("sessgen:"));
  twitch(t, failSess.log, {});
  const env2 = asEnv({ ...SECRETS, OWNER_TWITCH_ID: OWNER.id, AUTH: brokenRead, ROOMS: namespace(realRooms().fetch) });
  const r2 = await signInFlow(env2, "");
  assert.equal(r2.status, 503);
  assert.equal(r2.headers.get("set-cookie"), null);
});

test("connect=mods by the channel's own account stores the token and signs in; another account stores nothing", async (t) => {
  const w = world();
  await record(w.env, "channel:" + CHANNEL, { ...STREAMER, enabledAt: 1 }, Date.now() + 365 * DAY);
  twitch(t, w.log, { as: STREAMER, scopes: [...CONNECT_SCOPES] });
  const ok = await signInFlow(w.env, "channel=" + CHANNEL + "&connect=mods&next=/admin/");
  assert.equal(ok.status, 303);
  assert.match(cookieOf(ok), /^__Host-mini_session=/);
  assert.notEqual(await record(w.env, "broadcaster:" + CHANNEL), null, "token stored");
  t.mock.restoreAll();

  const other = world();
  await record(other.env, "channel:" + CHANNEL, { ...STREAMER, enabledAt: 1 }, Date.now() + 365 * DAY);
  twitch(t, other.log, { as: VIEWER, scopes: [...CONNECT_SCOPES] });
  const no = await signInFlow(other.env, "channel=" + CHANNEL + "&connect=mods&next=/admin/");
  // the refusal clears the login cookie, so set-cookie is there; it must carry no session
  assert.doesNotMatch(no.headers.get("set-cookie") ?? "", /__Host-mini_session/);
  assert.deepEqual(writesTo(other.auth.calls, "session:"), [], "no session stored");
  assert.equal(await record(other.env, "broadcaster:" + CHANNEL), null, "no token stored");
});
