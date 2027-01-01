// Shared doubles for the Worker tests: the bindings every test sets, AuthStore in memory or on real SQLite, room
// namespaces, a signed-in session, and requests shaped like the browser's.
import worker from "../server/worker.ts";
import { AuthStore, BUILTIN_IDS, OWNER_KEY, digest, forgetAuthCaches, liveSession, record } from "../server/auth.ts";
import type { AuthRpc, Session, WriteResult } from "../server/auth.ts";
import { forgetChannel } from "../server/channels.ts";
import { forgetAppToken } from "../server/eventsub.ts";
import { INTERNAL_HEADER, OLD_INTERNAL_HEADER } from "../server/internal-key.ts";
import { ChannelRoom } from "../server/channel.ts";
import type { DailyResult, HitResult } from "../server/ratelimit.ts";
import type { TestContext } from "node:test";
import type { Env } from "../server/env.ts";
import { asEnv, fakeCtx, must, rpcOf, type Loose } from "./fakes.ts";

export const ORIGIN = "https://chat.miolaf.xyz",
  INTERNAL = "test-only-internal-key";
/** The secrets every Worker test binds. */
export const SECRETS = {
  AUTH_SECRET: "test-only-auth-key",
  INTERNAL_SECRET: INTERNAL,
  TWITCH_CLIENT_ID: "test-app",
  TWITCH_CLIENT_SECRET: "test-secret",
};
export type User = { id: string; login: string; displayName: string; createdAt?: string };
export const OWNER: User = { id: "1", login: "nesszerra", displayName: "nesszerra" },
  VIEWER: User = { id: "2", login: "viewer", displayName: "Viewer" };

/** What a stub receives from the Worker: JSON bodies arrive as strings. */
export type StubInit = { method?: string; body?: string; headers?: HeadersInit };
export type Stub = { fetch(url: string, init?: StubInit): Promise<Response> } & AuthRpc;
/** A namespace fake: ids are the names themselves, and get returns a stub for that name. */
export type Namespace = { idFromName(name: string): string; get(name: string): Stub };
/**
 * AuthStore's RPC methods carried over its HTTP form (the routes AuthStore.fetch answers), so a fake written as a
 * fetch handler also serves the Worker's RPC calls. A refused call rejects, as a failed RPC does.
 */
function rpcOverFetch(fetch: (url: string, init: StubInit) => Promise<Response>): AuthRpc {
  const headers = { "X-Mini-Internal": INTERNAL, "Content-Type": "application/json" };
  const ask = async (path: string, key: string, init: StubInit = {}): Promise<unknown> => {
    const r = await fetch("https://auth" + path + "?key=" + encodeURIComponent(key), { headers, ...init });
    if (!r.ok) throw new Error("AuthStore answered " + r.status);
    return r.json<unknown>();
  };
  const post = (path: string, key: string, body: object) =>
    ask(path, key, { method: "POST", body: JSON.stringify(body) });
  return {
    read: (key) => ask("/entry", key, { method: "GET" }),
    // RPC only: the same records as the HTTP read above, in one answer (AuthStore.readSignedIn)
    async readSignedIn(key, channel) {
      // as: the session record as AuthStore answers it
      const s = (await ask("/entry", key, { method: "GET" })) as Session | null;
      const keys = [OWNER_KEY, "channel:" + channel];
      if (s?.user?.id) keys.push("mod:" + channel + ":" + s.user.id);
      const out: Record<string, unknown> = { [key]: s };
      for (const k of keys) out[k] = await ask("/entry", k, { method: "GET" });
      return out;
    },
    async write(key, value, expires, was): Promise<WriteResult> {
      const r = await fetch("https://auth/entry?key=" + encodeURIComponent(key), {
        method: "POST",
        headers,
        body: JSON.stringify({ value, expires, was }),
      });
      if (r.ok) return { ok: true };
      const { error } = await r.json<{ error?: string }>().catch(() => ({ error: "" }));
      return { ok: false, error: error || "refused", status: r.status === 413 || r.status === 409 ? r.status : 400 };
    },
    remove: async (key) => void (await ask("/entry", key, { method: "DELETE" })),
    take: (key) => post("/consume", key, {}),
    // as: the fake answers what AuthStore's /hit and /daily routes answer
    hit: async (key, limit, windowMs) => (await post("/hit", key, { limit, windowMs })) as HitResult,
    daily: async (key, limit) => (await post("/daily", key, { limit })) as DailyResult, // as: see hit
    // as: the fake answers what AuthStore's /list route answers
    list: async (prefix) => (await ask("/list", prefix, { method: "GET" })) as { key: string; value: unknown }[],
    // RPC only, with no HTTP form: a fake store counts nothing (sqliteAuth has the real ones)
    addStep: async () => true,
    sumSteps: async () => ({ from: 0, start: 0, signin: 0 }),
    botLine: async () => ({ ok: true }),
    botModerated: async () => {},
  };
}
/** A namespace whose stubs answer with `fetch` (and AuthStore's RPC over it), typed as the binding it stands in for. */
export const namespace = (fetch: (name: string, url: string, init: StubInit) => Promise<Response>) =>
  ({
    idFromName: (x: string) => x,
    get: (name: string): Stub => {
      const own = (url: string, init: StubInit = {}) => fetch(name, url, init);
      return { fetch: own, ...rpcOverFetch(own) };
    },
  }) satisfies Namespace as Namespace & DurableObjectNamespace; // a fake in place of the binding

