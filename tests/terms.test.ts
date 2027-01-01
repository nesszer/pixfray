// Streamer terms agreements (server/terms.ts): asked in the sign-up, saved once per version, and asked again on the mod page.
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import site from "../site.config.js";
import worker from "../server/worker.ts";
import { OWNER_KEY, record } from "../server/auth.ts";
import { TERMS_VERSION } from "../server/terms.ts";
import { asEnv, must, type Loose } from "./fakes.ts";
import { ORIGIN, OWNER, SECRETS, VIEWER, builtinIds, call, namespace, signIn, sqliteAuth } from "./worker-fakes.ts";

const DAY = 86400000;
const NIGHT = { id: "55", login: "nightowl", displayName: "NightOwl" };
const OLD = "2020-01-01";
const DEV_TOKEN = "d".repeat(40);
const GITHUB = { GITHUB_TOKEN: "test-only-gh-token", GITHUB_REPO: "Finesssee/pixfray" };
/** A saved agreement, as server/terms.ts keeps it under terms:<userId>. */
type Terms = { userId: string; login: string; version: string; at: number; where: string };

/** The Worker with an AuthStore on real SQLite; every read and write of a terms: key is listed. */
function environment(extra: Record<string, unknown> = {}) {
  const { AUTH, store } = sqliteAuth();
  const env = asEnv({
    ...SECRETS,
    OWNER_TWITCH_ID: OWNER.id,
    AUTH,
    ROOMS: namespace(async () => Response.json({ ok: true })),
    ASSETS: { fetch: async () => new Response("page") },
    ...extra,
  });
  const reads: string[] = [],
    writes: string[] = [],
    failing = { prefix: "" };
  const read = store.read.bind(store);
  store.read = (...args: Parameters<typeof read>) => {
    reads.push(args[0]);
    return read(...args);
  };
  const write = store.write.bind(store);
  store.write = (...args: Parameters<typeof write>) => {
    const [key] = args;
    if (key.startsWith("terms:")) writes.push(key);
    // a store that refuses the keys named in failing.prefix
    if (failing.prefix && key.startsWith(failing.prefix)) throw new Error("storage down");
    return write(...args);
  };
  return { env, store, reads, writes, failing };
}
type Env = ReturnType<typeof environment>["env"];
const termReads = (f: ReturnType<typeof environment>) => f.reads.filter((k) => k.startsWith("terms:")).length;
/** The agreement saved for a Twitch user id, or null. */
const termsOf = async (env: Env, id: string) => (await record(env, "terms:" + id)) as Terms | null; // as: record answers unknown; each test checks the fields it needs

function twitch(t: TestContext) {
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    const u = String(url);
    if (u.endsWith("/oauth2/token")) return Response.json({ access_token: "secret-token", refresh_token: "r" });
    if (u.endsWith("/oauth2/validate"))
      return Response.json({ client_id: "test-app", user_id: NIGHT.id, scopes: ["moderation:read"] });
    if (u.includes("login=" + site.owner.login))
      return Response.json({
        data: [{ id: OWNER.id, login: site.owner.login, display_name: site.owner.login }],
      });
    if (u.includes("/helix/videos")) return Response.json({ data: [{ id: "v1" }] });
    const created_at = "2020-01-01T00:00:00Z";
    return Response.json({ data: [{ id: NIGHT.id, login: NIGHT.login, display_name: NIGHT.displayName, created_at }] });
  });
}
const cookiesOf = (r: Response) =>
  r.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
/** Signs in at Twitch and stops at the question; returns this browser's cookies. */
async function ask(env: Env) {
  const login = await worker.fetch(new Request(ORIGIN + "/auth/login?signup=1"), env);
  const state = must(new URL(must(login.headers.get("Location"))).searchParams.get("state"));
  const back = await worker.fetch(
    new Request(ORIGIN + "/auth/callback?code=c&state=" + state, { headers: { Cookie: "__Host-mini_oauth=" + state } }),
    env,
  );
  assert.equal(back.headers.get("Location"), "/start/?confirm=1");
  return cookiesOf(back);
}
const confirm = async (env: Env, Cookie: string, method = "GET", query = "", Origin = ORIGIN) => {
  const r = await worker.fetch(
    new Request(ORIGIN + "/auth/confirm" + query, { method, headers: { Cookie, Origin } }),
    env,
  );
  // any: each test reads the fields of its own answer
  return {
    status: r.status,
    body: await r.json<Loose>(),
    cookies: r.headers.getSetCookie(),
    cacheControl: r.headers.get("Cache-Control"),
  };
};
const channelRow = (login: string, id: string, enabledAt = 1) => ({ id, login, enabledAt });

