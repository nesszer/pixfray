// Chat boss pages: parsers accept the boss shop flag, admin config and bossOn.
// Run with: node --import ./tests/register.ts --test tests/boss-pages.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { parseAdmin, parseShop } from "../src/parse.ts";
import { defaultConfig } from "../server/game.ts";

test("parseShop accepts a boss-only title and rejects a non-boolean boss flag", () => {
  const shop = parseShop({
    pets: [],
    items: { title: [{ id: "slayer", label: "Boss Slayer", price: null, boss: true }] },
  });
  assert.equal(shop.ok, true, "a boss title parses");
  assert.equal(shop.value.items?.title?.[0]?.boss, true);
  assert.equal(
    parseShop({ pets: [], items: { title: [{ id: "slayer", label: "Boss Slayer", price: null, boss: "yes" }] } }).ok,
    false,
    "a non-boolean boss flag is refused",
  );
});

test("parseAdmin accepts bossOn and the boss config fields", () => {
  const base = {
    revision: 1,
    configVersion: 1,
    players: [],
    duels: [],
    config: defaultConfig(),
  };
  const admin = parseAdmin({ ...base, bossOn: true });
  assert.equal(admin.ok, true, "bossOn parses");
  assert.equal(admin.value.bossOn, true);
  assert.equal(parseAdmin({ ...base, bossOn: "yes" }).ok, false, "a non-boolean bossOn is refused");
  const config = { ...base.config, bossSec: 90, bossWinDollars: 10, bossLossDollars: 3 };
  assert.equal(parseAdmin({ ...base, config }).ok, true, "the boss config fields parse");
  for (const key of ["bossSec", "bossWinDollars", "bossLossDollars"])
    assert.equal(
      parseAdmin({ ...base, config: { ...config, [key]: "90" } }).ok,
      false,
      "a text " + key + " is refused",
    );
});
