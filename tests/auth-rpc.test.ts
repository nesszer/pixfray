import test from "node:test";
import assert from "node:assert/strict";
import { AuthStore } from "../server/auth.ts";
import { asEnv, fakeCtx, fakeSql, rpcOf } from "./fakes.ts";
import { SECRETS } from "./worker-fakes.ts";

// Workers RPC reaches only prototype methods of a Durable Object class; an arrow-function property throws
// "The RPC receiver does not implement the method" in workerd.
test("every RPC method the Worker calls is a prototype method on AuthStore", () => {
  const store = new AuthStore(fakeCtx({ sql: fakeSql() }), asEnv({ INTERNAL_SECRET: SECRETS.INTERNAL_SECRET }));
  const keys = Object.keys(rpcOf(store));
  assert.ok(keys.includes("botLine"));
  assert.ok(keys.includes("botModerated"));
  for (const key of keys) assert.equal(typeof Reflect.get(AuthStore.prototype, key), "function", key);
});
