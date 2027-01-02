// Fighter upgrades and hats, in one place so the duel math, profile saving and the dashboard agree. The rules are in
// docs/CONTRACTS.md §6 and docs/DUELS.md; the overlay draws hats (src/served/hats.ts).

export const STATS = ["power", "guard", "luck", "crit", "dodge", "counter", "vitality"] as const; // const: each stat a literal, so Stat names them
export type Stat = (typeof STATS)[number];
export type Stats = Record<Stat, number>;
/** Stat-shaped input from storage, a request or a pet boost: any value per stat, cleaned before use. */
type LooseStats = Partial<Record<Stat, unknown>>;
/** Levels up to here keep the full step and cost 1 point each. */
const FULL_STEP_LEVELS = 8;
/** A sanity bound on stored levels; reaching it would cost over 268 million points. */
const LEVEL_LIMIT = 200;
const STAT_STEP = 0.04;
type Effect = { step: number; ceiling: number };
/** Each stat's effect: what one of the first 8 levels adds and the most it can reach, as a fraction (vitality: HP). */
const EFFECTS: Record<Stat, Effect> = {
  power: { step: STAT_STEP, ceiling: 0.6 },
  guard: { step: STAT_STEP, ceiling: 0.6 },
  luck: { step: STAT_STEP, ceiling: 0.5 },
  crit: { step: STAT_STEP, ceiling: 0.5 },
  dodge: { step: STAT_STEP, ceiling: 0.5 },
  counter: { step: 0.02, ceiling: 0.6 },
  vitality: { step: 4, ceiling: 60 },
};
/** Counter's second effect: the chance a foe's miss becomes your counter. */
const COUNTER_CHANCE: Effect = { step: 0.02, ceiling: 0.5 };
/** An HP-fight crit adds this much to a strike or heavy. */
export const HP_CRIT_BONUS = 0.5;

export type Hat = { id: string; label: string; wins: number };
export const HATS: Hat[] = [
  { id: "", label: "No hat", wins: 0 },
  { id: "cap", label: "Cap", wins: 0 },
  { id: "bandana", label: "Bandana", wins: 0 },
  { id: "party", label: "Party", wins: 0 },
  { id: "sprout", label: "Sprout", wins: 0 },
  { id: "beanie", label: "Beanie", wins: 1 },
  { id: "bucket", label: "Bucket", wins: 1 },
  { id: "chef", label: "Chef", wins: 1 },
  { id: "hardhat", label: "Construction", wins: 2 },
  { id: "beret", label: "Beret", wins: 2 },
  { id: "wizard", label: "Wizard hat", wins: 3 },
  { id: "sailor", label: "Sailor", wins: 3 },
  { id: "cone", label: "Traffic cone", wins: 3 },
  { id: "catears", label: "Cat ears", wins: 4 },
  { id: "bunnyears", label: "Bunny ears", wins: 4 },
  { id: "tophat", label: "Top hat", wins: 5 },
  { id: "cowboy", label: "Cowboy", wins: 5 },
  { id: "boater", label: "Straw boater", wins: 5 },
  { id: "propeller", label: "Propeller", wins: 6 },
  { id: "fez", label: "Fez", wins: 6 },
  { id: "police", label: "Police", wins: 7 },
  { id: "ushanka", label: "Ushanka", wins: 7 },
  { id: "horns", label: "Horns", wins: 8 },
  { id: "santa", label: "Santa", wins: 8 },
  { id: "pumpkin", label: "Pumpkin", wins: 8 },
  { id: "mushroom", label: "Mushroom", wins: 9 },
  { id: "antennae", label: "Alien antennae", wins: 9 },
  { id: "foil", label: "Tin foil", wins: 10 },
  { id: "frog", label: "Frog", wins: 10 },
  { id: "graduate", label: "Graduation", wins: 11 },
  { id: "detective", label: "Detective", wins: 11 },
  { id: "halo", label: "Halo", wins: 12 },
  { id: "cake", label: "Cake", wins: 12 },
  { id: "sombrero", label: "Sombrero", wins: 13 },
  { id: "pirate", label: "Pirate", wins: 14 },
  { id: "jester", label: "Jester", wins: 15 },
  { id: "shark", label: "Shark", wins: 16 },
  { id: "knight", label: "Knight helm", wins: 17 },
  { id: "laurel", label: "Laurel wreath", wins: 18 },
  { id: "samurai", label: "Samurai helm", wins: 19 },
  { id: "winged", label: "Winged helm", wins: 19 },
  { id: "crown", label: "Crown", wins: 20 },
];
const HAT_IDS = new Set(HATS.map((h) => h.id));

