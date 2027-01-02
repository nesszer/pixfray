// ChannelRoom tests: the shop, pets, cosmetics and viewer sprites.
// Run with: node --import ./tests/register.ts --test tests/channel-shop.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { ChannelRoom } from "../server/channel.ts";
import { makePng, b64 } from "./upload-helpers.ts";
import { effectiveStats } from "../server/upgrades.ts";
import { tierBoost, petOf, PETS, cleanBoost, parseRoll, rollLegendary } from "../server/pets.ts";
import { asEnv, fakeCtx, fullStats, must } from "./fakes.ts";
import type { Loose } from "./fakes.ts";
import { shortWaits } from "./short-waits.ts";
import { SPRITE_LIMITS } from "../server/sprites.ts";
import { SECRET, SITE, DEV, room, benchRoom, botRoom, type Extra } from "./channel-room.ts";

shortWaits();

test("pets: tier boosts, added after the upgrade cap", () => {
  const none = { power: 0, guard: 0, luck: 0 };
  for (const [tier, stat, stat2, want] of [
    ["common", "power", undefined, { ...none, power: 1 }],
    ["rare", "luck", undefined, { ...none, luck: 2 }],
    ["epic", "guard", "power", { power: 1, guard: 2, luck: 0 }],
    ["epic", "guard", "guard", { ...none, guard: 2 }], // an epic second stat must differ
    ["legendary", undefined, undefined, {}], // a legendary boosts what it rolled
    ["mythic", "power", undefined, none],
  ] satisfies [string, string | undefined, string | undefined, Parameters<typeof fullStats>[0]][])
    assert.deepEqual(tierBoost(tier, stat, stat2), fullStats(want), `${tier} ${stat} ${stat2}`);
  const rolled = tierBoost("legendary", undefined, undefined, ["crit", "dodge", "luck", "vitality"]);
  assert.deepEqual(rolled, fullStats({ luck: 1, crit: 1, dodge: 1, vitality: 1 }));
  assert.equal(PETS.length, 28);
  assert.equal(petOf("p-gone", ""), null, "a deleted upload is no pet");
  assert.deepEqual(must(petOf("p-blob-1a2b3c", "rare:power:")).boost, fullStats({ power: 2, guard: 0, luck: 0 }));
  // 8 power at 8 points stays 8 before the pet, then the fox's +2 goes past the per-stat cap.
  const boosted = effectiveStats({ power: 8 }, { wins: 8 }, tierBoost("rare", "power"));
  assert.deepEqual(boosted, fullStats({ power: 10, guard: 0, luck: 0 }));
  assert.deepEqual(effectiveStats({ power: 8 }, { wins: 3 }, null), fullStats({ power: 3, guard: 0, luck: 0 }));
});

