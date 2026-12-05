// Loot drops (server/loot.ts): the odds of a roll, the owned and sold-out rules, the summary line and the channel list.
import test from "node:test";
import assert from "node:assert/strict";
import { COSMETICS } from "../server/cosmetics.ts";
import type { CosmeticKind } from "../server/cosmetics.ts";
import { COMMON_KINDS, lootChannels, lootClaimText, lootSummary, rollLoot, RARE_KINDS } from "../server/loot.ts";
import type { LootRow } from "../server/loot.ts";

// The shop prices and the owned payouts from DEFAULT_CONFIG (server/model.ts).
const PRICES = {
  lootOwnedCommon: 25,
  lootOwnedRare: 50,
  tauntPrice: 10,
  titlePrice: 15,
  recolorPrice: 20,
  accessoryPrice: 25,
  trailPrice: 40,
  effectPrice: 50,
};
/** The first call answers first, every later call answers rest. */
const seq = (first: number, rest = 0.5) => {
  let calls = 0;
  return () => (calls++ === 0 ? first : rest);
};
/** A roll whose first random number lands in the 10000ths band n. */
const at = (n: number, rest = 0.5) => seq((n + 0.5) / 10000, rest);
/** A deterministic stream of values in [0, 1), for the long runs. */
function lcg(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}
const all = (kinds: CosmeticKind[]) => Object.fromEntries(kinds.map((k) => [k, COSMETICS[k].map((x) => x.id)]));

test("rollLoot bands: 75 percent $3-8, 18 percent $10-25, 4 percent $50, then the common and rare cosmetics", () => {
  const dollars = (n: number) => rollLoot(at(n), {}, PRICES);
  for (const n of [0, 7499]) {
    const r = dollars(n);
    assert.equal(r.outcome, "dollars");
    assert.ok(r.outcome === "dollars" && r.dollars >= 3 && r.dollars <= 8, "band 1 at " + n);
  }
  for (const n of [7500, 9299]) {
    const r = dollars(n);
    assert.ok(r.outcome === "dollars" && r.dollars >= 10 && r.dollars <= 25, "band 2 at " + n);
  }
  for (const n of [9300, 9699]) assert.deepEqual(dollars(n), { outcome: "dollars", dollars: 50 }, "band 3 at " + n);
  const common = dollars(9700);
  assert.equal(common.outcome, "cosmetic");
  assert.ok(common.outcome === "cosmetic" && common.tier === "common" && COMMON_KINDS.includes(common.kind));
  assert.equal(dollars(9949).outcome, "cosmetic", "common up to 9949");
  const rare = dollars(9950);
  assert.ok(rare.outcome === "cosmetic" && rare.tier === "rare" && RARE_KINDS.includes(rare.kind), "rare from 9950");
  assert.equal(dollars(9999).outcome, "cosmetic");
});

test("rollLoot band endpoints: $3 and $8 in band 1, $10 and $25 in band 2", () => {
  const roll = (n: number, rest: number) => rollLoot(at(n, rest), {}, PRICES);
  assert.deepEqual(roll(0, 0), { outcome: "dollars", dollars: 3 });
  assert.deepEqual(roll(0, 0.9999), { outcome: "dollars", dollars: 8 });
  assert.deepEqual(roll(7500, 0), { outcome: "dollars", dollars: 10 });
  assert.deepEqual(roll(7500, 0.9999), { outcome: "dollars", dollars: 25 });
  assert.deepEqual(roll(9299, 0.9999), { outcome: "dollars", dollars: 25 });
});

test("rollLoot frequencies over all 10000 bands: 7500, 1800, 400, 250 and 50", () => {
  const counts = { band1: 0, band2: 0, band3: 0, common: 0, rare: 0 };
  for (let n = 0; n < 10000; n++) {
    const r = rollLoot(at(n), {}, PRICES);
    if (r.outcome === "cosmetic") counts[r.tier] += 1;
    else if (r.dollars <= 8) counts.band1 += 1;
    else if (r.dollars <= 25) counts.band2 += 1;
    else counts.band3 += 1;
  }
  assert.deepEqual(counts, { band1: 7500, band2: 1800, band3: 400, common: 250, rare: 50 });
});