const whole = (n: unknown): number => (Number.isInteger(n) && n > 0 ? n : 0);
/** What a fighter earns upgrade points from (bonus: check-in points): a profile, a player, or the stream's numbers. */
export type Earned = { wins?: unknown; bonus?: unknown; losses?: unknown };
// Every third ranked loss gives a point, so a fighter who keeps losing still grows.
const LOSSES_PER_POINT = 3;
const fromLosses = (losses: unknown): number => Math.floor(whole(losses) / LOSSES_PER_POINT);
export const pointsFor = (earned: Earned): number =>
  whole(earned.wins) + whole(earned.bonus) + fromLosses(earned.losses);

// Points the level-th level of a stat costs: 1 for levels 1-8, then doubling every 8 levels.
export const levelCost = (level: number): number => 2 ** Math.floor((Math.max(1, level) - 1) / FULL_STEP_LEVELS);
// Points that buy a stat up to this level: 8 for level 8, 24 for 16, 56 for 24, 120 for 32.
export function levelSpend(level: number): number {
  const n = Math.max(0, Math.floor(level)),
    tiers = Math.floor(n / FULL_STEP_LEVELS);
  return FULL_STEP_LEVELS * (2 ** tiers - 1) + (n % FULL_STEP_LEVELS) * 2 ** tiers;
}
export const spentOn = (stats: Stats): number => STATS.reduce((sum, key) => sum + levelSpend(stats[key]), 0);

// An effect at a level: the full step a level up to level 8 (so earlier builds keep their strength), then half that
// step at first, closing in on the ceiling without reaching it.
function effectAt({ step, ceiling }: Effect, level: number): number {
  const n = Math.max(0, level || 0);
  if (n <= FULL_STEP_LEVELS) return step * n;
  const base = step * FULL_STEP_LEVELS,
    room = ceiling - base;
  return base + room * (1 - Math.exp(-((step / 2) * (n - FULL_STEP_LEVELS)) / room));
}
// For counter, the extra counter damage.
export const statValue = (stat: Stat, level: number): number => effectAt(EFFECTS[stat], level);
export const counterChance = (level: number): number => effectAt(COUNTER_CHANCE, level);
export const bonusHp = (level: number): number => Math.round(statValue("vitality", level));

export function emptyStats(): Stats {
  return { power: 0, guard: 0, luck: 0, crit: 0, dodge: 0, counter: 0, vitality: 0 };
}

export function cleanStats(input?: unknown, max = LEVEL_LIMIT): Stats {
  const out = emptyStats();
  for (const key of STATS) {
    // Any value: ?. reads undefined from null or undefined, and Number() turns whatever it reads into a number
    const v = Number((input as LooseStats | null | undefined)?.[key]);
    out[key] = Number.isInteger(v) ? Math.max(0, Math.min(max, v)) : 0;
  }
  return out;
}

// Levels the fighter can use with these points: after a rank reset, levels come off the last stat in STATS first until
// the build fits. maxLevel (the channel's maxStatLevel) then caps each stat; boost (the pet's) is added after both, so
// it may take a stat past the cap.
export function effectiveStats(stats: unknown, earned: Earned, boost?: LooseStats | null, maxLevel = LEVEL_LIMIT) {
  const out = cleanStats(stats),
    points = pointsFor(earned);
  let spent = spentOn(out);
  for (const key of [...STATS].reverse()) while (spent > points && out[key] > 0) spent -= levelCost(out[key]--);
  for (const key of STATS) out[key] = Math.min(out[key], Math.max(0, maxLevel));
  if (boost) for (const key of STATS) out[key] += Number.isInteger(boost[key]) && boost[key] > 0 ? boost[key] : 0;
  return out;
}

// Level sync: in a duel the stronger build drops levels until it costs at most SYNC_MARGIN points more than the
// weaker one, so every duel stays winnable. Both builds are the duel's effective stats, pet boost included. Levels
// come off the highest stat first (ties: the last in STATS). It only changes the fight; saved builds stay as they are.
const SYNC_MARGIN = 10;
// Comeback sync (not shown to players): a fighter on a run of rated losses gets a tighter margin, so the opponent is
// trimmed closer to their level: 2 losses in a row 6, 3 losses 4, 4 or more 0. A rated win resets the run (game.ts).
// Measured with the duel reducer: the strongest legal build's 73% against a fresh fighter falls to about 50% at 0.
const COMEBACK_MARGINS = [SYNC_MARGIN, SYNC_MARGIN, 6, 4, 0];
export function syncMargin(lossStreak: unknown): number {
  return COMEBACK_MARGINS[Math.min(whole(lossStreak), COMEBACK_MARGINS.length - 1)] ?? 0;
}
function syncStats(stats: Stats, budget: number): Stats {
  const out = { ...stats };
  let spent = spentOn(out);
  while (spent > budget) {
    const top = STATS.reduce((best, key) => (out[key] >= out[best] ? key : best), STATS[0]);
    spent -= levelCost(out[top]--);
  }
  return out;
}
// streakA and streakB: each fighter's rated losses in a row (Player.lossStreak). Each side is trimmed by the other's margin.
export function syncPair(a: Stats, b: Stats, streakA = 0, streakB = 0): [Stats, Stats] {
  return [syncStats(a, spentOn(b) + syncMargin(streakB)), syncStats(b, spentOn(a) + syncMargin(streakA))];
}