test("shop: buy pets and hats with shown dollars, equip on save, custom pet uploads and deletes", async () => {
  const r = await benchRoom(DEV, { quick: true });
  await r.saveAll("alice", "bob");
  const gift = (username: string, amount: number) => r.admin("giftDollars", { username, amount });
  // The catalog: built-ins with the config prices, and the hat price per win.
  const catalog = (await r.call("/pets")).body;
  assert.equal(catalog.pets.length, 28);
  const fox = { id: "fox", label: "Fox", tier: "rare", boost: fullStats({ power: 2, guard: 0, luck: 0 }), price: 60 };
  const listed = catalog.pets.find((p: { id: string }) => p.id === "fox");
  assert.deepEqual(listed, { ...fox, custom: false });
  assert.equal(catalog.hatPricePerWin, 3);
  // Buying: identity, unknown items, money.
  assert.equal((await r.post("/shop", { userId: "u2", kind: "pet", id: "fox" }, "u1")).status, 403);
  assert.equal((await r.shop("u9", "pet", "fox")).body.error, "no_fighter");
  assert.equal((await r.shop("u1", "pet", "unicorn2")).body.error, "unknown_item");
  const poor = await r.shop("u1", "pet", "fox");
  assert.deepEqual([poor.status, poor.body.error, poor.body.price, poor.body.dollars], [409, "not_enough", 60, 0]);
  await gift("alice", 250);
  const { ok, price, dollars, owned } = (await r.shop("u1", "pet", "fox")).body;
  assert.deepEqual([ok, price, dollars, owned.pets, owned.hats, owned.slots], [true, 60, 190, ["fox"], [], 1]);
  assert.equal((await r.shop("u1", "pet", "fox")).body.error, "owned");
  // Hats: free ones are already unlocked; locked ones cost wins x hatPricePerWin; 0 turns hat sales off.
  assert.equal((await r.shop("u1", "hat", "cap")).body.error, "already_unlocked");
  assert.equal((await r.shop("u1", "hat", "wizard")).body.price, 9);
  assert.equal((await r.save("u1", "alice", { hat: "tophat" })).body.error, "hat_locked");
  const hat = (await r.save("u1", "alice", { hat: "wizard" })).body.profile.hat;
  assert.equal(hat, "wizard", "a bought hat saves before its wins");
  assert.equal((await r.cfg({ petPriceRare: 0 })).body.error, "invalid_config_petPriceRare");
  assert.equal((await r.cfg({ hatPricePerWin: 0 })).status, 200);
  assert.equal((await r.shop("u1", "hat", "crown")).body.error, "hats_not_for_sale");
  // Equip: only owned pets; the profile, the game state and /looks carry it.
  const petNotice = `!pet is retired. See your fighter on ${SITE}`;
  assert.equal(await r.line("u1", "alice", "!pet"), petNotice);
  assert.equal((await r.save("u1", "alice", { pet: "wolf" })).body.error, "pet_locked");
  assert.equal((await r.save("u1", "alice", { pet: 7 })).body.error, "invalid_profile");
  const saved = (await r.save("u1", "alice", { pet: "fox" })).body.profile;
  assert.deepEqual([saved.pet, saved.petTier, saved.petBoost, saved.dollars], ["fox", "rare", fox.boost, 181]);
  const { pets, hats } = (await r.profile("u1")).owned;
  assert.deepEqual({ pets, hats }, { pets: ["fox"], hats: ["wizard"] });
  assert.equal(r.player("u1").petBoost.power, 2, "duels count the boost");
  const looks = (await r.call("/looks?u=alice")).body.alice;
  assert.deepEqual([looks.pet, looks.petTier], ["fox", "rare"]);
  const kept = (await r.save("u1", "alice", { avatar: "toon-ghoul" })).body.profile.pet;
  assert.equal(kept, "fox", "a save without pet keeps it");
  assert.equal(await r.line("u1", "alice", "!pet @alice"), petNotice);
  assert.equal(await r.line("u1", "alice", "!pet @nobody"), petNotice);
  await r.disconnect(); // fake chat refuses a room on real chat
  assert.equal(
    (await r.devChat("u2", "bob", "!pet @alice")).body.reply,
    "!pet is retired. See your fighter on the PixFray site",
  );
  await r.connectChat("sub-bot");
  // A duel's result write keeps the pet (upsertProfile from the game state).
  await r.reply("u1", "alice", "challenge", "bob");
  await r.reply("u2", "bob", "accept");
  assert.ok(r.state().duels.some((d) => d.status === "completed"));
  assert.equal(must(r.sql("SELECT pet FROM profiles WHERE user_id = 'u1'")[0]).pet, "fox");
  // Custom pets: checked uploads, priced by tier; deleting one takes it off fighters and owners.
  const blob = { label: "Blob", tier: "epic", stat: "luck", stat2: "guard", createdBy: "mod1" };
  const upload = (body: Extra) => r.post("/pets", { ...blob, image: b64(makePng(32, 32)), ...body });
  const text = b64(Buffer.from("not a png at all, just some text that is long enough to read"));
  for (const [body, reason] of [
    [{ stat2: "luck" }, "invalid_stat"],
    [{ tier: "mythic" }, "invalid_tier"],
    [{ image: b64(makePng(65, 32)) }, "image_dimensions"],
    [{ image: text }, "not_png"],
  ] satisfies [Extra, string][])
    assert.equal((await upload(body)).body.reason, reason, reason);
  const item = (await upload({})).body.item;
  assert.match(item.id, /^p-blob-[0-9a-f]{6}$/);
  const [boost, url] = [fullStats({ power: 0, guard: 1, luck: 2 }), "/api/pets/nesszerra/" + item.id];
  assert.deepEqual([item.tier, item.boost, item.price, item.url], ["epic", boost, 140, url]);
  const headers = { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  const png = await r.fetch(new Request("https://room/pets/" + item.id, { headers }));
  assert.equal(png.headers.get("content-type"), "image/png");
  await gift("bob", 500);
  assert.equal((await r.shop("u2", "pet", item.id)).body.price, 140);
  assert.equal((await r.save("u2", "bob", { pet: item.id })).body.profile.petTier, "epic");
  assert.equal(await r.line("u2", "bob", "!pet"), petNotice);
  assert.equal((await r.call("/pets/" + item.id, { method: "DELETE" })).body.ok, true);
  const bob = await r.profile("u2");
  assert.deepEqual([bob.pet, bob.owned.pets], ["", []]);
  assert.equal(r.player("u2").pet, "");
  assert.equal((await r.call("/pets/" + item.id, { method: "DELETE" })).status, 404);
});

test("custom pet deletes: overlays get a looks push only when a fighter wore the pet", async () => {
  const r = room({}, { quick: true });
  await r.saveAll("alice", "bob");
  const blob = { label: "Blob", tier: "epic", stat: "luck", stat2: "guard", createdBy: "mod1" };
  // The upload reply's body is loosely typed; the id is checked by the pet test above.
  const upload = async () => (await r.post("/pets", { ...blob, image: b64(makePng(32, 32)) })).body.item.id as string;
  const worn = await upload();
  const unworn = await upload();
  const live = r.live();
  const looks = () => live.sent.filter((m) => m.type === "looks");
  r.sql("UPDATE profiles SET pet = ? WHERE user_id = 'u1'", worn);
  await r.call("/pets/" + unworn, { method: "DELETE" });
  r.flushLooks(); // the push would go out by a timer
  assert.equal(looks().length, 0, "nobody wore the deleted pet");
  await r.call("/pets/" + worn, { method: "DELETE" });
  r.flushLooks();
  assert.equal(looks().at(-1)?.reset, true, "a fighter wore the deleted pet");
  assert.equal(r.player("u1").pet, "");
  // A deleted profile takes its purchases with it.
  await r.admin("removePlayer", { userId: "u1" });
  assert.equal(must(r.sql("SELECT COUNT(*) AS n FROM owned_items WHERE user_id = 'u1'")[0]).n, 0);
});

test("cosmetics and builds: the shop list, buying, wearing, build slots with their own loadout, duels keep them", async () => {
  const r = room({}, { quick: true });
  await r.saveAll("alice", "bob");
  const buy = (kind: string, id: string, price?: number) => r.shop("u1", kind, id, { price });
  // The public list: every kind with the config price, and the build slot prices.
  const shop = (await r.call("/shop")).body;
  assert.equal(shop.pets.length, 28);
  assert.deepEqual(Object.keys(shop.items), ["recolor", "petcolor", "accessory", "trail", "effect", "taunt", "title"]);
  const flames = shop.items.trail.find((x: { id: string }) => x.id === "flames");
  assert.deepEqual(flames, { id: "flames", label: "Flames", price: 40 });
  assert.deepEqual(shop.slots, { max: 5, prices: [60, 120, 120, 120] });
  // Buying: unknown ids, money, owned.
  assert.equal((await buy("accessory", "jetpack2")).body.error, "unknown_item");
  assert.equal((await buy("trail", "flames")).body.error, "not_enough");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  // The page sends the price it showed; after a mod's change the buy is refused with the new price.
  const stale = await buy("trail", "flames", 100);
  assert.deepEqual([stale.status, stale.body.error, stale.body.price], [409, "price_changed", 40]);
  assert.deepEqual((({ price, dollars }) => [price, dollars])((await buy("trail", "flames", 40)).body), [40, 1960]);
  assert.equal((await buy("trail", "flames")).status, 409);
  const items = { recolor: "crimson", petcolor: "gold", accessory: "cape", effect: "fireworks", taunt: "gg" };
  for (const [kind, id] of Object.entries({ ...items, title: "legend" }))
    assert.equal((await buy(kind, id)).body.ok, true, kind);
  // Wearing: only bought ones; "" takes one off; left out keeps it.
  assert.equal((await r.save("u1", "alice", { accessory: "glasses" })).body.error, "item_locked");
  assert.equal((await r.save("u1", "alice", { title: "Supreme Leader" })).body.error, "invalid_profile");
  const gear = { recolor: "crimson", petColor: "gold", accessory: "cape", trail: "flames" };
  const worn = { ...gear, winEffect: "fireworks", taunt: "gg", title: "legend" };
  let p = (await r.save("u1", "alice", worn)).body.profile;
  assert.deepEqual(Object.fromEntries(Object.keys(worn).map((k) => [k, p[k]])), worn);
  const kept = (await r.save("u1", "alice", { avatar: "toon-ghoul" })).body.profile.trail;
  assert.equal(kept, "flames", "a save without cosmetics keeps them");
  assert.equal((await r.save("u1", "alice", { title: "" })).body.profile.title, "");
  await r.save("u1", "alice", { title: "legend" });
  const looks = (await r.call("/looks?u=alice")).body.alice;
  const shown = ["crimson", "cape", "flames", "fireworks", "gg", "legend"];
  assert.deepEqual([looks.recolor, looks.accessory, looks.trail, looks.winEffect, looks.taunt, looks.title], shown);
  assert.equal(r.player("u1").trail, "flames", "the overlay state carries them");
  // Build slots: 1 free, the 2nd costs 60, then 120 each, up to 5.
  assert.equal((await r.save("u1", "alice", { build: 1 })).body.error, "invalid_build");
  const slot = (await buy("slot", "")).body;
  assert.deepEqual([slot.price, slot.owned.slots], [60, 2]);
  // Slot 1 keeps its own character, stats and cosmetics; slot 0 is untouched.
  const loadout = { build: 1, avatar: "soldier", stats: { power: 0, guard: 0, luck: 0 }, recolor: "", trail: "" };
  p = (await r.save("u1", "alice", { ...loadout, title: "legend" })).body.profile;
  assert.deepEqual([p.build, p.avatar, p.recolor, p.trail], [1, "soldier", "", ""]);
  let prof = await r.profile("u1");
  const [b0, b1] = prof.builds;
  const slots = [1, 2, "player", "flames", "soldier", ""];
  assert.deepEqual([prof.build, prof.builds.length, b0.avatar, b0.trail, b1.avatar, b1.trail], slots);
  // Switching back = saving slot 0's loadout to slot 0.
  p = (await r.save("u1", "alice", { ...b0, build: 0 })).body.profile;
  assert.deepEqual([p.build, p.avatar, p.trail], [0, "player", "flames"]);
  for (const price of [120, 120, 120]) assert.equal((await buy("slot", "")).body.price, price);
  assert.equal((await buy("slot", "")).body.error, "max_slots");
  prof = await r.profile("u1");
  assert.deepEqual([prof.owned.slots, prof.builds.length, prof.builds[2]], [5, 5, null]);
  // A build saved with an uploaded pet that was deleted since loads with no pet.
  const gone = JSON.stringify({ ...prof.builds[0], pet: "c-gone-abc123" });
  r.sql("INSERT INTO builds (user_id, slot, data) VALUES ('u1', 2, ?)", gone);
  prof = await r.profile("u1");
  assert.deepEqual([prof.builds[2].pet, prof.builds[2].trail], ["", "flames"]);
  // A duel's result write keeps the cosmetics; a removed fighter loses builds and purchases.
  await r.connectChat();
  await r.chat("u1", "alice", "!fight @bob");
  await r.chat("u2", "bob", "!accept");
  assert.ok(r.state().duels.some((d) => d.status === "completed"));
  const [row] = r.sql("SELECT trail, title, build FROM profiles WHERE user_id = 'u1'");
  assert.deepEqual(row, { trail: "flames", title: "legend", build: 0 });
  await r.admin("removePlayer", { userId: "u1" });
  assert.equal(must(r.sql("SELECT COUNT(*) AS n FROM builds WHERE user_id = 'u1'")[0]).n, 0);
});

test("comeback sync: a website save keeps the stored loss run, and the run never reaches the snapshot, leaderboard or profile", async () => {
  const r = room();
  await r.save("u1", "alice");
  r.sql("UPDATE profiles SET loss_streak = 3 WHERE user_id = 'u1'");
  assert.equal((await r.save("u1", "alice", { color: "#654321" })).status, 200);
  assert.equal(must(r.sql("SELECT loss_streak FROM profiles WHERE user_id = 'u1'")[0]).loss_streak, 3);
  r.edit((s) => (must(s.players.find((p) => p.userId === "u1")).lossStreak = 3));
  const snap = r.publicState(r.state());
  assert.ok(snap.players.length > 0);
  assert.ok(
    snap.players.every((p: object) => !("lossStreak" in p)),
    "players are sent without lossStreak",
  );
  assert.equal(r.player("u1").lossStreak, 3, "the server still has it");
  for (const ranked of [...(await r.board()), ...(await r.board(true))])
    assert.ok(!("lossStreak" in ranked), "the leaderboard leaves it out");
  assert.ok(!("lossStreak" in (await r.profile("u1"))), "the viewer page's profile leaves it out");
});

test("a save after the fighter left the arena keeps its stored rank and record", async () => {
  const r = room();
  await r.save("u1", "alice");
  r.sql("UPDATE profiles SET elo = 1106, wins = 14, losses = 9 WHERE user_id = 'u1'");
  r.edit((s) => (s.players = s.players.filter((p) => p.userId !== "u1")));
  assert.equal((await r.save("u1", "alice", { color: "#654321" })).status, 200);
  const [row] = r.sql("SELECT elo, wins, losses, color FROM profiles WHERE user_id = 'u1'");
  assert.deepEqual(row, { elo: 1106, wins: 14, losses: 9, color: "#654321" });
  const fighter = r.player("u1");
  assert.deepEqual([fighter.elo, fighter.wins, fighter.losses], [1106, 14, 9]);
});

test("owner log: a save lands as a command row; a refusal, from the room or from the Worker, as a warn row", async () => {
  const r = room();
  await r.save("u1", "alice");
  const saved = (await r.logs("command"))[0];
  assert.deepEqual([saved.message, saved.context.reason], ["alice saved profile", "saved"]);
  assert.equal((await r.save("u1", "alice", { accessory: "glasses" })).body.error, "item_locked");
  const refused = (await r.logs("warn"))[0];
  assert.equal(refused.message, "alice profile not saved: item_locked");
  const who = { channel: "nesszerra", action: "save", userId: "u1", user: "alice" };
  assert.deepEqual(refused.context, { ...who, reason: "item_locked" });
  const message = "bob profile not saved: unknown_character";
  const context = { reason: "unknown_character" };
  await r.post("/dev/log", { source: "warn", message, context });
  const row = (await r.logs("warn"))[0];
  assert.deepEqual([row.source, row.message, row.context], ["warn", message, context]);
});

test("viewer sprites: send, mod approves, worn and in the catalog with its owner; reject, replace, remove, limits", async () => {
  const r = room();
  await r.save("u1", "alice");
  const send = (userId: string, label: string, extra: Extra = {}) => {
    const [username, displayName] = userId === "u1" ? ["alice", "Alice"] : ["bob", "Bob"];
    return r.post("/sprites", { userId, username, displayName, label, image: b64(makePng(64, 96)), ...extra });
  };
  const review = (id: string, action: string) =>
    r.post("/sprites/review", { id, action, actorId: "mod1", actorName: "Mod" });
  const headers = { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  const raw = (path: string) => r.fetch(new Request("https://room" + path, { headers }));
  const catalog = async () => (await r.call("/catalog")).body;
  const mine = async () => (await r.call("/sprites/mine?userId=u1")).body;
  // What alice wears: on her stored profile, on stage, and in build slot 1 (null until that slot exists).
  const worn = async () => {
    const build = r.sql("SELECT data FROM builds WHERE user_id = 'u1' AND slot = 1")[0];
    return [(await r.profile("u1")).avatar, r.player("u1").avatar, build ? JSON.parse(build.data).avatar : null];
  };

  const first = await send("u1", "My Cat!", { ai: true });
  assert.equal(first.status, 201);
  const id1 = first.body.pending.id;
  assert.match(id1, /^v-my-cat-[0-9a-f]{6}$/);
  const { status, ai, width, height } = first.body.pending;
  assert.deepEqual([status, ai, width, height], ["pending", true, 64, 96]);
  const m = await mine();
  assert.deepEqual([m.pending.id, m.live, m.rejected, m.submitsLeft, m.aiLeft], [id1, null, null, 5, 3]);
  assert.equal((await raw("/sprites/png/pending?userId=u1")).headers.get("content-type"), "image/png");
  // Waiting sprites are not public.
  assert.deepEqual(await catalog(), []);
  assert.equal((await raw("/asset/" + id1)).status, 404);
  assert.equal((await r.call("/sprites/list")).body.pending.length, 1);
  assert.equal((await review(id1, "remove")).status, 409);

  // Approve: on the saved fighter and the overlay's player, in the catalog for its owner only, the PNG public.
  const ws = r.live();
  assert.deepEqual((await review(id1, "approve")).body, { ok: true, id: id1, status: "live" });
  assert.deepEqual(await worn(), [id1, id1, null]);
  r.flushLive(); // the snapshot would go out LIVE_FLUSH_MS later
  assert.ok(ws.sent.length > 0);
  const entry = (await catalog())[0];
  const frames = [{ x: 0, y: 0, w: 64, h: 96 }];
  const listing = [id1, "u1", "single", "/api/assets/nesszerra/" + id1, frames, "Uploaded by Alice"];
  assert.deepEqual([entry.id, entry.owner, entry.mode, entry.url, entry.frames, entry.license], listing);
  const asset = await raw("/asset/" + id1);
  assert.deepEqual([asset.status, asset.headers.get("content-type")], [200, "image/png"]);
  assert.equal((await review(id1, "approve")).status, 409);

  // A second approved sprite replaces the first everywhere, build slots included.
  const slot1 = JSON.stringify({ avatar: id1, color: "#123456" });
  r.sql("INSERT INTO builds (user_id, slot, data) VALUES ('u1', 1, ?)", slot1);
  const id2 = (await send("u1", "Dog")).body.pending.id;
  await review(id2, "approve");
  const listed = (await catalog()).map((e: { id: string }) => e.id);
  assert.deepEqual(listed, [id2]);
  assert.equal((await raw("/asset/" + id1)).status, 404);
  assert.deepEqual(await worn(), [id2, id2, id2]);

  // Reject: the image is dropped and the viewer sees it; a new send clears the rejection.
  const id3 = (await send("u1", "Frog")).body.pending.id;
  assert.equal((await review(id3, "reject")).body.status, "rejected");
  assert.equal((await raw("/sprites/png/" + id3)).status, 404);
  const after = await mine();
  const liveUrl = "/api/assets/nesszerra/" + id2;
  assert.deepEqual([after.rejected.id, after.pending, after.live.id, after.live.url], [id3, null, id2, liveUrl]);
  // A viewer with no fighter yet: approval only adds it to the catalog.
  const idb = (await send("u2", "Bob Sprite")).body.pending.id;
  await review(idb, "approve");
  assert.equal(await r.profile("u2"), null);
  const owners = (await catalog()).flatMap((e: { id: string; owner: string }) => [e.id, e.owner]);
  assert.deepEqual(owners, [id2, "u1", idb, "u2"]);

  // Remove: fighters wearing it go back to the default character.
  assert.equal((await review(id2, "remove")).body.status, "removed");
  assert.deepEqual(await worn(), ["player", "player", "player"]);

  // Withdraw a waiting one; the daily send limit counts withdrawn and rejected sends too.
  await send("u1", "Owl");
  assert.equal((await r.call("/sprites/mine?kind=pending&userId=u1", { method: "DELETE" })).body.ok, true);
  assert.equal((await r.call("/sprites/mine?kind=pending&userId=u1", { method: "DELETE" })).status, 404);
  await send("u1", "Bat");
  await send("u1", "Elk");
  const over = await send("u1", "Rat");
  assert.deepEqual([over.status, over.body.reason], [429, "daily_limit"]);
  const jpeg = b64(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]));
  for (const [userId, label, extra, reason] of [
    ["u1", "x".repeat(25), {}, "invalid_label"],
    ["u2", "Big", { image: b64(makePng(129, 64)) }, "image_dimensions"],
    ["u2", "Jpeg", { image: jpeg }, "not_png"],
  ] satisfies [string, string, Extra, string][])
    assert.equal((await send(userId, label, extra)).body.reason, reason, label);
});

