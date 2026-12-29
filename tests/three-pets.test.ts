// ChannelRoom tests for three pets: up to 3 pets per fighter (lead in pet/petTier, followers in morePets/morePetTiers).
// Run with: node --import ./tests/register.ts --test tests/three-pets.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { cleanBoost, petOf } from "../server/pets.ts";
import { must } from "./fakes.ts";
import { shortWaits } from "./short-waits.ts";
import { room } from "./channel-room.ts";
import { b64, makePng } from "./upload-helpers.ts";

shortWaits();

// Each buy in these tests goes through the shop with duel dollars.
const pricesOf = (shop: { petSlots?: { prices?: number[] } }) => shop.petSlots?.prices;

// The summed boost of the given pets, stat by stat, from the same catalog the room reads.
// rolls: the stats each owned legendary rolled (the shop answer's owned.rolls); unrolled it boosts nothing.
function boostSum(ids: string[], rolls: Record<string, string[]>): Record<string, number> {
  const sum: Record<string, number> = {};
  for (const id of ids) {
    for (const [stat, value] of Object.entries(must(petOf(id, "", rolls[id]?.join(",") ?? "")).boost))
      sum[stat] = (sum[stat] ?? 0) + Number(value);
  }
  return sum;
}

// Every stat the room reports for the pets must match the sum of the brought pets' boosts.
function assertBoost(actual: Record<string, number>, ids: string[], rolls: Record<string, string[]> = {}) {
  const want = boostSum(ids, rolls);
  for (const stat of new Set([...Object.keys(actual), ...Object.keys(want)])) {
    assert.equal(actual[stat] ?? 0, want[stat] ?? 0, "boost for " + stat);
  }
}

test("pet slots: GET /shop lists the 2nd and 3rd slot prices, bought in order with duel dollars", async () => {
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  const shop = (await r.call("/shop")).body;
  // Response shape: shop.petSlots = { max: 3, prices: [100, 250] } (2nd slot, 3rd slot).
  assert.deepEqual(shop.petSlots, { max: 3, prices: [100, 250] });
  assert.deepEqual(pricesOf(shop), [100, 250]);
  // Style dollars cannot buy a pet slot: a pet adds to the stats, so only duel dollars pay for it.
  r.sql("UPDATE profiles SET style_dollars = 1000 WHERE user_id = 'u1'");
  const styleTry = await r.shop("u1", "petslot", "");
  assert.deepEqual([styleTry.status, styleTry.body.error], [409, "not_enough"]);
  await r.admin("giftDollars", { username: "alice", amount: 1000 });
  const first = await r.shop("u1", "petslot", "", { price: 100 });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.owned.petSlots, 2);
  const stale = await r.shop("u1", "petslot", "", { price: 100 });
  assert.deepEqual([stale.status, stale.body.error, stale.body.price], [409, "price_changed", 250]);
  const second = await r.shop("u1", "petslot", "", { price: 250 });
  assert.equal(second.body.owned.petSlots, 3);
  const fourth = await r.shop("u1", "petslot", "", { price: 250 });
  assert.deepEqual([fourth.status, fourth.body.error], [409, "max_pet_slots"]);
});