test("rollLoot luck: 25 widens each good band by a quarter (6875, 2250, 500, 313, 62); 100 doubles them; 0 is the default", () => {
  const count = (luck: number) => {
    const c = { band1: 0, band2: 0, band3: 0, common: 0, rare: 0 };
    for (let n = 0; n < 10000; n++) {
      const r = rollLoot(at(n), {}, PRICES, luck);
      if (r.outcome === "cosmetic") c[r.tier] += 1;
      else if (r.dollars <= 8) c.band1 += 1;
      else if (r.dollars <= 25) c.band2 += 1;
      else c.band3 += 1;
    }
    return c;
  };
  assert.deepEqual(count(0), { band1: 7500, band2: 1800, band3: 400, common: 250, rare: 50 });
  assert.deepEqual(count(25), { band1: 6875, band2: 2250, band3: 500, common: 313, rare: 62 });
  assert.deepEqual(count(100), { band1: 5000, band2: 3600, band3: 800, common: 500, rare: 100 });
});

test("rollLoot owned: a fully owned tier pays the tier's set payout, whatever the shop prices", () => {
  const commonOwned = all(COMMON_KINDS);
  const rareOwned = all(RARE_KINDS);
  for (const rest of [0, 0.5, 0.9999]) {
    assert.deepEqual(rollLoot(at(9700, rest), commonOwned, PRICES), {
      outcome: "owned_all",
      dollars: 25,
      tier: "common",
    });
    assert.deepEqual(rollLoot(at(9950, rest), rareOwned, PRICES), { outcome: "owned_all", dollars: 50, tier: "rare" });
  }
  // A mod's shop price, however high, doesn't reach the payout; the payout setting does.
  const steep = { ...PRICES, trailPrice: 100_000, effectPrice: 100_000, accessoryPrice: 100_000 };
  assert.deepEqual(rollLoot(at(9999, 0.9999), rareOwned, steep), { outcome: "owned_all", dollars: 50, tier: "rare" });
  assert.deepEqual(rollLoot(at(9800), commonOwned, { ...steep, lootOwnedCommon: 7 }), {
    outcome: "owned_all",
    dollars: 7,
    tier: "common",
  });
  // A tier with nothing for sale pays its payout too.
  const { trailPrice: _t, effectPrice: _e, ...noRare } = PRICES;
  assert.deepEqual(rollLoot(at(9950), {}, noRare), { outcome: "owned_all", dollars: 50, tier: "rare" });
  // one item left in the common tier: that one is the cosmetic
  const left = { ...commonOwned, taunt: COSMETICS.taunt.slice(1).map((x) => x.id) };
  assert.deepEqual(
    { ...rollLoot(at(9700), left, PRICES) },
    { outcome: "cosmetic", kind: "taunt", id: COSMETICS.taunt[0]!.id, tier: "common", price: 10 },
  );
});

test("rollLoot never gives pets or pet colors, and a kind with no price is never rolled", () => {
  const rand = lcg(7);
  const seen = new Set<string>();
  for (let i = 0; i < 10000; i++) {
    const r = rollLoot(rand, {}, PRICES);
    if (r.outcome === "cosmetic") seen.add(r.kind);
  }
  assert.ok(!seen.has("petcolor") && seen.size > 0);
  const noRecolor = {
    lootOwnedCommon: 25,
    lootOwnedRare: 50,
    tauntPrice: 10,
    titlePrice: 15,
    accessoryPrice: 25,
    trailPrice: 40,
    effectPrice: 50,
  };
  const seenNoRecolor = new Set<string>();
  const rand2 = lcg(9);
  for (let i = 0; i < 5000; i++) {
    const r = rollLoot(rand2, {}, noRecolor);
    if (r.outcome === "cosmetic") seenNoRecolor.add(r.kind);
  }
  assert.ok(!seenNoRecolor.has("recolor"), "recolor is not for sale");
  assert.ok(seenNoRecolor.has("accessory"));
});