test("a new streamer agrees in the sign-up: the question names the version, and a yes without it turns nothing on", async (t) => {
  const f = environment();
  twitch(t);
  const cookie = await ask(f.env);
  const asked = await confirm(f.env, cookie);
  assert.deepEqual(asked.body, {
    user: NIGHT,
    known: false,
    waiting: false,
    termsNeeded: true,
    termsVersion: TERMS_VERSION,
    platform: "twitch",
    channel: "nightowl",
  });

  const missing = await confirm(f.env, cookie, "POST", "?user=55");
  assert.equal(missing.status, 400);
  assert.equal(missing.body.reason, "terms_required");
  assert.equal(missing.cacheControl, "no-store", "a refused yes is never cached");
  assert.ok(typeof missing.body.error === "string" && missing.body.error.length > 0, "a readable error text");
  assert.equal(await record(f.env, "channel:nightowl"), null);
  assert.equal(await termsOf(f.env, "55"), null);
  assert.deepEqual((await confirm(f.env, cookie)).body, asked.body, "the sign-up still waits");

  const outdated = await confirm(f.env, cookie, "POST", "?user=55&terms=" + OLD);
  assert.equal(outdated.status, 400);
  assert.equal(outdated.body.reason, "terms_outdated");
  assert.equal(outdated.cacheControl, "no-store", "an outdated version is never cached");
  assert.equal(await record(f.env, "channel:nightowl"), null);
  assert.equal(await termsOf(f.env, "55"), null);
  assert.equal(f.writes.length, 0, "no agreement written for a refused yes");
  assert.deepEqual((await confirm(f.env, cookie)).body, asked.body);

  const yes = await confirm(f.env, cookie, "POST", "?user=55&terms=" + TERMS_VERSION);
  assert.equal(yes.status, 200);
  assert.equal(yes.body.to, "/admin/?channel=nightowl&signed_in=1#chat");
  assert.ok(yes.cookies.some((c) => c.startsWith("__Host-mini_session=")));
  const saved = must(await termsOf(f.env, "55"));
  assert.equal(saved.userId, "55");
  assert.equal(saved.login, "nightowl");
  assert.equal(saved.version, TERMS_VERSION);
  assert.equal(saved.where, "signup");
  assert.equal(typeof saved.at, "number");
  assert.ok(await record(f.env, "channel:nightowl"));
  assert.deepEqual(f.writes, ["terms:55"], "one write for the version");

  const again = await ask(f.env);
  assert.equal((await confirm(f.env, again)).body.termsNeeded, false);
  const before = f.writes.length;
  const second = await confirm(f.env, again, "POST", "?user=55");
  assert.equal(second.status, 200);
  assert.equal(f.writes.length, before, "signing up again writes no agreement");
});

test("a known streamer is asked again without an agreement or with an older one, and pause and resume keep it", async (t) => {
  const f = environment();
  await record(f.env, "channel:nightowl", channelRow("nightowl", "55"), Date.now() + DAY);
  twitch(t);
  const cookie = await ask(f.env);
  assert.deepEqual((await confirm(f.env, cookie)).body, {
    user: NIGHT,
    known: true,
    waiting: false,
    termsNeeded: true,
    termsVersion: TERMS_VERSION,
    platform: "twitch",
    channel: "nightowl",
  });

  await record(
    f.env,
    "terms:55",
    { userId: "55", login: "nightowl", version: OLD, at: 1000, where: "signup" },
    Date.now() + 90 * DAY,
  );
  assert.equal((await confirm(f.env, cookie)).body.termsNeeded, true, "an older version is asked again");
  const upgraded = await confirm(f.env, cookie, "POST", "?user=55&terms=" + TERMS_VERSION);
  assert.equal(upgraded.status, 200);
  const newer = must(await termsOf(f.env, "55"));
  assert.equal(newer.version, TERMS_VERSION, "the record now holds the current version");
  assert.notEqual(newer.at, 1000);

  const broadcaster = await signIn(f.env, NIGHT, true);
  const before = await termsOf(f.env, "55");
  for (const action of ["pauseChannel", "resumeChannel"]) {
    assert.equal((await call(f.env, "/api/admin/nightowl", "POST", { action }, broadcaster)).status, 200, action);
  }
  assert.deepEqual(await termsOf(f.env, "55"), before, "pause and resume keep the agreement as it was");
});

