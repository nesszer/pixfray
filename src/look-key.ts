// Keys naming the parts of a fighter look: the body and each pet slot, so src/fighter3d.ts can keep built cubes
// while only another part changes. Kept apart from ui.ts so unit tests can load them without a page.
export function bodyLookKey(x: {
  id: string;
  url: string;
  hat: string;
  recolor?: string | undefined;
  accessory?: string | undefined;
  hats: boolean;
  cosmetics: boolean;
}): string {
  return [x.id, x.url, x.hat, x.recolor, x.accessory, x.hats, x.cosmetics].join(":");
}
export function petLookKey(
  pet: { id?: string | undefined; tier?: unknown; url?: string | undefined },
  x: { petColor?: string | undefined; pets: boolean; ready: boolean },
): string {
  // an uploaded pet with no picture yet draws nothing: readiness in the key lets the stage rebuild once it arrives
  return [pet.id, String(pet.tier), x.petColor, x.pets, pet.url ?? "", x.ready].join(":");
}
type Worn = { recolor?: string | undefined; accessory?: string | undefined; petColor?: string | undefined };
/** Every part's key and the whole look's. `have` says which drawing modules loaded, `ready` whether a picture has. */
export function lookKeys(
  entry: { id: string; url: string },
  hat: string,
  looks: Worn,
  pets: { id?: string | undefined; tier?: unknown; url?: string | undefined }[],
  have: { hats: boolean; cosmetics: boolean; pets: boolean },
  ready: (url: string) => boolean,
) {
  const { recolor, accessory, petColor } = looks,
    { id, url } = entry;
  const bodyKey = bodyLookKey({ id, url, hat, recolor, accessory, hats: have.hats, cosmetics: have.cosmetics }),
    petKeys = pets.map((p) => petLookKey(p, { petColor, pets: have.pets, ready: p.url ? ready(p.url) : true }));
  return { bodyKey, petKeys, key: [bodyKey, ...petKeys].join("|") };
}
