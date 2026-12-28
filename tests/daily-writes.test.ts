// Daily totals of changes and sign-ins per account. Each new cap is asserted here and fails before the fix; the guard
// cases (owner, bot, reads, other accounts) are expected to pass before the fix too.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { AuthStore, authStub, BOT_SCOPES, CONNECT_SCOPES, digest, record } from "../server/auth.ts";
import { authShard } from "../server/ratelimit.ts";
import config from "../site.config.js";
import { asEnv, fakeCtx, must, rpcOf, type FakeState } from "./fakes.ts";
import {
  forgetStoreCaches,
  INTERNAL,
  OWNER,
  realRooms,
  req,
  SECRETS,
  signIn,
  twitchSignIn,
  VIEWER,
  type StubInit,
  type User,
} from "./worker-fakes.ts";
import type { Env } from "../server/env.ts";
import worker from "../server/worker.ts";

const START = Date.UTC(2026, 11, 26); // 00:00 UTC
const MIN = 60_000;
const DAY = 86_400_000;
const LOOK = { avatar: "player", defaultAbility: "strike" };
const OTHER: User = { id: "3", login: "other", displayName: "other" };
const BOT: User = { id: "9", login: "pixbot", displayName: "pixbot" };
const SAVE_TEXT = "You've made 300 changes today, the most one account can make in a day. Try again after 00:00 UTC.";
const ADMIN_TEXT = "You've made 1000 changes today, the most one account can make in a day. Try again after 00:00 UTC.";
const SIGN_IN_TEXT = "You've signed in 50 times today, the most one account can. Try again after 00:00 UTC.";

const HOME = config.defaultChannel;
// must: site.config.js lists a second built-in channel; without one the cross-channel tests can't run
const SECOND = must(config.builtinChannels.find((c) => c !== HOME));
// a signed-up channel (built-in ones are always on) and its broadcaster
const STREAMER: User = { id: "55", login: "newstreamer", displayName: "newstreamer" };

type Body = { error?: string; reason?: string; retryAfter?: number; configVersion?: number } | null;
type Sent = { status: number; body: Body; retryAfter: string | null };
type Measured = Sent & { game: number; shard: number };
// r.json() is typed unknown; the cast states the error body shape these tests read. A non-JSON body reads as null.
const readBody = async (r: Response): Promise<Body> => {
  try {
    // as: the error body shape these tests read; a non-JSON body reads as null.
    return (await r.json()) as Body;
  } catch {
    return null;
  }
};
type Tally = {
  landed: number;
  daily: number;
  unexpected: number;
  refusedGame: number;
  refusedShard: number;
  first?: Sent;
};

