// The built-in fighters listed in scripts/build-characters.ts, expanded: every entry, key, frame name and flip, in order.
// The script builds pictures as soon as it runs, so only its "characters" section is run here.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

const file = path.join(import.meta.dirname, "..", "scripts", "build-characters.ts");
const between = (text: string, from: string, to: string): string => {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `"${from}" comes before "${to}" in scripts/build-characters.ts`);
  return text.slice(start, end);
};

test("build-characters: the expanded fighter list is the same 179 entries, in the same order", () => {
  const section = between(
    fs.readFileSync(file, "utf8"),
    "// ---------------------------------------------------------------- characters\n",
    "// ---------------------------------------------------------------- sources\n",
  );
  const json: unknown = vm.runInNewContext(`${stripTypeScriptTypes(section)}\nJSON.stringify(CHARACTERS);`);
  assert.ok(typeof json === "string");
  const list: unknown = JSON.parse(json);
  assert.ok(Array.isArray(list));
  assert.equal(list.length, 179);
  // sha256 of the list at commit 1bff3fe. When a fighter is added or changed on purpose, put the new hash here.
  assert.equal(
    crypto.createHash("sha256").update(json).digest("hex"),
    "81357bcec13ec79e2caf7618339594c17eb2cd2c4b47b07637c67d5083811015",
  );
});