/** Real ChannelRooms, one per name, made on first use over fresh storage with INTERNAL plus `env`. */
export function realRooms(env: object = {}) {
  const rooms = new Map<string, ChannelRoom>();
  const room = (name: string): ChannelRoom => {
    if (!rooms.has(name)) rooms.set(name, new ChannelRoom(fakeCtx(), asEnv({ INTERNAL_SECRET: INTERNAL, ...env })));
    return must(rooms.get(name));
  };
  return {
    rooms,
    room,
    fetch: (name: string, url: string, init: StubInit) => {
      // Rooms still take the old header name, so a sender that went back to it would only show up in the logs.
      if (new Headers(init.headers).has(OLD_INTERNAL_HEADER)) throw new Error("sent under a name logs show: " + url);
      return room(name).fetch(new Request(url, init));
    },
  };
}
/** A request to `room` the way the Worker sends it (internal secret, channel nesszerra, the user id when given). */
export async function roomCall(
  room: ChannelRoom,
  path: string,
  {
    method = "GET",
    body,
    userId,
    secret = INTERNAL,
  }: { method?: string; body?: unknown; userId?: string; secret?: string },
): Promise<{ status: number; body: Loose }> {
  const headers = {
    [INTERNAL_HEADER]: secret,
    "X-Mini-Channel": "nesszerra",
    ...(userId ? { "X-Mini-User-Id": userId } : {}),
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
  };
  const init = { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) };
  const res = await room.fetch(new Request("https://room" + path, init));
  const json = (res.headers.get("content-type") || "").includes("json");
  return { status: res.status, body: json ? await res.json<Loose>() : await res.text() };
}

const DAY = 86400000;
/**
 * AuthStore as two maps (values and expiry times), with the real store's expiry cap: years only for channel rows.
 * Write limits and the site's daily AI cap always pass.
 */
export function memoryAuth(entries = new Map<string, Loose>(), expires = new Map<string, number>()) {
  forgetStoreCaches();
  return namespace(async (_, url, init) => {
    const u = new URL(url),
      key = u.searchParams.get("key") ?? "";
    if (u.pathname === "/hit") return Response.json({ limited: false, retryAfter: 0 });
    if (u.pathname === "/daily") return Response.json({ limited: false, used: 1 });
    if (u.pathname === "/list")
      return Response.json([...entries].filter(([k]) => k.startsWith(key)).map(([k, value]) => ({ key: k, value })));
    // like the real store, a row past its expiry reads as missing
    const until = expires.get(key);
    const value = until !== undefined && until <= Date.now() ? null : (entries.get(key) ?? null);
    if (u.pathname === "/consume" || init.method === "DELETE") {
      entries.delete(key);
      expires.delete(key);
      return Response.json(u.pathname === "/consume" ? value : { ok: true });
    }
    // a session comes back with its user's sign-out generation applied, as the real store does
    if (init.method === "GET")
      return Response.json(
        key.startsWith("session:") && value?.user?.id
          ? liveSession(value, entries.get("sessgen:" + value.user.id) ?? null)
          : value,
      );
    const body = JSON.parse(String(init.body));
    if (
      !Number.isFinite(body.expires) ||
      body.expires > Date.now() + (/^(channel|modsconnected|bot|ingest|overlaykey):/.test(key) ? 21 * 365 : 100) * DAY
    )
      return Response.json({ error: "Invalid expiry" }, { status: 400 });
    if (body.was !== undefined && JSON.stringify(body.was) !== JSON.stringify(value))
      return Response.json({ error: "Record changed" }, { status: 409 });
    entries.set(key, body.value);
    expires.set(key, body.expires);
    return Response.json({ ok: true });
  });
}

