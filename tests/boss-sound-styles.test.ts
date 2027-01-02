// The chat boss's sound styles (src/served/boss-sound-styles.ts) and the bossSounds setting.
// Run with: node --import ./tests/register.ts --test tests/boss-sound-styles.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { BOSS_CONFIG_CHECKS } from "../server/boss.ts";
import { createInitialState, defaultConfig } from "../server/game.ts";
import { BOSS_SOUND_IDS } from "../types/boss-sounds.ts";
import { BOSS_SOUND_STYLES, bossLayers, bossSoundStyle } from "../src/served/boss-sound-styles.ts";
import { BOSS_SOUNDS } from "../src/served/overlay-boss-sounds.ts";

const KINDS = [...Object.keys(BOSS_SOUNDS), "rumble", "slam", "roar"];

test("classic plays today's sounds untouched, off plays none, and duel sounds are never restyled", () => {
  for (const kind of Object.keys(BOSS_SOUNDS))
    assert.equal(bossLayers(kind, "classic"), BOSS_SOUNDS[kind as keyof typeof BOSS_SOUNDS]); // as: its own keys
  for (const kind of ["rumble", "slam", "roar"]) assert.equal(bossLayers(kind, "classic"), null);
  for (const kind of KINDS) assert.deepEqual(bossLayers(kind, "off"), []);
  for (const kind of ["hit", "ko", "miss", "parry", "coin", "chime", "constructor"])
    for (const [style] of BOSS_SOUND_STYLES) assert.equal(bossLayers(kind, style), null, kind + " " + style);
});

test("every style gives every boss sound audible layers WebAudio accepts, and no two styles match", () => {
  const heard = new Set<string>();
  for (const style of ["deep", "arcade", "soft"] as const) {
    const all = KINDS.map((kind) => bossLayers(kind, style) ?? []);
    for (const layers of all) {
      assert.ok(layers.length > 0);
      for (const l of layers) {
        assert.ok(l.from >= 10 && l.to >= 10 && l.from < 20_000 && l.to < 20_000, style + " pitch " + l.from);
        assert.ok(l.ms >= 40 && l.ms <= 3000, style + " length " + l.ms);
        assert.ok(l.vol > 0.005 && l.vol <= 0.2, style + " volume " + l.vol);
      }
    }
    heard.add(JSON.stringify(all));
  }
  assert.equal(heard.size, 3);
});

test("the link wins over the channel, and anything unknown is classic", () => {
  assert.deepEqual(
    BOSS_SOUND_STYLES.map(([id]) => id),
    BOSS_SOUND_IDS,
    "the overlay and the server know the same styles",
  );
  assert.equal(bossSoundStyle("deep", "soft"), "deep");
  assert.equal(bossSoundStyle(null, "soft"), "soft");
  assert.equal(bossSoundStyle("loud", "soft"), "soft");
  assert.equal(bossSoundStyle(null, undefined), "classic");
  assert.equal(defaultConfig().bossSounds, "classic");
  assert.equal(createInitialState("test").config.bossSounds, "classic");
  for (const [style] of BOSS_SOUND_STYLES) assert.equal(BOSS_CONFIG_CHECKS.bossSounds(style), true);
  for (const v of ["loud", "", 1, null, true]) assert.equal(BOSS_CONFIG_CHECKS.bossSounds(v), false);
});
