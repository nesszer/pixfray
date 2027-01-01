// Chat boss pages: parsers accept the boss shop flag, admin config and bossOn; the changes fragment parses.
// Run with: node --import ./tests/register.ts --test tests/boss-pages.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { parseAdmin, parseShop } from "../src/parse.ts";
import { defaultConfig } from "../server/game.ts";
import { parseFragment } from "../scripts/lib/changes.ts";

const read = (file: string) => readFileSync(new NodeURL("../" + file, import.meta.url), "utf8");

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

test("changes/chat-boss.md parses as a minor fragment with a page and items", () => {
  const fragment = parseFragment("chat-boss.md", read("changes/chat-boss.md"));
  assert.equal(fragment.bump, "minor");
  assert.equal(fragment.page, "Chat boss");
  assert.ok(fragment.body.length > 0);
  assert.ok(fragment.pageItems.length > 0);
});