// A refused or replaced send must leave the viewer's earlier sprite alone (the queue is checked before any write).
const sendSprite = (r: ReturnType<typeof room>, userId: string) =>
  r.post(
    "/sprites",
    { userId, username: "u" + userId, displayName: "U" + userId, label: "Spr " + userId, image: b64(makePng(64, 96)) },
    userId,
  );

test("a sprite refused for a full queue keeps the viewer's rejected sprite", async () => {
  const r = room();
  const id = (await sendSprite(r, "x1")).body.pending.id;
  assert.equal(
    (await r.post("/sprites/review", { id, action: "reject", actorId: "mod1", actorName: "Mod" })).status,
    200,
  );
  for (let i = 0; i < SPRITE_LIMITS.maxPending; i++) assert.equal((await sendSprite(r, "f" + i)).status, 201);
  const refused = await sendSprite(r, "x1");
  assert.deepEqual([refused.status, refused.body.reason], [409, "queue_full"]);
  assert.deepEqual(r.sql("SELECT id, status FROM viewer_sprites WHERE user_id = 'x1'"), [{ id, status: "rejected" }]);
});

test("a viewer's waiting sprite can be replaced when the queue is full", async () => {
  const r = room();
  await sendSprite(r, "x1");
  for (let i = 1; i < SPRITE_LIMITS.maxPending; i++) assert.equal((await sendSprite(r, "f" + i)).status, 201);
  const again = await sendSprite(r, "x1");
  assert.equal(again.status, 201);
  assert.deepEqual(
    r.sql("SELECT id FROM viewer_sprites WHERE status = 'pending' AND user_id = 'x1'").map((row) => row.id),
    [again.body.pending.id],
  );
  assert.deepEqual(
    r.sql("SELECT COUNT(*) AS n FROM viewer_sprites WHERE status = 'pending'").map((row) => row.n),
    [SPRITE_LIMITS.maxPending],
  );
});

test("a rejected sprite is replaced by a new send while the queue has room", async () => {
  const r = room();
  const id = (await sendSprite(r, "x1")).body.pending.id;
  await r.post("/sprites/review", { id, action: "reject", actorId: "mod1", actorName: "Mod" });
  for (let i = 0; i < 5; i++) assert.equal((await sendSprite(r, "f" + i)).status, 201);
  const sent = await sendSprite(r, "x1");
  assert.equal(sent.status, 201);
  assert.deepEqual(r.sql("SELECT id, status FROM viewer_sprites WHERE user_id = 'x1'"), [
    { id: sent.body.pending.id, status: "pending" },
  ]);
});

test("sprite walks: refuses a 3-frame walk", async () => {
  const r = room();
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "Alice",
    label: "Walk",
    image: b64(makePng(64, 96)),
    walk: b64(makePng(384, 96)),
  });
  assert.equal(sent.status, 400);
  assert.equal(sent.body.reason, "image_dimensions");
  assert.equal(sent.body.error, "The walk frames don't match the sprite");
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM viewer_sprites")[0].n, 0, "nothing stored");
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM sprite_usage")[0].n, 0, "no send counted");
});

