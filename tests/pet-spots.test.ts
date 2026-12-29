// ChannelRoom, worker and parse tests for pet spots: where each pet of a fighter stands.
// Run with: node --import ./tests/register.ts --test tests/pet-spots.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { must } from "./fakes.ts";
import { shortWaits } from "./short-waits.ts";
import { room } from "./channel-room.ts";
import { b64, makePng } from "./upload-helpers.ts";
import { parseProfileSave } from "../server/parse.ts";
import { PET_SPOT_IDS, DEFAULT_PET_SPOTS } from "../src/served/pets.ts";

test("pet spots default to the spots for the number of pets", async () => {
  shortWaits();
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  const save = await r.save("u1", "alice", { pet: "fox", morePets: ["owl"] });
  assert.equal(save.status, 200);
  const prof = await r.profile("u1");
  assert.deepEqual(prof.petSpots, DEFAULT_PET_SPOTS.slice(0, 2));
});

test("one and three pets default to their own spots", async () => {
  shortWaits();
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "petslot", "", { price: 250 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  await r.shop("u1", "pet", "dragon");
  assert.equal((await r.save("u1", "alice", { pet: "fox" })).status, 200);
  assert.deepEqual((await r.profile("u1")).petSpots, ["behind"]);
  assert.equal((await r.save("u1", "alice", { pet: "fox", morePets: ["owl", "dragon"] })).status, 200);
  assert.deepEqual((await r.profile("u1")).petSpots, ["behind", "front", "shoulder"]);
});

test("a fighter with one pet saves every spot id for free", async () => {
  shortWaits();
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  await r.shop("u1", "pet", "fox");
  for (const spot of PET_SPOT_IDS) {
    const save = await r.save("u1", "alice", { pet: "fox", petSpots: [spot] });
    assert.equal(save.status, 200, spot);
    assert.deepEqual((await r.profile("u1")).petSpots, [spot]);
    assert.deepEqual(must(await r.call("/looks?u=alice")).body.alice.petSpots, [spot]);
  }
});

test("a free save can place the follower on the head spot", async () => {
  shortWaits();
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  const save = await r.save("u1", "alice", { pet: "fox", morePets: ["owl"], petSpots: ["behind", "head"] });
  assert.equal(save.status, 200);
  const prof = await r.profile("u1");
  assert.deepEqual(prof.petSpots, ["behind", "head"]);
});

test("an unknown or duplicate pet spot is refused and the saved spots stay", async () => {
  shortWaits();
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  await r.save("u1", "alice", { pet: "fox", morePets: ["owl"], petSpots: ["behind", "head"] });
  const unknown = await r.save("u1", "alice", { pet: "fox", morePets: ["owl"], petSpots: ["moon"] });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error, "unknown_pet_spot");
  const unknownSecond = await r.save("u1", "alice", { pet: "fox", morePets: ["owl"], petSpots: ["behind", "mars"] });
  assert.equal(unknownSecond.status, 400);
  assert.equal(unknownSecond.body.error, "unknown_pet_spot");
  const dup = await r.save("u1", "alice", { pet: "fox", morePets: ["owl"], petSpots: ["head", "head"] });
  assert.equal(dup.status, 400);
  assert.equal(dup.body.error, "duplicate_pet_spot");
  const prof = await r.profile("u1");
  assert.deepEqual(prof.petSpots, ["behind", "head"]);
});

test("stored pet spots fall back to the defaults when the value is bad", async () => {
  shortWaits();
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  await r.save("u1", "alice", { pet: "fox", morePets: ["owl"] });
  for (const bogus of ["bogus,front", "front,front", ""]) {
    r.sql("UPDATE profiles SET pet_spots = ? WHERE user_id = 'u1'", bogus);
    const prof = await r.profile("u1");
    assert.deepEqual(prof.petSpots, DEFAULT_PET_SPOTS.slice(0, 2), bogus);
  }
});

test("a save without petSpots keeps the stored spots", async () => {
  shortWaits();
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  await r.save("u1", "alice", { pet: "fox", morePets: ["owl"], petSpots: ["behind", "head"] });
  const save = await r.save("u1", "alice", { pet: "fox", morePets: ["owl"] });
  assert.equal(save.status, 200);
  assert.deepEqual((await r.profile("u1")).petSpots, ["behind", "head"]);
});

test("promoting a follower or removing a pet keeps every other pet on its spot", async () => {
  shortWaits();
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  await r.save("u1", "alice", { pet: "fox", morePets: ["owl"], petSpots: ["front", "head"] });
  await r.save("u1", "alice", { pet: "owl", morePets: ["fox"] });
  assert.deepEqual((await r.profile("u1")).petSpots, ["head", "front"]);
  await r.save("u1", "alice", { pet: "owl", morePets: [] });
  assert.deepEqual((await r.profile("u1")).petSpots, ["head"]);
});