/**
 * A fresh store starts with empty per-isolate copies (records, app token, registry), as a new isolate would: they
 * would otherwise carry one test's records into the next.
 */
export function forgetStoreCaches(): void {
  forgetAuthCaches();
  forgetAppToken();
  forgetChannel();
}

/**
 * The real AuthStore on node:sqlite; `ctx.storage.alarm` shows the alarm it set. Every object name (auth and the
 * rate-limit shards auth:0..7) is the same store, and `calls` lists each RPC call as "name method key".
 */
export function sqliteAuth() {
  forgetStoreCaches();
  const ctx = fakeCtx(),
    store = new AuthStore(ctx, asEnv({ INTERNAL_SECRET: INTERNAL })),
    calls: string[] = [],
    rpc = rpcOf(store);
  // rpc's methods, each listing its call as "name method key" first
  const logged = (name: string): AuthRpc => {
    const log = (method: string, key: string) => calls.push(name + " " + method + " " + key);
    return {
      read: (key) => (log("read", key), rpc.read(key)),
      readSignedIn: (key, channel) => (log("readSignedIn", key), rpc.readSignedIn(key, channel)),
      write: (key, value, expires, was) => (log("write", key), rpc.write(key, value, expires, was)),
      remove: (key) => (log("remove", key), rpc.remove(key)),
      take: (key) => (log("take", key), rpc.take(key)),
      hit: (key, limit, windowMs) => (log("hit", key), rpc.hit(key, limit, windowMs)),
      daily: (key, limit) => (log("daily", key), rpc.daily(key, limit)),
      list: (prefix) => (log("list", prefix), rpc.list(prefix)),
      addStep: (step) => (log("addStep", step), rpc.addStep(step)),
      sumSteps: () => (log("sumSteps", ""), rpc.sumSteps()),
      botLine: (line) => rpc.botLine(line), // not logged: the line gate is a rate check, the token tests count store reads
      botModerated: (report) => rpc.botModerated(report), // not logged: a chat-line report, not a store read
    };
  };
  const AUTH = {
    idFromName: (x: string) => x,
    get: (name: string): Stub => ({
      fetch: (url: string, init: StubInit = {}) => store.fetch(new Request(url, init)),
      ...logged(name),
    }),
  } satisfies Namespace as Namespace & DurableObjectNamespace; // a fake in place of the binding
  return { store, ctx, calls, AUTH };
}

/** Workers KV as a Map: get (text or json) and put, each call listed in `calls`; `down` makes get reject. */
export function memoryKv(values = new Map<string, string>(), { down = false } = {}) {
  const calls: string[] = [];
  const kv = {
    async get(key: string, type?: "text" | "json") {
      if (down) throw new Error("kv down");
      calls.push("get " + key);
      const v = values.get(key);
      return v === undefined ? null : type === "json" ? JSON.parse(v) : v;
    },
    async put(key: string, value: string) {
      calls.push("put " + key);
      values.set(key, value);
    },
  };
  return { values, calls, kv: kv as unknown as KVNamespace }; // as: only get and put are called (server/channels.ts)
}

