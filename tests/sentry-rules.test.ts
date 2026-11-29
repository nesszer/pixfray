// Sentry rule checks (pure, server/sentry-rules.ts): per-line features and the rules they trip. No network, no storage.
// Run with: node --import ./tests/register.ts --test tests/sentry-rules.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { sentryFeatures, sentryRules } from "../server/sentry-rules.ts";
import type { SentryRuleInput } from "../server/sentry-rules.ts";

/** A raw channel.chat.message event with the given text, fragments and badge sets. */
const ev = (text: string, fragments: { type: string }[] = [], badges: string[] = []) => ({
  message: { text, fragments },
  badges: badges.map((set_id) => ({ set_id })),
});

const quiet: SentryRuleInput = {
  link: false,
  caps: false,
  emotes: 0,
  mentions: 0,
  hash: "00000000",
  badge: "",
  linesEver: 5,
  accountAgeDays: 400,
  warm: true,
  repeats: 1,
};
const rulesOf = (over: Partial<SentryRuleInput>) => sentryRules({ ...quiet, ...over });

test("link: http(s) URLs, www. and word.tld with a common TLD; plain words and numbers are not links", () => {
  assert.equal(sentryFeatures(ev("see https://example.com/x")).link, true);
  assert.equal(sentryFeatures(ev("HTTP://EXAMPLE.ORG")).link, true);
  assert.equal(sentryFeatures(ev("go to www.foo.bar")).link, true);
  assert.equal(sentryFeatures(ev("follow nesszerra.xyz pls")).link, true);
  assert.equal(sentryFeatures(ev("check twitch.tv/x")).link, true);
  assert.equal(sentryFeatures(ev("version 1.2 and gg wp")).link, false);
  assert.equal(sentryFeatures(ev("hello there, how are you")).link, false);
  assert.equal(sentryFeatures(ev("")).link, false);
});

test("caps: 19 letters never count; 20 letters need at least 80% uppercase", () => {
  assert.equal(sentryFeatures(ev("A".repeat(19))).caps, false);
  assert.equal(sentryFeatures(ev("A".repeat(20))).caps, true);
  assert.equal(sentryFeatures(ev("A".repeat(16) + "a".repeat(4))).caps, true, "16 of 20 is exactly 80%");
  assert.equal(sentryFeatures(ev("A".repeat(15) + "a".repeat(5))).caps, false, "15 of 20 is 75%");
  assert.equal(sentryFeatures(ev("1234 ".repeat(10))).caps, false, "digits and spaces are not letters");
  assert.equal(sentryFeatures(ev("HELLO!!! " + "a".repeat(30))).caps, false);
});

test("emotes and mentions count fragments by type", () => {
  const f = sentryFeatures(ev("x", [{ type: "emote" }, { type: "emote" }, { type: "mention" }, { type: "text" }]));
  assert.equal(f.emotes, 2);
  assert.equal(f.mentions, 1);
  assert.equal(sentryFeatures(ev("plain")).emotes, 0);
});

test("badge: broadcaster, moderator and lead_moderator are mod; vip above sub; subscriber and founder are sub", () => {
  assert.equal(sentryFeatures(ev("x", [], ["broadcaster"])).badge, "mod");
  assert.equal(sentryFeatures(ev("x", [], ["moderator"])).badge, "mod");
  assert.equal(sentryFeatures(ev("x", [], ["lead_moderator"])).badge, "mod");
  assert.equal(sentryFeatures(ev("x", [], ["vip"])).badge, "vip");
  assert.equal(sentryFeatures(ev("x", [], ["subscriber", "vip"])).badge, "vip");
  assert.equal(sentryFeatures(ev("x", [], ["founder"])).badge, "sub");
  assert.equal(sentryFeatures(ev("x", [], ["subscriber"])).badge, "sub");
  assert.equal(sentryFeatures(ev("x", [], ["premium", "bits"])).badge, "");
  assert.equal(sentryFeatures(ev("x")).badge, "");
});

test("hash: equal after lowercasing and whitespace collapse, different for different text", () => {
  assert.equal(sentryFeatures(ev("Hi  THERE")).hash, sentryFeatures(ev("hi there")).hash);
  assert.equal(sentryFeatures(ev("  hi there ")).hash, sentryFeatures(ev("hi\tthere")).hash);
  assert.notEqual(sentryFeatures(ev("hi there")).hash, sentryFeatures(ev("hi there!")).hash);
  assert.match(sentryFeatures(ev("hi there")).hash, /^[0-9a-f]{8}$/);
});