test("sprite walks: refuses a walk over 64 KB", async () => {
  const r = room();
  const still = makePng(64, 96),
    base = makePng(512, 96),
    cap = SPRITE_LIMITS.walkMaxBytes;
  assert.equal(cap, 65_536);
  const walk = makePng(512, 96, { extra: [["tEXt", Buffer.alloc(cap + 1 - base.length - 12)]] });
  assert.equal(walk.length, cap + 1, "the PNG is valid and exactly one byte over the cap");
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "Alice",
    label: "Walk",
    image: b64(still),
    walk: b64(walk),
  });
  assert.equal(sent.status, 413);
  assert.equal(sent.body.reason, "image_too_large");
  assert.equal(sent.body.error, "The image is larger than 64 KB");
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM viewer_sprites")[0].n, 0, "nothing stored");
});

test("sprite walks: refuses an animated still or walk", async () => {
  const r = room();
  const still = makePng(64, 96),
    walk = makePng(512, 96),
    chunks = ["acTL", "fcTL", "fdAT"] as const;
  const send = (image: string, walkImage: string) =>
    r.post("/sprites", {
      userId: "u1",
      username: "alice",
      displayName: "Alice",
      label: "Anim",
      image,
      walk: walkImage,
    });
  for (const chunk of chunks) {
    const animated = makePng(64, 96, { extra: [[chunk, Buffer.alloc(chunk === "fcTL" ? 26 : 8)]] });
    for (const sent of [
      await send(b64(animated), b64(walk)),
      await send(b64(still), b64(makePng(512, 96, { extra: [[chunk, Buffer.alloc(chunk === "fcTL" ? 26 : 8)]] }))),
    ]) {
      assert.equal(sent.status, 415, chunk);
      assert.equal(sent.body.reason, "not_png", chunk);
      assert.equal(sent.body.error, "Animated PNGs are not allowed", chunk);
    }
  }
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM viewer_sprites")[0].n, 0, "nothing stored");
});

test("sprite walks: a send with a walk stores it and reports hasWalk", async () => {
  const r = room();
  const walk = makePng(512, 96);
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "Alice",
    label: "Walker",
    image: b64(makePng(64, 96)),
    walk: b64(walk),
  });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.pending.hasWalk, true);
  assert.equal(sent.body.pending.walkOk, false);
  const row = r.sql("SELECT walk, walk_ok FROM viewer_sprites")[0];
  assert.deepEqual(Buffer.from(row.walk), walk);
  assert.equal(row.walk_ok, 0);
  const mine = (await r.call("/sprites/mine?userId=u1")).body;
  assert.equal(mine.pending.hasWalk, true);
  assert.equal(mine.pending.walkOk, false);
  const listed = (await r.call("/sprites/list")).body;
  assert.equal(listed.pending[0].hasWalk, true);
  assert.equal(listed.pending[0].walkOk, false);
});

test("an existing viewer_sprites table gains the two columns", () => {
  const ctx = fakeCtx();
  ctx.storage.sql.exec(
    "CREATE TABLE viewer_sprites (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, username TEXT NOT NULL, display_name TEXT NOT NULL, label TEXT NOT NULL, status TEXT NOT NULL, png BLOB NOT NULL, bytes INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, ai INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, reviewed_by TEXT NOT NULL DEFAULT '', reviewed_at INTEGER NOT NULL DEFAULT 0)",
  );
  ctx.storage.sql.exec(
    "INSERT INTO viewer_sprites (id, user_id, username, display_name, label, status, png, bytes, width, height, ai, created_at) VALUES ('v-old-aaaaaa', 'u1', 'alice', 'Alice', 'Old', 'pending', X'', 0, 64, 96, 0, 1)",
  );
  new ChannelRoom(ctx, asEnv({ INTERNAL_SECRET: SECRET }));
  const cols = ctx.storage.sql
    .exec("PRAGMA table_info(viewer_sprites)")
    .toArray()
    .map((c) => c.name);
  assert.ok(cols.includes("walk"), "walk column added");
  assert.ok(cols.includes("walk_ok"), "walk_ok column added");
  const row = ctx.storage.sql.exec("SELECT walk, walk_ok FROM viewer_sprites WHERE id = 'v-old-aaaaaa'").toArray()[0];
  assert.equal(row.walk, null);
  assert.equal(row.walk_ok, 0);
});

test("an existing sprite_usage table gains the failure count, 0 on old rows", () => {
  const ctx = fakeCtx();
  ctx.storage.sql.exec(
    "CREATE TABLE sprite_usage (user_id TEXT NOT NULL, day TEXT NOT NULL, submits INTEGER NOT NULL DEFAULT 0, ai INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, day))",
  );
  ctx.storage.sql.exec(
    "INSERT INTO sprite_usage (user_id, day, submits, ai) VALUES ('u1', ?, 2, 1)",
    new Date().toISOString().slice(0, 10),
  );
  new ChannelRoom(ctx, asEnv({ INTERNAL_SECRET: SECRET }));
  // Reopening after a restore runs the same migration again and must not throw.
  new ChannelRoom(ctx, asEnv({ INTERNAL_SECRET: SECRET }));
  const row = ctx.storage.sql.exec("SELECT submits, ai, ai_failed FROM sprite_usage WHERE user_id = 'u1'").toArray()[0];
  assert.equal(row.submits, 2);
  assert.equal(row.ai, 1);
  assert.equal(row.ai_failed, 0);
});

test("sprite walks: approve without a walk flag is refused and stays pending", async () => {
  const r = room();
  const headers = { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  const raw = (path: string) => r.fetch(new Request("https://room" + path, { headers }));
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "Alice",
    label: "Walker",
    image: b64(makePng(64, 96)),
    walk: b64(makePng(512, 96)),
  });
  const id = sent.body.pending.id;
  const review = (extra: Extra = {}) =>
    r.post("/sprites/review", { id, action: "approve", actorId: "mod1", actorName: "Mod", ...extra });
  const refused = await review();
  assert.equal(refused.status, 409);
  assert.deepEqual(
    [refused.body.reason, refused.body.error],
    ["walk_unseen", "This sprite has walk frames. Reload the mod page and check them before approving."],
  );
  const badFlag = await review({ walk: "yes" });
  assert.deepEqual([badFlag.status, badFlag.body.reason], [400, "invalid_action"]);
  const row = r.sql("SELECT status, walk, walk_ok FROM viewer_sprites WHERE id = ?", id)[0];
  assert.equal(row.status, "pending");
  assert.ok(row.walk, "the walk is kept");
  assert.equal(row.walk_ok, 0);
  assert.deepEqual((await r.call("/catalog")).body, []);
  assert.equal((await raw("/asset/" + id + "_walk")).status, 404);
});

test("sprite walks: walk:false approves and drops the walk", async () => {
  const r = room();
  const headers = { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  const raw = (path: string) => r.fetch(new Request("https://room" + path, { headers }));
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "Alice",
    label: "Walker",
    image: b64(makePng(64, 96)),
    walk: b64(makePng(512, 96)),
  });
  const id = sent.body.pending.id;
  const approved = await r.post("/sprites/review", {
    id,
    action: "approve",
    walk: false,
    actorId: "mod1",
    actorName: "Mod",
  });
  assert.deepEqual([approved.status, approved.body.status], [200, "live"]);
  const row = r.sql("SELECT walk, walk_ok FROM viewer_sprites WHERE id = ?", id)[0];
  assert.equal(row.walk, null);
  assert.equal(row.walk_ok, 0);
  const entry = (await r.call("/catalog")).body[0];
  assert.equal("walk" in entry, false, "no walk in the catalog entry");
  assert.deepEqual(entry.frames, [{ x: 0, y: 0, w: 64, h: 96 }]);
  assert.equal((await raw("/asset/" + id)).status, 200);
  assert.equal((await raw("/asset/" + id + "_walk")).status, 404);
  assert.equal((await raw("/sprites/png/" + id + "_walk")).status, 404);
});

test("sprite walks: walk:true serves <id>_walk and lists it in the catalog", async () => {
  const r = room();
  const headers = { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  const raw = (path: string) => r.fetch(new Request("https://room" + path, { headers }));
  const still = makePng(64, 96),
    walk = makePng(512, 96);
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "Alice",
    label: "Walker",
    image: b64(still),
    walk: b64(walk),
  });
  const id = sent.body.pending.id;
  const approved = await r.post("/sprites/review", {
    id,
    action: "approve",
    walk: true,
    actorId: "mod1",
    actorName: "Mod",
  });
  assert.deepEqual([approved.status, approved.body.status], [200, "live"]);
  const row = r.sql("SELECT walk, walk_ok FROM viewer_sprites WHERE id = ?", id)[0];
  assert.deepEqual(Buffer.from(row.walk), walk);
  assert.equal(row.walk_ok, 1);
  const entry = (await r.call("/catalog")).body[0];
  assert.deepEqual(entry.walk, {
    url: "/api/assets/nesszerra/" + id + "_walk",
    frames: [0, 1, 2, 3].map((i) => ({ x: i * (64 + 64), y: 0, w: 64 + 64, h: 96 })),
  });
  const pub = await raw("/asset/" + id + "_walk");
  assert.deepEqual([pub.status, pub.headers.get("content-type")], [200, "image/png"]);
  assert.equal(pub.headers.get("cache-control"), "public, max-age=60");
  assert.deepEqual(Buffer.from(await pub.arrayBuffer()), walk);
  const mod = await raw("/sprites/png/" + id + "_walk");
  assert.deepEqual([mod.status, mod.headers.get("cache-control")], [200, "private, no-store"]);
  assert.deepEqual(Buffer.from(await mod.arrayBuffer()), walk);
});