test("a failed save of the agreement turns nothing on, and a retry saves it and then turns the channel on", async (t) => {
  const f = environment();
  twitch(t);
  const cookie = await ask(f.env);
  f.failing.prefix = "terms:";
  const failed = await confirm(f.env, cookie, "POST", "?user=55&terms=" + TERMS_VERSION);
  assert.ok(failed.status >= 500, "the save failure is an error");
  assert.equal(await record(f.env, "channel:nightowl"), null, "no channel on without an agreement");
  assert.equal(await termsOf(f.env, "55"), null);
  assert.equal((await confirm(f.env, cookie)).body.user.id, "55", "the sign-up still waits");

  f.failing.prefix = "";
  const retry = await confirm(f.env, cookie, "POST", "?user=55&terms=" + TERMS_VERSION);
  assert.equal(retry.status, 200);
  assert.equal(must(await termsOf(f.env, "55")).version, TERMS_VERSION);
  assert.ok(await record(f.env, "channel:nightowl"));
});

test("a failed channel switch after the agreement is saved is retried without a second agreement write", async (t) => {
  const f = environment();
  twitch(t);
  const cookie = await ask(f.env);
  f.failing.prefix = "channel:";
  const failed = await confirm(f.env, cookie, "POST", "?user=55&terms=" + TERMS_VERSION);
  assert.ok(failed.status >= 500);
  assert.equal(await record(f.env, "channel:nightowl"), null, "the channel stays off");
  assert.equal((await confirm(f.env, cookie)).body.user.id, "55", "the sign-up still waits");

  f.failing.prefix = "";
  const retry = await confirm(f.env, cookie, "POST", "?user=55&terms=" + TERMS_VERSION);
  assert.equal(retry.status, 200);
  assert.ok(await record(f.env, "channel:nightowl"));
  assert.equal(must(await termsOf(f.env, "55")).version, TERMS_VERSION);
  assert.ok(f.writes.length <= 1, "the agreement is written once, however many tries it took");
});

test("a newer agreement is never overwritten by an older version", async (t) => {
  const f = environment();
  await record(f.env, "channel:nightowl", channelRow("nightowl", "55"), Date.now() + DAY);
  await record(
    f.env,
    "terms:55",
    { userId: "55", login: "nightowl", version: "2099-01-01", at: 12345, where: "signup" },
    Date.now() + 90 * DAY,
  );
  twitch(t);
  const cookie = await ask(f.env);
  assert.equal((await confirm(f.env, cookie)).body.termsNeeded, false);
  const broadcaster = await signIn(f.env, NIGHT, true);
  f.reads.length = 0;
  const shown = await call(f.env, "/api/admin/nightowl", "GET", undefined, broadcaster);
  assert.equal(shown.body.termsNeeded, false);
  assert.ok(termReads(f) <= 1);

  const before = f.writes.length;
  const older = await call(
    f.env,
    "/api/admin/nightowl",
    "POST",
    { action: "agreeTerms", version: TERMS_VERSION },
    broadcaster,
  );
  assert.equal(older.status, 200);
  assert.equal(f.writes.length, before, "no write to terms:55");
  const kept = must(await termsOf(f.env, "55"));
  assert.equal(kept.version, "2099-01-01");
  assert.equal(kept.at, 12345);
});

