// The channel page loads the sprite maker only after sign-in, and its worker only on the first picture
// (src/dashboard.ts, src/sprite-maker.ts): signed-out visitors and viewers who never pick a picture download neither.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL as NodeURL, fileURLToPath } from "node:url";

const read = (file: string) => readFileSync(fileURLToPath(new NodeURL("../" + file, import.meta.url)), "utf8");

test("the channel page imports the sprite maker only inside the signed-in, channel-on branch", () => {
  const src = read("src/dashboard.ts");
  assert.doesNotMatch(src, /^\s*import\s[^;]*["']\.\/sprite-maker\.ts["']/m, "no static sprite-maker import");
  assert.match(
    src,
    /if \(signedIn\(\) && !state\.off\)\s*\n?\s*void import\("\.\/sprite-maker\.ts"\)\.then\([^)]*initSpriteMaker/,
    "sprite maker is a dynamic import on the signed-in branch",
  );
});

test("the sprite worker is created on the first picture, not at module load", () => {
  const src = read("src/sprite-maker.ts");
  const lines = src.split("\n");
  const topLevel = lines.filter((l) => /^(?:const|let|var)\s+\w+\s*=\s*new Worker/.test(l));
  assert.deepEqual(topLevel, [], "no worker at module top level");
  assert.match(
    src,
    /function spriteTool\(\)[\s\S]*?new Worker\(new URL\("\.\/sprite-worker\.ts"/,
    "spriteTool builds it",
  );
  assert.match(src, /spriteTool\(\)\.postMessage\(msg\)/, "rebuild posts through spriteTool()");
  assert.match(
    src,
    /spriteTool\(\)\.postMessage\(\{\s*\n\s*kind: "walk"/,
    "the walk handoff posts through spriteTool()",
  );
});