test("sprite walks: pending or rejected walk is 404 in public", async () => {
  const r = room();
  const headers = { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  const raw = (path: string) => r.fetch(new Request("https://room" + path, { headers }));
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "Alice",
    label: "Walker",
    image: b64(makePng(64, 96)),
    walk: b64(makePng(512, 96)),
  });
  const id = sent.body.pending.id;
  assert.equal((await raw("/asset/" + id + "_walk")).status, 404);
  assert.equal((await raw("/sprites/png/" + id + "_walk")).status, 200, "mods see a pending walk");
  const rejected = await r.post("/sprites/review", {
    id,
    action: "reject",
    actorId: "mod1",
    actorName: "Mod",
  });
  assert.equal(rejected.status, 200);
  const row = r.sql("SELECT walk, walk_ok FROM viewer_sprites WHERE id = ?", id)[0];
  assert.equal(row.walk, null);
  assert.equal(row.walk_ok, 0);
  assert.equal((await raw("/asset/" + id + "_walk")).status, 404);
  assert.equal((await raw("/sprites/png/" + id + "_walk")).status, 404);
});

test("sprite walks: a row with walk but walk_ok 0 (old approve) has no catalog walk and 404", async () => {
  const r = room();
  const headers = { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  const raw = (path: string) => r.fetch(new Request("https://room" + path, { headers }));
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "Alice",
    label: "Walker",
    image: b64(makePng(64, 96)),
    walk: b64(makePng(512, 96)),
  });
  const id = sent.body.pending.id;
  r.sql("UPDATE viewer_sprites SET status = 'live', reviewed_by = 'old', reviewed_at = 1 WHERE id = ?", id);
  const entry = (await r.call("/catalog")).body[0];
  assert.equal("walk" in entry, false, "an old approve leaves no catalog walk");
  assert.equal((await raw("/asset/" + id + "_walk")).status, 404);
  assert.equal((await raw("/asset/" + id)).status, 200);
  r.sql("UPDATE viewer_sprites SET walk_ok = 1 WHERE id = ?", id);
  const gated = (await r.call("/catalog")).body[0];
  assert.ok(gated.walk, "walk_ok 1 is what exposes the walk");
  assert.equal((await raw("/asset/" + id + "_walk")).status, 200);
});

test("sprite walks: approving the replaced id is 404", async () => {
  const r = room();
  const headers = { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  const raw = (path: string) => r.fetch(new Request("https://room" + path, { headers }));
  const send = (label: string) =>
    r.post("/sprites", {
      userId: "u1",
      username: "alice",
      displayName: "Alice",
      label,
      image: b64(makePng(64, 96)),
      walk: b64(makePng(512, 96)),
    });
  const first = await send("First"),
    second = await send("Second");
  const id1 = first.body.pending.id,
    id2 = second.body.pending.id;
  assert.notEqual(id1, id2);
  const stale = await r.post("/sprites/review", {
    id: id1,
    action: "approve",
    walk: true,
    actorId: "mod1",
    actorName: "Mod",
  });
  assert.deepEqual([stale.status, stale.body.reason], [404, "not_found"]);
  assert.deepEqual(
    r.sql("SELECT id, status FROM viewer_sprites").map((row) => [row.id, row.status]),
    [[id2, "pending"]],
  );
  const fresh = await r.post("/sprites/review", {
    id: id2,
    action: "approve",
    walk: true,
    actorId: "mod1",
    actorName: "Mod",
  });
  assert.equal(fresh.status, 200);
  assert.equal((await raw("/asset/" + id1 + "_walk")).status, 404);
  assert.equal((await raw("/asset/" + id2 + "_walk")).status, 200);
});

test("sprite walks: remove and withdraw leave nothing", async () => {
  const r = room();
  const headers = { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" };
  const raw = (path: string) => r.fetch(new Request("https://room" + path, { headers }));
  const send = (label: string) =>
    r.post("/sprites", {
      userId: "u1",
      username: "alice",
      displayName: "Alice",
      label,
      image: b64(makePng(64, 96)),
      walk: b64(makePng(512, 96)),
    });
  const review = (id: string, action: string) =>
    r.post("/sprites/review", { id, action, walk: true, actorId: "mod1", actorName: "Mod" });
  const live1 = (await send("Live One")).body.pending.id;
  assert.equal((await review(live1, "approve")).status, 200);
  assert.equal((await raw("/asset/" + live1 + "_walk")).status, 200);
  const waiting = (await send("Waiting")).body.pending.id;
  assert.equal((await r.call("/sprites/mine?kind=pending&userId=u1", { method: "DELETE" })).body.ok, true);
  assert.equal((await raw("/asset/" + waiting + "_walk")).status, 404);
  assert.equal((await raw("/sprites/png/" + waiting + "_walk")).status, 404);
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM viewer_sprites WHERE id = ?", waiting)[0].n, 0);
  assert.equal(
    (await raw("/asset/" + live1 + "_walk")).status,
    200,
    "withdrawing the waiting sprite leaves live alone",
  );
  const live2 = (await send("Live Two")).body.pending.id;
  assert.equal((await review(live2, "approve")).status, 200);
  assert.equal((await raw("/asset/" + live1 + "_walk")).status, 404, "a replacement drops the old walk");
  assert.equal((await raw("/sprites/png/" + live1 + "_walk")).status, 404);
  assert.equal((await raw("/asset/" + live2 + "_walk")).status, 200);
  assert.equal((await review(live2, "remove")).status, 200);
  assert.equal((await raw("/asset/" + live2 + "_walk")).status, 404);
  assert.equal((await raw("/sprites/png/" + live2 + "_walk")).status, 404);
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM viewer_sprites WHERE id = ?", live2)[0].n, 0);
});

test("dev-sprite (test site): a bot's sprite is checked, approved, worn and in the catalog; DELETE removes it; bots only", async () => {
  const off = room();
  const bot = { userId: "testbot:a", username: "testbot_a", displayName: "testbot_a" };
  const seed = { ...bot, label: "Knight", image: b64(makePng(32, 48)) };
  // Off the test site (no DEV_TOOLS_TOKEN): the route doesn't exist, and nothing is stored.
  assert.equal((await off.post("/dev-sprite", seed)).status, 404);
  assert.equal((await off.call("/dev-sprite?userId=testbot:a", { method: "DELETE" })).status, 404);
  assert.equal(off.sql("SELECT COUNT(*) AS n FROM viewer_sprites")[0].n, 0);

  const r = room(DEV);
  await r.save("testbot:a", "testbot_a");
  const ws = r.live();
  const made = await r.post("/dev-sprite", seed);
  assert.equal(made.status, 201);
  const { id, status, worn, url } = made.body;
  assert.match(id, /^v-knight-[0-9a-f]{6}$/);
  assert.deepEqual([status, worn, url], ["live", true, "/api/assets/nesszerra/" + id]);
  const row = r.sql("SELECT user_id, username, status, reviewed_by, width, height FROM viewer_sprites")[0];
  assert.deepEqual(
    [row.user_id, row.username, row.status, row.reviewed_by, row.width, row.height],
    ["testbot:a", "testbot_a", "live", "devtools", 32, 48],
  );
  // The same catalog entry and public PNG a mod's approval gives, worn by the bot on its fighter and on stage.
  const entry = (await r.call("/catalog")).body[0];
  assert.deepEqual(
    [entry.id, entry.owner, entry.source, entry.license],
    [id, "testbot:a", "viewer", "Uploaded by testbot_a"],
  );
  const asset = await r.fetch(
    new Request("https://room/asset/" + id, { headers: { "X-Mini-Internal": SECRET, "X-Mini-Channel": "nesszerra" } }),
  );
  assert.deepEqual([asset.status, asset.headers.get("content-type")], [200, "image/png"]);
  assert.deepEqual([(await r.profile("testbot:a")).avatar, r.player("testbot:a").avatar], [id, id]);
  r.flushLive();
  assert.ok(ws.sent.length > 0, "the stage was broadcast");
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM sprite_usage")[0].n, 0, "no daily send counted");

  // The viewer checks still apply, and only the devtools bots may own one.
  for (const [body, reason] of [
    [{ ...seed, image: b64(makePng(129, 64)) }, "image_dimensions"],
    [{ ...seed, image: b64(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])) }, "not_png"],
    [{ ...seed, label: "  " }, "invalid_label"],
    [{ ...seed, userId: "12345", username: "alice" }, "not_a_bot"],
    [{ ...seed, userId: "testbot:a", username: "testbot_b" }, "not_a_bot"],
  ] satisfies [Extra, string][])
    assert.equal((await r.post("/dev-sprite", body)).body.reason, reason, reason);
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM viewer_sprites")[0].n, 1, "a refused seed stores nothing");

  // A second seed replaces the first everywhere, as a second approval does.
  const id2 = (await r.post("/dev-sprite", { ...seed, label: "Mage" })).body.id;
  assert.deepEqual(
    (await r.call("/catalog")).body.map((e: { id: string }) => e.id),
    [id2],
  );
  // A bot with no saved fighter: catalog only.
  const b = await r.post("/dev-sprite", { ...seed, userId: "testbot:b", username: "testbot_b", label: "Rogue" });
  assert.deepEqual([b.status, b.body.worn], [201, false]);

  // DELETE (scripts/devtools.ts clean): the bot's sprite is gone and its fighter is back on the default character.
  const del = (userId: string) => r.call("/dev-sprite?userId=" + encodeURIComponent(userId), { method: "DELETE" });
  assert.deepEqual((await del("testbot:a")).body, { ok: true, userId: "testbot:a", removed: [id2] });
  assert.deepEqual([(await r.profile("testbot:a")).avatar, r.player("testbot:a").avatar], ["player", "player"]);
  assert.deepEqual((await del("testbot:a")).body.removed, []);
  assert.equal((await del("12345")).body.reason, "not_a_bot");
  assert.deepEqual((await del("testbot:b")).body.removed, [b.body.id]);
  assert.deepEqual((await r.call("/catalog")).body, []);
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM viewer_sprites")[0].n, 0);
});