// For saving: null when the build spends more points than the fighter has or isn't whole levels.
export function validStats(input: unknown, earned: Earned): Stats | null {
  if (input === undefined || input === null) return emptyStats();
  if (typeof input !== "object" || Array.isArray(input)) return null;
  const out = emptyStats();
  for (const key of STATS) {
    // A non-array object (checked above); each value is checked below
    const v = (input as LooseStats)[key] ?? 0;
    if (!Number.isInteger(v) || v < 0 || v > LEVEL_LIMIT) return null;
    out[key] = v;
  }
  return spentOn(out) <= pointsFor(earned) ? out : null;
}

/** A suggested build: how much each stat weighs. */
export type Preset = { id: string; label: string; weights: Partial<Record<string, number>> };
// A preset shows once every stat it weighs exists here.
export const PRESETS: Preset[] = [
  { id: "balanced", label: "Balanced", weights: { power: 1, guard: 1, luck: 1 } },
  { id: "brawler", label: "Brawler", weights: { power: 1, guard: 1 } },
  { id: "lucky-striker", label: "Lucky striker", weights: { power: 1, luck: 1 } },
  { id: "iron-wall", label: "Iron wall", weights: { guard: 3, power: 1 } },
  { id: "glass-cannon", label: "Glass cannon", weights: { power: 3, crit: 2, luck: 1 } },
  { id: "tank", label: "Tank", weights: { guard: 3, vitality: 3, power: 1 } },
  { id: "counter-puncher", label: "Counter-puncher", weights: { counter: 3, guard: 2, dodge: 1 } },
  { id: "duelist", label: "Duelist", weights: { power: 2, crit: 2, dodge: 1, luck: 1 } },
  { id: "gambler", label: "Gambler", weights: { luck: 3, crit: 3 } },
  { id: "ghost", label: "Ghost", weights: { dodge: 3, luck: 2, counter: 1 } },
  { id: "bruiser", label: "Bruiser", weights: { power: 2, vitality: 2, guard: 1 } },
  { id: "sharpshooter", label: "Sharpshooter", weights: { crit: 3, luck: 2, power: 1 } },
];
export const presetReady = (preset: Preset): boolean =>
  Object.keys(preset.weights).every((key) => (STATS as readonly string[]).includes(key));

// A preset spread over these points. Each step buys a level for the weighted stat furthest below its share (ties go
// in STATS order), until none can take another level.
export function presetStats(preset: Preset, points: number, maxLevel = LEVEL_LIMIT): Stats {
  const out = emptyStats(),
    weight = (key: Stat) => preset.weights[key] || 0,
    keys = STATS.filter((key) => weight(key) > 0),
    top = Math.min(maxLevel, LEVEL_LIMIT);
  let left = Math.max(0, points);
  for (;;) {
    const open = keys.filter((key) => out[key] < top && levelCost(out[key] + 1) <= left);
    const next = open.reduce<Stat | null>(
      (a, b) => (a === null || (out[b] + 1) / weight(b) < (out[a] + 1) / weight(a) ? b : a),
      null,
    );
    if (next === null) return out;
    left -= levelCost(++out[next]);
  }
}

export const knownHat = (id: unknown): boolean => typeof id === "string" && HAT_IDS.has(id);
export const hatUnlocked = (id: unknown, wins: unknown): boolean =>
  HATS.some((h) => h.id === id && (Number.isInteger(wins) ? wins : 0) >= h.wins);

// Damage after the dealer's power and the target's guard; at least 1 so a blow always counts.
export function scaledDamage(base: number, dealer?: Partial<Stats> | null, target?: Partial<Stats> | null): number {
  const factor = (1 + statValue("power", dealer?.power || 0)) * (1 - statValue("guard", target?.guard || 0));
  return Math.max(1, Math.round(base * factor));
}

// Rules for the dashboard, sent with the profile so the page never hard-codes them.
export function upgradeRules(earned: Earned, maxLevel = LEVEL_LIMIT) {
  return {
    stats: STATS,
    maxLevel, // the channel's maxStatLevel: levels above it don't count there
    points: pointsFor(earned),
    fromWins: whole(earned.wins),
    fromCheckins: whole(earned.bonus),
    fromLosses: fromLosses(earned.losses),
    lossesPerPoint: LOSSES_PER_POINT,
    syncMargin: SYNC_MARGIN,
    step: STAT_STEP,
    hats: HATS.map((h) => ({ ...h, unlocked: hatUnlocked(h.id, earned.wins) })),
  };
}
