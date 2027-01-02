// The try-out fight on /start: the channel name someone types, and the blows of an example duel.
// Pure: no DOM, no clock. The scene that plays it is src/start-scene.ts.

/** The Twitch login in what someone typed or pasted: a name, an @name or a twitch.tv link. "" when there is none. */
export function typedChannel(raw: string): string {
  return raw
    .trim()
    .replace(/^(https?:\/\/)?((www|m)\.)?twitch\.tv\//i, "")
    .replace(/^@/, "")
    .replace(/[/?#\s].*$/s, "")
    .replace(/[^a-z0-9_]/gi, "")
    .slice(0, 25);
}

/** The duelists' attack picture: where it sits on their sheet, as public/assets/characters.json has it. */
export const ATTACKS: Record<string, { url: string; cell: { x: number; y: number; w: number; h: number } }> = {
  "crimson-warlord": { url: "/assets/crimson-warlord.png", cell: { x: 1024, y: 0, w: 128, h: 83 } },
  "shuten-oni": { url: "/assets/shuten-oni-rest.png", cell: { x: 384, y: 0, w: 128, h: 84 } },
  "twin-blade": { url: "/assets/twin-blade.png", cell: { x: 1008, y: 0, w: 126, h: 98 } },
  "red-swordswoman": { url: "/assets/red-swordswoman.png", cell: { x: 1024, y: 0, w: 128, h: 89 } },
};

export interface Blow {
  by: 0 | 1;
  damage: number; // 0 for a miss
  crit: boolean;
  left: number; // the defender's HP after it
}

/**
 * One example duel, side 0 against side 1. Every blow sits inside the ranges in docs/DUELS.md (a hit 27 to 41, a crit
 * 40 to 60) and no two misses follow each other, so it always ends.
 */
export function planDuel(random: () => number = Math.random): Blow[] {
  const hp: [number, number] = [100, 100],
    blows: Blow[] = [];
  let by: 0 | 1 = random() < 0.5 ? 0 : 1,
    missed = false;
  while (hp[0] > 0 && hp[1] > 0) {
    const roll = random(),
      crit = roll > 0.72;
    missed = !missed && roll < 0.22;
    const damage = missed ? 0 : Math.round(crit ? 40 + random() * 20 : 27 + random() * 14),
      foe = by === 0 ? 1 : 0;
    hp[foe] = Math.max(0, hp[foe] - damage);
    blows.push({ by, damage, crit: crit && !missed, left: hp[foe] });
    by = foe;
  }
  return blows;
}