test("dev-sprite (test site): a seed at the channel's approved-sprite cap is refused and leaves no row", async () => {
  const r = room(DEV);
  await r.save("testbot:a", "testbot_a");
  const max = SPRITE_LIMITS.maxLive;
  r.sql(
    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) INSERT INTO viewer_sprites (id, user_id, username, display_name, label, status, png, bytes, width, height, ai, created_at) SELECT 'v-seed-' || i, 's' || i, 's' || i, 'S', 'Seed', 'live', X'', 0, 64, 96, 0, i FROM n",
    max,
  );
  const seed = { userId: "testbot:a", username: "testbot_a", displayName: "testbot_a", label: "Knight" };
  const out = await r.post("/dev-sprite", { ...seed, image: b64(makePng(32, 48)) });
  assert.deepEqual(
    [out.status, out.body.reason, out.body.error],
    [409, "live_limit", `This channel has ${max} approved sprites; remove one first`],
  );
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM viewer_sprites WHERE user_id = 'testbot:a'")[0].n, 0, "no row left");
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM viewer_sprites WHERE status = 'live'")[0].n, max);
  assert.equal((await r.profile("testbot:a")).avatar, "player", "the bot wears nothing new");
});

test("viewer sprites: AI redraws per viewer and per channel each day, refunded when the model fails", async () => {
  const r = room();
  const take = (userId: string) => r.post("/sprites/ai", { userId, op: "take" });
  assert.deepEqual((await take("u1")).body, { ok: true, left: 2 });
  await take("u1");
  await take("u1");
  const over = await take("u1");
  assert.deepEqual([over.status, over.body.reason], [429, "ai_daily_limit"]);
  await r.post("/sprites/ai", { userId: "u1", op: "refund" });
  assert.equal((await take("u1")).body.left, 0);
  // The channel cap: other viewers' redraws count toward it.
  r.sql("INSERT INTO sprite_usage (user_id, day, ai) VALUES ('many', ?, 57)", new Date().toISOString().slice(0, 10));
  assert.equal((await take("u2")).body.reason, "ai_channel_limit");
  assert.equal((await r.call("/sprites/mine?userId=u2")).body.aiLeft, 0);
});

test("viewer sprites: 3 failed AI redraws stop that viewer until the next UTC day", async () => {
  const r = room();
  const take = (userId: string) => r.post("/sprites/ai", { userId, op: "take" });
  const failed = (userId: string) => r.post("/sprites/ai", { userId, op: "refund", failed: true });
  for (let i = 0; i < 2; i++) {
    assert.equal((await take("u1")).status, 200);
    assert.deepEqual((await failed("u1")).body, { ok: true, blocked: false });
  }
  assert.equal((await r.call("/sprites/mine?userId=u1")).body.aiLeft, 3);
  await take("u1");
  assert.deepEqual((await failed("u1")).body, { ok: true, blocked: true });
  const over = await take("u1");
  assert.deepEqual([over.status, over.body.reason], [429, "ai_failed_limit"]);
  assert.equal(over.body.error, "AI redraw failed 3 times today. Try again tomorrow, or use the pixel version.");
  const mine = (await r.call("/sprites/mine?userId=u1")).body;
  assert.equal(mine.aiLeft, 0);
  assert.equal(mine.submitsLeft, 6);
  assert.equal((await take("u2")).status, 200, "another viewer can still take");
  // Plain refunds never raise the failure count.
  await take("u3");
  await r.post("/sprites/ai", { userId: "u3", op: "refund" });
  assert.deepEqual(r.sql("SELECT ai_failed FROM sprite_usage WHERE user_id = 'u3'"), [{ ai_failed: 0 }]);
  // One successful take, then 3 failures: the tries left don't help.
  await take("u4");
  for (let i = 0; i < 3; i++) await failed("u4");
  assert.equal((await take("u4")).body.reason, "ai_failed_limit");
  // The next UTC day starts clean.
  r.sql("UPDATE sprite_usage SET day = '2020-01-01'");
  assert.deepEqual((await take("u1")).body, { ok: true, left: 2 });
});

test("legendary pets: 4 stats rolled at purchase, one free reroll to a new set, refused mid-duel", async () => {
  const r = room({}, { quick: true });
  await r.connectChat();
  await r.saveAll("alice", "bob");
  await r.admin("giftDollars", { username: "alice", amount: 2000 });
  const refused = async (userId: string, id: string) =>
    (({ status, body }) => [status, body.error])(await r.shop(userId, "reroll", id));
  const bought = (await r.shop("u1", "pet", "dragon")).body;
  const roll: string[] = bought.owned.rolls.dragon;
  assert.equal(roll.length, 4);
  assert.equal(new Set(roll).size, 4, "4 different stats");
  const ordered = ["power", "guard", "luck", "crit", "dodge", "counter", "vitality"].filter((s) => roll.includes(s));
  assert.deepEqual(roll, ordered, "in STATS order");
  assert.deepEqual(bought.owned.rerolled, []);
  const saved = (await r.save("u1", "alice", { pet: "dragon" })).body.profile;
  assert.deepEqual(saved.petBoost, fullStats(Object.fromEntries(roll.map((s) => [s, 1]))));
  // Not a legendary, or not owned: nothing to reroll.
  assert.deepEqual(await refused("u2", "dragon"), [400, "unknown_item"]);
  await r.shop("u1", "pet", "fox");
  assert.deepEqual(await refused("u1", "fox"), [400, "unknown_item"]);
  // An open challenge with the dragon out blocks the reroll.
  const challenge = await r.chat("u1", "alice", "!fight @bob");
  assert.equal(challenge.status, 200);
  assert.deepEqual(await refused("u1", "dragon"), [409, "in_duel"]);
  await r.admin("cancelDuel", { duelId: must(r.state().duels[0]).id });
  const again = (await r.shop("u1", "reroll", "dragon")).body;
  assert.equal(again.ok, true, again.error);
  assert.notDeepEqual(again.owned.rolls.dragon, roll, "a reroll never gives the same set");
  assert.deepEqual(again.owned.rerolled, ["dragon"]);
  const rerolled = fullStats(Object.fromEntries(again.owned.rolls.dragon.map((s: string) => [s, 1])));
  assert.deepEqual(r.player("u1").petBoost, rerolled, "the fighter on stage takes the new roll");
  assert.deepEqual(await refused("u1", "dragon"), [409, "rerolled"]);
});

test("legendary pets bought before rolls get one when the room starts", async () => {
  const r = room();
  await r.save("u1", "alice");
  const pets = "('u1', 'pet', 'phoenix', 900, 1), ('u1', 'pet', 'fox', 60, 2)";
  r.sql("INSERT INTO owned_items (user_id, kind, item_id, price, bought_at) VALUES " + pets);
  new ChannelRoom(r.ctx, asEnv({ INTERNAL_SECRET: SECRET }));
  const rows = Object.fromEntries(r.sql("SELECT item_id, roll FROM owned_items").map((x) => [x.item_id, x.roll]));
  assert.equal(rows.fox, "", "only legendaries roll");
  assert.equal(String(rows.phoenix).split(",").length, 4);
});

test("the room start finds unrolled pets through owned_items_unrolled, with no scan of owned_items", () => {
  const r = room();
  const sql = r.ctx.storage.sql;
  const exec = sql.exec;
  const reads: { query: string; params: unknown[] }[] = [];
  sql.exec = ((query: string, ...params: unknown[]) => {
    if (query.startsWith("SELECT user_id, item_id FROM owned_items")) reads.push({ query, params });
    return exec(query, ...params);
  }) as typeof exec; // exec's overloads reject a plain rest-args wrapper; the cast keeps its signature
  new ChannelRoom(r.ctx, asEnv({ INTERNAL_SECRET: SECRET }));
  sql.exec = exec;
  const read = must(reads[0]);
  const plan = exec("EXPLAIN QUERY PLAN " + read.query, ...read.params)
    .toArray()
    .map((row: Loose) => String(row.detail));
  assert.ok(
    plan.includes("SEARCH owned_items USING INDEX owned_items_unrolled (item_id=?)"),
    "plan uses the index: " + plan.join(" | "),
  );
  assert.ok(
    !plan.some((line) => line.startsWith("SCAN owned_items")),
    "plan scans no owned_items: " + plan.join(" | "),
  );
});