test("the mod page notice is for the broadcaster only, and an agreement from the page is saved once", async (t) => {
  const f = environment({ DEV_TOOLS_TOKEN: DEV_TOKEN });
  builtinIds(t, { [site.defaultChannel]: OWNER.id });
  await record(f.env, "channel:nightowl", channelRow("nightowl", "55"), Date.now() + DAY);
  await record(f.env, "mod:nightowl:2", true, Date.now() + DAY);
  await record(f.env, OWNER_KEY, { id: OWNER.id }, Date.now() + DAY);
  twitch(t);
  const broadcaster = await signIn(f.env, NIGHT, true),
    mod = await signIn(f.env, VIEWER, true),
    owner = await signIn(f.env, OWNER, true);
  const shown = (cookie: string, path = "/api/admin/nightowl") => call(f.env, path, "GET", undefined, cookie);
  const agree = (body: object, cookie: string, headers?: Record<string, string>) =>
    call(f.env, "/api/admin/nightowl", "POST", body, cookie, headers);

  // The broadcaster sees the notice; other actions still work before the agreement; a bad version writes nothing.
  f.reads.length = 0;
  const asked = await shown(broadcaster);
  assert.deepEqual([asked.body.termsNeeded, asked.body.termsVersion], [true, TERMS_VERSION]);
  assert.ok(termReads(f) <= 1, "at most one agreement read");
  assert.equal((await call(f.env, "/api/admin/nightowl", "POST", { action: "pauseChannel" }, broadcaster)).status, 200);
  const writes = f.writes.length;
  const missing = await agree({ action: "agreeTerms" }, broadcaster);
  assert.deepEqual([missing.status, missing.body.reason], [400, "terms_required"]);
  const outdated = await agree({ action: "agreeTerms", version: OLD }, broadcaster);
  assert.deepEqual([outdated.status, outdated.body.reason], [400, "terms_outdated"]);
  assert.equal(f.writes.length, writes);

  // The moderator and the site owner on someone else's channel see no notice, read no agreement and cannot agree.
  f.reads.length = 0;
  assert.equal((await shown(mod)).body.termsNeeded, false);
  assert.equal((await shown(owner)).body.termsNeeded, false);
  assert.equal(termReads(f), 0);
  for (const cookie of [mod, owner]) {
    const refused = await agree({ action: "agreeTerms", version: TERMS_VERSION }, cookie);
    assert.deepEqual([refused.status, refused.body.reason], [403, "broadcaster_only"]);
  }
  assert.equal(f.writes.length, writes, "neither refused agreement wrote anything");

  // A cross-origin yes and the dev token are refused.
  const cross = await agree({ action: "agreeTerms", version: TERMS_VERSION }, broadcaster, {
    Origin: "https://evil.example",
  });
  assert.equal(cross.status, 403);
  const dev = await agree({ action: "agreeTerms", version: TERMS_VERSION }, "", {
    Authorization: "Bearer " + DEV_TOKEN,
  });
  assert.deepEqual([dev.status, dev.body.reason], [403, "dev_token_not_allowed"]);

  // The broadcaster agrees once; the notice goes away and a second press writes nothing.
  const yes = await agree({ action: "agreeTerms", version: TERMS_VERSION }, broadcaster);
  assert.equal(yes.status, 200);
  assert.equal(yes.body.ok, true);
  assert.equal(yes.body.termsNeeded, false);
  assert.equal(yes.body.version, TERMS_VERSION);
  assert.equal(typeof yes.body.at, "number");
  const saved = must(await termsOf(f.env, "55"));
  assert.deepEqual([saved.version, saved.where, saved.login], [TERMS_VERSION, "admin", "nightowl"]);
  assert.equal((await shown(broadcaster)).body.termsNeeded, false);
  const after = f.writes.length;
  assert.equal((await agree({ action: "agreeTerms", version: TERMS_VERSION }, broadcaster)).status, 200);
  assert.equal(f.writes.length, after, "a second agreement writes nothing");

  // The site owner on the site's own channel is the broadcaster there.
  const ownPath = "/api/admin/" + site.defaultChannel;
  const ownNotice = await shown(owner, ownPath);
  assert.equal(ownNotice.body.termsNeeded, true);
  const ownYes = await call(f.env, ownPath, "POST", { action: "agreeTerms", version: TERMS_VERSION }, owner);
  assert.equal(ownYes.status, 200);
});

