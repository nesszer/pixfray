import test from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { hostChannel, siteOrigin, authOrigin, channelPageRedirect } from "../server/hosts.ts";
import { PAGE_CSP, START_CSP } from "../server/security.ts";
import type { Env } from "../server/env.ts";
import { asEnv } from "./fakes.ts";

const MAIN = "https://pixfray.xyz",
  MIOLAF = "https://chat.miolaf.xyz";
function environment(): Env {
  const entries = new Map<string | null, unknown>();
  return asEnv({
    AUTH_SECRET: "test-only-auth-key",
    INTERNAL_SECRET: "test-only-internal-key",
    TWITCH_CLIENT_ID: "test-app",
    TWITCH_CLIENT_SECRET: "test-secret",
    PUBLIC_ORIGIN: MAIN,
    CHANNEL_ORIGINS: JSON.stringify({ miolafff: MIOLAF }),
    AUTH: {
      idFromName: (x: string) => x,
      get: () => ({
        async fetch(url: string, options: { method?: string; body: string }) {
          const key = new URL(url).searchParams.get("key");
          if (options.method === "GET") return Response.json(entries.get(key) ?? null);
          entries.set(key, JSON.parse(options.body).value);
          return Response.json({ ok: true });
        },
        read: async (key: string) => entries.get(key) ?? null,
        async write(key: string, value: unknown) {
          entries.set(key, value);
          return { ok: true };
        },
      }),
    },
    ROOMS: { idFromName: (x: string) => x, get: () => ({ fetch: async () => Response.json({}) }) },
    ASSETS: { fetch: async (request: Request) => new Response("asset " + new URL(request.url).pathname) },
  });
}
const get = (url: string, env = environment()) => worker.fetch(new Request(url), env);
const moved = async (url: string) => {
  const r = await get(url);
  return r.status === 302 ? r.headers.get("Location") : "served " + r.status;
};

test("a channel domain belongs to its channel; links for a channel use its domain", () => {
  const env = environment();
  assert.equal(hostChannel(env, new URL(MIOLAF + "/x")), "miolafff");
  assert.equal(hostChannel(env, new URL(MAIN + "/x")), "");
  assert.equal(siteOrigin(env, new URL(MAIN), "miolafff"), MIOLAF);
  assert.equal(siteOrigin(env, new URL(MIOLAF), "nesszerra"), MAIN);
  assert.equal(authOrigin(env, new URL(MIOLAF + "/auth/login")), MIOLAF, "sign-in stays on the domain it started on");
  const unknown = authOrigin(env, new URL("https://evil.example/auth/login"));
  assert.equal(unknown, MAIN, "an unknown host signs in on the main site");
  const bad = siteOrigin({ CHANNEL_ORIGINS: "not json", PUBLIC_ORIGIN: MAIN }, new URL(MAIN), "miolafff");
  assert.equal(bad, MAIN, "bad config falls back");
  const bare = {} as Env; // no channel domains or origin on purpose
  assert.equal(channelPageRedirect(bare, new URL(MIOLAF + "/")), null, "no channel domains configured: nothing moves");
});

test("siteOrigin: a channel named like an Object property falls back to PUBLIC_ORIGIN", () => {
  const env = environment();
  for (const channel of ["constructor", "toString", "__proto__", "valueOf", "hasOwnProperty"])
    assert.equal(siteOrigin(env, new URL(MAIN), channel), MAIN, channel);
  // as: HostEnv only reads these two bindings
  const none = { CHANNEL_ORIGINS: "{}", PUBLIC_ORIGIN: MAIN } as Env;
  assert.equal(siteOrigin(none, new URL(MAIN), "constructor"), MAIN, "no channel domains configured");
});

