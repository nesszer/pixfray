// The looks push: a compact shape (empty fields left out) equal to the full saved look, small and large flushes.
import test from "node:test";
import assert from "node:assert/strict";
import { hiddenResults, shownProfile } from "../server/game.ts";
import { normalizeProfileRow, PROFILE_COLUMNS, savedLook } from "../server/room-shared.ts";
import { room } from "./channel-room.ts";
import { fullStats } from "./fakes.ts";
import type { Loose } from "./fakes.ts";

const compact = (look: Loose) =>
  Object.fromEntries(
    Object.entries(look).filter(([, value]) => value !== "" && !(Array.isArray(value) && value.length === 0)),
  );

test("looks push: compact pushed looks equal the full saved look without its empty fields, small and large flushes", () => {
  const r = room();
  const sql = r.sql.bind(r);
  // Catalog: a legendary and a rare upload; a row naming a deleted upload drops out.
  const addPet = (id: string, tier: string, stat: string, stat2: string) =>
    sql(
      "INSERT INTO custom_pets (id,label,tier,stat,stat2,png,bytes,width,height,created_by,created_at) VALUES (?,?,?,?,?,?,1,1,1,'u1',1)",
      id,
      id,
      tier,
      stat,
      stat2,
      new Uint8Array([1]),
    );
  addPet("p-legend", "legendary", "power", "luck");
  addPet("p-rare", "rare", "guard", "");
  const pets = ["fox", "owl", "wolf", "p-legend", "p-rare", "dragon", "p-gone", ""];
  const cosmetics = ["", "crimson", "", "gold", "", "cape", "", "flames", "", "fireworks", "", "gg", "", "legend"];
  const N = 125;
  sql("BEGIN");
  for (let i = 0; i < N; i++) {
    const uid = `u${i}`;
    const login = `fighter${i}`;
    const pet = pets[i % pets.length] ?? "";
    // Duplicate followers, deleted ids and bad spots appear on purpose.
    const more = i % 3 === 0 ? "owl,owl" : i % 3 === 1 ? "p-rare,p-gone" : "";
    const spots = i % 4 === 0 ? "front,bad" : i % 4 === 1 ? "head,head" : "";
    sql(
      "INSERT INTO profiles (user_id,username,display_name,avatar,color,default_ability,elo,wins,losses,last_seen,power,guard,luck,crit,dodge,counter,vitality,hat,bonus_points,checkins,streak,loss_streak,dollars,style_dollars,pet,more_pets,pet_spots,recolor,pet_color,accessory,trail,win_effect,taunt,title,build) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      uid,
      login,
      i % 7 === 0 ? "" : `Fighter ${i}`,
      i % 5 === 0 ? "" : "player",
      i % 6 === 0 ? "" : "#123456",
      "strike",
      900 + (i % 300),
      i % 20,
      i % 10,
      1000 + i,
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      i % 4 === 0 ? "tophat" : "",
      0,
      0,
      0,
      0,
      0,
      0,
      pet,
      more,
      spots,
      cosmetics[(i * 2) % cosmetics.length] ?? "",
      "",
      cosmetics[(i * 2 + 3) % cosmetics.length] ?? "",
      "",
      "",
      "",
      "",
      0,
    );
    if (pet.startsWith("p-") && pet !== "p-gone")
      sql(
        "INSERT OR REPLACE INTO owned_items (user_id,kind,item_id,price,bought_at,roll) VALUES (?,?,?,?,?,?)",
        uid,
        "pet",
        pet,
        10,
        1,
        "power,luck,crit,vitality",
      );
    if (more.includes("p-rare"))
      sql(
        "INSERT OR REPLACE INTO owned_items (user_id,kind,item_id,price,bought_at,roll) VALUES (?,?,?,?,?,?)",
        uid,
        "pet",
        "p-rare",
        10,
        1,
        "",
      );
  }
  sql("COMMIT");
  // u0..u9 are on stage (skipped by pushes); a completed duel hides the Elo of two off-stage fighters.
  r.edit((s) => {
    s.players = Array.from({ length: 10 }, (_, i) => ({
      userId: `u${i}`,
      username: `fighter${i}`,
      displayName: `Fighter ${i}`,
      avatar: "player",
      color: "#123456",
      defaultAbility: "strike",
      hp: 100,
      elo: 1000,
      wins: 0,
      losses: 0,
      registered: true,
      respawnAt: 0,
      stats: fullStats({}),
      hat: "",
      bonus: 0,
      pet: "",
      petTier: "",
      morePets: [],
      petSpots: [],
      morePetTiers: [],
      petBoost: fullStats({}),
      recolor: "",
      petColor: "",
      accessory: "",
      trail: "",
      winEffect: "",
      taunt: "",
      title: "",
      lastSeen: 1000 + i,
    }));
    s.duels = [
      {
        id: "d1",
        a: "u10",
        b: "u11",
        status: "completed",
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
        hp: { u10: 100, u11: 0 },
        winnerId: "u10",
        revealAt: Date.now() + 600_000,
        ratings: {
          u10: { before: 1111, after: 1130, delta: 19 },
          u11: { before: 1222, after: 1203, delta: -19 },
        },
      },
    ];
  });
  const config = r.state().config;
  const oldLook = (uid: string) => {
    const row = sql(`SELECT ${PROFILE_COLUMNS} FROM profiles WHERE user_id = ?`, uid)[0];
    const hidden = hiddenResults(r.state(), Date.now());
    // as: a full profiles row from the table's own columns
    return savedLook(shownProfile(normalizeProfileRow(row as never, config), hidden));
  };
  const live = r.live();
  const flush = (dirty: string[], gone: string[] = [], reset = false) => {
    live.sent.length = 0;
    r.dirtyLooks = new Set(dirty);
    r.goneLooks = new Set(gone);
    r.looksReset = reset;
    r.flushLooks();
    // as: flushLooks sends a looks message; the test reads its shape
    return live.sent.at(-1) as { type: string; looks: Loose; reset?: boolean };
  };
  const check = (dirty: string[], pushed: Loose, gone: string[] = []) => {
    const logins = dirty.map((uid) => `fighter${uid.slice(1)}`);
    assert.deepEqual(Object.keys(pushed).sort(), [...logins, ...gone].sort());
    for (const login of gone) assert.equal(pushed[login], null, login);
    for (const uid of dirty) {
      const login = `fighter${uid.slice(1)}`;
      assert.deepEqual(pushed[login], compact(oldLook(uid)), uid);
    }
  };

  // Small flush (fewer than 100 off-stage looks): guarded look columns + compact.
  const small = ["u20", "u21", "u22", "u0"]; // u0 is on stage and skipped
  const smallMsg = flush(small, ["gonelogin"]);
  assert.equal(smallMsg.type, "looks");
  check(["u20", "u21", "u22"], smallMsg.looks, ["gonelogin"]);
  assert.equal(smallMsg.looks.fighter20.hat, "tophat");

  // Large flush (>=100 off-stage looks): prefetched custom_pets + base look columns, same compact looks.
  const large = Array.from({ length: N - 10 }, (_, i) => `u${i + 10}`);
  const largeMsg = flush(large);
  check(large, largeMsg.looks);
  // Hidden duel Elo and edge pets came through.
  assert.equal(largeMsg.looks.fighter10.elo, 1111);
  assert.equal(largeMsg.looks.fighter11.elo, 1222);
  assert.equal(largeMsg.looks.fighter19.pet, "p-legend");
  assert.equal(largeMsg.looks.fighter19.petTier, "legendary");
  // A compact look really drops its empty fields, and is smaller than the full saved look.
  const bare = large.find((uid) => {
    const look = largeMsg.looks[`fighter${uid.slice(1)}`];
    return look && !("hat" in look) && !("pet" in look) && !("morePets" in look);
  });
  assert.ok(bare, "a look with empty fields omits them");
  assert.ok(
    JSON.stringify(largeMsg.looks).length < JSON.stringify(large.map((uid) => oldLook(uid))).length,
    "compact push is smaller than full looks",
  );

  // Reset and gone-only flushes keep their meaning.
  const resetMsg = flush([], [], true);
  assert.deepEqual([resetMsg.type, resetMsg.reset, resetMsg.looks], ["looks", true, {}]);
  const goneMsg = flush([], ["gonelogin"]);
  assert.deepEqual(goneMsg.looks, { gonelogin: null });

  // /looks keeps the full savedLook shape (empty fields present).
  const api = r.call("/looks?u=fighter23");
  return api.then((res) => {
    const look = res.body.fighter23;
    assert.deepEqual(look, oldLook("u23"));
    assert.equal(look.hat, "");
    assert.equal(look.pet, "");
    assert.deepEqual(look.morePets, []);
  });
});