test("the owner overview shows each channel's agreement from the same read, with no new request", async (t) => {
  const f = environment(GITHUB);
  await record(f.env, "channel:nightowl", channelRow("nightowl", "55", 2), Date.now() + DAY);
  await record(f.env, "channel:owlet", channelRow("owlet", "77", 1), Date.now() + DAY);
  await record(
    f.env,
    "terms:77",
    { userId: "77", login: "owlet", version: TERMS_VERSION, at: 5000, where: "signup" },
    Date.now() + 90 * DAY,
  );
  await record(f.env, OWNER_KEY, { id: OWNER.id }, Date.now() + DAY);
  twitch(t);
  const owner = await signIn(f.env, OWNER, true);
  const overview = await call(f.env, "/api/dev/channels", "GET", undefined, owner);
  assert.equal(overview.status, 200);
  assert.equal(overview.body.currentVersion, TERMS_VERSION);
  // as: the overview rows carry the agreement summary (or null) beside the channel fields
  const rows = overview.body.channels as { login: string; terms: { version: string; at: number } | null }[];
  assert.equal(rows.find((r) => r.login === "nightowl")?.terms, null, "no agreement is null");
  const owlet = must(rows.find((r) => r.login === "owlet")).terms;
  assert.equal(must(owlet).version, TERMS_VERSION);
  assert.equal(must(owlet).at, 5000);
});

test("when the terms listing fails, the owner overview keeps the channels and marks terms unknown", async (t) => {
  const f = environment(GITHUB);
  await record(f.env, "channel:nightowl", channelRow("nightowl", "55", 2), Date.now() + DAY);
  await record(
    f.env,
    "terms:55",
    { userId: "55", login: "nightowl", version: TERMS_VERSION, at: 5000, where: "signup" },
    Date.now() + 90 * DAY,
  );
  await record(f.env, OWNER_KEY, { id: OWNER.id }, Date.now() + DAY);
  const list = f.store.list.bind(f.store);
  f.store.list = (prefix) => {
    if (prefix === "terms:") throw new Error("storage down");
    return list(prefix);
  };
  twitch(t);
  const owner = await signIn(f.env, OWNER, true);
  const overview = await call(f.env, "/api/dev/channels", "GET", undefined, owner);
  assert.equal(overview.status, 200, "the channel list still answers");
  assert.equal(overview.body.termsKnown, false, "the terms listing is marked unknown");
  // as: the overview rows carry the channel fields and null terms when the listing failed
  const rows = overview.body.channels as { login: string; terms: { version: string; at: number } | null }[];
  assert.deepEqual(
    rows.map((r) => r.login),
    ["nightowl"],
    "the channel list is kept",
  );
  assert.equal(rows[0]?.terms, null);
  assert.equal(overview.body.builtinTerms[site.defaultChannel], null);
});

test("signed-in viewers and the overlay read no agreement on the channel routes", async (t) => {
  const f = environment();
  twitch(t);
  const viewer = await signIn(f.env, VIEWER, false);
  f.reads.length = 0;
  for (const path of ["/api/state/", "/api/profile/", "/api/access/"].map((p) => p + site.defaultChannel)) {
    const r = await call(f.env, path, "GET", undefined, viewer);
    assert.ok(r.status < 500, path);
  }
  assert.ok(f.reads.length > 0, "the routes do read the channel");
  assert.equal(termReads(f), 0, "no terms: read from a viewer");
});

test("the Terms page shows its version and the Privacy page names what a streamer agreement keeps", async () => {
  const terms = await readFile(new URL("../terms/index.html", import.meta.url), "utf8");
  assert.ok(terms.includes("Version %TERMS_VERSION%"));
  const config = await readFile(new URL("../vite.config.ts", import.meta.url), "utf8");
  assert.ok(config.includes("TERMS_VERSION"));
  const privacy = await readFile(new URL("../privacy/index.html", import.meta.url), "utf8");
  assert.match(
    privacy,
    /Streamer terms agreements:[^<]*version[^<]*Twitch account id[^<]*login name[^<]*about 20 years[^<]*record of what was agreed[^<]*even if the channel is removed from PixFray/,
  );
});