test("chat.miolaf.xyz opens miolafff's pages and sends every other page to pixfray.xyz", async () => {
  assert.equal(await moved(MIOLAF + "/"), MIOLAF + "/?channel=miolafff");
  assert.equal(await moved(MIOLAF + "/?signed_in=1"), MIOLAF + "/?signed_in=1&channel=miolafff");
  assert.equal(await moved(MIOLAF + "/admin/"), MIOLAF + "/admin/?channel=miolafff");
  assert.equal(await moved(MIOLAF + "/?channel=miolafff"), "served 200");
  assert.equal(await moved(MIOLAF + "/?channel=MioLafff"), "served 200");
  assert.equal(await moved(MIOLAF + "/admin/?channel=miolafff#chat"), "served 200");
  assert.equal(await moved(MIOLAF + "/?channel=nesszerra"), MAIN + "/?channel=nesszerra");
  assert.equal(await moved(MIOLAF + "/admin/?channel=nesszerra"), MAIN + "/admin/?channel=nesszerra");
  assert.equal(await moved(MIOLAF + "/start/?error=full"), MAIN + "/start/?error=full");
  assert.equal(await moved(MIOLAF + "/admin/dev/"), MAIN + "/admin/dev/");
  assert.equal(await moved(MIOLAF + "/changelog/"), MAIN + "/changelog/");
  assert.equal(await moved(MIOLAF + "/privacy/"), MAIN + "/privacy/");
  assert.equal(await moved(MIOLAF + "/terms/"), MAIN + "/terms/");
  assert.equal(await moved(MIOLAF + "/stream-avatars-alternative/"), MAIN + "/stream-avatars-alternative/");
  // Older OBS overlay links and assets keep working for every channel.
  assert.equal(await moved(MIOLAF + "/overlay.html?channel=nesszerra&size=64"), "served 200");
  assert.equal(await moved(MIOLAF + "/assets/characters.json"), "served 200");
  // The main site moves nothing.
  assert.equal(await moved(MAIN + "/"), "served 200");
  assert.equal(await moved(MAIN + "/?channel=miolafff"), "served 200");
});

test("/start/ redirects to /, keeps its query and onboarding serves its own document", async () => {
  const bare = await get(MAIN + "/start");
  assert.equal(bare.status, 301);
  assert.equal(bare.headers.get("Location"), MAIN + "/start/");
  assert.equal(await moved(MAIN + "/start/"), MAIN + "/");
  assert.equal(await moved(MAIN + "/start/?ref=discord"), MAIN + "/?ref=discord");
  assert.equal(await moved(MAIN + "/start/?invite=abc"), MAIN + "/?invite=abc");
  assert.equal(await moved(MAIN + "/start/onboarding/"), MAIN + "/");
  assert.equal(await moved(MAIN + "/start/onboarding/?confirm=1"), MAIN + "/start/?confirm=1");
  const env = environment();
  for (const p of ["/start/?confirm=1", "/start/?error=full", "/start/?switch=1"]) {
    const r = await get(MAIN + p, env);
    assert.equal(r.status, 200, p);
    assert.equal(await r.text(), "asset /start/onboarding/", p);
    assert.equal(r.headers.get("Content-Security-Policy"), START_CSP, p);
    assert.equal(r.headers.get("X-Frame-Options"), "DENY", p);
  }
});
test("pages keep their no-framing headers when they pass through the Worker", async () => {
  for (const url of [
    MAIN + "/",
    MAIN + "/?channel=miolafff",
    MAIN + "/play/",
    MIOLAF + "/admin/?channel=miolafff",
    MAIN + "/start/?confirm=1",
    MAIN + "/start/?error=full",
    MAIN + "/start/?switch=1",
    MAIN + "/changelog/",
    MAIN + "/privacy/",
    MAIN + "/terms/",
    MAIN + "/stream-avatars-alternative/",
  ]) {
    const r = await get(url);
    assert.equal(r.headers.get("X-Frame-Options"), "DENY", url);
    // / and /start/ with an onboarding query add the optional Turnstile check's origin (server/security.ts START_CSP)
    const start = url === MAIN + "/" || url.startsWith(MAIN + "/start/?");
    assert.equal(r.headers.get("Content-Security-Policy"), start ? START_CSP : PAGE_CSP, url);
    assert.equal(r.headers.get("X-Robots-Tag"), null, url);
  }
  for (const site of ["https://staging.pixfray.xyz/", "https://test.chat.miolaf.xyz/?channel=miolafff"])
    assert.equal((await get(site)).headers.get("X-Robots-Tag"), "noindex, nofollow", site);
  const overlay = await get(MAIN + "/overlay.html");
  assert.equal(overlay.headers.get("X-Frame-Options"), null, "OBS can still frame the overlay");
});

test("sign-in returns to the domain it started on", async () => {
  for (const origin of [MAIN, MIOLAF]) {
    const r = await get(origin + "/auth/login?channel=miolafff");
    assert.equal(r.status, 302);
    // as string: a 302 from the Worker always carries a Location
    const back = new URL(r.headers.get("Location") as string).searchParams.get("redirect_uri");
    assert.equal(back, origin + "/auth/callback");
  }
});