function site(t: TestContext, { binding = true, shardDown = false }: { binding?: boolean; shardDown?: boolean } = {}) {
  let now = START;
  t.mock.method(Date, "now", () => now);
  const warns: string[] = [];
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "warn", (...args: unknown[]) => {
    warns.push(args.map(String).join(" "));
  });
  forgetStoreCaches();
  const authCtx = fakeCtx();
  const store = new AuthStore(authCtx, asEnv({ INTERNAL_SECRET: INTERNAL }));
  const rooms = realRooms();
  const uses = new Map<string, number>();
  // a shard that cannot be reached: every call rejects
  const down = {
    fetch: async (): Promise<Response> => {
      throw new Error("shard down");
    },
    hit: async () => {
      throw new Error("shard down");
    },
    daily: async () => {
      throw new Error("shard down");
    },
  };
  const env: Env = asEnv({
    ...SECRETS,
    OWNER_TWITCH_ID: "1",
    AUTH: {
      idFromName: (x: string) => x,
      get: (name: string) =>
        shardDown && name.startsWith("auth:")
          ? down
          : { fetch: (url: string, init: StubInit = {}) => store.fetch(new Request(url, init)), ...rpcOf(store) },
    },
    ROOMS: {
      idFromName: (x: string) => x,
      get: (name: string) => ({ fetch: (url: string, init: StubInit = {}) => rooms.fetch(name, url, init) }),
    },
    ASSETS: { fetch: async () => Response.json([{ id: "player" }]) },
    // the production binding: 30 a minute per key (the minute check, before the daily one)
    ...(binding
      ? {
          WRITE_LIMIT: {
            limit: async ({ key }: { key: string }) => {
              const slot = key + Math.floor(now / MIN);
              const count = (uses.get(slot) ?? 0) + 1;
              uses.set(slot, count);
              return { success: count <= 30 };
            },
          },
        }
      : {}),
  });
  const changes = (ctx: FakeState) => Number(ctx.storage.sql.exec("SELECT total_changes() AS n").toArray()[0].n);
  // ChannelRoom declares ctx as DurableObjectState; the rooms here are built on fakeCtx(), which is a FakeState
  // why: ChannelRoom types ctx as DurableObjectState; fakeCtx() builds a FakeState, so the test reads its SQL directly
  const roomRows = (name: string) => changes(rooms.room(name).ctx as unknown as FakeState);
  const rows = () => ({
    game: [...rooms.rooms.keys()].reduce((n, name) => n + roomRows(name), 0),
    shard: changes(authCtx),
  });
  const send = async (cookie: string, path: string, method: string, data?: unknown): Promise<Sent> => {
    const r = await worker.fetch(req(path, method, data, cookie), env);
    return { status: r.status, body: await readBody(r), retryAfter: r.headers.get("Retry-After") };
  };
  const measure = async (run: () => Promise<Sent>): Promise<Measured> => {
    const before = rows();
    const sent = await run();
    const after = rows();
    return { ...sent, game: after.game - before.game, shard: after.shard - before.shard };
  };
  return {
    env,
    warns,
    at: () => now,
    setTime: (ms: number) => {
      now = ms;
    },
    step: (ms: number) => {
      now += ms;
    },
    send,
    measure,
    save: (cookie: string, channel: string, i: number) =>
      measure(() => send(cookie, "/api/profile/" + channel, "POST", { ...LOOK, color: i % 2 ? "#112233" : "#445566" })),
    admin: (cookie: string, action: string, payload?: unknown) =>
      measure(() => send(cookie, "/api/admin/" + HOME, "POST", { action, payload })),
    rows,
    channelRows: roomRows,
    // as: the same FakeState as roomRows above
    sql: (name: string) => (rooms.room(name).ctx as unknown as FakeState).storage.sql,
  };
}

type Site = ReturnType<typeof site>;

function tallySave(tally: Tally, r: Measured): void {
  if (r.status === 200) tally.landed++;
  else if (r.status === 429 && r.body?.reason === "daily_limit") {
    tally.daily++;
    tally.refusedGame += r.game;
    tally.refusedShard += r.shard;
  } else {
    tally.unexpected++;
    tally.first ??= r;
  }
}

// `blocks` groups of `perBlock` saves, all in one minute each; the clock moves `stepMs` between groups. The account
// signs in again every 30 minutes (a session lasts 1 hour).
async function spend(
  s: Site,
  user: User,
  blocks: number,
  stepMs: number,
  { perBlock = 30, channel = () => HOME }: { perBlock?: number; channel?: (save: number) => string } = {},
): Promise<Tally> {
  const tally: Tally = { landed: 0, daily: 0, unexpected: 0, refusedGame: 0, refusedShard: 0 };
  let cookie = "";
  let signedAt = -Infinity;
  for (let b = 0; b < blocks; b++) {
    if (b > 0) s.step(stepMs);
    if (s.at() - signedAt >= 30 * MIN) {
      cookie = await signIn(s.env, user);
      signedAt = s.at();
    }
    for (let j = 0; j < perBlock; j++) {
      const i = b * perBlock + j;
      tallySave(tally, await s.save(cookie, channel(i), i));
    }
  }
  return tally;
}

test("control: the 31st save in a minute is refused and writes no row", async (t) => {
  const s = site(t);
  const cookie = await signIn(s.env, VIEWER);
  for (let i = 0; i < 30; i++) assert.equal((await s.save(cookie, HOME, i)).status, 200);
  const refused = await s.save(cookie, HOME, 30);
  assert.equal(refused.status, 429);
  assert.equal(refused.body?.reason, "rate_limited");
  assert.equal(refused.game + refused.shard, 0);
});