test("pet slots: mod config petSlotPrice and petSlotPriceMore set the prices, with invalid_config rejections", async () => {
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  const ok = await r.cfg({ petSlotPrice: 150, petSlotPriceMore: 300 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual((await r.call("/shop")).body.petSlots.prices, [150, 300]);
  for (const patch of [{ petSlotPrice: -1 }, { petSlotPriceMore: "lots" }]) {
    const bad = await r.cfg(patch);
    assert.equal(bad.status, 400);
    assert.match(String(bad.body.error), /^invalid_config_/);
  }
});

test("pet slots: saves refuse duplicates, unknown and unowned pets, and a pack bigger than the slots", async () => {
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 1000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  const dup = await r.save("u1", "alice", { pet: "fox", morePets: ["fox"] });
  assert.deepEqual([dup.status, dup.body.error], [400, "duplicate_pet"]);
  const unknown = await r.save("u1", "alice", { pet: "fox", morePets: ["nope"] });
  assert.deepEqual([unknown.status, unknown.body.error], [400, "unknown_pet"]);
  const unowned = await r.save("u1", "alice", { pet: "fox", morePets: ["wolf"] });
  assert.deepEqual([unowned.status, unowned.body.error], [400, "pet_locked"]);
  const okPack = await r.save("u1", "alice", { pet: "fox", morePets: ["owl"] });
  assert.equal(okPack.status, 200, JSON.stringify(okPack.body));
  await r.admin("giftDollars", { username: "bob", amount: 500 });
  await r.shop("u2", "pet", "fox");
  await r.shop("u2", "pet", "owl");
  const noSlot = await r.save("u2", "bob", { pet: "fox", morePets: ["owl"] });
  assert.deepEqual([noSlot.status, noSlot.body.error], [400, "pet_slot_locked"]);
  const bobPet = await r.save("u2", "bob", { pet: "fox", morePets: [] });
  assert.equal(bobPet.status, 200, "a fighter with no extra slot can still save a lead pet");
});

test("pet slots: a save with a new lead promotes the old lead into the followers", async () => {
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 1000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  await r.save("u1", "alice", { pet: "fox", morePets: ["owl"] });
  const promoted = await r.save("u1", "alice", { pet: "owl", morePets: ["fox"] });
  assert.equal(promoted.status, 200, JSON.stringify(promoted.body));
  assert.deepEqual(promoted.body.profile.morePets, ["fox"]);
  assert.equal(promoted.body.profile.pet, "owl");
});

test("pet slots: an empty lead promotes the first follower", async () => {
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 1000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  const empty = await r.save("u1", "alice", { pet: "", morePets: ["owl"] });
  assert.equal(empty.status, 200, JSON.stringify(empty.body));
  assert.equal(empty.body.profile.pet, "owl");
  assert.deepEqual(empty.body.profile.morePets, []);
});

test("pet slots: a save that leaves pet and morePets out keeps the saved pack", async () => {
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 1000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  assert.equal((await r.save("u1", "alice", { pet: "fox", morePets: ["owl"] })).status, 200);
  // An old page sends neither field: the lead and the followers stay as saved.
  const kept = await r.save("u1", "alice", { avatar: "toon-ghoul" });
  assert.equal(kept.status, 200, JSON.stringify(kept.body));
  assert.equal(kept.body.profile.pet, "fox");
  assert.deepEqual(kept.body.profile.morePets, ["owl"]);
});

test("pet slots: morePets shows in GET /profile, the snapshot players and GET /looks", async () => {
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 1000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  await r.save("u1", "alice", { pet: "fox", morePets: ["owl"] });
  // The tiers come from the server's catalog, not from the save.
  const profile = await r.profile("u1");
  assert.equal(profile.petTier, "rare");
  assert.deepEqual(profile.morePetTiers, ["epic"]);
  assert.deepEqual(r.player("u1").morePets, ["owl"]);
  const looks = (await r.call("/looks?u=alice")).body;
  assert.deepEqual(looks.alice.morePets, ["owl"]);
  assert.deepEqual(looks.alice.morePetTiers, ["epic"]);
});

test("pet boosts: cleanBoost lets stats up to 6 through and clamps anything above", () => {
  // Three pets of one stat can reach 6, so the clamp is 6 and no lower.
  assert.equal(cleanBoost({ luck: 9 }).luck, 6, "cleanBoost clamps a stat above 6");
  const kept = cleanBoost({ vitality: 6, crit: 4, luck: 6 });
  assert.deepEqual([kept.vitality, kept.crit, kept.luck], [6, 4, 6]);
});

test("pet boosts: the fighter's petBoost is the sum of all pets brought", async () => {
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "petslot", "", { price: 250 });
  let rolls: Record<string, string[]> = {};
  for (const id of ["fox", "owl", "dragon"]) rolls = (await r.shop("u1", "pet", id)).body.owned.rolls;
  assert.equal((await r.save("u1", "alice", { pet: "fox", morePets: ["owl", "dragon"] })).status, 200);
  assertBoost((await r.profile("u1")).petBoost, ["fox", "owl", "dragon"], rolls);
  assertBoost(r.player("u1").petBoost, ["fox", "owl", "dragon"], rolls);
});

test("pet boosts: a pet edit that changes the boost is refused mid-duel, a same-pack reorder is allowed", async () => {
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "petslot", "", { price: 250 });
  for (const id of ["fox", "owl", "dragon"]) await r.shop("u1", "pet", id);
  await r.save("u1", "alice", { pet: "fox", morePets: ["owl"] });
  await r.chat("u1", "alice", "!fight @bob");
  const swap = await r.save("u1", "alice", { pet: "dragon", morePets: ["owl"] });
  assert.deepEqual([swap.status, swap.body.error], [400, "in_duel"]);
  const reorder = await r.save("u1", "alice", { pet: "owl", morePets: ["fox"] });
  assert.equal(reorder.status, 200, "reordering the same pack mid-duel is allowed");
});