test("lootSummary: every winner named with the prize, 'and N more' within 300 characters, or nobody; then when it's back", () => {
  assert.equal(lootSummary([], null), "Nobody grabbed the loot drop and it flew away.");
  assert.equal(lootSummary([], 15), "Nobody grabbed the loot drop and it flew away. Back in about 15 min.");
  const money = (login: string, dollars: number): LootRow => ({
    login,
    outcome: "dollars",
    kind: "",
    label: "",
    dollars,
  });
  assert.equal(lootSummary([money("bxrrysxm", 3)], null), "The loot drop flew away. @bxrrysxm got $3.");
  assert.equal(
    lootSummary([money("bxrrysxm", 3)], 14),
    "The loot drop flew away. @bxrrysxm got $3. Back in about 14 min.",
  );
  const trail: LootRow = { login: "ann", outcome: "cosmetic", kind: "trail", label: "Flames", dollars: 0 };
  const taunt: LootRow = { login: "cy", outcome: "cosmetic", kind: "taunt", label: "GG!", dollars: 0 };
  const owned: LootRow = { login: "di", outcome: "owned_all", kind: "", label: "", dollars: 25 };
  assert.equal(
    lootSummary([trail, money("bo", 7), taunt, owned], null),
    'The loot drop flew away. @ann got the Flames trail, @bo got $7, @cy got the "GG!" taunt, @di got $25.',
  );
  const many = Array.from({ length: 40 }, (_, i) => money("viewer_number_" + String(i).padStart(2, "0"), 10));
  const text = lootSummary(many, 240);
  const named = text.split("@").length - 1;
  assert.ok(text.length <= 300, "under 300: " + text.length);
  assert.ok(named >= 5, "names as many as fit: " + named);
  assert.ok(text.endsWith(`, and ${40 - named} more. Back in about 240 min.`), text);
  // The longest logins still end on "and N more" under the cap.
  const long = Array.from({ length: 30 }, (_, i) => ({ ...trail, login: "a".repeat(23) + String(i).padStart(2, "0") }));
  assert.ok(lootSummary(long, 240).length <= 300 && lootSummary(long, 240).endsWith(" more. Back in about 240 min."));
});

test("lootClaimText: the reply names the prize; a fully owned tier says why it paid dollars", () => {
  assert.equal(lootClaimText("ann", { outcome: "dollars", dollars: 7 }, ""), "@ann grabbed $7 from the loot drop!");
  assert.equal(
    lootClaimText("ann", { outcome: "cosmetic", kind: "effect", id: "confetti", tier: "rare", price: 50 }, "Confetti"),
    "@ann grabbed the Confetti win effect from the loot drop!",
  );
  assert.equal(
    lootClaimText("ann", { outcome: "cosmetic", kind: "title", id: "legend", tier: "common", price: 15 }, "Legend"),
    '@ann grabbed the "Legend" title from the loot drop!',
  );
  assert.equal(
    lootClaimText("ann", { outcome: "owned_all", dollars: 25, tier: "common" }, ""),
    "@ann already owns every common cosmetic, so the loot drop paid $25!",
  );
});

test("lootChannels: a JSON list of logins, lowercased; anything else runs no drops", () => {
  assert.deepEqual(lootChannels({ LOOT_CHANNELS: '["MiolaFFF","nesszerra"]' }), ["miolafff", "nesszerra"]);
  assert.deepEqual(lootChannels({ LOOT_CHANNELS: "not json" }), []);
  assert.deepEqual(lootChannels({ LOOT_CHANNELS: '{"a":1}' }), []);
  assert.deepEqual(lootChannels({ LOOT_CHANNELS: '["bad name!", 3, "ok_1"]' }), ["ok_1"]);
  assert.deepEqual(lootChannels({}), []);
  assert.deepEqual(lootChannels(undefined), []);
});