test("24 h at the full minute rate: 300 saves land, the rest are refused, rows stay under 4,000", async (t) => {
  const s = site(t);
  const from = s.rows();
  const tally = await spend(s, VIEWER, 1440, MIN);
  const used = s.rows();
  s.step(MIN); // START + 24 h
  const next = await s.save(await signIn(s.env, VIEWER), HOME, 0);
  const game = used.game - from.game;
  const shard = used.shard - from.shard;
  console.info(
    "24 h, binding present: landed",
    tally.landed,
    "refused",
    tally.daily,
    "game rows",
    game,
    "shard rows",
    shard,
    "total",
    game + shard,
  );
  assert.equal(tally.landed, 300, JSON.stringify(tally));
  assert.equal(tally.unexpected, 0, JSON.stringify(tally));
  assert.equal(tally.daily, 43_200 - 300);
  assert.equal(tally.refusedGame, 0);
  assert.equal(tally.refusedShard, 0);
  assert.ok(game + shard < 4000, "rows " + (game + shard));
  assert.equal(next.status, 200);
});

test("24 h with no WRITE_LIMIT binding: the minute check runs in the shard and the daily total still holds", async (t) => {
  const s = site(t, { binding: false });
  const from = s.rows();
  const tally = await spend(s, VIEWER, 720, 2 * MIN);
  const used = s.rows();
  s.step(2 * MIN); // START + 24 h
  const next = await s.save(await signIn(s.env, VIEWER), HOME, 0);
  const game = used.game - from.game;
  const shard = used.shard - from.shard;
  console.info(
    "24 h, binding absent: landed",
    tally.landed,
    "refused",
    tally.daily,
    "game rows",
    game,
    "shard rows",
    shard,
    "refused shard rows",
    tally.refusedShard,
    "total",
    game + shard,
  );
  assert.equal(tally.landed, 300, JSON.stringify(tally));
  assert.equal(tally.unexpected, 0, JSON.stringify(tally));
  assert.equal(tally.daily, 21_600 - 300);
  assert.equal(tally.refusedGame, 0);
  // the minute check writes its counter in the shard before the daily check refuses: at most one row per refusal
  assert.ok(tally.refusedShard <= tally.daily, "refused shard rows " + tally.refusedShard);
  assert.ok(game < 4000, "game rows " + game);
  assert.equal(next.status, 200);
});

async function acrossChannels(t: TestContext, binding: boolean) {
  const s = site(t, { binding });
  const step = binding ? MIN : 2 * MIN;
  const tally = await spend(s, VIEWER, 10, step, { channel: (i) => (i % 2 ? SECOND : HOME) });
  assert.equal(tally.landed, 300, JSON.stringify(tally));
  assert.ok(s.channelRows(SECOND) > 0 && s.channelRows(HOME) > 0, "both channels took saves");
  s.step(step);
  const refused = await s.save(await signIn(s.env, VIEWER), SECOND, 301);
  assert.equal(refused.status, 429);
  assert.equal(refused.body?.reason, "daily_limit");
  assert.equal(refused.body?.error, SAVE_TEXT);
}

test("the daily total holds across channels (binding present)", (t) => acrossChannels(t, true));
test("the daily total holds across channels (binding absent)", (t) => acrossChannels(t, false));

test("the 301st save gives the time of the reset; another account saves; the next day restarts the count", async (t) => {
  const s = site(t);
  const tally = await spend(s, VIEWER, 10, MIN);
  assert.equal(tally.landed, 300, JSON.stringify(tally));
  s.setTime(START + 12 * 60 * MIN);
  const refused = await s.save(await signIn(s.env, VIEWER), HOME, 301);
  assert.equal(refused.status, 429);
  assert.equal(refused.body?.reason, "daily_limit");
  assert.equal(refused.body?.error, SAVE_TEXT);
  assert.equal(refused.body?.retryAfter, 43_200);
  assert.equal(refused.retryAfter, "43200");
  assert.equal(refused.game + refused.shard, 0);
  assert.equal((await s.save(await signIn(s.env, OTHER), HOME, 0)).status, 200);
  s.setTime(START + DAY + MIN);
  assert.equal((await s.save(await signIn(s.env, VIEWER), HOME, 1)).status, 200);
});