test("pet reroll: a legendary in slot 2 or 3 rerolls, and is refused mid-duel", async () => {
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 3000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "petslot", "", { price: 250 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "dragon");
  await r.shop("u1", "pet", "phoenix");
  assert.equal((await r.save("u1", "alice", { pet: "fox", morePets: ["dragon", "phoenix"] })).status, 200);
  const again = await r.shop("u1", "reroll", "phoenix");
  assert.equal(again.body.ok, true, again.body.error);
  assert.deepEqual(again.body.owned.rerolled, ["phoenix"]);
  assertBoost(r.player("u1").petBoost, ["fox", "dragon", "phoenix"], again.body.owned.rolls);
  await r.chat("u1", "alice", "!fight @bob");
  const refused = await r.shop("u1", "reroll", "dragon");
  assert.deepEqual([refused.status, refused.body.error], [409, "in_duel"]);
});

test("pet delete: a custom pet in slot 2 is cleared, the gap closes, and the summed boost updates", async () => {
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "petslot", "", { price: 250 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  await r.save("u1", "alice", { pet: "fox", morePets: ["owl"] });
  const blob = { label: "Blob", tier: "epic", stat: "luck", stat2: "guard", createdBy: "mod1" };
  const customId = (await r.post("/pets", { ...blob, image: b64(makePng(32, 32)) })).body.item.id as string; // POST /pets returns { item: { id } }
  await r.shop("u1", "pet", customId);
  assert.equal((await r.save("u1", "alice", { pet: "fox", morePets: [customId, "owl"] })).status, 200);
  const live = r.live();
  assert.equal((await r.call("/pets/" + customId, { method: "DELETE" })).body.ok, true);
  r.flushLooks();
  const looks = live.sent.filter((m) => m.type === "looks");
  assert.equal(looks.at(-1)?.reset, true);
  assert.deepEqual(r.player("u1").morePets, ["owl"], "deleting slot 2 closes the gap");
  assert.deepEqual((await r.profile("u1")).morePets, ["owl"]);
  assertBoost(r.player("u1").petBoost, ["fox", "owl"]);
});

test("builds: a build stores and restores morePets with the lead pet", async () => {
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  await r.shop("u1", "slot", "");
  assert.equal((await r.save("u1", "alice", { build: 0, pet: "fox", morePets: ["owl"] })).status, 200);
  assert.equal((await r.save("u1", "alice", { build: 1, pet: "owl", morePets: [] })).status, 200);
  const prof = await r.profile("u1");
  assert.deepEqual(prof.builds[0].morePets, ["owl"]);
  assert.deepEqual(prof.builds[1].morePets, []);
  const restored = await r.save("u1", "alice", { ...prof.builds[0], build: 0 });
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.deepEqual(restored.body.profile.morePets, ["owl"]);
});

test("rank reset keeps pets and pet slots; removePlayer deletes them", async () => {
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 1000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  await r.save("u1", "alice", { pet: "fox", morePets: ["owl"] });
  await r.admin("resetRank", { userId: "u1" });
  assert.deepEqual(r.player("u1").morePets, ["owl"], "a rank reset keeps the follower pets");
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM owned_items WHERE user_id = 'u1' AND kind = 'petslot'")[0]?.n, 1);
  await r.admin("removePlayer", { userId: "u1" });
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM owned_items WHERE user_id = 'u1' AND kind = 'petslot'")[0]?.n, 0);
});

test("export: /dev/export includes morePets and the petslot purchases", async () => {
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 1000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  await r.save("u1", "alice", { pet: "fox", morePets: ["owl"] });
  const exported = (await r.call("/dev/export")).body;
  const row = must(exported.profiles.find((p: { userId: string }) => p.userId === "u1"));
  assert.deepEqual(row.morePets, ["owl"]);
  assert.ok(exported.purchases.some((x: { kind: string }) => x.kind === "petslot"));
});

test("old server data: a row with pet set and an empty more_pets value reads with morePets []", async () => {
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  // An older server writes pet and leaves more_pets alone, so the new column keeps its default.
  r.sql("UPDATE profiles SET pet = ? WHERE user_id = 'u1'", "fox");
  r.sql("UPDATE profiles SET more_pets = '' WHERE user_id = 'u1'");
  const profile = await r.profile("u1");
  assert.equal(profile.pet, "fox");
  assert.deepEqual(profile.morePets, []);
});
