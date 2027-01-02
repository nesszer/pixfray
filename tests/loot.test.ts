// Loot drops (server/loot.ts): the odds of a roll, the owned and sold-out rules, the summary line and the channel list.
import test from "node:test";
import assert from "node:assert/strict";
import { COSMETICS } from "../server/cosmetics.ts";
import type { CosmeticKind } from "../server/cosmetics.ts";
import {
  COMMON_KINDS,
  lootChannels,
  lootClaimText,
  lootOpenText,
  lootRuns,
  lootSummary,
  rollLoot,
  RARE_KINDS,
} from "../server/loot.ts";
import type { LootRow } from "../server/loot.ts";

// The shop prices and the owned payouts from DEFAULT_CONFIG (server/model.ts).
const PRICES = {
  lootOwnedCommon: 25,
  lootOwnedRare: 50,
  lootNothingPct: 0,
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

test("rollLoot bands: 74 percent $3-8, 18 percent $10-25, 4 percent $50, then the loot-only, common and rare cosmetics", () => {
  const dollars = (n: number) => rollLoot(at(n), {}, PRICES);
  for (const n of [0, 7399]) {
    const r = dollars(n);
    assert.equal(r.outcome, "dollars");
    assert.ok(r.outcome === "dollars" && r.dollars >= 3 && r.dollars <= 8, "band 1 at " + n);
  }
  for (const n of [7400, 9199]) {
    const r = dollars(n);
    assert.ok(r.outcome === "dollars" && r.dollars >= 10 && r.dollars <= 25, "band 2 at " + n);
  }
  for (const n of [9200, 9599]) assert.deepEqual(dollars(n), { outcome: "dollars", dollars: 50 }, "band 3 at " + n);
  for (const n of [9600, 9699]) {
    const r = dollars(n);
    assert.ok(r.outcome === "cosmetic" && r.tier === "loot" && r.price === 0, "loot-only at " + n);
  }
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
  assert.deepEqual(roll(7400, 0), { outcome: "dollars", dollars: 10 });
  assert.deepEqual(roll(7400, 0.9999), { outcome: "dollars", dollars: 25 });
  assert.deepEqual(roll(9199, 0.9999), { outcome: "dollars", dollars: 25 });
});

test("rollLoot nothing: lootNothingPct% of rolls find nothing, taken out of $3-8; the good bands keep their odds", () => {
  const count = (nothing: number, luck = 0) => {
    const c = { nothing: 0, band1: 0, band2: 0, band3: 0, loot: 0, common: 0, rare: 0 };
    for (let n = 0; n < 10000; n++) {
      const r = rollLoot(at(n), {}, { ...PRICES, lootNothingPct: nothing }, luck);
      if (r.outcome === "nothing") c.nothing += 1;
      else if (r.outcome === "cosmetic") c[r.tier] += 1;
      else if (r.dollars <= 8) c.band1 += 1;
      else if (r.dollars <= 25) c.band2 += 1;
      else c.band3 += 1;
    }
    return c;
  };
  assert.deepEqual(count(25), {
    nothing: 2500,
    band1: 4900,
    band2: 1800,
    band3: 400,
    loot: 100,
    common: 250,
    rare: 50,
  });
  // luck widens the good bands out of $3-8; nothing stays 25%.
  assert.deepEqual(count(25, 100), {
    nothing: 2500,
    band1: 2300,
    band2: 3600,
    band3: 800,
    loot: 200,
    common: 500,
    rare: 100,
  });
  assert.deepEqual(rollLoot(at(2499), {}, { ...PRICES, lootNothingPct: 25 }), { outcome: "nothing" });
  assert.equal(
    rollLoot(at(2500), {}, { ...PRICES, lootNothingPct: 25 }).outcome,
    "dollars",
    "the $3-8 band starts at 2500",
  );
  // 100% nothing is capped so the good bands still fit: 74% at luck 0.
  assert.deepEqual(rollLoot(at(7399), {}, { ...PRICES, lootNothingPct: 100 }), { outcome: "nothing" });
  assert.equal(rollLoot(at(7400), {}, { ...PRICES, lootNothingPct: 100 }).outcome, "dollars");
  // nothing and luck together never push out the good bands: nothing is capped at 100% - the good bands.
  const full = count(100, 100);
  assert.equal(full.nothing, 4800, "capped so the 5200 luck-widened good bands still fit");
  assert.equal(full.band2 + full.band3 + full.loot + full.common + full.rare, 5200);
});

test("rollLoot luck: 25 widens each good band by a quarter (6750, 2250, 500, 125, 313, 62); 100 doubles them; 0 is the default", () => {
  const count = (luck: number) => {
    const c = { band1: 0, band2: 0, band3: 0, loot: 0, common: 0, rare: 0 };
    for (let n = 0; n < 10000; n++) {
      const r = rollLoot(at(n), {}, PRICES, luck);
      if (r.outcome === "nothing") throw new Error("no nothing band with lootNothingPct 0");
      if (r.outcome === "cosmetic") c[r.tier] += 1;
      else if (r.dollars <= 8) c.band1 += 1;
      else if (r.dollars <= 25) c.band2 += 1;
      else c.band3 += 1;
    }
    return c;
  };
  assert.deepEqual(count(0), { band1: 7400, band2: 1800, band3: 400, loot: 100, common: 250, rare: 50 });
  assert.deepEqual(count(25), { band1: 6750, band2: 2250, band3: 500, loot: 125, common: 313, rare: 62 });
  assert.deepEqual(count(100), { band1: 4800, band2: 3600, band3: 800, loot: 200, common: 500, rare: 100 });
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
  const left = { ...commonOwned, taunt: COSMETICS.taunt.filter((x) => x !== COSMETICS.taunt[0]).map((x) => x.id) };
  assert.deepEqual(
    { ...rollLoot(at(9700), left, PRICES) },
    { outcome: "cosmetic", kind: "taunt", id: COSMETICS.taunt[0]!.id, tier: "common", price: 10 },
  );
});

test("rollLoot loot-only band: only the loot-only items, any shop price; all owned pays lootOwnedRare", () => {
  const lootIds = (kind: CosmeticKind) => COSMETICS[kind].filter((x) => x.loot).map((x) => x.id);
  const LOOT = {
    recolor: ["rainbow"],
    accessory: ["wings"],
    trail: ["coins"],
    effect: ["coinshower", "chest"],
    taunt: ["box", "finders", "lootskill"],
    title: ["goblin", "hunter", "chaser", "grab"],
  };
  for (const kind of Object.keys(COSMETICS) as CosmeticKind[])
    assert.deepEqual(lootIds(kind), LOOT[kind as keyof typeof LOOT] ?? [], kind);
  assert.ok(!COSMETICS.petcolor.some((x) => x.id === "rainbow"), "Rainbow is not a pet color");
  const won = new Set<string>();
  for (let i = 0; i < 12; i++) {
    const r = rollLoot(at(9600, (i + 0.5) / 12), {}, { lootOwnedCommon: 25, lootOwnedRare: 50, lootNothingPct: 0 }); // no shop prices
    assert.ok(r.outcome === "cosmetic" && r.tier === "loot" && r.price === 0, JSON.stringify(r));
    if (r.outcome === "cosmetic") won.add(r.kind + ":" + r.id);
  }
  assert.equal(won.size, 12, "every loot-only item can come up: " + [...won].join(" "));
  // one left: that one
  const allButGrab = { ...LOOT, title: ["goblin", "hunter", "chaser"] };
  assert.deepEqual(rollLoot(at(9699, 0.9999), allButGrab, PRICES), {
    outcome: "cosmetic",
    kind: "title",
    id: "grab",
    tier: "loot",
    price: 0,
  });
  assert.deepEqual(rollLoot(at(9600), LOOT, { ...PRICES, lootOwnedRare: 70 }), {
    outcome: "owned_all",
    dollars: 70,
    tier: "loot",
  });
  // The common and rare tiers never give a loot-only item.
  const rand = lcg(3);
  for (let i = 0; i < 20000; i++) {
    const r = rollLoot(rand, {}, PRICES);
    if (r.outcome === "cosmetic" && r.tier !== "loot")
      assert.ok(!COSMETICS[r.kind].find((x) => x.id === r.id)?.loot, r.kind + ":" + r.id);
  }
  // With every sold common item owned, the common tier pays out instead of falling back on a loot-only one.
  const soldCommon = Object.fromEntries(
    COMMON_KINDS.map((k) => [k, COSMETICS[k].filter((x) => !x.loot).map((x) => x.id)]),
  );
  assert.deepEqual(rollLoot(at(9700), soldCommon, PRICES), { outcome: "owned_all", dollars: 25, tier: "common" });
});

test("rollLoot never gives pets or pet colors, and a kind with no price is never rolled", () => {
  const rand = lcg(7);
  const seen = new Set<string>();
  for (let i = 0; i < 10000; i++) {
    const r = rollLoot(rand, {}, PRICES);
    if (r.outcome === "cosmetic") seen.add(r.kind);
  }
  assert.ok(!seen.has("petcolor") && seen.size > 0);
  const { recolorPrice: _recolorPrice, ...noRecolor } = PRICES;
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
  assert.equal(
    lootSummary([], 15, 2),
    "The loot drop flew away. Everyone who opened the chest found nothing. Back in about 15 min.",
  );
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
  const goblin: LootRow = {
    login: "ed",
    outcome: "cosmetic",
    kind: "title",
    label: "Loot Goblin",
    dollars: 0,
    loot: true,
  };
  assert.equal(lootSummary([goblin], null), 'The loot drop flew away. @ed got the loot-only "Loot Goblin" title.');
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
  assert.equal(
    lootClaimText("ann", { outcome: "cosmetic", kind: "title", id: "goblin", tier: "loot", price: 0 }, "Loot Goblin"),
    '@ann grabbed the loot-only "Loot Goblin" title from the loot drop!',
  );
  assert.equal(
    lootClaimText(
      "ann",
      { outcome: "cosmetic", kind: "taunt", id: "box", tier: "loot", price: 0 },
      "Found this in a box.",
    ),
    '@ann grabbed the loot-only "Found this in a box." taunt from the loot drop!',
  );
  assert.equal(
    lootClaimText(
      "ann",
      { outcome: "cosmetic", kind: "effect", id: "chest", tier: "loot", price: 0 },
      "Treasure chest",
    ),
    "@ann grabbed the loot-only Treasure chest win effect from the loot drop!",
  );
  assert.equal(
    lootClaimText("ann", { outcome: "owned_all", dollars: 50, tier: "loot" }, ""),
    "@ann already owns every loot-only cosmetic, so the loot drop paid $50!",
  );
  assert.equal(lootClaimText("ann", { outcome: "nothing" }, ""), "@ann opened the chest and found... nothing!");
});

test("compact loot lines (botCompact): the drop opens and the claim is one short line", () => {
  assert.equal(lootOpenText(60, true), "Loot drop! Type !loot (60 s)");
  assert.equal(lootClaimText("pix", { outcome: "dollars", dollars: 7 }, "", true), "@pix got $7!");
  assert.equal(lootClaimText("pix", { outcome: "owned_all", dollars: 25, tier: "common" }, "", true), "@pix got $25!");
  assert.equal(lootClaimText("pix", { outcome: "nothing" }, "", true), "@pix found an empty chest!");
});

test("lootChannels: a JSON list of logins, lowercased; anything else runs no drops", () => {
  assert.deepEqual(lootChannels({ LOOT_CHANNELS: '["MiolaFFF","nesszerra"]' }), ["miolafff", "nesszerra"]);
  assert.deepEqual(lootChannels({ LOOT_CHANNELS: '["*"]' }), ["*"]);
  assert.deepEqual(lootChannels({ LOOT_CHANNELS: "not json" }), []);
  assert.deepEqual(lootChannels({ LOOT_CHANNELS: '{"a":1}' }), []);
  assert.deepEqual(lootChannels({ LOOT_CHANNELS: '["bad name!", 3, "ok_1"]' }), ["ok_1"]);
  assert.deepEqual(lootChannels({}), []);
  assert.deepEqual(lootChannels(undefined), []);
});

test('lootRuns: "*" runs drops on every channel; a login list runs them only there; anything else runs none', () => {
  assert.equal(lootRuns({ LOOT_CHANNELS: '["*"]' }, "nesszerra"), true);
  assert.equal(lootRuns({ LOOT_CHANNELS: '["*"]' }, "miolafff"), true);
  assert.equal(lootRuns({ LOOT_CHANNELS: '["MiolaFFF"]' }, "miolafff"), true);
  assert.equal(lootRuns({ LOOT_CHANNELS: '["miolafff"]' }, "nesszerra"), false);
  assert.equal(lootRuns({ LOOT_CHANNELS: "not json" }, "nesszerra"), false);
  assert.equal(lootRuns({ LOOT_CHANNELS: '{"a":1}' }, "nesszerra"), false);
  assert.equal(lootRuns({}, "nesszerra"), false);
  assert.equal(lootRuns(undefined, "nesszerra"), false);
});