test("after the 300 saves the owner's admin changes and reads still work; the 1,001st admin change is refused", async (t) => {
  const s = site(t);
  const owner = await signIn(s.env, OWNER);
  const tally = await spend(s, OWNER, 10, MIN);
  assert.equal(tally.landed, 300, JSON.stringify(tally));
  s.setTime(START + 10 * MIN);
  const profile = await s.save(owner, HOME, 301);
  assert.equal(profile.body?.reason, "daily_limit");
  assert.equal(profile.body?.error, SAVE_TEXT);
  assert.equal((await s.send(owner, "/api/admin/" + HOME, "GET")).status, 200);
  const first = await s.admin(owner, "resetRound");
  assert.equal(first.status, 200, JSON.stringify(first.body));
  let landed = 1;
  for (let i = 1; i < 1000; i++) {
    if (i % 25 === 0) s.setTime(s.at() + MIN); // 25 a minute, under the 30 a minute
    if ((await s.admin(owner, "resetRound")).status === 200) landed++;
  }
  assert.equal(landed, 1000, "admin changes that landed");
  s.setTime(s.at() + MIN);
  const over = await s.admin(owner, "resetRound");
  assert.equal(over.status, 429);
  assert.equal(over.body?.reason, "daily_limit");
  assert.equal(over.body?.error, ADMIN_TEXT);
  assert.equal((await s.send(owner, "/api/admin/" + HOME, "GET")).status, 200);
});

test("admin changes: rows written by each of the commonest actions", async (t) => {
  // src/admin call sites: config 3, giftDollars 1, crownOut 1, resetPair 1 (a tie at 1 for the last three)
  const s = site(t);
  const owner = await signIn(s.env, OWNER);
  assert.equal((await s.save(await signIn(s.env, VIEWER), HOME, 0)).status, 200);
  assert.equal((await s.save(await signIn(s.env, OTHER), HOME, 0)).status, 200);
  const baseVersion = (await s.send(owner, "/api/admin/" + HOME, "GET")).body?.configVersion;
  const actions: [string, unknown][] = [
    ["config", { patch: { enabled: true }, baseVersion, note: "measure" }],
    ["giftDollars", { username: "viewer", amount: 1 }],
    ["crownOut", { username: "viewer", out: true }],
    ["resetPair", { a: "viewer", b: "other" }],
  ];
  for (const [action, payload] of actions) {
    const r = await s.admin(owner, action, payload);
    console.info("admin row cost", action, "status", r.status, "game rows", r.game, "shard rows", r.shard);
    assert.equal(r.status, 200, action + " " + JSON.stringify(r.body));
  }
});

test("the 51st sign-in in a day is refused with no session; other accounts, the owner and the bot still sign in", async (t) => {
  const s = site(t);
  for (let i = 0; i < 50; i++) {
    assert.equal((await twitchSignIn(t, s.env, "", { as: VIEWER })).status, 303, "sign-in " + (i + 1));
  }
  const before = s.rows();
  const refused = await twitchSignIn(t, s.env, "", { as: VIEWER });
  const after = s.rows();
  assert.equal(refused.status, 429);
  const body = await readBody(refused);
  assert.equal(body?.error, SIGN_IN_TEXT);
  assert.ok(!(refused.headers.get("Set-Cookie") ?? "").includes("__Host-mini_session="), "a session was set");
  // the count includes the login step's OAuth state write, which every sign-in makes
  console.info("refused sign-in rows: game", after.game - before.game, "shard", after.shard - before.shard);
  assert.equal(after.game - before.game, 0);
  assert.ok(after.shard - before.shard <= 1, "shard rows " + (after.shard - before.shard));
  assert.equal((await twitchSignIn(t, s.env, "", { as: OTHER })).status, 303);
  assert.equal((await twitchSignIn(t, s.env, "", { as: OWNER })).status, 303);
  const botEnv = asEnv({ ...s.env, CHAT_BOT: "1", BOT_LOGIN: BOT.login });
  assert.equal((await twitchSignIn(t, botEnv, "bot=1", { as: BOT, scopes: BOT_SCOPES })).status, 303);
});

test("two saves racing for the last slot: exactly one lands", async (t) => {
  const s = site(t);
  const tally = await spend(s, VIEWER, 9, MIN); // 270 saves, START to START + 8 min
  s.setTime(START + 9 * MIN);
  const cookie = await signIn(s.env, VIEWER);
  for (let i = 270; i < 299; i++) tallySave(tally, await s.save(cookie, HOME, i));
  assert.equal(tally.landed, 299, JSON.stringify(tally));
  s.setTime(START + 10 * MIN);
  // one process, interleaved at the awaits; not a true race across isolates
  const [a, b] = await Promise.all([s.save(cookie, HOME, 299), s.save(cookie, HOME, 300)]);
  assert.deepEqual(
    [a.status, b.status].sort((x, y) => x - y),
    [200, 429],
  );
  const refused = a.status === 429 ? a : b;
  assert.equal(refused.body?.reason, "daily_limit");
});