test("unrolled legendaries get four stats at room start; other pets keep theirs", () => {
  const r = room();
  r.sql(
    "INSERT INTO custom_pets (id, label, tier, stat, stat2, png, bytes, width, height, created_by, created_at) VALUES " +
      "('cp-leg', 'Leg', 'legendary', 'power', '', x'00', 1, 1, 1, 'u1', 1), " +
      "('cp-rare', 'Rare', 'rare', 'luck', '', x'00', 1, 1, 1, 'u1', 1)",
  );
  r.sql(
    "INSERT INTO owned_items (user_id, kind, item_id, price, bought_at, roll) VALUES " +
      "('u1', 'pet', 'phoenix', 900, 1, ''), " +
      "('u1', 'pet', 'cp-leg', 500, 2, ''), " +
      "('u1', 'pet', 'cp-rare', 300, 3, ''), " +
      "('u1', 'pet', 'fox', 60, 4, ''), " +
      "('u2', 'pet', 'phoenix', 900, 5, 'crit,dodge,luck,vitality')",
  );
  new ChannelRoom(r.ctx, asEnv({ INTERNAL_SECRET: SECRET }));
  const roll = (user: string, item: string) =>
    must(r.sql("SELECT roll FROM owned_items WHERE user_id = ? AND item_id = ?", user, item)[0]).roll;
  assert.equal(String(roll("u1", "phoenix")).split(",").length, 4, "built-in legendary");
  assert.equal(String(roll("u1", "cp-leg")).split(",").length, 4, "custom legendary");
  assert.equal(roll("u1", "cp-rare"), "", "custom non-legendary");
  assert.equal(roll("u1", "fox"), "", "built-in non-legendary");
  assert.equal(roll("u2", "phoenix"), "crit,dodge,luck,vitality", "a rolled legendary keeps its exact roll");
});

test("a refused unrolled-pet index is logged; the room still starts and rolls legendaries", (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const r = room();
  r.sql("DROP INDEX owned_items_unrolled");
  const sql = r.ctx.storage.sql;
  const exec = sql.exec;
  sql.exec = ((query: string, ...params: unknown[]) => {
    if (query.includes("owned_items_unrolled")) throw new Error("rows written limit");
    return exec(query, ...params);
  }) as typeof exec; // exec's overloads reject a plain rest-args wrapper; the cast keeps its signature
  r.sql("INSERT INTO owned_items (user_id, kind, item_id, price, bought_at) VALUES ('u1', 'pet', 'phoenix', 900, 1)");
  new ChannelRoom(r.ctx, asEnv({ INTERNAL_SECRET: SECRET }));
  sql.exec = exec;
  assert.equal(String(r.sql("SELECT roll FROM owned_items WHERE user_id = 'u1'")[0]?.roll).split(",").length, 4);
  assert.equal(r.sql("SELECT 1 FROM sqlite_master WHERE name = 'owned_items_unrolled'").length, 0);
  assert.ok(
    errors.mock.calls.some((c) => /unrolled pet index not built.*rows written limit/.test(String(c.arguments[0]))),
    "the refusal is logged",
  );
});

test("custom pet deletes find owned_items through owned_items_pet_item, and still strip rows, profiles and builds", async () => {
  const r = room({}, { quick: true });
  await r.saveAll("alice", "bob");
  const upload = async () =>
    (
      await r.post("/pets", {
        label: "Blob",
        tier: "epic",
        stat: "luck",
        stat2: "guard",
        createdBy: "mod1",
        image: b64(makePng(32, 32)),
      })
    ).body.item.id as string; // upload reply body is loosely typed; the pet test above checks the id shape
  const id = await upload();
  // Two owners bought it, one wears it in a pack, and another kind happens to share the id text.
  r.sql(
    "INSERT INTO owned_items (user_id, kind, item_id, price, bought_at) VALUES ('u1', 'pet', ?, 140, 1), ('u2', 'pet', ?, 140, 2), ('u1', 'hat', ?, 10, 3)",
    id,
    id,
    id,
  );
  r.sql("UPDATE profiles SET pet = ?, more_pets = ? WHERE user_id = 'u1'", id, "fox," + id);
  r.sql(
    "UPDATE builds SET data = ? WHERE user_id = 'u1' AND slot = 0",
    JSON.stringify({
      stats: {},
      pet: id,
      morePets: ["fox", id],
      petSpots: ["behind", "front", "shoulder"],
      avatar: "player",
    }),
  );
  const sql = r.ctx.storage.sql;
  const exec = sql.exec;
  const deletes: string[] = [];
  sql.exec = ((query: string, ...params: unknown[]) => {
    if (query.startsWith("DELETE FROM owned_items")) deletes.push(query);
    return exec(query, ...params);
  }) as typeof exec; // exec's overloads reject a plain rest-args wrapper; the cast keeps its signature
  const res = await r.call("/pets/" + id, { method: "DELETE" });
  sql.exec = exec;
  assert.equal(res.body.ok, true);
  const query = must(deletes[0]);
  const plan = exec("EXPLAIN QUERY PLAN " + query, id)
    .toArray()
    .map((row: Loose) => String(row.detail));
  assert.ok(
    plan.some((line) => /^SEARCH owned_items USING (COVERING )?INDEX owned_items_pet_item \(item_id=\?\)/.test(line)),
    "plan uses the index: " + plan.join(" | "),
  );
  assert.ok(
    !plan.some((line) => line.startsWith("SCAN owned_items")),
    "plan scans no owned_items: " + plan.join(" | "),
  );
  // Pet rows go; the hat row with the same item_id stays.
  assert.deepEqual(r.sql("SELECT user_id, kind FROM owned_items WHERE item_id = ?", id), [
    { user_id: "u1", kind: "hat" },
  ]);
  // Profile pack closes the gap; the build drops the pet too.
  const profile = must(r.sql("SELECT pet, more_pets FROM profiles WHERE user_id = 'u1'")[0]);
  assert.deepEqual([profile.pet, profile.more_pets], ["fox", ""]);
  const build = JSON.parse(String(must(r.sql("SELECT data FROM builds WHERE user_id = 'u1' AND slot = 0")[0]).data));
  assert.deepEqual([build.pet, build.morePets], ["fox", []]);
});

test("a refused pet-item index is logged; the room still starts and custom pet deletes still work", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const r = room({}, { quick: true });
  await r.saveAll("alice", "bob");
  r.sql("DROP INDEX owned_items_pet_item");
  const sql = r.ctx.storage.sql;
  const exec = sql.exec;
  sql.exec = ((query: string, ...params: unknown[]) => {
    if (query.includes("owned_items_pet_item")) throw new Error("rows written limit");
    return exec(query, ...params);
  }) as typeof exec; // exec's overloads reject a plain rest-args wrapper; the cast keeps its signature
  new ChannelRoom(r.ctx, asEnv({ INTERNAL_SECRET: SECRET }));
  sql.exec = exec;
  assert.equal(r.sql("SELECT 1 FROM sqlite_master WHERE name = 'owned_items_pet_item'").length, 0);
  assert.ok(
    errors.mock.calls.some((c) => /pet item index not built.*rows written limit/.test(String(c.arguments[0]))),
    "the refusal is logged",
  );
  const upload = async () =>
    (
      await r.post("/pets", {
        label: "Blob",
        tier: "epic",
        stat: "luck",
        stat2: "guard",
        createdBy: "mod1",
        image: b64(makePng(32, 32)),
      })
    ).body.item.id as string; // upload reply body is loosely typed; the pet test above checks the id shape
  const id = await upload();
  r.sql("INSERT INTO owned_items (user_id, kind, item_id, price, bought_at) VALUES ('u1', 'pet', ?, 140, 1)", id);
  assert.equal((await r.call("/pets/" + id, { method: "DELETE" })).body.ok, true);
  assert.equal(r.sql("SELECT 1 FROM owned_items WHERE item_id = ?", id).length, 0);
});

test("saved upgrades keep working while !stats answers a retired notice", async () => {
  const r = await benchRoom({}, { quick: true });
  await r.saveAll("alice", "bob");
  // Ten wins, in the database and in the live game state (duels keep the two in step).
  r.sql("UPDATE profiles SET wins = 10 WHERE user_id = 'u1'");
  r.edit((s) => (must(s.players.find((p) => p.userId === "u1")).wins = 10));
  const saved = await r.save("u1", "alice", { stats: { power: 2, vitality: 3 } });
  assert.equal(saved.status, 200, saved.body.error);
  assert.equal(r.sql("SELECT vitality FROM profiles WHERE user_id = 'u1'")[0]?.vitality, 3);
  const profile = await r.profile("u1");
  assert.deepEqual([profile.stats.power, profile.stats.vitality, profile.upgrades.points], [2, 3, 10]);
  assert.equal((await r.profile("u2")).upgrades.points, 0);
  assert.equal((await r.cfg({ pairRankedPerStream: 5 })).status, 200);
  const notice = `!stats is retired. See your fighter on ${SITE}`;
  assert.equal(await r.line("u1", "alice", "!stats @nobody"), notice);
});

