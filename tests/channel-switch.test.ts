// Turning a channel off or on while another change to it is being saved (server/channels.ts setPaused and signUp).
// AuthStore runs for real on node:sqlite; `during` runs once, right before the next save of a channel record.
import test from "node:test";
import assert from "node:assert/strict";
import { record, type AuthRpc } from "../server/auth.ts";
import { setPaused, signUp, type ChannelRecord } from "../server/channels.ts";
import { asEnv } from "./fakes.ts";
import { SECRETS, sqliteAuth } from "./worker-fakes.ts";

const LOGIN = "somestreamer",
  USER = { id: "55", login: LOGIN, displayName: "SomeStreamer" },
  KEY = "channel:" + LOGIN,
  DAY = 86400000;
function environment() {
  const { AUTH, store } = sqliteAuth(),
    hook: { during: (() => Promise<unknown>) | null; every: boolean } = { during: null, every: false };
  const env = asEnv({
    ...SECRETS,
    AUTH: {
      idFromName: (x: string) => x,
      get(name: string) {
        const stub = AUTH.get(AUTH.idFromName(name)) as unknown as AuthRpc; // as: sqliteAuth's stub has AuthStore's methods
        const write: AuthRpc["write"] = async (...args) => {
          const { during } = hook;
          if (during && args[0].startsWith("channel:")) {
            if (!hook.every) hook.during = null;
            await during();
          }
          return stub.write(...args);
        };
        return { ...stub, write };
      },
    },
  });
  const now = () => record<ChannelRecord | null>(env, KEY);
  const save = (rec: Partial<ChannelRecord>) =>
    store.write(KEY, { id: USER.id, login: LOGIN, enabledAt: 1, ...rec }, Date.now() + DAY);
  return { env, hook, now, save };
}
const refused =
  (reason: string, status = 403) =>
  (e: { status?: number; reason?: string }) =>
    e.reason === reason && e.status === status;

test("the owner's off survives a streamer's change that was already under way", async () => {
  for (const paused of [false, true]) {
    const { env, hook, now, save } = environment();
    await save(paused ? {} : { pausedAt: 5, pausedBy: "broadcaster" });
    hook.during = () => setPaused(env, LOGIN, true, "owner");
    const change = setPaused(env, LOGIN, paused, "broadcaster");
    if (paused) await change;
    else await assert.rejects(change, refused("owner_off"));
    assert.equal((await now())?.pausedBy, "owner", paused ? "streamer turning off" : "streamer turning on");
    await assert.rejects(setPaused(env, LOGIN, false, "broadcaster"), refused("owner_off"));
  }
});

test("the owner's off survives a second sign-up that was already under way", async () => {
  const { env, hook, now } = environment();
  hook.during = async () => {
    await signUp(env, USER);
    await setPaused(env, LOGIN, true, "owner");
  };
  assert.equal(await signUp(env, USER), LOGIN);
  assert.equal((await now())?.pausedBy, "owner");
});

test("the owner's change always saves, whatever the streamer does meanwhile", async () => {
  const { env, hook, now, save } = environment();
  await save({ pausedAt: 5, pausedBy: "broadcaster" });
  hook.during = () => setPaused(env, LOGIN, false, "broadcaster");
  await setPaused(env, LOGIN, true, "owner");
  assert.equal((await now())?.pausedBy, "owner");
  await setPaused(env, LOGIN, false, "owner");
  assert.deepEqual(await now(), { id: USER.id, login: LOGIN, enabledAt: 1 });
});

test("a streamer turns the channel off and on, also when their own other tab changes it meanwhile", async () => {
  const { env, hook, now, save } = environment();
  await save({});
  await setPaused(env, LOGIN, true, "broadcaster");
  assert.equal((await now())?.pausedBy, "broadcaster");
  hook.during = () => setPaused(env, LOGIN, false, "broadcaster");
  await setPaused(env, LOGIN, true, "broadcaster");
  assert.equal((await now())?.pausedBy, "broadcaster");
  await setPaused(env, LOGIN, false, "broadcaster");
  assert.deepEqual(await now(), { id: USER.id, login: LOGIN, enabledAt: 1 });
});

test("a record that keeps changing gives up with a retry message and saves nothing", async () => {
  const { env, hook, now, save } = environment();
  await save({});
  let n = 1;
  hook.every = true;
  hook.during = () => save({ enabledAt: ++n });
  await assert.rejects(setPaused(env, LOGIN, true, "broadcaster"), refused("changed", 409));
  assert.deepEqual(await now(), { id: USER.id, login: LOGIN, enabledAt: n });
  assert.equal(n, 4, "three tries");
});