for (const binding of [true, false]) {
  test(`shard down (binding ${binding ? "present" : "absent"}): saves and sign-ins go through and warn`, async (t) => {
    const s = site(t, { binding, shardDown: true });
    const cookie = await signIn(s.env, VIEWER);
    const warnedBefore = s.warns.length;
    const saved = await s.save(cookie, HOME, 1);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.ok(s.warns.length > warnedBefore, "no warning on save");
    const warnedSave = s.warns.length;
    const signed = await twitchSignIn(t, s.env, "", { as: VIEWER });
    assert.equal(signed.status, 303);
    assert.ok(s.warns.length > warnedSave, "no warning on sign-in");
  });
}

test("resetting every rank: 5 a day per channel, unchanged fighters cost nothing, a refused caller uses none up", async (t) => {
  const s = site(t);
  const owner = await signIn(s.env, OWNER);
  const viewer = await signIn(s.env, VIEWER);
  assert.equal((await s.save(viewer, HOME, 0)).status, 200);
  const sql = s.sql(HOME);
  for (let i = 0; i < 300; i++)
    sql.exec(
      "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses) VALUES (?,?,?,'player','#112233','strike',1234,3,1)",
      String(5000 + i),
      "f" + i,
      "f" + i,
    );
  const notReset = () =>
    Number(sql.exec("SELECT COUNT(*) AS n FROM profiles WHERE elo = 1234 OR wins > 0 OR losses > 0").toArray()[0].n);
  for (let i = 0; i < 6; i++) assert.equal((await s.admin(viewer, "resetAllRanks")).status, 403);
  assert.equal(notReset(), 300);
  const first = await s.admin(owner, "resetAllRanks");
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(notReset(), 0, "every fighter is reset");
  assert.ok(first.game >= 300, "rows " + first.game);
  const again = await s.admin(owner, "resetAllRanks");
  assert.equal(again.status, 200);
  assert.ok(again.game < 20, "a second reset wrote " + again.game + " rows");
  // 3 left, 6 pressed at once
  const burst = await Promise.all(
    Array.from({ length: 6 }, () => s.send(owner, "/api/admin/" + HOME, "POST", { action: "resetAllRanks" })),
  );
  assert.equal(burst.filter((r) => r.status === 200).length, 3);
  const refused = burst.find((r) => r.status === 429);
  assert.equal(refused?.body?.reason, "daily_limit");
  assert.equal(
    refused?.body?.error,
    "Ranks were reset 5 times today, the most a channel can. Try again after 00:00 UTC.",
  );
  assert.equal((await s.admin(owner, "resetRank", { userId: "5000" })).status, 200, "one fighter's reset still works");
  s.step(DAY);
  assert.equal((await s.admin(await signIn(s.env, OWNER), "resetAllRanks")).status, 200, "a new day starts over");
});

// Uses up a daily total straight in its shard, as that many counted requests would.
async function useUp(s: Site, key: string, times: number): Promise<void> {
  for (let i = 0; i < times; i++) assert.equal((await authShard(s.env, key).daily(key, times)).limited, false);
}

async function streamerPastAdminTotal(t: TestContext) {
  const s = site(t);
  const channel = STREAMER.login;
  await record(s.env, "channel:" + channel, { login: channel, id: STREAMER.id, enabledAt: START }, START + 90 * DAY);
  await useUp(s, "wa:" + STREAMER.id, 1000);
  const cookie = await signIn(s.env, STREAMER);
  const press = (action: string, as = cookie) =>
    s.measure(() => s.send(as, "/api/admin/" + channel, "POST", { action }));
  const isOff = async () => Boolean((await record(s.env, "channel:" + channel)).pausedAt);
  return { s, cookie, press, isOff };
}

test("past 1,000 admin changes the broadcaster still turns PixFray off and on; other changes stay refused", async (t) => {
  const { s, press } = await streamerPastAdminTotal(t);
  const off = await press("pauseChannel");
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal((await record(s.env, "channel:" + STREAMER.login)).pausedBy, "broadcaster");
  assert.equal((await press("resumeChannel")).status, 200);
  assert.equal((await record(s.env, "channel:" + STREAMER.login)).pausedAt, undefined);
  const other = await press("resetRound");
  assert.equal(other.status, 429);
  assert.equal(other.body?.reason, "daily_limit");
  assert.equal(other.game + other.shard, 0);
});

