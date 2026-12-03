// Sentry mode (server/discord.ts): the ping and notice embeds, the webhook sender and the rate cap. Uses a fake fetch and
// a fake webhook URL only. Run with: node --import ./tests/register.ts --test tests/discord.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import {
  LEVEL_SUMMARY,
  pingLimiter,
  sendSentryNotice,
  sendSentryPing,
  sentryPingEmbed,
  sentryStatusEmbed,
  sentryUsageEmbed,
} from "../server/discord.ts";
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
  level: 3,
  at: Date.parse("2026-12-03T10:00:00Z"),
};
const AT = base.at;

const field = (e: ReturnType<typeof sentryPingEmbed>, name: string) => e.fields?.find((f) => f.name === name)?.value;

test("sentryPingEmbed: the login links to Twitch, rules are labelled, and the fields read age and history", () => {
  const e = sentryPingEmbed(ORIGIN, "miolafff", base);
  assert.deepEqual(e, {
    title: "chatter",
    url: "https://www.twitch.tv/chatter",
    description: `**New account** · **Caps wall**\n[Sentry record](${ORIGIN}/api/sentry/miolafff)`,
    color: 0xe5484d,
    fields: [
      { name: "Channel", value: "miolafff", inline: true },
      { name: "Account", value: "3 days old", inline: true },
      { name: "In chat", value: "First time", inline: true },
    ],
    footer: { text: "PixFray Sentry · level 3" },
    timestamp: "2026-12-03T10:00:00.000Z",
  });
});

test("sentryPingEmbed: account signals alone are amber, any behaviour rule is red", () => {
  assert.equal(sentryPingEmbed(ORIGIN, "m", { ...base, rules: ["new_account", "early_link"] }).color, 0xf5a524);
  assert.equal(sentryPingEmbed(ORIGIN, "m", { ...base, rules: ["early_link", "emote_wall"] }).color, 0xe5484d);
});

test("sentryPingEmbed escapes Discord markdown in the login", () => {
  assert.equal(sentryPingEmbed(ORIGIN, "miolafff", { ...base, login: "nes_zerra" }).title, "nes\\_zerra");
  assert.equal(
    sentryPingEmbed(ORIGIN, "miolafff", { ...base, login: "a*b~c`d|e>f\\g" }).title,
    "a\\*b\\~c\\`d\\|e\\>f\\\\g",
  );
});

test("sentryPingEmbed reads unknown and new ages, one and many streams", () => {
  const read = (over: Partial<SentryPing>) => {
    const e = sentryPingEmbed(ORIGIN, "m", { ...base, ...over });
    return [field(e, "Account"), field(e, "In chat")];
  };
  assert.deepEqual(read({ accountAgeDays: null, firstTime: false, streamsSeen: 4 }), [
    "Age unknown",
    "Seen on 4 streams",
  ]);
  assert.deepEqual(read({ accountAgeDays: 0, firstTime: false, streamsSeen: 1 }), [
    "Under a day old",
    "Seen on 1 stream",
  ]);
  assert.deepEqual(read({ accountAgeDays: 1 }), ["1 day old", "First time"]);
});

test("sentryPingEmbed adds the held-back field only when heldBack > 0", () => {
  assert.equal(field(sentryPingEmbed(ORIGIN, "m", base), "Held back"), undefined);
  assert.equal(
    field(sentryPingEmbed(ORIGIN, "m", { ...base, heldBack: 7 }), "Held back"),
    "7 more pings in the last minute",
  );
});

test("sentryStatusEmbed and sentryUsageEmbed: on is green with the level, off is gray, usage lists every level", () => {
  const on = sentryStatusEmbed("nesszerra", { enabled: true, level: 5 }, "nesszerra", true, AT);
  assert.equal(on.title, "Sentry on in nesszerra");
  assert.equal(on.description, `Level 5 of 5: ${LEVEL_SUMMARY[5]}`);
  assert.equal(on.color, 0x30a46c);
  assert.equal(on.footer?.text, "Asked by nesszerra · PixFray Sentry");
  const off = sentryStatusEmbed("nesszerra", { enabled: false, level: 3 }, "owner", false, AT);
  assert.deepEqual(
    [off.title, off.color, off.footer?.text],
    ["Sentry off in nesszerra", 0x8b8d98, "Set by owner · PixFray Sentry"],
  );
  const usage = sentryUsageEmbed();
  for (const n of [1, 2, 3, 4, 5]) assert.ok(usage.description?.includes(LEVEL_SUMMARY[n]!), String(n));
});

test("sendSentryPing posts one embed with no content and no mentions to the webhook", async () => {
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
  assert.equal(body.content, undefined);
  assert.deepEqual(body.embeds, [sentryPingEmbed(ORIGIN, "miolafff", { ...base, login: "nes_zerra" })]);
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

test("sendSentryNotice posts the embed with no mentions and answers true on 2xx", async () => {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  const env = asEnv({ SENTRY_DISCORD_WEBHOOK: HOOK });
  const embed = sentryStatusEmbed("miolafff", { enabled: false, level: 3 }, "owner", false, AT);
  assert.equal(await sendSentryNotice(env, embed, fakeFetch), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, HOOK);
  assert.deepEqual(calls[0]!.body, { embeds: [embed], allowed_mentions: { parse: [] } });
});

test("sendSentryNotice without a webhook returns false and never fetches", async () => {
  let called = false;
  const fakeFetch = (async () => {
    called = true;
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  assert.equal(await sendSentryNotice(asEnv({}), sentryUsageEmbed(), fakeFetch), false);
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
    assert.equal(await sendSentryNotice(env, sentryUsageEmbed(), fail500), false);
    assert.equal(await sendSentryNotice(env, sentryUsageEmbed(), throws), false);
  } finally {
    console.warn = realWarn;
  }
  assert.equal(warnings.length, 2);
  for (const line of warnings) assert.ok(!line.includes("/hook") && !line.includes("discord.test"), line);
});