/** A session cookie for `user`, stored the way sign-in stores it (signed in now, generation 0). `verified`: Twitch approved it again (fresh). */
export async function signIn(env: Env, user: User = VIEWER, verified = false): Promise<string> {
  const cookie = user.id
    .padStart(64, "c")
    .slice(-64)
    .replace(/[^a-f0-9]/g, "c");
  const now = Date.now();
  await record(
    env,
    "session:" + (await digest(cookie)),
    { user, createdAt: now, signedInAt: now, ...(verified ? { verifiedAt: now } : {}), gen: 0 },
    now + 3600000,
  );
  return "__Host-mini_session=" + cookie;
}
/** Built-in channel Twitch ids (site.config.js builtinChannelIds) for one test, put back after it. */
export function builtinIds(t: TestContext, ids: Record<string, string>): void {
  const before = { ...BUILTIN_IDS };
  Object.assign(BUILTIN_IDS, ids);
  t.after(() => {
    for (const k of Object.keys(BUILTIN_IDS)) delete BUILTIN_IDS[k];
    Object.assign(BUILTIN_IDS, before);
  });
}
/** Signs in the owner or the viewer on an in-memory store, with the owner record set. */
export async function signedIn(
  f: { env: Env; entries: Map<string, Loose> },
  owner = false,
  verified = false,
): Promise<string> {
  f.entries.set("owner:nesszerra", { id: "1" });
  return signIn(f.env, owner ? OWNER : VIEWER, verified);
}

/** A same-origin request; writes carry Origin and a JSON body (a string is sent as is). */
export function req(
  path: string,
  method = "GET",
  data?: unknown,
  cookie?: string,
  headers: Record<string, string> = {},
) {
  return new Request(ORIGIN + path, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(method !== "GET" ? { Origin: ORIGIN, "Content-Type": "application/json" } : {}),
      ...headers,
    },
    ...(data !== undefined ? { body: typeof data === "string" ? data : JSON.stringify(data) } : {}),
  });
}
/** The Worker's answer to req(...): the status and the JSON body (null when it is not JSON). */
export async function call(env: Env, ...args: Parameters<typeof req>): Promise<{ status: number; body: Loose }> {
  const r = await worker.fetch(req(...args), env);
  return { status: r.status, body: await r.json<Loose>().catch(() => null) };
}
export const status = async (env: Env, ...args: Parameters<typeof req>) =>
  (await worker.fetch(req(...args), env)).status;

/** Mocks fetch for Twitch: the app token comes from id.twitch.tv, every other call from `api`. */
export function twitchApi(
  t: TestContext,
  api: (
    url: URL,
    init: { method?: string; body?: string; headers?: Record<string, string> },
  ) => Response | Promise<Response>,
) {
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init = {}) => {
    const u = new URL(String(url));
    return u.host === "id.twitch.tv" ? Response.json({ access_token: "app-token-1", expires_in: 5000 }) : api(u, init);
  });
}

/**
 * A Twitch sign-in from /auth/login?<query> through the callback, as `as` with the granted `scopes`. The channel
 * owner's lookup answers `owner`, or that Response for a failed one. `callbackQuery` is appended to the callback URL.
 * Returns the callback's answer.
 */
export async function twitchSignIn(
  t: TestContext,
  env: Env,
  query: string,
  {
    as = VIEWER,
    scopes = [],
    owner = OWNER,
    callbackQuery = "",
    cookie = "",
  }: { as?: User; scopes?: string[]; owner?: User | Response; callbackQuery?: string; cookie?: string } = {},
): Promise<Response> {
  const helix = (u: User) =>
    Response.json({ data: [{ id: u.id, login: u.login, display_name: u.displayName, created_at: u.createdAt }] });
  const twitch = t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    const u = String(url);
    if (u.endsWith("/oauth2/token")) return Response.json({ access_token: "user-token", refresh_token: "refresh-1" });
    if (u.endsWith("/oauth2/validate"))
      return Response.json({ client_id: SECRETS.TWITCH_CLIENT_ID, user_id: as.id, scopes });
    if (u.includes("users?login=" + OWNER.login)) return owner instanceof Response ? owner : helix(owner);
    return helix(as);
  });
  const login = await worker.fetch(new Request(ORIGIN + "/auth/login?" + query), env),
    state = new URL(must(login.headers.get("Location"))).searchParams.get("state");
  const r = await worker.fetch(
    new Request(ORIGIN + "/auth/callback?code=c&state=" + state + (callbackQuery ? "&" + callbackQuery : ""), {
      headers: { Cookie: "__Host-mini_oauth=" + state + (cookie ? "; " + cookie : "") },
    }),
    env,
  );
  twitch.mock.restore();
  return r;
}