test("past the total: on works 5 times, off always, and a day of pressing writes few rows", async (t) => {
  const { s, press, isOff } = await streamerPastAdminTotal(t);
  const from = s.rows();
  const landed = { pauseChannel: 0, resumeChannel: 0 };
  for (let i = 0; i < 200; i++) {
    if (i % 10 === 0) s.step(MIN);
    for (const action of ["pauseChannel", "resumeChannel"] as const) {
      const r = await press(action);
      if (r.status === 200) landed[action]++;
      else {
        assert.equal(r.body?.reason, "daily_limit", JSON.stringify(r.body));
        assert.equal(r.body?.error, ADMIN_TEXT);
        assert.ok(Number(r.retryAfter) > 0);
        assert.equal(r.game + r.shard, 0, "a refused press writes nothing");
      }
    }
  }
  const to = s.rows();
  assert.deepEqual(landed, { pauseChannel: 200, resumeChannel: 5 });
  const wrote = to.game + to.shard - from.game - from.shard;
  console.info("past the total, 400 presses wrote", wrote, "rows");
  assert.ok(wrote <= 20, "rows " + wrote);
  assert.ok(await isOff(), "it ends turned off");
});

test("repeat offs use nothing up and write no row; on then off still works after any number of them", async (t) => {
  const { s, press, isOff } = await streamerPastAdminTotal(t);
  assert.equal((await press("pauseChannel")).status, 200);
  const rows: number[] = [];
  for (let i = 0; i < 100; i++) {
    if (i % 20 === 0) s.step(MIN);
    const r = await press("pauseChannel");
    assert.equal(r.status, 200);
    rows.push(r.game + r.shard);
  }
  console.info("rows per repeat off, most", Math.max(...rows));
  assert.equal(Math.max(...rows), 0);
  assert.equal((await press("resumeChannel")).status, 200);
  assert.equal(await isOff(), false);
  s.step(MIN);
  const again = await press("resumeChannel");
  assert.equal(again.status, 200);
  assert.equal(again.game + again.shard, 0, "a repeat on writes nothing either");
  assert.equal((await press("pauseChannel")).status, 200);
  assert.ok(await isOff());
});

test("off and on in any order, one by one or at once: an off always leaves the channel off, rows stay few", async (t) => {
  const { s, press, isOff } = await streamerPastAdminTotal(t);
  const from = s.rows();
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647; // the same order every run
  for (let round = 0; round < 50; round++) {
    s.step(MIN);
    const burst = Array.from({ length: 1 + Math.floor(random() * 6) }, () =>
      random() < 0.5 ? "pauseChannel" : "resumeChannel",
    );
    if (round % 2) for (const action of burst) await press(action);
    // 409 changed: another press of the same burst won three times over
    else for (const r of await Promise.all(burst.map((x) => press(x)))) assert.ok([200, 409, 429].includes(r.status));
    assert.equal((await press("pauseChannel")).status, 200, "round " + round);
    assert.ok(await isOff(), "round " + round);
  }
  const to = s.rows();
  const wrote = to.game + to.shard - from.game - from.shard;
  assert.ok(wrote <= 20, "rows " + wrote);
});

test("past the admin total a mod or viewer still can't use the off switch, and a malformed body is refused", async (t) => {
  const { s, cookie, press } = await streamerPastAdminTotal(t);
  await useUp(s, "wa:" + VIEWER.id, 1000);
  const viewer = await signIn(s.env, VIEWER);
  for (let i = 0; i < 20; i++) {
    const r = await press(i % 2 ? "resumeChannel" : "pauseChannel", viewer);
    assert.equal(r.status, 403);
    assert.equal(r.game + r.shard, 0, "a refused caller writes nothing");
  }
  assert.equal((await record(s.env, "channel:" + STREAMER.login)).pausedAt, undefined);
  const path = "/api/admin/" + STREAMER.login;
  for (const body of [
    ["pauseChannel"],
    { action: ["pauseChannel"] },
    { action: "pauseChannel", pad: "x".repeat(13_000) },
  ])
    assert.equal((await s.send(cookie, path, "POST", body)).status, 429);
});

