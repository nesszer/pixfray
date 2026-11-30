// Sentry rule checks (pure, server/sentry-rules.ts): per-line features and the rules they trip. No network, no storage.
// Run with: node --import ./tests/register.ts --test tests/sentry-rules.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { sentryFeatures, sentryRules } from "../server/sentry-rules.ts";
import type { SentryLevel, SentryRuleInput, SentryRuleName } from "../server/sentry-rules.ts";

/** A raw channel.chat.message event with the given text, fragments and badge sets. */
const ev = (text: string, fragments: { type: string }[] = [], badges: string[] = []) => ({
  message: { text, fragments },
  badges: badges.map((set_id) => ({ set_id })),
});

const quiet: SentryRuleInput = {
  link: false,
  letters: 0,
  upper: 0,
  emotes: 0,
  mentions: 0,
  hash: "00000000",
  badge: "",
  linesEver: 5,
  accountAgeDays: 400,
  warm: true,
  repeats: 1,
};
const rulesOf = (over: Partial<SentryRuleInput>, level?: SentryLevel) => sentryRules({ ...quiet, ...over }, level);
/** Trips every behaviour rule at level 3 and up. */
const loud = { repeats: 9, letters: 20, upper: 20, emotes: 99, mentions: 9 };
const LEVELS: SentryLevel[] = [1, 2, 3, 4, 5];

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

