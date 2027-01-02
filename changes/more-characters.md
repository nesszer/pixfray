---
bump: minor
page: More characters
---
116 more built-in fighters and 12 new chat bosses: the Kenney reserve, Scribble shapes and Extended Enemies, the rest of the LootStrike characters, enemies and bosses, the remaining Sengoku heroes, soldiers, yokai and variants, and the Xianxia heroes, monsters, variants and bosses.

- `scripts/build-characters.ts`: new Kenney packs, LootStrike enemy and boss packs, and 128 character entries.
- `boss: true` in `characters.json` (`bossOnly` in `scripts/build-characters.ts`) marks the 12 boss-only characters: `server/boss.ts` adds them to the chat boss, and the picker, the overlay's random fighters `!avatar` and fighter saves leave them out.
- `src/character-groups.ts`: group assignments for every new fighter.
- `src/served/lookalikes.ts`: look-alike families for recolours and variants.
- `docs/ASSET_LICENSES.md` and `docs/CHARACTER_RESERVE.md`: licenses and reserve status.
- `wyMob` and `wyBoss` now mirror every Sengoku and Xianxia monster; 8 live ones (Spear Ashigaru, Warrior Monk, Fox Demon, Shadow Wolf, Pale Ghost, Thunder Bird, River Snake, Toad Spirit) faced away from their opponent.

<!-- page -->
- New: 116 more built-in characters in the picker, grouped in look-alike families so two recolours rarely share a stage.
- New: 12 more chat bosses, from Lava Colossus to Jiaolong. They only appear in boss fights, so nobody can pick one as a fighter.
- Fixed: eight monsters, such as Shadow Wolf and River Snake, fought facing away from their opponent.