test("untrusted input: odd or missing fields give empty features and never throw", () => {
  const empty = { link: false, caps: false, emotes: 0, mentions: 0, hash: "811c9dc5", badge: "" };
  assert.deepEqual(sentryFeatures(null), empty);
  assert.deepEqual(sentryFeatures(undefined), empty);
  assert.deepEqual(sentryFeatures("text"), empty);
  assert.deepEqual(sentryFeatures({ message: { text: 5, fragments: "x" }, badges: 3 }), empty);
  assert.deepEqual(sentryFeatures({ message: null, badges: [null, 1, { set_id: 7 }] }), empty);
  const mixed = sentryFeatures({
    message: { text: "ok", fragments: [null, { type: "emote" }] },
    badges: [null, { set_id: "vip" }],
  });
  assert.equal(mixed.emotes, 1);
  assert.equal(mixed.badge, "vip");
});

test("new_account: under 7 days only; unknown age never fires", () => {
  assert.deepEqual(rulesOf({ accountAgeDays: 6 }), ["new_account"]);
  assert.deepEqual(rulesOf({ accountAgeDays: 7 }), []);
  assert.deepEqual(rulesOf({ accountAgeDays: null }), []);
});

test("early_link: a link in the first 3 lines, once the channel is warm or the account is under 30 days", () => {
  const early = { link: true, linesEver: 2 };
  assert.deepEqual(rulesOf({ ...early, warm: true, accountAgeDays: 400 }), ["early_link"]);
  assert.deepEqual(rulesOf({ ...early, warm: false, accountAgeDays: 29 }), ["early_link"]);
  assert.deepEqual(rulesOf({ ...early, warm: false, accountAgeDays: 30 }), []);
  assert.deepEqual(rulesOf({ ...early, linesEver: 3 }), [], "the 4th line is not early");
  assert.deepEqual(rulesOf({ link: false, linesEver: 0 }), [], "no link, no early_link");
});

test("early_link does not fire while cold with unknown account age", () => {
  assert.deepEqual(rulesOf({ link: true, linesEver: 0, warm: false, accountAgeDays: null }), []);
});

test("repeat_spam at 3 repeats; caps_wall; emote_wall at 10 emotes; mass_mention at 4 mentions", () => {
  assert.deepEqual(rulesOf({ repeats: 2 }), []);
  assert.deepEqual(rulesOf({ repeats: 3 }), ["repeat_spam"]);
  assert.deepEqual(rulesOf({ caps: true }), ["caps_wall"]);
  assert.deepEqual(rulesOf({ emotes: 9 }), []);
  assert.deepEqual(rulesOf({ emotes: 10 }), ["emote_wall"]);
  assert.deepEqual(rulesOf({ mentions: 3 }), []);
  assert.deepEqual(rulesOf({ mentions: 4 }), ["mass_mention"]);
});

test("exempt: mods and VIPs trip no rule, whatever the line looks like", () => {
  const loud = {
    link: true,
    linesEver: 0,
    warm: true,
    accountAgeDays: 1,
    repeats: 9,
    caps: true,
    emotes: 99,
    mentions: 9,
  };
  assert.deepEqual(rulesOf({ ...loud, badge: "mod" }), []);
  assert.deepEqual(rulesOf({ ...loud, badge: "vip" }), []);
  assert.deepEqual(
    rulesOf({ ...loud, badge: "sub" }),
    ["new_account", "early_link"],
    "subscribers skip only the behaviour rules",
  );
});

test("behaviour rules: only for chatters sentry hardly knows", () => {
  const caps = { caps: true, emotes: 10 };
  assert.deepEqual(rulesOf({ ...caps, linesEver: 19 }), ["caps_wall", "emote_wall"]);
  assert.deepEqual(rulesOf({ ...caps, linesEver: 20 }), [], "a regular's hype is not pinged");
  assert.deepEqual(rulesOf({ ...caps, warm: false, accountAgeDays: 400 }), [], "cold record, old account");
  assert.deepEqual(rulesOf({ ...caps, warm: false, accountAgeDays: null }), [], "cold record, unknown age");
  assert.deepEqual(rulesOf({ ...caps, warm: false, accountAgeDays: 60 }), ["caps_wall", "emote_wall"]);
});

test("several rules: returned in the spec order", () => {
  const got = rulesOf({
    link: true,
    linesEver: 0,
    warm: true,
    accountAgeDays: 2,
    repeats: 3,
    caps: true,
    emotes: 10,
    mentions: 4,
  });
  assert.deepEqual(got, ["new_account", "early_link", "repeat_spam", "caps_wall", "emote_wall", "mass_mention"]);
});
