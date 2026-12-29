---
bump: minor
page: Three pets
---
Fighters can now bring up to three pets at the same time. Every fighter has one pet slot free. The second and third slots are bought with duel dollars, in order, and stay unlocked. Their boosts add up, on top of the channel's stat limit.

The lead pet is the first pet. Each brought pet stands on a spot around its fighter that the viewer chooses. There are six named spots: Behind, In front, On the shoulder, On the head, Floating above and Trailing far behind. Every spot mirrors when the fighter turns. Two pets never share a spot. Pets never cover the fighter's face, name, title, health bar, chat bubble, win taunt, crown or the weekly champion's mark. A hat, an accessory or a crown moves the spots on the head and above it, and the health bar and bubble move up only when a pet is really there. At the edge of the stage a spot with no room moves to a free one or to the other side, so no pet leaves the picture and pets never pile up. In a duel the pet in front never hides the opponent or the blows.

Without a choice, a pack stands around the fighter: the lead is Behind, the second is In front and the third is On the shoulder. A fighter with one pet and no choice is drawn as before.

On the Pets tab of the Fighter page, a small stage shows the viewer's own fighter and pets with the spots around it. Tap a pet (or its card), then tap a spot. Tapping a taken spot swaps the two pets. The chooser works by keyboard, each spot's name is said for screen readers, and a reset button puts the pets back on the default spots. The chooser works at phone width without sideways scrolling, and every target is at least 44 px. The choice is free for everyone with a pet, also with one pet. The change shows at once in the on-stream preview and is saved with the rest of the fighter. Changing only the spots is allowed during a duel, because it changes no boost.

The spots are saved as `petSpots`, a list of at most three spot ids for the lead, second and third place. It sits beside `pet` and `morePets` on profiles, builds, the save request, the profile answer, snapshots and looks. An unknown spot is refused as `unknown_pet_spot` and the same spot twice as `duplicate_pet_spot`; unknown or duplicated ids in stored data fall back to the defaults. A save that leaves out `petSpots` keeps the saved spots. When a pet is taken out or deleted, the others keep their own spots. When another pet becomes the lead, each pet keeps the spot it stood on.

- The 3D showcase and the practice duel keep the pet positions they had before.
- The demo duel on the overlay shows several different spots.

<!-- page -->
- New: Bring up to three pets on stream. Their boosts add up.
- New: Buy a second and a third pet slot with duel dollars on the Fighter page.
- New: Choose where each pet stands around your fighter, with six named spots: Behind, In front, On the shoulder, On the head, Floating above and Trailing far behind. Tap a pet, then tap a spot. Free for everyone with a pet.
- New: Set the channel's second and third pet slot prices on the Mod page, in the Rules tab, Shop section.
- Changed: Tap an owned pet on the Fighter page to bring it, and tap it again to take it out. Tap another one to make it the lead.
- Changed: Pets, builds and the Wearing list show every pet you bring, and each pet keeps its spot when the lead changes.
- Changed: Pets, hats and capes now move with their fighter: they step, lean and flinch with it, and riding pets hop down when it is knocked out.