test("past 50 sign-ins the owner and every reconnect still get in, up to 10 more a day", async (t) => {
  const s = site(t);
  const botEnv = asEnv({ ...s.env, CHAT_BOT: "1", BOT_LOGIN: BOT.login });
  await record(
    s.env,
    "channel:" + STREAMER.login,
    { login: STREAMER.login, id: STREAMER.id, enabledAt: START },
    START + 90 * DAY,
  );
  for (const u of [OWNER, STREAMER, BOT, VIEWER]) await useUp(s, "signin:" + u.id, 50);
  const at = (query: string, as: User, scopes: string[] = []) => twitchSignIn(t, botEnv, query, { as, scopes });
  const next = "next=%2Fadmin%2Fdev%2F";
  assert.equal((await at(next + "&fresh=1", OWNER)).status, 303, "the owner's fresh sign-in");
  assert.equal((await at(next, OWNER)).status, 303, "the owner's page when signed out");
  assert.equal((await at("connect=1", OWNER, CONNECT_SCOPES)).status, 303, "Reconnect Twitch");
  const mods = await at("channel=newstreamer&connect=mods", STREAMER, ["moderation:read"]);
  assert.match(must(mods.headers.get("Location")), /mods=connected/);
  const bot = await at("channel=newstreamer&connect=bot", STREAMER, ["moderation:read", "channel:bot"]);
  assert.match(must(bot.headers.get("Location")), /bot=/);
  assert.equal((await at("bot=1", BOT, BOT_SCOPES)).status, 303, "the bot account");
  assert.equal((await at("", STREAMER)).status, 429, "a plain sign-in stays refused");
  assert.equal((await at("fresh=1", VIEWER)).status, 429, "asking for a fresh sign-in is no way around it");
  // the extra ones run out: 2 used by the streamer above, 8 left
  let landed = 0;
  const from = s.rows();
  for (let i = 0; i < 40; i++)
    if ((await at("channel=newstreamer&connect=mods", STREAMER, ["moderation:read"])).status === 303) landed++;
  assert.equal(landed, 8);
  const refusedRows = s.rows();
  assert.ok(refusedRows.shard - from.shard <= 40 + 8 * 8, "rows " + (refusedRows.shard - from.shard));
  s.step(DAY);
  assert.equal((await at("", STREAMER)).status, 303, "a new day starts over");
});

test("a refused plain sign-in is logged with its reason and moves no old session cookie", async (t) => {
  const s = site(t);
  await useUp(s, "signin:" + VIEWER.id, 50);
  const old = "a".repeat(64);
  await record(
    s.env,
    "session:" + (await digest(old)),
    { user: VIEWER, createdAt: START, signedInAt: START, gen: 0 },
    START + DAY,
  );
  const lines: string[] = [];
  t.mock.method(console, "log", (line: unknown) => lines.push(String(line)));
  const refused = await twitchSignIn(t, s.env, "", { as: VIEWER, cookie: "mini_session=" + old });
  assert.equal(refused.status, 429);
  assert.deepEqual(refused.headers.getSetCookie(), []);
  assert.deepEqual(
    lines.filter((l) => l.includes("sign_in_limit")).map((l) => JSON.parse(l)),
    [{ log: "signin", message: "refused", reason: "sign_in_limit" }],
  );
});

test("a refusal counted just before midnight says to wait seconds, not a day", async (t) => {
  const s = site(t);
  const cookie = await signIn(s.env, VIEWER);
  await useUp(s, "w:" + VIEWER.id, 300);
  s.setTime(START + DAY - 1);
  await record(
    s.env,
    "session:" + (await digest(must(cookie.split("=")[1]))),
    { user: VIEWER, createdAt: s.at(), signedInAt: s.at(), gen: 0 },
    s.at() + DAY,
  );
  // the shard counts at 23:59:59.999 and its answer arrives after midnight
  const auth = s.env.AUTH;
  const env = asEnv({
    ...s.env,
    AUTH: {
      idFromName: (x: string) => x,
      get: (name: string) => {
        const stub = authStub({ AUTH: auth }, name);
        return {
          ...stub,
          daily: async (key: string, limit: number) => {
            const answer = await stub.daily(key, limit);
            s.step(2);
            return answer;
          },
        };
      },
    },
  });
  const r = await worker.fetch(req("/api/profile/" + HOME, "POST", { ...LOOK, color: "#112233" }, cookie), env);
  assert.equal(r.status, 429);
  assert.equal(r.headers.get("Retry-After"), "1");
});
