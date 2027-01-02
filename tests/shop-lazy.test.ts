// The fighter page's shop builds tiles only for containers that are shown; a hidden one waits until its tab or section
// opens.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { readyKeys, renderNow } from "../src/dashboard/shop-lazy.ts";

test("a hidden shop container waits and draws once when shown", () => {
  assert.equal(renderNow("hats", false), false);
  assert.deepEqual(
    readyKeys(() => false),
    [],
    "still hidden: nothing draws",
  );
  assert.deepEqual(
    readyKeys((k) => k === "hats"),
    ["hats"],
    "shown: draws now",
  );
  assert.deepEqual(
    readyKeys((k) => k === "hats"),
    [],
    "drawn once, not on every reveal",
  );
  assert.equal(renderNow("hats", true), true);
});

test("a reveal draws only the shown waiting containers; hidden ones keep waiting", () => {
  renderNow("pets", false);
  renderNow("item:trail", false);
  renderNow("item:title", false);
  assert.deepEqual(
    readyKeys((k) => k === "pets"),
    ["pets"],
  );
  assert.deepEqual(
    readyKeys((k) => k === "item:title"),
    ["item:title"],
  );
  assert.deepEqual(
    readyKeys((k) => k === "item:trail"),
    ["item:trail"],
  );
});

test("shop renders skip hidden containers and showTab draws them on reveal", () => {
  const shop = fs.readFileSync("src/dashboard/shop.ts", "utf8");
  const page = fs.readFileSync("src/dashboard.ts", "utf8");
  assert.match(shop, /renderNow\("hats", shown\(box\)\)/);
  assert.match(shop, /renderNow\("pets", shown\(box\)\)/);
  assert.match(shop, /renderNow\(\("item:" \+ kind\) as ShopKey, shown\(box\)\)/);
  assert.match(page, /showShopPart\(hash\);\s*renderVisibleShop\(\);/);
});