test("letters and upper: letters (\\p{L}) and uppercase letters among them, each capped at 500", () => {
  const counts = (text: string) => {
    const f = sentryFeatures(ev(text));
    return [f.letters, f.upper];
  };
  assert.deepEqual(counts("A".repeat(19)), [19, 19]);
  assert.deepEqual(counts("A".repeat(16) + "a".repeat(4)), [20, 16]);
  assert.deepEqual(counts("1234 ".repeat(10)), [0, 0], "digits and spaces are not letters");
  assert.deepEqual(counts("HELLO!!! " + "a".repeat(30)), [35, 5]);
  assert.deepEqual(counts("A".repeat(600)), [500, 500]);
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
  const empty = { link: false, letters: 0, upper: 0, emotes: 0, mentions: 0, hash: "811c9dc5", badge: "" };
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

test("new_account: under 7 days only at level 3; unknown age never fires", () => {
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
  assert.deepEqual(rulesOf({ letters: 20, upper: 20 }), ["caps_wall"]);
  assert.deepEqual(rulesOf({ emotes: 9 }), []);
  assert.deepEqual(rulesOf({ emotes: 10 }), ["emote_wall"]);
  assert.deepEqual(rulesOf({ mentions: 3 }), []);
  assert.deepEqual(rulesOf({ mentions: 4 }), ["mass_mention"]);
});

test("caps_wall: 20 letters at 80% uppercase; 19 letters never count; 15 of 20 is 75%", () => {
  assert.deepEqual(rulesOf({ letters: 19, upper: 19 }), []);
  assert.deepEqual(rulesOf({ letters: 20, upper: 20 }), ["caps_wall"]);
  assert.deepEqual(rulesOf({ letters: 20, upper: 16 }), ["caps_wall"], "16 of 20 is exactly 80%");
  assert.deepEqual(rulesOf({ letters: 20, upper: 15 }), [], "15 of 20 is 75%");
});

// One threshold per row at level 2 to 5: the input that trips a rule, and the input one step short of it.
const EDGES: {
  level: SentryLevel;
  rule: SentryRuleName;
  trips: Partial<SentryRuleInput>;
  clears: Partial<SentryRuleInput>;
}[] = [
  { level: 1, rule: "new_account", trips: { accountAgeDays: 6 }, clears: { accountAgeDays: 7 } },
  { level: 2, rule: "new_account", trips: { accountAgeDays: 6 }, clears: { accountAgeDays: 7 } },
  { level: 3, rule: "new_account", trips: { accountAgeDays: 6 }, clears: { accountAgeDays: 7 } },
  { level: 4, rule: "new_account", trips: { accountAgeDays: 13 }, clears: { accountAgeDays: 14 } },
  { level: 5, rule: "new_account", trips: { accountAgeDays: 29 }, clears: { accountAgeDays: 30 } },
  { level: 2, rule: "repeat_spam", trips: { repeats: 3 }, clears: { repeats: 2 } },
  { level: 3, rule: "repeat_spam", trips: { repeats: 3 }, clears: { repeats: 2 } },
  { level: 4, rule: "repeat_spam", trips: { repeats: 3 }, clears: { repeats: 2 } },
  { level: 5, rule: "repeat_spam", trips: { repeats: 2 }, clears: { repeats: 1 } },
  { level: 3, rule: "caps_wall", trips: { letters: 20, upper: 20 }, clears: { letters: 19, upper: 19 } },
  { level: 3, rule: "caps_wall", trips: { letters: 20, upper: 16 }, clears: { letters: 20, upper: 15 } },
  { level: 4, rule: "caps_wall", trips: { letters: 15, upper: 15 }, clears: { letters: 14, upper: 14 } },
  { level: 4, rule: "caps_wall", trips: { letters: 20, upper: 14 }, clears: { letters: 20, upper: 13 } },
  { level: 5, rule: "caps_wall", trips: { letters: 12, upper: 12 }, clears: { letters: 11, upper: 11 } },
  { level: 5, rule: "caps_wall", trips: { letters: 20, upper: 14 }, clears: { letters: 20, upper: 13 } },
  { level: 3, rule: "emote_wall", trips: { emotes: 10 }, clears: { emotes: 9 } },
  { level: 4, rule: "emote_wall", trips: { emotes: 8 }, clears: { emotes: 7 } },
  { level: 5, rule: "emote_wall", trips: { emotes: 6 }, clears: { emotes: 5 } },
  { level: 2, rule: "mass_mention", trips: { mentions: 4 }, clears: { mentions: 3 } },
  { level: 3, rule: "mass_mention", trips: { mentions: 4 }, clears: { mentions: 3 } },
  { level: 4, rule: "mass_mention", trips: { mentions: 3 }, clears: { mentions: 2 } },
  { level: 5, rule: "mass_mention", trips: { mentions: 3 }, clears: { mentions: 2 } },
];
for (const e of EDGES) {
  test(`level ${e.level} ${e.rule} edge: ${JSON.stringify(e.trips)} trips, ${JSON.stringify(e.clears)} clears`, () => {
    assert.ok(rulesOf(e.trips, e.level).includes(e.rule));
    assert.ok(!rulesOf(e.clears, e.level).includes(e.rule));
  });
}

test("line limit edge: behaviour rules stop at 20 counted lines (levels 2-3), 50 (level 4), and have no limit at 5", () => {
  assert.deepEqual(rulesOf({ ...loud, linesEver: 19 }, 2), ["repeat_spam", "mass_mention"]);
  assert.deepEqual(rulesOf({ ...loud, linesEver: 20 }, 2), [], "a regular's hype is not pinged");
  assert.ok(rulesOf({ ...loud, linesEver: 49 }, 4).includes("caps_wall"));
  assert.deepEqual(rulesOf({ ...loud, linesEver: 50 }, 4), []);
  assert.ok(
    rulesOf({ ...loud, linesEver: 5000 }, 5).includes("caps_wall"),
    "long-time chatters still count at level 5",
  );
});

test("cold window edge: under 90 days at levels 2-3, under 180 at level 4; level 5 takes unknown age too", () => {
  const cold = { ...loud, warm: false, linesEver: 5 };
  assert.deepEqual(rulesOf({ ...cold, accountAgeDays: 89 }, 3), [
    "repeat_spam",
    "caps_wall",
    "emote_wall",
    "mass_mention",
  ]);
  assert.deepEqual(rulesOf({ ...cold, accountAgeDays: 90 }, 3), [], "cold record, account at 90 days");
  assert.deepEqual(rulesOf({ ...cold, accountAgeDays: 179 }, 4).length, 4);
  assert.deepEqual(rulesOf({ ...cold, accountAgeDays: 180 }, 4), []);
  assert.deepEqual(rulesOf({ ...cold, accountAgeDays: null }, 4), [], "cold record, unknown age, level 4");
  assert.equal(rulesOf({ ...cold, accountAgeDays: null }, 5).length, 4, "cold record, unknown age, level 5");
  assert.equal(rulesOf({ ...cold, accountAgeDays: 4000 }, 5).length, 4, "cold record, old account, level 5");
});

test("level 1 gives no behaviour rules; only new_account and early_link", () => {
  assert.deepEqual(rulesOf(loud, 1), []);
  assert.deepEqual(rulesOf({ ...loud, link: true, linesEver: 0, accountAgeDays: 2 }, 1), ["new_account", "early_link"]);
});

test("level 2 runs only repeat_spam and mass_mention", () => {
  assert.deepEqual(rulesOf(loud, 2), ["repeat_spam", "mass_mention"]);
});

test("level 5 includes subs, and the cold record takes unknown ages", () => {
  assert.deepEqual(rulesOf({ ...loud, badge: "sub" }, 5), ["repeat_spam", "caps_wall", "emote_wall", "mass_mention"]);
  assert.deepEqual(rulesOf({ ...loud, badge: "sub" }, 4), [], "subs are skipped at level 4");
  assert.deepEqual(rulesOf({ ...loud, warm: false, accountAgeDays: null }, 5).length, 4);
});

test("exempt: mods and VIPs trip no rule at any level, whatever the line looks like", () => {
  const very = { ...loud, link: true, linesEver: 0, accountAgeDays: 1 };
  for (const level of LEVELS) {
    assert.deepEqual(rulesOf({ ...very, badge: "mod" }, level), [], `mod at level ${level}`);
    assert.deepEqual(rulesOf({ ...very, badge: "vip" }, level), [], `vip at level ${level}`);
  }
});

test("exempt: a sub still trips the account rules at level 3", () => {
  assert.deepEqual(
    rulesOf({ ...loud, link: true, linesEver: 0, accountAgeDays: 2, badge: "sub" }),
    ["new_account", "early_link"],
    "subscribers skip only the behaviour rules",
  );
});

test("default level is 3", () => {
  assert.deepEqual(rulesOf(loud), ["repeat_spam", "caps_wall", "emote_wall", "mass_mention"]);
  for (const over of [loud, { ...loud, badge: "sub" as const }, { link: true, linesEver: 0, accountAgeDays: 2 }]) {
    assert.deepEqual(sentryRules({ ...quiet, ...over }), sentryRules({ ...quiet, ...over }, 3));
  }
});

test("several rules: returned in the spec order", () => {
  const got = rulesOf({
    link: true,
    linesEver: 0,
    warm: true,
    accountAgeDays: 2,
    repeats: 3,
    letters: 20,
    upper: 20,
    emotes: 10,
    mentions: 4,
  });
  assert.deepEqual(got, ["new_account", "early_link", "repeat_spam", "caps_wall", "emote_wall", "mass_mention"]);
});
