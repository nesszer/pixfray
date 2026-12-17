// Built-in characters that share one silhouette in another colour. A chatter without a chosen character gets a
// random one, and the pick skips every family already on stage so the stage holds fewer look-alikes.
// Found by comparing each sprite's first-frame alpha mask (cropped to its opaque box): members differ in at most
// 5% of their opaque pixels, and the next closest pair differs in over 10%. A new recolour character goes here.
export const LOOKALIKES: readonly (readonly string[])[] = [
  ["pixel-blue", "pixel-diver", "pixel-green", "pixel-pink", "pixel-yellow"], // pixel adventurer recolours
  ["npp-gold", "npp-mint", "npp-rose", "npp-sand", "npp-violet"], // pixel people in five palettes
  ["goblin-battle-lord", "goblin-guard", "goblin-samurai", "goblin-soldier"], // armoured goblins, one body
  ["goblin-centurion", "goblin-knight"], // helmeted goblin with shield
  ["blue-samurai", "red-samurai"], // samurai in two colours
  ["mv-skeleton", "mv-skeleton-blood"], // skeleton and its bloody recolour
  ["mv-woman-knight", "mv-woman-thief", "mv-woman-warrior"], // one woman body, three outfits
  ["alien-beige", "alien-green", "alien-pink"], // alien in three skins
  ["toon-scout", "toon-traveler"], // toon explorer pair
];

const FAMILY = new Map<string, number>();
LOOKALIKES.forEach((family, n) => {
  for (const id of family) FAMILY.set(id, n);
});

/** A key naming the id's look-alike family; an id outside every family is its own family. */
export function familyOf(id: string): string {
  const n = FAMILY.get(id);
  return n === undefined ? `id:${id}` : `family:${n}`;
}

const pick = (list: readonly string[], rand: () => number) =>
  list[Math.min(list.length - 1, Math.floor(rand() * list.length))];

/** A random id whose family has nobody on stage; else one not on stage; else any id. No ids: undefined. */
export function pickAvatar(ids: readonly string[], onStage: Iterable<string>, rand: () => number): string | undefined {
  const used = new Set<string>(),
    usedFamilies = new Set<string>();
  for (const id of onStage) {
    used.add(id);
    usedFamilies.add(familyOf(id));
  }
  const free = ids.filter((id) => !usedFamilies.has(familyOf(id)));
  if (free.length) return pick(free, rand);
  const unused = ids.filter((id) => !used.has(id));
  return pick(unused.length ? unused : ids, rand);
}