test("!resetpair @a @b: mods start a pair's ranked count for this stream over; the mod page does the same", async () => {
  const r = await botRoom({}, "alice", "bob", "cara");
  const plays = (pair: string, n: number) => Array.from({ length: n }, (_, i) => ({ pair, at: 1 + i, stream: "" }));
  const seed = () =>
    r.edit((s) => {
      s.config.pairRankedPerStream = 5;
      s.pairPlays = [...plays("u1:u2", 5), ...plays("u1:u3", 2)];
    });
  const mod = (text: string) => r.line("u9", "modmia", text, { mod: true });
  seed();
  assert.match(await r.line("u1", "alice", "!resetpair @alice @bob"), /only the broadcaster or a mod/i);
  assert.equal(r.state().pairPlays.length, 7, "a viewer changes nothing");
  assert.equal(await mod("!resetpair @Alice @bob"), "Ranked duels reset for alice and bob: 5 left this stream.");
  const pairsLeft = r.state().pairPlays.map((p) => p.pair);
  assert.deepEqual(pairsLeft, ["u1:u3", "u1:u3"], "only that pair's count is cleared");
  assert.equal(await mod("!resetpair @alice @nobody"), "@nobody has no saved fighter on this channel.");
  assert.match(await mod("!resetpair @alice"), /!resetpair @name @name/);
  assert.match(await mod("!resetpair @bob @bob"), /two different fighters/);
  seed();
  const page = await r.admin("resetPair", { a: "@BOB", b: "alice" });
  assert.deepEqual([page.status, page.body.ok, page.body.left], [200, true, 5]);
  assert.equal(r.state().pairPlays.length, 2);
  const missing = await r.admin("resetPair", { a: "bob", b: "zed" });
  assert.deepEqual([missing.status, missing.body.error], [404, "profile_not_found"]);
});

test("!charac: mods list, approve (with a rename), reject and remove viewer characters from chat, as on the mod page", async () => {
  const r = await botRoom({}, "alice", "bob");
  const send = (userId: string, username: string, label: string) =>
    r.post("/sprites", { userId, username, displayName: username, label, image: b64(makePng(64, 96)) });
  const mod = (text: string) => r.line("u9", "modmia", text, { mod: true });
  const status = (userId: string) =>
    r.sql("SELECT status, label FROM viewer_sprites WHERE user_id = ? ORDER BY created_at DESC", userId)[0];
  assert.equal(await mod("!charac"), "No characters waiting.");
  const id1 = (await send("u1", "alice", "Knight")).body.pending.id;
  const id7 = (await send("u7", "zed", "Ghost")).body.pending.id;
  for (const id of [id1, id7]) await r.call("/sprites/png/" + id); // a mod opens both on the mod page
  r.sql("UPDATE viewer_sprites SET created_at = 1"); // both sent in one millisecond: still listed in send order

  assert.match(await r.line("u2", "bob", "!charac approve @alice"), /only the broadcaster or a mod/i);
  assert.equal(status("u1").status, "pending", "a viewer changes nothing");
  assert.equal(await mod("!charac"), "2 waiting: @alice, @zed", "logins only, not the unchecked names");
  assert.match(await mod("!charac approve"), /!charac approve\|reject\|remove @name/);
  assert.match(await mod("!charac ban @alice"), /!charac approve\|reject\|remove @name/);
  assert.equal(await mod("!charac approve @bob"), "@bob has no character waiting.");
  assert.equal(await mod("!charac approve @alice " + "x".repeat(25)), "Character names are 1-24 characters.");
  assert.equal(status("u1").status, "pending", "a bad rename approves nothing");

  // Approve with a two-word rename: on the saved fighter and on stage, like the mod page's approve.
  const ws = r.live();
  assert.equal(
    await mod("!charac approve @Alice  Iron   Knight"),
    "Approved @alice's Iron Knight; it's on their fighter now.",
  );
  assert.deepEqual(status("u1"), { status: "live", label: "Iron Knight" });
  assert.deepEqual([(await r.profile("u1")).avatar, r.player("u1").avatar], [id1, id1]);
  r.flushLive(); // the snapshot would go out LIVE_FLUSH_MS later
  assert.ok(ws.sent.length > 0, "the overlay hears the new look");
  assert.equal(await mod("!charac approve @alice"), "@alice has no character waiting.");
  // zed has no saved fighter: approved, but nothing to wear it yet.
  assert.equal(await mod("!charac approve @zed"), "Approved @zed's character; they can pick it on their fighter page.");

  const id2 = (await send("u2", "bob", "Slime")).body.pending.id;
  assert.equal(await mod("!charac reject bob"), "Rejected @bob's character.");
  assert.equal(status("u2").status, "rejected");
  assert.equal(
    (await r.post("/sprites/review", { id: id2, action: "approve", actorId: "m", actorName: "M" })).status,
    404,
  );
  assert.equal(await mod("!charac remove @bob"), "@bob has no approved character.");
  assert.equal(await mod("!charac remove @alice"), "Removed @alice's character; they're back to the default.");
  assert.deepEqual([(await r.profile("u1")).avatar, r.player("u1").avatar], ["player", "player"]);
  assert.equal(status("u1"), undefined);
  assert.equal(await mod("!charac"), "No characters waiting.");
});

test("!charac approve points to the mod page for a walk sprite; reject still works", async () => {
  const r = await botRoom({}, "alice");
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "alice",
    displayName: "alice",
    label: "Walker",
    image: b64(makePng(64, 96)),
    walk: b64(makePng(512, 96)),
  });
  const id = sent.body.pending.id;
  const mod = (text: string) => r.line("u9", "modmia", text, { mod: true });
  const reply = await mod("!charac approve @alice");
  assert.equal(reply, "@alice's character has a walk. Check and approve it on the mod page's Characters tab.");
  assert.ok(reply.length < 480, `${reply.length} characters`);
  const row = r.sql("SELECT status, walk FROM viewer_sprites WHERE id = ?", id)[0];
  assert.equal(row.status, "pending");
  assert.ok(row.walk, "the walk is kept");
  assert.equal(await mod("!charac reject @alice"), "Rejected @alice's character.");
  const after = r.sql("SELECT status, walk FROM viewer_sprites WHERE id = ?", id)[0];
  assert.equal(after.status, "rejected");
  assert.equal(after.walk, null);
});

test("!charac approve: the channel's approved-sprite limit holds in chat too", async () => {
  const r = await botRoom({}, "bob");
  const sent = await r.post("/sprites", {
    userId: "u1",
    username: "bob",
    displayName: "Bob",
    label: "Slime",
    image: b64(makePng(64, 96)),
  });
  await r.call("/sprites/png/" + sent.body.pending.id);
  r.sql(
    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300) INSERT INTO viewer_sprites (id, user_id, username, display_name, label, status, png, bytes, width, height, ai, created_at) SELECT 'v-seed-' || i, 's' || i, 's' || i, 'S', 'Seed', 'live', X'', 0, 64, 96, 0, i FROM n",
  );
  const line = await r.line("u9", "modmia", "!charac approve @bob", { mod: true });
  assert.equal(line, "This channel has 300 approved characters; remove one first.");
  assert.equal(r.sql("SELECT status FROM viewer_sprites WHERE user_id = 'u1'")[0].status, "pending");
});

test("!charac list: capped to one chat line with a count of the rest", async () => {
  const r = await botRoom({}, "alice");
  for (let i = 0; i < 40; i++)
    await r.post("/sprites", {
      userId: "w" + i,
      username: "waitingviewer" + String(i).padStart(2, "0"),
      displayName: "W",
      label: "Thing",
      image: b64(makePng(64, 96)),
    });
  const line = await r.line("u9", "modmia", "!charac", { mod: true });
  assert.match(line, /^40 waiting: @waitingviewer\d\d, .* \+\d+ more$/);
  assert.ok(line.length <= 480, String(line.length));
});

test("legendary rolls: 4 different stats in STATS order, never the set it replaces; stored text parses back", () => {
  let i = 0;
  const seq = (values: number[]) => () => must(values[i++ % values.length]);
  // always the first stat left in the pool
  assert.deepEqual(rollLegendary(seq([0])), ["power", "guard", "luck", "crit"]);
  i = 0;
  // the same draw again is refused; the next draw (last stat each time) wins
  const last = rollLegendary(seq([0, 0, 0, 0, 0.99, 0.99, 0.99, 0.99]), ["power", "guard", "luck", "crit"]);
  assert.deepEqual(last, ["crit", "dodge", "counter", "vitality"]);
  for (let n = 0; n < 50; n++) {
    const roll = rollLegendary();
    assert.equal(new Set(roll).size, 4);
    assert.deepEqual(parseRoll(roll.join(",")), roll);
  }
  for (const [text, roll, why] of [
    ["vitality,crit,dodge,luck", ["luck", "crit", "dodge", "vitality"], "sorted into STATS order"],
    ["crit,dodge,luck", [], "3 stats is no roll"],
    ["crit,dodge,luck,speed", [], "an unknown stat is no roll"],
    ["", [], "empty"],
  ] satisfies [string, string[], string][])
    assert.deepEqual(parseRoll(text), roll, why);
  const rolled = petOf("dragon", "", "crit,dodge,luck,vitality")?.boost;
  assert.deepEqual(rolled, fullStats({ luck: 1, crit: 1, dodge: 1, vitality: 1 }));
  assert.deepEqual(petOf("dragon")?.boost, fullStats({}), "an unrolled legendary boosts nothing");
  // the boost ceiling is a full pack of 3 rare pets, not one pet (server/pets.ts MAX_BOOST)
  assert.deepEqual(cleanBoost({ vitality: 1, counter: 9, crit: "x" }), fullStats({ vitality: 1, counter: 6 }));
});