test("mid-duel a spot-only change is allowed and a pet change is refused in_duel", async () => {
  shortWaits();
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  await r.shop("u1", "pet", "dragon");
  await r.save("u1", "alice", { pet: "fox", morePets: ["owl"] });
  await r.chat("u1", "alice", "!fight @bob");
  const spots = await r.save("u1", "alice", { pet: "fox", morePets: ["owl"], petSpots: ["behind", "head"] });
  assert.equal(spots.status, 200);
  assert.deepEqual((await r.profile("u1")).petSpots, ["behind", "head"]);
  const pet = await r.save("u1", "alice", { pet: "dragon", morePets: ["owl"], petSpots: ["behind", "head"] });
  assert.equal(pet.status, 400);
  assert.equal(pet.body.error, "in_duel");
});

test("the two builds keep their own pet spots", async () => {
  shortWaits();
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "slot", "");
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  await r.save("u1", "alice", { build: 0, pet: "fox", morePets: ["owl"], petSpots: ["behind", "head"] });
  await r.save("u1", "alice", { build: 1, pet: "fox", morePets: ["owl"], petSpots: ["far", "shoulder"] });
  const prof = await r.profile("u1");
  assert.deepEqual(prof.builds[0].petSpots, ["behind", "head"]);
  assert.deepEqual(prof.builds[1].petSpots, ["far", "shoulder"]);
});

test("deleting a custom pet as lead or second keeps the other spots", async () => {
  shortWaits();
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "pet", "owl");
  const blob = {
    label: "Mochi",
    tier: "epic",
    stat: "luck",
    stat2: "guard",
    createdBy: "mod1",
    image: b64(makePng(32, 32)),
  };
  const made = await r.post("/pets", blob);
  assert.equal(made.status, 201);
  const second = await r.post("/pets", blob);
  assert.equal(second.status, 201);
  const id = made.body.item.id;
  const secondId = second.body.item.id;
  await r.shop("u1", "pet", id);
  await r.shop("u1", "pet", secondId);
  await r.save("u1", "alice", { pet: id, morePets: ["owl"], petSpots: ["front", "head"] });
  const gone = await r.call("/pets/" + id, { method: "DELETE", userId: "u1" });
  assert.equal(gone.status, 200);
  assert.deepEqual((await r.profile("u1")).petSpots, ["head"]);
  await r.save("u1", "alice", { pet: "owl", morePets: [secondId], petSpots: ["front", "head"] });
  const goneSecond = await r.call("/pets/" + secondId, { method: "DELETE", userId: "u1" });
  assert.equal(goneSecond.status, 200);
  assert.deepEqual((await r.profile("u1")).petSpots, ["front"]);
});

test("the look queue and the stage player carry pet spots", async () => {
  shortWaits();
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  await r.save("u1", "alice", { pet: "fox", morePets: ["owl"], petSpots: ["front", "behind"] });
  const looks = await r.call("/looks?u=alice");
  assert.deepEqual(looks.body.alice.petSpots, ["front", "behind"]);
  assert.deepEqual(r.player("u1").petSpots, ["front", "behind"]);
});

test("parseProfileSave forwards pet spots and refuses a malformed list", () => {
  const base = { avatar: "player", color: "#aabbcc", defaultAbility: "heal", pet: "fox", morePets: ["owl"] };
  const ok = parseProfileSave({ ...base, petSpots: ["front", "head"] });
  assert.equal(ok.ok, true);
  assert.deepEqual(must(ok.ok ? ok.value : undefined).loadout.petSpots, ["front", "head"]);
  for (const bad of ["front", [1], { spot: "front" }, Array(9).fill("front")]) {
    const res = parseProfileSave({ ...base, petSpots: bad });
    assert.equal(res.ok, false);
    assert.equal(res.ok ? "" : res.error, "invalid_fields");
  }
});

test("a fighter saved through the profile route keeps behind and shoulder", async () => {
  shortWaits();
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  await r.shop("u1", "petslot", "", { price: 100 });
  await r.shop("u1", "pet", "fox");
  await r.shop("u1", "pet", "owl");
  const res = await r.save("u1", "alice", { pet: "fox", morePets: ["owl"], petSpots: ["behind", "shoulder"] });
  assert.equal(res.status, 200);
  assert.deepEqual((await r.profile("u1")).petSpots, ["behind", "shoulder"]);
});

test("PET_SPOT_IDS lists the six spots", () => {
  assert.deepEqual([...PET_SPOT_IDS].sort(), ["behind", "far", "front", "head", "above", "shoulder"].sort());
});
