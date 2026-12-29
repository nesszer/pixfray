---
bump: minor
page: Three pets
---
Fighters can now bring up to three pets at the same time. Every fighter has one pet slot free. The second and third slots are bought with duel dollars, in order, and stay unlocked. Their boosts add up, on top of the channel's stat limit. The lead pet stays the pet on the stream, and the other pets follow it in a short line.

- `server/room-economy.ts`: the new `petslot` shop kind, with the second and third slot prices.
- `server/pets.ts` and `server/room-routes.ts`: the `morePets` list on profiles, builds, looks and snapshots, with checks for slots, ownership and duplicates.
- `src/served/overlay-draw.ts`: the pets are drawn as a line behind the fighter.
- `src/dashboard/shop.ts` and `src/dashboard/fighter.ts`: the Pets tab shows the three places, the total boost and the Buy button for each locked slot.
- `src/admin/rules.ts`: the Shop section has the two new slot prices.

<!-- page -->
- New: Bring up to three pets on stream. Their boosts add up.
- New: Buy a second and a third pet slot with duel dollars on the Fighter page.
- New: Set the channel's second and third pet slot prices on the Mod page, in the Rules tab, Shop section.
- Changed: Tap an owned pet on the Fighter page to bring it, and tap it again to take it out. Tap another one to make it the lead.
- Changed: Pets, builds and the Wearing list show every pet you bring.
