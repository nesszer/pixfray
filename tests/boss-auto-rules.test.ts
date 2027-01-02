// The wait between automatic bosses (server/boss.ts bossAutoWait) and who may change the switch. The timer itself:
// tests/boss-auto.test.ts. Run with: node --import ./tests/register.ts --test tests/boss-auto-rules.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { BOSS_CONFIG_CHECKS, bossAutoWait } from "../server/boss.ts";
import { restrictedConfigKeys } from "../server/config-roles.ts";
import { defaultConfig } from "../server/game.ts";

const MIN = 60_000;

test("the wait is a random 45 to 60 minutes", () => {
  assert.equal(
    bossAutoWait(() => 0),
    45 * MIN,
  );
  assert.equal(
    bossAutoWait(() => 0.5),
    52.5 * MIN,
  );
  assert.equal(
    bossAutoWait(() => 0.999999999),
    60 * MIN,
  );
});

test("bossAuto is on by default, takes only true or false, and a mod may flip it but not the boss payouts", () => {
  assert.equal(defaultConfig().bossAuto, true);
  for (const v of [true, false]) assert.equal(BOSS_CONFIG_CHECKS.bossAuto(v), true);
  for (const v of [1, 0, "true", null, undefined]) assert.equal(BOSS_CONFIG_CHECKS.bossAuto(v), false);
  const patch = { bossAuto: false, bossWinDollars: 500, bossLossDollars: 500 };
  assert.deepEqual(restrictedConfigKeys({ patch }), ["bossWinDollars", "bossLossDollars"]);
});
