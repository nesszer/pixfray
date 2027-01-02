// Built-in characters that share one silhouette in another colour. A chatter without a chosen character gets a
// random one, and the pick skips every family already on stage so the stage holds fewer look-alikes.
// Found by comparing each sprite's first-frame alpha mask (cropped to its opaque box): members differ in at most
// 5% of their opaque pixels, and the next closest pair differs in over 10%. A new recolour character goes here.
export const LOOKALIKES: readonly (readonly string[])[] = [
  ["pixel-blue", "pixel-diver", "pixel-green", "pixel-pink", "pixel-yellow"],
  ["npp-gold", "npp-mint", "npp-rose", "npp-sand", "npp-violet"],
  ["goblin-battle-lord", "goblin-guard", "goblin-samurai", "goblin-soldier", "goblin-brawler"],
  ["goblin-centurion", "goblin-knight"],
  ["blue-samurai", "red-samurai", "silver-samurai"],
  ["mv-skeleton", "mv-skeleton-blood"],
  ["mv-woman-knight", "mv-woman-thief", "mv-woman-warrior"],
  ["alien-beige", "alien-green", "alien-pink", "yellow-alien"],
  ["toon-scout", "toon-traveler"],
  ["blob-blue", "blob-green", "blob-red", "blob-grey"],
  ["hand-green", "hand-purple", "hand-red", "hand-yellow"],
  ["round-green", "round-purple", "round-red", "round-yellow"],
  ["square-green", "square-purple", "square-red", "square-yellow", "slime-block", "grass-block", "pixel-block"],
  ["slime", "slime-green", "slime-blue", "ooze"],
  ["river-snake", "snake"],
  [
    "hooded-assassin",
    "night-stalker",
    "shadow-blade",
    "dark-rogue",
    "crimson-shade",
    "venom-rogue",
    "violet-assassin",
    "gloom-rogue",
  ],
  [
    "gold-templar",
    "gilded-knight",
    "silver-shield-knight",
    "azure-knight",
    "cobalt-knight",
    "scarlet-knight",
    "ivory-knight",
  ],
  [
    "blue-wizard",
    "orb-mage",
    "red-mage",
    "green-sorcerer",
    "amethyst-mage",
    "violet-wizard",
    "royal-mage",
    "plum-cleric",
    "teal-mage",
    "dusk-mage",
    "indigo-mage",
  ],
  [
    "forest-archer",
    "green-hat-ranger",
    "scarf-archer",
    "moss-ranger",
    "jade-archer",
    "cedar-archer",
    "emerald-ranger",
    "bone-archer",
    "bronze-archer",
  ],
  ["ivory-cleric", "white-acolyte", "gold-acolyte", "amber-monk", "sun-paladin", "lime-healer", "cyan-cleric"],
  [
    "armored-skeleton",
    "skeleton-archer",
    "skeleton-lord",
    "gashadokuro",
    "bone-soldier",
    "pixel-skeleton",
    "pixel-skeleton-warrior",
  ],
  ["golem", "stone-golem", "jade-golem"],
  ["zombie-walker", "pixel-zombie", "rotting-zombie"],
  ["pixel-bat", "bat", "cave-bat", "bat-demon"],
  ["crypt-spider", "spider", "cave-spider"],
  [
    "ghost",
    "pale-ghost",
    "pale-ghost-crimson",
    "pale-ghost-gold",
    "pale-ghost-violet",
    "water-ghost",
    "lantern-ghost",
    "lantern-ghost-blue",
    "lantern-ghost-purple",
  ],
  ["winged-cleric", "seraph"],
  ["nine-tail-fox", "tamamo-court-lady", "nine-tail-spirit"],
  ["ancient-treant", "jade-treant"],
  ["shuten-oni", "red-oni", "blue-oni", "green-oni"],
  ["ronin", "ronin-enemy"],
  ["scarf-ninja", "ninja-black", "ninja-green", "enemy-ninja"],
  ["spear-ashigaru", "matchlock-ashigaru"],
  ["kappa", "kappa-blue"],
  ["fox-spirit", "fox-spirit-silver"],
  ["hopping-corpse", "hopping-corpse-purple", "hopping-corpse-red"],
  ["foxfire", "foxfire-green", "foxfire-red"],
  ["sword-spirit", "sword-spirit-blood", "sword-spirit-gold"],
  ["spear-guard", "spear-guard-blue", "spear-guard-brown"],
  ["wandering-swordsman", "swordsman-black", "swordsman-green", "swordsman-red"],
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
