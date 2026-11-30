// Sentry mode, step 2 (server/discord.ts): the ping text, the webhook sender and the rate cap. Uses a fake fetch and
// a fake webhook URL only. Run with: node --import ./tests/register.ts --test tests/discord.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { pingLimiter, sendSentryNotice, sendSentryPing, sentryPingText } from "../server/discord.ts";
import type { SentryPing } from "../server/discord.ts";
import { asEnv } from "./fakes.ts";

const HOOK = "https://discord.test/hook";
const ORIGIN = "https://pixfray.test";

const base: SentryPing = {
  login: "chatter",
  rules: ["new_account", "caps_wall"],
  accountAgeDays: 3,
  streamsSeen: 0,
  firstTime: true,
  heldBack: 0,
};

test("sentryPingText builds the content line from the spec", () => {
  assert.equal(
    sentryPingText(ORIGIN, "miolafff", base),
    `**chatter** in miolafff: new_account, caps_wall · account 3 days old · first time in chat · ${ORIGIN}/api/sentry/miolafff`,
  );
});

test("sentryPingText escapes underscores and other Discord markdown in the login", () => {
  const text = sentryPingText(ORIGIN, "miolafff", { ...base, login: "nes_zerra" });
  assert.ok(text.startsWith("**nes\\_zerra** in miolafff:"), text);
  const all = sentryPingText(ORIGIN, "miolafff", { ...base, login: "a*b~c`d|e>f\\g" });
  assert.ok(all.startsWith("**a\\*b\\~c\\`d\\|e\\>f\\\\g** in"), all);
});

test("sentryPingText reads unknown age and repeat sightings", () => {
  const text = sentryPingText(ORIGIN, "miolafff", {
    ...base,
    accountAgeDays: null,
    firstTime: false,
    streamsSeen: 4,
  });
  assert.ok(text.includes("account age unknown · seen on 4 streams ·"), text);
  assert.ok(!text.includes("held back"), text);
});

test("sentryPingText appends the held-back suffix only when heldBack > 0", () => {
  const text = sentryPingText(ORIGIN, "miolafff", { ...base, heldBack: 7 });
  assert.ok(text.endsWith(" (+7 more held back, see the owner page)"), text);
});

test("sendSentryPing posts JSON with no mentions to the webhook", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  const env = asEnv({ SENTRY_DISCORD_WEBHOOK: HOOK, PUBLIC_ORIGIN: ORIGIN });
  const ok = await sendSentryPing(env, "miolafff", { ...base, login: "nes_zerra" }, fakeFetch);
  assert.equal(ok, true);
  assert.equal(calls.length, 1);
  const first = calls[0]!;
  assert.equal(first.url, HOOK);
  assert.equal(first.init.method, "POST");
  const body = JSON.parse(String(first.init.body));
  assert.deepEqual(body.allowed_mentions, { parse: [] });
  assert.equal(body.content, sentryPingText(ORIGIN, "miolafff", { ...base, login: "nes_zerra" }));
  assert.ok(body.content.includes("**nes\\_zerra**"));
});

test("sendSentryPing without a webhook returns false and never fetches", async () => {
  let called = false;
  const fakeFetch = (async () => {
    called = true;
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  const ok = await sendSentryPing(asEnv({}), "miolafff", base, fakeFetch);
  assert.equal(ok, false);
  assert.equal(called, false);
});

test("sendSentryPing returns false on 500 and on a thrown fetch, logging no URL", async () => {
  const warnings: string[] = [];
  const realWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    const env = asEnv({ SENTRY_DISCORD_WEBHOOK: HOOK });
    const fail500 = (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch;
    const throws = (async () => {
      throw new TypeError(`fetch failed for ${HOOK}`);
    }) as unknown as typeof fetch;
    assert.equal(await sendSentryPing(env, "miolafff", base, fail500), false);
    assert.equal(await sendSentryPing(env, "miolafff", base, throws), false);
  } finally {
    console.warn = realWarn;
  }
  assert.equal(warnings.length, 2);
  assert.ok(warnings[0]?.includes("500"), warnings[0]);
  for (const line of warnings) {
    assert.ok(!line.includes("discord.test"), line);
    assert.ok(!line.includes("/hook"), line);
  }
});

test("pingLimiter allows 5 per rolling minute, then holds back", () => {
  const limit = pingLimiter();
  for (let i = 0; i < 5; i++) assert.equal(limit.take(1_000 + i), true);
  assert.equal(limit.take(1_010), false);
  assert.equal(limit.take(1_020), false);
  assert.equal(limit.held(), 2);
  assert.equal(limit.drain(), 2);
  assert.equal(limit.held(), 0);
  assert.equal(limit.drain(), 0);
});

test("pingLimiter window rolls: a slot frees 60 s after its ping", () => {
  const limit = pingLimiter();
  for (let i = 0; i < 5; i++) assert.equal(limit.take(0), true);
  assert.equal(limit.take(59_999), false);
  // All five pings are 60 s old at 60_000, so all five slots are free again.
  for (let i = 0; i < 5; i++) assert.equal(limit.take(60_000), true);
  assert.equal(limit.take(60_000), false);
  assert.equal(limit.held(), 2);
});

test("sendSentryNotice posts the content with no mentions and answers true on 2xx", async () => {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  const env = asEnv({ SENTRY_DISCORD_WEBHOOK: HOOK });
  assert.equal(await sendSentryNotice(env, "Sentry in miolafff: off, level 3 (set by owner)", fakeFetch), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, HOOK);
  assert.deepEqual(calls[0]!.body, {
    content: "Sentry in miolafff: off, level 3 (set by owner)",
    allowed_mentions: { parse: [] },
  });
});

test("sendSentryNotice without a webhook returns false and never fetches", async () => {
  let called = false;
  const fakeFetch = (async () => {
    called = true;
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  assert.equal(await sendSentryNotice(asEnv({}), "notice", fakeFetch), false);
  assert.equal(called, false);
});

test("sendSentryNotice never throws: a 500 or a thrown fetch is false, and no URL is logged", async () => {
  const warnings: string[] = [];
  const realWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    const env = asEnv({ SENTRY_DISCORD_WEBHOOK: HOOK });
    const fail500 = (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch;
    const throws = (async () => {
      throw new TypeError("fetch failed for " + HOOK);
    }) as unknown as typeof fetch;
    assert.equal(await sendSentryNotice(env, "notice", fail500), false);
    assert.equal(await sendSentryNotice(env, "notice", throws), false);
  } finally {
    console.warn = realWarn;
  }
  assert.equal(warnings.length, 2);
  for (const line of warnings) assert.ok(!line.includes("/hook") && !line.includes("discord.test"), line);
});
