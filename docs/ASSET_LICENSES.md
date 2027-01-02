# Asset licenses

Every image in `public/assets/` is listed below with its source, author and license. All 15 launch
characters are by **Kenney Vleugels (Kenney.nl)**. The 24 characters added in v3 are by **Kenney** and by
**pzUH** (OpenGameArt); v4 adds the turtle by **Sogomn** and 16 more by Kenney and pzUH; v5 adds 20 by **MoikMellah** (OpenGameArt); v6 adds 6 by **DezrasDragons** and **Chasersgaming** (OpenGameArt); v7 adds 6 by **drakzlin**, **ashuuya**, **ImogiaGames** and **Chasersgaming** (OpenGameArt); v8 adds 4 by **PixiVan** and **Segel** (OpenGameArt); v9 adds 6 by **nemezes** and **software_atelier** (OpenGameArt); v10 adds 3 by **IvoryRed**, **Duckhive** and **This But Dragons** (itch.io), v11 adds 4 by **Segel**, **ruberboy** and **Duckhive** (OpenGameArt and itch.io); v12 adds 14 by **Cethiel**, **Duckhive** and **elesrech** (OpenGameArt and itch.io), v13 adds 6 by **SpriteCanvas** (itch.io, AI-generated), v14 adds 30 by **willyee** (itch.io, AI-generated), v15 adds 39 more by **willyee** (itch.io, AI-generated), v16 adds 128 more: 26 by **Kenney** (Platformer Art Extended Enemies, Scribble Platformer, Platformer Art Deluxe and Abstract Platformer), 49 by **willyee** (LootStrike leftovers, Sengoku yokai/soldiers/variants and Xianxia originals/variants), 322 in all. Everything is licensed **Creative Commons Zero 1.0 Universal (CC0-1.0)**:
https://creativecommons.org/publicdomain/zero/1.0/

Attribution is optional under CC0; this project credits Kenney as a courtesy. The assets may be used
in personal and commercial projects, redistributed and modified. The software license (`LICENSE`,
AGPL-3.0) is separate from these asset licenses.

The artwork of the 15 launch characters is unchanged. Only the atlas layout changed: each pose was copied
into a single-row atlas, bottom-centre aligned in a fixed cell, so the frame rectangles in
`public/assets/characters.json` line up. The 24 v3 characters are built the same way by
`scripts/build-characters.ts` (`bun run build:characters`), which also resizes where noted below: the pzUH
art is scaled down to about 104 px tall (area average), pixel art is scaled up by a whole number with
nearest-neighbour (no blur), and smooth art is scaled up 2x with bilinear filtering. CC0 permits modification.
The script reads the original archives (listed below with their SHA-256 in the script), so the build is
repeatable.

## Platformer Characters 1 (5 characters, from v1)

- Source: https://kenney.nl/assets/platformer-characters
- Archive: https://kenney.nl/media/pages/assets/platformer-characters/b85f388c42-1677693768/kenney_platformer-characters.zip
- Included notice, byte-for-byte: `public/assets/KENNEY_LICENSE.txt`

| Catalog id | Label | File | Original name | Cell | Frames (in order) | Combat |
|---|---|---|---|---|---|---|
| `adventurer` | Adventurer | `adventurer.png` | Adventurer | 80 x 110 | walk1, walk2, idle, jump, cheer1, cheer2 | effects |
| `female` | Explorer | `female.png` | Female | 80 x 110 | same | effects |
| `player` | Player | `player.png` | Player | 80 x 110 | same | effects |
| `soldier` | Soldier | `soldier.png` | Soldier | 80 x 110 | same | effects |
| `zombie` | Zombie | `zombie.png` | Zombie | 80 x 110 | same | effects |

## Toon Characters 1 (6 characters, added in v2)

- Source: https://kenney.nl/assets/toon-characters
- Archive (downloaded 2026-10-01): https://kenney.nl/media/pages/assets/toon-characters/4e8a6e4e53-1774770819/kenney_toon-characters.zip
- Included notice, byte-for-byte: `public/assets/KENNEY_TOON_LICENSE.txt` ("Toon Characters ... License: (Creative Commons Zero, CC0)")
- Poses taken from `<Character>/PNG/Poses/character_<name>_<pose>.png` (96 x 128 each).

| Catalog id | Label | File | Original character | Cell | Frames (in order) | Combat |
|---|---|---|---|---|---|---|
| `toon-citizen` | Citizen | `toon-citizen.png` | Male person | 96 x 128 | walk0-walk7, idle, jump, cheer0, cheer1, attack0-attack2, hit, down | attack + ko frames |
| `toon-traveler` | Traveler | `toon-traveler.png` | Female person | 96 x 128 | same | attack + ko frames |
| `toon-ranger` | Ranger | `toon-ranger.png` | Male adventurer | 96 x 128 | same | attack + ko frames |
| `toon-scout` | Scout | `toon-scout.png` | Female adventurer | 96 x 128 | same | attack + ko frames |
| `toon-robot` | Robot | `toon-robot.png` | Robot | 96 x 128 | same | attack + ko frames |
| `toon-ghoul` | Ghoul | `toon-ghoul.png` | Zombie | 96 x 128 | same | attack + ko frames |

`ko` uses the `hit` and `down` poses; `attack` uses `attack0` to `attack2`.

## Platformer Art Complete Pack / Platformer Art Deluxe (5 characters: 4 added in v2, 1 in v16)

- Source: https://kenney.nl/assets/platformer-art-deluxe
- Archive (downloaded 2026-10-01): https://kenney.nl/media/pages/assets/platformer-art-deluxe/cb30f83169-1677696393/kenney_platformer-art-deluxe.zip
- Included notice, byte-for-byte: `public/assets/KENNEY_PLATFORMER_ART_LICENSE.txt` ("Platformer Art Complete Pack by Kenney Vleugels ... License (CC0)")
- Poses taken from `Extra animations and enemies/Alien sprites/alien<Colour>_<pose>.png` (66-70 x 92-96 each).

| Catalog id | Label | File | Original character | Cell | Frames (in order) | Combat |
|---|---|---|---|---|---|---|
| `alien-beige` | Beige Alien | `alien-beige.png` | alienBeige | 72 x 96 | walk1, walk2, stand, jump, hurt | effects for attack; `ko` = hurt |
| `alien-blue` | Blue Alien | `alien-blue.png` | alienBlue | 72 x 96 | same | effects for attack; `ko` = hurt |
| `alien-green` | Green Alien | `alien-green.png` | alienGreen | 72 x 96 | same | effects for attack; `ko` = hurt |
| `alien-pink` | Pink Alien | `alien-pink.png` | alienPink | 72 x 96 | same | effects for attack; `ko` = hurt |
| `yellow-alien` | Yellow Alien | `yellow-alien.png` | alienYellow | 72 x 96 | walk1, walk2, stand, jump, stand+jump, hurt | effects for attack; `ko` = hurt |

## New Platformer Pack 1.1 (9 characters, added in v3)

- Source: https://kenney.nl/assets/new-platformer-pack
- Archive (downloaded 2026-10-02): https://kenney.nl/media/pages/assets/new-platformer-pack/1896103897-1764756702/kenney_new-platformer-pack-1.1.zip
- Author: Kenney (www.kenney.nl); license CC0-1.0
- Included notice, byte-for-byte: `public/assets/KENNEY_NEW_PLATFORMER_LICENSE.txt` ("New Platformer Pack (1.1) ... License: (Creative Commons Zero, CC0)")
- Astronauts from `Sprites/Characters/Default/character_<colour>_*.png` at native size; animals from `Sprites/Enemies/Default/<name>_*.png`, scaled up 2x (bilinear).

| Catalog id | Label | File | Original character | Cell | Frames (in order) | Combat |
|---|---|---|---|---|---|---|
| `npp-mint` | Mint Astronaut | `npp-mint.png` | character_green | 84 x 101 | walk_a, walk_b, idle, jump, front, hit | effects for attack; `ko` = hit |
| `npp-violet` | Violet Astronaut | `npp-violet.png` | character_purple | 84 x 101 | same | effects for attack; `ko` = hit |
| `npp-rose` | Rose Astronaut | `npp-rose.png` | character_pink | 84 x 101 | same | effects for attack; `ko` = hit |
| `npp-gold` | Gold Astronaut | `npp-gold.png` | character_yellow | 84 x 101 | same | effects for attack; `ko` = hit |
| `npp-sand` | Sand Astronaut | `npp-sand.png` | character_beige | 84 x 101 | same | effects for attack; `ko` = hit |
| `npp-ladybug` | Ladybug | `npp-ladybug.png` | ladybug | 126 x 122 | walk_a, walk_b, rest, fly | effects |
| `npp-snail` | Snail | `npp-snail.png` | snail | 128 x 106 | walk_a, walk_b, rest | effects |
| `npp-mouse` | Mouse | `npp-mouse.png` | mouse | 128 x 98 | walk_a, walk_b, rest | effects |
| `npp-frog` | Frog | `npp-frog.png` | frog | 128 x 128 | idle, jump, rest | effects |

## Pixel Platformer 1.2 (4 characters added in v3, 5 in v4)

- Source: https://kenney.nl/assets/pixel-platformer
- Archive (downloaded 2026-10-02): https://kenney.nl/media/pages/assets/pixel-platformer/33bb4921eb-1696667883/kenney_pixel-platformer.zip
- Author: Kenney (www.kenney.nl); license CC0-1.0
- Included notice, byte-for-byte: `public/assets/KENNEY_PIXEL_PLATFORMER_LICENSE.txt` ("Pixel Platformer (1.2) ... License: (Creative Commons Zero, CC0)")
- Poses taken from `Tiles/Characters/tile_<nnnn>.png` (24 x 24), scaled up 4x with nearest-neighbour so the pixels stay sharp.

| Catalog id | Label | File | Original tiles | Cell | Frames (in order) | Combat |
|---|---|---|---|---|---|---|
| `pixel-green` | Pixel Green | `pixel-green.png` | tile_0000, tile_0001 | 80 x 92 | tile A, tile B | effects |
| `pixel-blue` | Pixel Blue | `pixel-blue.png` | tile_0002, tile_0003 | 80 x 92 | same | effects |
| `pixel-pink` | Pixel Pink | `pixel-pink.png` | tile_0004, tile_0005 | 80 x 92 | same | effects |
| `pixel-yellow` | Pixel Yellow | `pixel-yellow.png` | tile_0006, tile_0007 | 80 x 92 | same | effects |
| `pixel-diver` | Pixel Diver | `pixel-diver.png` | tile_0009, tile_0010 | 80 x 92 | same | effects |
| `pixel-block` | Angry Block | `pixel-block.png` | tile_0011, tile_0012 | 72 x 72 | same | effects |
| `pixel-spike` | Spike Helmet | `pixel-spike.png` | tile_0015, tile_0016 | 60 x 76 | same | effects |
| `pixel-bot` | Pixel Robot | `pixel-bot.png` | tile_0021, tile_0022 | 96 x 88 | same | effects |
| `pixel-bat` | Pixel Bat | `pixel-bat.png` | tile_0024, tile_0025, tile_0026 | 96 x 68 | walk 24, 25, 26, 25 | effects |

## Abstract Platformer (4 characters: 3 added in v3, 1 in v16)

- Source: https://kenney.nl/assets/abstract-platformer
- Archive (downloaded 2026-10-02): https://kenney.nl/media/pages/assets/abstract-platformer/a8f4badcb5-1677579172/kenney_abstract-platformer.zip
- Author: Kenney Vleugels (Kenney.nl); license CC0-1.0
- Included notice, byte-for-byte: `public/assets/KENNEY_ABSTRACT_PLATFORMER_LICENSE.txt` ("Abstract Platformer by Kenney Vleugels ... License (Creative Commons Zero, CC0)")
- Poses taken from `PNG/Players/Player <Colour>/player<Colour>_*.png`, scaled up 2x (bilinear).

| Catalog id | Label | File | Original character | Cell | Frames (in order) | Combat |
|---|---|---|---|---|---|---|
| `blob-blue` | Blue Blob | `blob-blue.png` | Player Blue | 128 x 108 | walk1-walk5, stand, up2, up1, hit, dead | effects for attack; `ko` = hit, dead |
| `blob-green` | Green Blob | `blob-green.png` | Player Green | 128 x 100 | same | effects for attack; `ko` = hit, dead |
| `blob-red` | Red Blob | `blob-red.png` | Player Red | 128 x 96 | same | effects for attack; `ko` = hit, dead |
| `blob-grey` | Grey Blob | `blob-grey.png` | Player Grey | 128 x 108 | same | effects for attack; `ko` = hit, dead |

## pzUH sprites on OpenGameArt (8 characters from 7 packs in v3, 6 more packs in v4)

- Author: pzUH, https://opengameart.org/users/pzuh; license CC0-1.0 (each page lists "License(s): CC0", checked 2026-10-02)
- The archives hold only images. The license record is `public/assets/OGA_PZUH_LICENSE.txt`, written for this project (it is not a copy of a file from the archives).
- Archives are fetched by `node scripts/build-characters.ts --download` into `.asset-src/` (not committed) and checked against the SHA-256 in the script. Frames are taken from each archive's `png/` folder and scaled down to about 104 px tall (area average).

| Catalog id | Label | File | Source page | Archive | Cell | Walk / idle / attack / ko frames | Combat |
|---|---|---|---|---|---|---|---|
| `knight` | Knight | `knight.png` | https://opengameart.org/content/the-knight-free-sprite | https://opengameart.org/sites/default/files/FreeKnight.zip | 110 x 104 | 10 / 10 / 5 / 4 | attack + ko frames |
| `santa` | Santa | `santa.png` | https://opengameart.org/content/santa-claus-free-sprites | https://opengameart.org/sites/default/files/SantaSprites.zip | 98 x 105 | 13 / 8 / none / none | effects |
| `ninja` | Ninja | `ninja.png` | https://opengameart.org/content/ninja-adventure-free-sprite | https://opengameart.org/sites/default/files/NinjaAdventure.zip | 124 x 105 | 10 / 10 / 5 / 4 | attack + ko frames |
| `cowgirl` | Cowgirl | `cowgirl.png` | https://opengameart.org/content/adventurer-girl-free-sprite | https://opengameart.org/sites/default/files/Adventure%20Girl.zip | 104 x 104 | 8 / 10 / 7 / 4 | attack + ko frames |
| `cowboy` | Cowboy | `cowboy.png` | https://opengameart.org/content/temple-run-free-sprite | https://opengameart.org/sites/default/files/TempleRun.zip | 86 x 104 | 10 / 10 / none / none | effects |
| `cat` | Cat | `cat.png` | https://opengameart.org/content/cat-dog-free-sprites | https://opengameart.org/sites/default/files/CatnDog.zip | 126 x 104 | 10 / 10 / none / 1 (hurt) | effects for attack |
| `dog` | Dog | `dog.png` | https://opengameart.org/content/cat-dog-free-sprites | https://opengameart.org/sites/default/files/CatnDog.zip | 124 x 104 | 10 / 10 / none / 1 (hurt) | effects for attack |
| `dino` | Dino | `dino.png` | https://opengameart.org/content/free-dino-sprites | https://opengameart.org/sites/default/files/FreeDinoSprite.zip | 128 x 60 | 10 / 10 / none / 4 | effects for attack |
| `cute-girl` | Cute Girl | `cute-girl.png` | https://opengameart.org/content/cute-girl-free-sprites | https://opengameart.org/sites/default/files/CuteGirlFiles.zip | 100 x 104 | 10 / 8 / none / 4 | effects for attack |
| `pumpkin` | Pumpkin | `pumpkin.png` | https://opengameart.org/content/jack-o-lantern-free-sprite | https://opengameart.org/sites/default/files/JackFree.zip | 98 x 105 | 10 / 10 / none / 4 | effects for attack |
| `ninja-girl` | Ninja Girl | `ninja-girl.png` | https://opengameart.org/content/ninja-girl-free-sprite | https://opengameart.org/sites/default/files/NinjaGirl.zip | 106 x 104 | 10 / 10 / 5 / 4 | attack + ko frames |
| `red-hat-boy` | Red Hat Boy | `red-hat-boy.png` | https://opengameart.org/content/red-hat-boy-free-sprites | https://opengameart.org/sites/default/files/redhatfiles.zip | 66 x 104 | 8 (run) / 10 / none / none | effects |
| `flat-boy` | Kid | `flat-boy.png` | https://opengameart.org/content/the-boy-free-sprites | https://opengameart.org/sites/default/files/FlatBoy.zip | 82 x 104 | 8 / 8 / none / none | effects |
| `robot` | Gold Robot | `robot.png` | https://opengameart.org/content/the-robot-free-sprite | https://opengameart.org/sites/default/files/RobotFree.zip | 124 x 107 | 8 (run) / 10 / 8 (melee) / 4 | attack + ko frames |

## Jumper Pack (5 characters, added in v4)

- Source: https://kenney.nl/assets/jumper-pack
- Archive (downloaded 2026-10-02): https://kenney.nl/media/pages/assets/jumper-pack/4654b2d2e5-1677666699/kenney_jumper-pack.zip
- Author: Kenney Vleugels (Kenney.nl); license CC0-1.0
- Included notice, byte-for-byte: `public/assets/KENNEY_JUMPER_LICENSE.txt` ("Jumper Pack by Kenney Vleugels ... License (Creative Commons Zero, CC0)")
- Poses taken from `PNG/Players/` and `PNG/Enemies/`, scaled down to about 104 px tall (area average).

| Catalog id | Label | File | Original sprites | Cell | Frames (in order) | Combat |
|---|---|---|---|---|---|---|
| `bunny-brown` | Brown Bunny | `bunny-brown.png` | bunny1_* | 76 x 104 | walk1, walk2, stand, jump, hurt, ready | effects for attack; `ko` = hurt |
| `bunny-purple` | Purple Bunny | `bunny-purple.png` | bunny2_* | 76 x 104 | same | effects for attack; `ko` = hurt |
| `spike-man` | Spike Man | `spike-man.png` | spikeMan_* | 80 x 104 | walk1, walk2, stand, jump | effects |
| `fly-man` | Propeller | `fly-man.png` | flyMan_* | 92 x 104 | fly, still_fly, stand, jump | effects |
| `wing-man` | Wing Bird | `wing-man.png` | wingMan1-wingMan5 | 128 x 74 | wingMan1-5 | effects |

## Animated turtle by Sogomn on OpenGameArt (1 character)

- Author: Sogomn, https://opengameart.org/users/sogomn; license CC0-1.0 (the page lists "License(s): CC0", checked 2026-10-02)
- The source is one 128 x 32 sprite sheet with four 32 x 32 walk frames. The license record is `public/assets/OGA_SOGOMN_LICENSE.txt`, written for this project.
- `node scripts/build-characters.ts --download` fetches the sheet into `.asset-src/` and checks its SHA-256. Frames are scaled up 4x with nearest neighbour (pixel art).

| Catalog id | Label | File | Source page | Archive | Cell | Walk / idle / attack / ko frames | Combat |
|---|---|---|---|---|---|---|---|
| `turtle` | Turtle | `turtle.png` | https://opengameart.org/content/animated-turtle | https://opengameart.org/sites/default/files/turtle_4.png | 112 x 56 | 4 / 1 / none / none | effects |

## MV Platformer by MoikMellah on OpenGameArt (20 characters, added in v5)

- Author: MoikMellah (OpenGameArt); license CC0-1.0 (each page lists "License(s): CC0", checked 2026-12-04)
- Pages: https://opengameart.org/content/mv-platformer-female-32x64 (female), https://opengameart.org/content/mv-platformer-male-32x64 (male),
  https://opengameart.org/content/mv-platformer-skeleton (skeleton), https://opengameart.org/content/goblin-corps-mv-platformer-set (goblins)
- Archives, fetched by `--download` and checked against the SHA-256 in the script: https://opengameart.org/sites/default/files/mvHumanWoman.zip,
  https://opengameart.org/sites/default/files/maleBase_0.zip, https://opengameart.org/sites/default/files/mvGoblin.zip, https://opengameart.org/sites/default/files/skeletonBase.png, https://opengameart.org/sites/default/files/bloodSkeletonBase.png
- The archives hold only images. The license record is `public/assets/OGA_MOIKMELLAH_LICENSE.txt`, written for this
  project (it is not a copy of a file from the archives).
- Each sheet is 10 columns of 32 x 64 cells; a frame is named by row and column in the archive's frameGuide.png, and
  scaled up 2x with nearest neighbour (pixel art). "walk 0,1-6" means row 0, columns 1 to 6.
- Not imported: the outfit, hat and hair layers and the colour variants. The archives ship them as separate images that
  the pipeline does not compose, so each sheet is used as its finished look only.

| Catalog id | Label | File | Archive frame | Cell | Frames (row,column) | Combat |
|---|---|---|---|---|---|---|
| `mv-woman-cleric` | MV Woman Cleric | `mv-woman-cleric.png` | mvHumanWoman/full/cleric.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 1,8; cheer 1,7 and 1,9; attack 2,4-6; ko 5,1 / 5,2 / 5,4 | attack + ko frames |
| `mv-woman-knight` | MV Woman Knight | `mv-woman-knight.png` | mvHumanWoman/full/knight.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 1,8; cheer 1,7 and 1,9; attack 2,4-6; ko 5,1 / 5,2 / 5,4 | attack + ko frames |
| `mv-woman-mage` | MV Woman Mage | `mv-woman-mage.png` | mvHumanWoman/full/mage.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 1,8; cheer 1,7 and 1,9; attack 2,4-6; ko 5,1 / 5,2 / 5,4 | attack + ko frames |
| `mv-woman-ninja` | MV Woman Ninja | `mv-woman-ninja.png` | mvHumanWoman/full/ninja.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 1,8; cheer 1,7 and 1,9; attack 2,4-6; ko 5,1 / 5,2 / 5,4 | attack + ko frames |
| `mv-woman-thief` | MV Woman Thief | `mv-woman-thief.png` | mvHumanWoman/full/thief.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 1,8; cheer 1,7 and 1,9; attack 2,4-6; ko 5,1 / 5,2 / 5,4 | attack + ko frames |
| `mv-woman-warrior` | MV Woman Warrior | `mv-woman-warrior.png` | mvHumanWoman/full/warrior.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 1,8; cheer 1,7 and 1,9; attack 2,4-6; ko 5,1 / 5,2 / 5,4 | attack + ko frames |
| `mv-man-adventurer` | MV Man Adventurer | `mv-man-adventurer.png` | maleBase/full/advnt_full.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 1,8; cheer 1,7 and 1,9; attack 2,4-6; ko 5,1 / 5,2 / 5,4 | attack + ko frames |
| `mv-man-ninja` | MV Man Ninja | `mv-man-ninja.png` | maleBase/full/ninja_full.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 1,8; cheer 1,7 and 1,9; attack 2,4-6; ko 5,1 / 5,2 / 5,4 | attack + ko frames |
| `mv-skeleton` | MV Skeleton | `mv-skeleton.png` | skeletonBase.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 1,8; cheer 1,7 and 1,9; attack 2,4-6; ko 5,1 / 5,2 / 5,4 | attack + ko frames |
| `mv-skeleton-blood` | MV Skeleton (Bloody) | `mv-skeleton-blood.png` | bloodSkeletonBase.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 1,8; cheer 1,7 and 1,9; attack 2,4-6; ko 5,1 / 5,2 / 5,4 | attack + ko frames |
| `goblin-peasant` | Goblin Peasant | `goblin-peasant.png` | mvGoblin/full/goblin.peasant.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 0,8; cheer 0,7 and 0,9; attack 2,4-6; ko 1,3 and 1,6 | attack + ko frames |
| `goblin-soldier` | Goblin Soldier | `goblin-soldier.png` | mvGoblin/full/goblin.soldier.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 0,8; cheer 0,7 and 0,9; attack 2,4-6; ko 1,3 and 1,6 | attack + ko frames |
| `goblin-guard` | Goblin Guard | `goblin-guard.png` | mvGoblin/full/goblin.guard.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 0,8; cheer 0,7 and 0,9; attack 2,4-6; ko 1,3 and 1,6 | attack + ko frames |
| `goblin-knight` | Goblin Knight | `goblin-knight.png` | mvGoblin/full/goblin.knight.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 0,8; cheer 0,7 and 0,9; attack 2,4-6; ko 1,3 and 1,6 | attack + ko frames |
| `goblin-lord` | Goblin Lord | `goblin-lord.png` | mvGoblin/full/goblin.lord.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 0,8; cheer 0,7 and 0,9; attack 2,4-6; ko 1,3 and 1,6 | attack + ko frames |
| `goblin-battle-lord` | Goblin Battle Lord | `goblin-battle-lord.png` | mvGoblin/full/goblin.battleLord.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 0,8; cheer 0,7 and 0,9; attack 2,4-6; ko 1,3 and 1,6 | attack + ko frames |
| `goblin-mage` | Goblin Mage | `goblin-mage.png` | mvGoblin/full/goblin.mage.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 0,8; cheer 0,7 and 0,9; attack 2,4-6; ko 1,3 and 1,6 | attack + ko frames |
| `goblin-assassin` | Goblin Assassin | `goblin-assassin.png` | mvGoblin/full/goblin.assassin.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 0,8; cheer 0,7 and 0,9; attack 2,4-6; ko 1,3 and 1,6 | attack + ko frames |
| `goblin-samurai` | Goblin Samurai | `goblin-samurai.png` | mvGoblin/full/goblin.samurai.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 0,8; cheer 0,7 and 0,9; attack 2,4-6; ko 1,3 and 1,6 | attack + ko frames |
| `goblin-centurion` | Goblin Centurion | `goblin-centurion.png` | mvGoblin/full/goblin.centurion.png | 64 x 128 | walk 0,1-6; idle 0,0; jump 0,8; cheer 0,7 and 0,9; attack 2,4-6; ko 1,3 and 1,6 | attack + ko frames |

## Combat fallback flag

Entries without an `attack` animation carry `"combatFallback": "effects"` in `characters.json`.
The overlay plays flash, shake and fade effects over `idle` for them (CONTRACTS.md section 5).

## Custom uploads

Characters uploaded by the broadcaster or moderators through `/admin` are stored in the channel's
Durable Object, not in this repository. The uploader is responsible for having the rights to the
image. Their catalog entries carry `"license": "Uploaded by channel staff"`.

## Reserve

More vetted free characters, ready to import later, are listed in `docs/CHARACTER_RESERVE.md`.
They are not bundled and need a row here when they are added.

## Heading font

- File: `public/assets/fonts/fraunces-latin.woff2` (Latin subset, variable weight 500-700, unchanged)
- Font: Fraunces by Undercase Type (Phaedra Charles and Flavia Zimbardi), https://github.com/undercasetype/Fraunces
- Downloaded 2026-10-01 from Google Fonts (`fonts.gstatic.com/s/fraunces/v38`)
- License: SIL Open Font License 1.1. Included notice, byte-for-byte: `public/assets/fonts/FRAUNCES_OFL.txt`

The site's look takes cues from Hearthstone's dark tavern pages, but uses no Blizzard artwork, logos
or fonts.

## DezrasDragons and Chasersgaming on OpenGameArt (6 characters, added in v6)

- Authors: DezrasDragons (5 characters) and Chasersgaming (1 character), both on OpenGameArt; license CC0-1.0 (each page lists "License(s): CC0" alone, checked 2026-12-04)
- Pages: https://opengameart.org/content/samurai-animated, https://opengameart.org/content/classic-pirate-captain-animated,
  https://opengameart.org/content/mechanic-animated, https://opengameart.org/content/ninja-animated,
  https://opengameart.org/content/gentleman-spy-animated, https://opengameart.org/content/rpg-asset-character-soldier-sms
- Archives, fetched by `--download` and checked against the SHA-256 in the script: https://opengameart.org/sites/default/files/Samurai.zip,
  Pirate.zip, Mechanic.zip, Ninja.zip, GentlemanSpy.zip (DezrasDragons) and SMS%20RPG%20Soldier%20FREE%20Files.zip (Chasersgaming),
  all under https://opengameart.org/sites/default/files/
- The archives hold no license file. The notices are `public/assets/OGA_DEZRASDRAGONS_LICENSE.txt` and
  `public/assets/OGA_CHASERSGAMING_LICENSE.txt`, written for this project (not copies of archive files).
- DezrasDragons: the 1x frames (`1x/<name>_<n>.png`, about 40 x 29) are used. Walk is the run cycle, cheer is two jump frames.
  Scaled up 4x with nearest neighbour; Shadow Ninja and Gentleman Spy are 5x.
- RPG Soldier: east-facing 16 x 24 frames, sliced from the archive's 4-frame strips and single frames, scaled 4x.
- Not imported: the DezrasDragons `x_*` frames (the archive does not say what they show, so they are not used as ko frames),
  the north, south and west frames, and the GIF previews. Not imported from Chasersgaming: the Vigilante page links the same
  archive as the Renegade page (identical SHA-256), and Brawler Renegade and NES Zombie have no jump frame; the NES Pirate
  sheet has no jump frame. (The Caveman sheet, skipped here, was imported in v7.)

| Catalog id | Label | File | Archive frames | Cell | Frames (in order) | Combat |
|---|---|---|---|---|---|---|
| `samurai-warrior` | Samurai Warrior | `samurai-warrior.png` | Samurai.zip 1x | 112 x 88 | walk run 0-5; idle 0-3; jump 0-3; cheer jump 1, jump 3; attack 0-3 | attack frames; no ko |
| `pirate-captain` | Pirate Captain | `pirate-captain.png` | Pirate.zip 1x | 108 x 92 | walk run 0-5; idle 0-3; jump 0-5; cheer jump 1, jump 3; attack 0-4 | attack frames; no ko |
| `mechanic` | Mechanic | `mechanic.png` | Mechanic.zip 1x | 116 x 88 | walk run 0-5; idle 0-3; jump 0-3; cheer jump 0, jump 1; attack 0-2 | attack frames; no ko |
| `shadow-ninja` | Shadow Ninja | `shadow-ninja.png` | Ninja.zip 1x | 126 x 100 | walk run 0-5; idle 0-3; jump 0-3; cheer jump 0, jump 3; attack 0-2 | attack frames; no ko |
| `gentleman-spy` | Gentleman Spy | `gentleman-spy.png` | GentlemanSpy.zip 1x | 90 x 80 | walk run 0-5; idle 0-3; jump 0-3; cheer jump 1, jump 3; attack 0-2 | attack frames; no ko |
| `rpg-soldier` | RPG Soldier | `rpg-soldier.png` | SMS RPG Soldier FREE Files: WALK and IDLE EAST strips, JUMP, ATTACK PUNCH and KICK, HIT HURT (EAST) | 68 x 96 | walk strip 0-3; idle strip 0-3; jump; cheer idle 0, jump; attack punch, kick; ko hurt | attack + ko frames |

## drakzlin, ashuuya, ImogiaGames and Chasersgaming on OpenGameArt (6 characters, added in v7)

- Authors on OpenGameArt: drakzlin (1 character), ashuuya (1), ImogiaGames (3) and Chasersgaming (1);
  license CC0-1.0 (each page lists "License(s): CC0" alone, checked 2026-12-04)
- Pages: https://opengameart.org/content/space-soldier-sprite-sheet-32x32 (drakzlin),
  https://opengameart.org/content/2d-chibi-ninja-8-actions (ashuuya),
  https://opengameart.org/content/pixel-character-01-onur, https://opengameart.org/content/pixel-character-02-james,
  https://opengameart.org/content/pixel-character-03-frank (ImogiaGames),
  https://opengameart.org/content/character-animations-caveman (Chasersgaming)
- Files, fetched by `--download` and checked against the SHA-256 in the script, all under https://opengameart.org/sites/default/files/:
  trooper_stripes_all.zip, ashuuya_chibi-ninja-2d.zip, sheet-pixelchar-01.png, sheet-pixelchar03-james.png, sheet-pixelchar-02.png,
  and spr_caveman_0_1.png
- Licence notices: `public/assets/OGA_DRAKZLIN_LICENSE.txt`, `public/assets/OGA_ASHUUYA_LICENSE.txt`,
  `public/assets/OGA_IMOGIAGAMES_LICENSE.txt` and `public/assets/OGA_CHASERSGAMING_LICENSE.txt` are written for this project
  (none of these files carries a licence file). The ImogiaGames pages describe each character as a remix of Frozenen's CC0
  "Random Pixel Characters" (https://opengameart.org/content/random-pixel-characters-0).
- Space Soldier: the Trooper strips (32 x 32 cells, facing right), scaled up 4x with nearest neighbour.
- Chibi Ninja: one sheet per action, each an even row of touching frames (run 79 px, idle 64, jump 67, sword 86 wide),
  read as `auto` frames of one cell region each and scaled down to about 104 px tall. 3/4 view facing right; the walk
  sheet faces the viewer, so walk uses the run frames. Hurt and death frames overlap unevenly, so it has no ko.
- Onur, James and Frank: 8 x 16 tiles (Frank 8 x 18) of 3/4-view figures facing right, scaled up 6x with nearest neighbour.
- Caveman: the labelled 256 x 544 sheet, read as `auto` frames of each 32 px action row, scaled up 3x.
- Not imported: drakzlin's enemies, items and shots; the ninja's walk, climb, hurt and death sheets; the ImogiaGames front
  and back walks and talking portraits; the caveman's climb, crawl, push, shimmy and swim rows and its second sheet
  (spr_caveman_0_2.png).
- Skipped in this batch (checked 2026-12-04): rgsdev Stick Fighter (imported, then removed: black line art that disappears
  on the site's dark background); rgsdev Character Prototype (front-facing figure, not clearly right-facing); ruberboy Wizard
  (no jump frame); ImogiaGames Bit Era Extended (one static pose per file, no animation); Chasersgaming NES Pirate
  (no jump frame among idle, walk, run, climb, push, pull, attack, hit, acquire and block); comphonia Dark Knight (built from
  its Unity .meta sprite rects, then dropped: its near-black armour has no pixel at 3:1 contrast against the site's
  background, darker than Stick Fighter).

| Catalog id | Label | File | Archive frames | Cell | Frames (in order) | Combat |
|---|---|---|---|---|---|---|
| `space-soldier` | Space Soldier | `space-soldier.png` | trooper_stripes_all.zip, Trooper strips (32 x 32) | 128 x 128 | walk 8; idle 4; jump 8; cheer jump 0, 4; attack 8; killed 4 | attack + ko frames |
| `chibi-ninja` | Chibi Ninja | `chibi-ninja.png` | ashuuya_chibi-ninja-2d.zip: run, idle, jumpfall, attack-sword sheets | 74 x 104 | walk run 0-5; idle 0-1; jump 0-1; cheer jump 0-1; attack sword 0, 1, 5 | attack frames; no ko |
| `pixel-onur` | Onur | `pixel-onur.png` | sheet-pixelchar-01.png (8 x 16 tiles) | 54 x 96 | walk row 3 0-3; idle row 3 0; jump row 4 0-1; cheer row 4 0, row 5 0; attack row 5 0-2 | attack + ko (row 6 0, row 7 0) |
| `pixel-james` | James | `pixel-james.png` | sheet-pixelchar03-james.png (8 x 16 tiles) | 48 x 96 | walk row 3 0-3; idle row 3 0; jump row 4 0-1; cheer row 4 0, row 5 0; attack row 5 0-2 | attack + ko (row 6 0, row 7 0) |
| `pixel-frank` | Frank | `pixel-frank.png` | sheet-pixelchar-02.png (8 x 18 tiles) | 54 x 108 | walk row 3 0-3; idle row 3 0; jump row 4 0-1; cheer row 4 0, row 5 0; attack row 5 0-2 | attack + ko (row 6 1, row 7 0) |
| `caveman` | Caveman | `caveman.png` | spr_caveman_0_1.png, 32 px action rows | 96 x 96 | walk 0-5; idle; jump jumping 0-3, falling; cheer falling, jumping 2; attack 0-3 | attack + ko (death 0-4) |

## PixiVan and Segel on OpenGameArt (4 characters, added in v8)

- Authors on OpenGameArt: PixiVan (1 character) and Segel (3); license CC0-1.0 (each page lists "License(s): CC0" alone,
  checked 2026-12-04)
- Pages: https://opengameart.org/content/knight-hero-platformer-animation-pack (PixiVan),
  https://opengameart.org/content/samurai-character, https://opengameart.org/content/trainee-knight-character,
  https://opengameart.org/content/adventurer-and-slime-game-sprites (Segel)
- Files, fetched by `--download` and checked against the SHA-256 in the script, all under https://opengameart.org/sites/default/files/:
  knight_hero_platfomer.zip, samurai1.zip, tffree1.zip, free_rpg_sprites.zip
- Licence notices: `public/assets/OGA_PIXIVAN_LICENSE.txt` and `public/assets/OGA_SEGEL_LICENSE.txt` are written for this project
  (the archives carry no CC0 statement; Segel's read-me files give only the author's name).
- Hero Knight: the 22 x 24 strips (one row per action), read as tiles and scaled up 5x with nearest neighbour. Walk is the Walk
  strip, jump is Jump tile 1, the ko is Hit Back tiles 1-5 (tile 0 is blank). No attack: the attack strips are 30 px tall.
- Ronin, Trainee Knight and Sword Adventurer: full frames (595 x 483, 1250 x 1141, 1333 x 936) scaled down to 104 px tall. Walk
  uses the run frames; jump is the first jump frame; attack is the first attack set (Ronin: Attack1; Trainee: no-effect
  attack; Adventurer: Slash).
- Not imported: Segel's Mini Boxing (no jump frame); Segel's Tiny Kitten, Cute Teddy Bear and Cute Polar Bear (front-facing
  figures, not right-facing); Cethiel's Zombie - Fully Animated and Dragon - Fully Animated (no jump frame); the Slime in
  Adventurer and Slime (no jump frame).

| Catalog id | Label | File | Archive frames | Cell | Frames (in order) | Combat |
|---|---|---|---|---|---|---|
| `hero-knight` | Hero Knight | `hero-knight.png` | knight_hero_platfomer.zip, Knight Hero Platfomer strips (22 x 24) | 120 x 110 | walk 0-5; idle 0-4; jump 1; cheer jump 1, 2; ko 1-5 | ko frames; no attack |
| `ronin` | Ronin | `ronin.png` | samurai1.zip, Samurai1 frames (595 x 483) | 128 x 72 | walk run 0-7; idle 0-9; jump 0; cheer jump 0, fall 0; attack Attack1 0-7; ko dead 0-7 | attack + ko |
| `trainee-knight` | Trainee Knight | `trainee-knight.png` | tffree1.zip, Trainee Knight frames (1250 x 1141) | 126 x 75 | walk run 0-9; idle 0-11; jump 0; cheer jump 0, fall 0; attack no-effect 0-7; ko dead 0-7 | attack + ko |
| `sword-adventurer` | Sword Adventurer | `sword-adventurer.png` | free_rpg_sprites.zip, Adventurer frames (1333 x 936) | 128 x 62 | walk run 0-9; idle 0-11; jump up 0; cheer up 0, fall 0; attack slash 0-7; ko dead 0-8 | attack + ko |

## nemezes and software_atelier on OpenGameArt (6 characters, added in v9)

- Authors on OpenGameArt: nemezes (3 characters) and software_atelier (3); license CC0-1.0 (each page lists "License(s): CC0" alone,
  checked 2026-12-04)
- Pages: https://opengameart.org/content/fighter-moustache-man (nemezes), https://opengameart.org/content/dog-platformer-fighter (nemezes),
  https://opengameart.org/content/formal-adventurer-guy (nemezes), https://opengameart.org/content/cowboy (software_atelier),
  https://opengameart.org/content/gangster (software_atelier), https://opengameart.org/content/margery-limited (software_atelier)
- Files, fetched by `--download` and checked against the SHA-256 in the script, all under https://opengameart.org/sites/default/files/:
  FighterMoustacheMan.zip, dog%20platformer%20fighter.zip, AdvFormalGuy.zip, Cowboy%204%20HiRes_0.zip, Cowboy%202%20HiRes_0.zip,
  Margery_Limited_0.zip
- Licence notices: `public/assets/OGA_NEMEZES_LICENSE.txt` and `public/assets/OGA_SOFTWARE_ATELIER_LICENSE.txt`, written for this project
  (the archives carry no CC0 statement).
- Moustache Man, Dog Fighter and Formal Adventurer: full frames facing right, scaled down to 104 px tall. Walk is the walking set (the run
  sets are not used), jump is the first jump frame, cheer is jump then fall, attack is the attack set.
- Cowboy Gunslinger and Gangster: 45 px pixel art scaled up 2x with nearest neighbour; 4x would overflow the 128 px cell, so they are
  shorter (84 and 76 px tall). Margery: 24 x 26 pixel art, scaled up 4x. All sets are right-facing frames only.
- Not imported (checked 2026-12-04): nemezes' Jampa Beat'em up Guys (the frames sit on two labelled sheets with text between them, so
  they need hand-cut rectangles); veeru5656's Ninja Character (near-black figure, dropped under the dark-art rule); ChiliGames' Knight and
  knight animation (front-facing 3/4 figures with the sword across the body, not right-facing, so its Blue, Bronze, Green and Red
  knights are out); sonild's Chibi Swordman (3/4 front view, not right-facing).

| Catalog id | Label | File | Archive frames | Cell | Frames (in order) | Combat |
|---|---|---|---|---|---|---|
| `moustache-man` | Moustache Man | `moustache-man.png` | FighterMoustacheMan.zip, walking1, StandIdle1, atack, jump, falling | 112 x 115 | walk walking1 0-14; idle 0-7; jump 0; cheer jump 0, fall 0; attack atack 0-7 | attack; no ko |
| `dog-fighter` | Dog Fighter | `dog-fighter.png` | dog platformer fighter.zip, walking, Idle1, Punch, jump1, jump2 | 114 x 126 | walk 0-14; idle 0-7; jump 0; cheer jump1 0, jump2 0; attack punch 0-7 | attack; no ko |
| `formal-adventurer` | Formal Adventurer | `formal-adventurer.png` | AdvFormalGuy.zip, walking, idle-stand, atack, jump, falling | 106 x 115 | walk 0-13; idle 0-7; jump 0; cheer jump 0, fall 0; attack atack 0-5 | attack; no ko |
| `cowboy-gunslinger` | Cowboy Gunslinger | `cowboy-gunslinger.png` | Cowboy 4 HiRes.zip, walk/idle with gun, jump without gun, shoot, jump shoot | 86 x 84 | walk 0-3; idle 0-3; jump 0; cheer jump shoot 0-3; attack shoot 0-3 | attack; no ko |
| `gangster` | Gangster | `gangster.png` | Cowboy 2 HiRes.zip, walk/idle with gun, jump without gun, shoot, jump shoot | 108 x 76 | walk 0-3; idle 0-3; jump 0; cheer jump shoot 0-3; attack shoot 0-3 | attack; no ko |
| `margery` | Margery | `margery.png` | Margery_Limited_0.zip, Run Right, Idle Right, Jump Right | 92 x 104 | walk run right 0-5; idle right 0-1; jump 0; cheer jump 0, idle 1 | effects (no attack, no ko) |

## IvoryRed, Duckhive and This But Dragons on itch.io (3 characters, added in v10)

- Authors on itch.io: IvoryRed (archer), Duckhive (super-clown-bro) and This But Dragons (crypt-spider); licence "Creative Commons
  Zero v1.0 Universal" on each page (CC0-1.0; checked 2026-12-04). Each "name your own price" download was taken at $0 through the
  page's own download link.
- Pages: https://ivoryred.itch.io/rpg-miniatures-the-archer, https://duckhive.itch.io/super-clown-bro,
  https://thisbutdragons.itch.io/crypt-platformer-enemy-assets
- Files: the archives are saved by hand into `.asset-src/`, because their download links expire, so `--download` does not fetch them
  (the script prints the page instead). Pinned SHA-256 in the script: itch-ivoryred-the-archer.zip,
  itch-duckhive-super-clown-bro.zip, itch-thisbutdragons-crypt-enemy-assets.zip.
- Licence notices: `public/assets/ITCH_IVORYRED_LICENSE.txt`, `public/assets/ITCH_DUCKHIVE_LICENSE.txt` and
  `public/assets/ITCH_THISBUTDRAGONS_LICENSE.txt`, written for this project (the archives carry no CC0 statement).
- Archer: 72 x 48 frames read as tiles; the 16 px figure is scaled up 6x. Walk is the walk sheet, idle the idle sheet, jump the first
  two jump frames, cheer the jump frames then idle. No attack or ko: the attack and death sets reach wider than the walk, and the
  shared crop would overflow the 128 px cell.
- Super Clown Bro: 64 x 64 frames, scaled up 6x. Walk is Walk_Run tiles 0-3, jump the Jump frame, ko the Hurt frame.
- Crypt Spider: 24 x 24 frames; the 14 px figure is scaled up 5x (6x would be 132 px wide). Walk is the Move set, idle the Idle set,
  jump the Jump set (frames 0 and 5 for the cheer). No attack or ko. It is 70 px tall, shorter than the 90-120 px target, for that reason.

| Catalog id | Label | File | Archive frames | Cell | Frames (in order) | Combat |
|---|---|---|---|---|---|---|
| `archer` | Archer | `archer.png` | archer pack Rpg Miniatures zip, Walk, Idle, Jump sheets (72 x 48) | 102 x 96 | walk 0-2; idle 0-4; jump 0-1; cheer jump 0-1, idle 0 | effects (no attack, no ko) |
| `super-clown-bro` | Super Clown Bro | `super-clown-bro.png` | itch-duckhive-super-clown-bro zip, Walk_Run, Idle, Jump, Hurt (64 x 64) | 126 x 108 | walk 0-3; idle 0; jump 0; cheer jump 0, idle 0; ko 0 | effects (ko, no attack) |
| `crypt-spider` | Crypt Spider | `crypt-spider.png` | Crypt Enemy Sprites zip, Spider Move, Idle, Jump (24 x 24) | 110 x 70 | walk 0-4; idle 0-2; jump 0; cheer jump 0, 5 | effects (no attack, no ko) |

Not imported (checked 2026-12-04):
- Duckhive's Bunny and Squirrel: see v11 below (Cow and Goose were imported in v11).
- This But Dragons' Platformer Explorer: its walk and jump sheets are 32 px tall and its idle and attack sheets 28 px, so one cell
  size would cut the feet.
- This But Dragons' Mummy and Bat in the crypt pack: no jump frame.
- elesrech's 20 Pixel Monsters & Enemies: see v11 below.
- Stealthix's Animated Monsters on OpenGameArt: three unlabelled rows of 39-40 frames; no jump frame could be identified.
- Dead Revolver's Pixel Prototype Player Sprites: minimum price $9.99, skipped.

## Cethiel, Duckhive's bunny and elesrech's monsters (14 characters, added in v12)

- Cethiel, Dragon and Zombie (OpenGameArt): https://opengameart.org/content/dragon-fully-animated and
  https://opengameart.org/content/zombie-fully-animated. License(s): CC0 alone on each page (checked 2026-12-04). The
  archives have no licence statement (the read-me files give links and credits only), so the notice is
  `public/assets/OGA_CETHIEL_LICENSE.txt`, written for this project.
- Duckhive, Bunny: https://duckhive.itch.io/bunny (licence line CC0; name your own price with a minimum of $0, checked
  2026-12-04). The page offers one bunny, Hip Hop, with Idle, Walk and Turn sets; there is no brown or purple version.
  Notice: `public/assets/ITCH_DUCKHIVE_LICENSE.txt`.
- elesrech, Pixel Monsters & Enemies: https://elesrech.itch.io/pixel-monsters-enemies-asset-pack (asset licence
  "Creative Commons Zero v1.0 Universal"; minimum price $0, checked 2026-12-04). Notice: `public/assets/ITCH_ELESRECH_LICENSE.txt`.
- Archives (SHA-256 pinned): oga_cethiel_dragon.zip, oga_cethiel_zombie.zip, itch-duckhive-bunny.zip and
  itch-elesrech-pixel-monsters.zip. The two itch.io archives are saved by hand (`manual` packs).
- Dragon: 725 x 445 frames facing left, so they are mirrored with `flip`. The dragon is about 2 : 1 wide, so the 128 px cell
  sets the scale and it is 65 px tall, under the 90-120 px target. No jump or cheer frames.
- Zombie Walker: 384 x 288 grid cells read as `tile` frames (21 cells a row on the 8192 px sheets; the build now counts
  whole cells only). Walk, idle, attack and death use the first 10 cells of each sheet. It faces right in the art.
- Bunny: 64 px tiles, Walk 4 frames and Idle 2, scaled up 5x and mirrored (it faces left). Turn is not a jump, so there is none.
- elesrech: 11 monsters with a walk loop, each scaled up 3x and mirrored (every one faces left in the pack). Their frames
  touch, so each strip is cut into equal columns. The cultist has no idle strip, so its walk frames stand in for idle.
  Not imported: the rat and snake (too small to read as fighters), the mummy and mud men (dim brown on near-black, and no
  idle for the mud men), the bats, ghosts, spirits and killer fly (flying, with no walk on the ground).

| Catalog id | Label | File | Archive frames | Cell | Frames (in order) | Combat |
|---|---|---|---|---|---|---|
| `dragon` | Dragon | `dragon.png` | oga_cethiel_dragon.zip, Walking, Idle, Attack 1, Death (725 x 445 PNG per frame) | 128 x 65 | walk every 10th of 161; idle every 20th; attack every 10th; ko every 30th of 301 | attack + ko |
| `zombie-walker` | Zombie Walker | `zombie-walker.png` | oga_cethiel_zombie.zip, Walk, Idle Battle, Attack 1, Death (384 x 288 cells) | 110 x 113 | walk 0-9; idle 0-9; attack 0-9; ko 0-9 (tiles) | attack + ko |
| `bunny-hip-hop` | Hip Hop Bunny | `bunny-hip-hop.png` | itch-duckhive-bunny.zip, Walk, Idle (64 x 64 tiles) | 120 x 105 | walk 0-3; idle 0-1 | effects (no attack, no ko) |
| `pixel-skeleton` | Pixel Skeleton | `pixel-skeleton.png` | itch-elesrech-pixel-monsters.zip, 04_skeleton pink walk and idle (32 px strips of 2) | 48 x 96 | walk 2; idle 2 | effects (no attack, no ko) |
| `pixel-skeleton-warrior` | Skeleton Warrior | `pixel-skeleton-warrior.png` | 05_skeleton_warrior pink walk and idle (32 px strips of 2) | 48 x 96 | walk 2; idle 2 | effects (no attack, no ko) |
| `pixel-ghoul` | Pixel Ghoul | `pixel-ghoul.png` | 07_ghoul green walk and idle (32 px strips of 2) | 46 x 96 | walk 2; idle 2 | effects (no attack, no ko) |
| `pixel-zombie` | Pixel Zombie | `pixel-zombie.png` | 08_zombie blue walk and idle (32 px strips of 2) | 48 x 96 | walk 2; idle 2 | effects (no attack, no ko) |
| `pixel-goblin` | Pixel Goblin | `pixel-goblin.png` | 09_goblin blue walk and idle (32 px strips of 2) | 48 x 84 | walk 2; idle 2 | effects (no attack, no ko) |
| `pixel-demon` | Pixel Demon | `pixel-demon.png` | 12_demon red walk and idle (48 px strips of 2) | 72 x 96 | walk 2; idle 2 | effects (no attack, no ko) |
| `pixel-hyena` | Pixel Hyena | `pixel-hyena.png` | 20_hyena blue walk (128 px strip of 4) and idle (64 px strip of 2) | 94 x 93 | walk 0-3; idle 0-1 | effects (no attack, no ko) |
| `pixel-raptor` | Pixel Raptor | `pixel-raptor.png` | 18_raptor green walk and idle (64 px strips of 2) | 94 x 96 | walk 2; idle 2 | effects (no attack, no ko) |
| `pixel-triceratops` | Pixel Triceratops | `pixel-triceratops.png` | 19_triceratops pink walk and idle (64 px strips of 2) | 96 x 96 | walk 2; idle 2 | effects (no attack, no ko) |
| `pixel-toad` | Pixel Toad | `pixel-toad.png` | 14_toad green walk and idle (64 px strips of 2) | 96 x 90 | walk 2; idle 2 | effects (no attack, no ko) |
| `pixel-cultist` | Pixel Cultist | `pixel-cultist.png` | 17_cultist blue walk (64 px strip of 2); no idle strip, so walk stands in | 76 x 96 | walk 2; idle = walk | effects (no attack, no ko) |

## Scene backdrops

- Files: `public/assets/scene/*.webp`, including the scroll frames in `public/assets/scene/seq/`, and
  `public/assets/home/*.webp` (what the home page shows until its live scene runs)
- Rendered for this project: stills of the site's own 3D intro scene on the home page (`src/intro/`), with fades
  and crops added afterwards. Fighters that appear in them are the CC0 characters listed above.
  No third-party artwork beyond those; same license as the code.
- Browsers keep these pictures for a day and may reuse them for a week more, so a redrawn picture gets a new file name.

## Site icon

- Files: `public/favicon.svg`, `public/favicon.ico`, `public/apple-touch-icon.png`
- A five-pip die face drawn for this project (no third-party artwork), same license as the code.

## Segel, ruberboy and Duckhive (4 characters, added in v11)

- Segel, Mini Boxing Character: https://opengameart.org/content/mini-boxing-character (CC0 alone on the page, checked 2026-12-04).
  The archive's ReadMe links to a paid full pack; the free Lite frames used here are the ones on the OpenGameArt page. Notice: `public/assets/OGA_SEGEL_LICENSE.txt`.
- ruberboy, Wizard (animated): https://opengameart.org/content/wizard-characteranimated (CC0 alone). Notice: `public/assets/OGA_RUBERBOY_LICENSE.txt` (written by hand).
- Duckhive, Cow and Goose: https://duckhive.itch.io/cow and https://duckhive.itch.io/goose (licence line CC0, free download). Notice: `public/assets/ITCH_DUCKHIVE_LICENSE.txt`.
- Archives (SHA-256 pinned): oga_segel_mini-boxing.zip (MiniBoxing.zip), oga_ruberboy_magician.zip (magician_v1.0.zip), itch-duckhive-cow.zip, itch-duckhive-goose.zip.
- None of the four has a jump or cheer frame. Their catalog entries leave those lists out, and the overlay moves the sprite instead.
- The goose is at pixel 3: the flap's wings make pixel 4 136 px wide. The cow is at pixel 6 and 78 px tall, because its art is 20 px wide and pixel 7 would overflow 128 px.
- Not imported (checked 2026-12-04): Cethiel's Zombie (the 8192 px atlas is 21 cells of 384 x 288, not a grid the build reads; skipped for now), Cethiel's Dragon (faces left), Segel's Adventurer Slime (front-facing), Chasersgaming's NES Pirate (front or three-quarter), This But Dragons' Mummy and Bat (front-facing), Duckhive's Bunny (faces left) and Squirrel (silhouette changes between frames), elesrech's 20 Pixel Monsters & Enemies (every monster faces left, or has no walk loop).

| Catalog id | Label | File | Archive frames | Cell | Frames (in order) | Combat |
|---|---|---|---|---|---|---|
| `segel-mini-boxing` | Mini Boxer | `segel-mini-boxing.png` | oga_segel_mini-boxing.zip, MiniBoxingSpriteLite Walk, Idle, PunchRight, KO (499 x 489) | 128 x 84 | walk 0-9; idle 0-9; attack 0-5; ko 0-9 | attack + ko |
| `ruberboy-wizard` | Ruberboy Wizard | `ruberboy-wizard.png` | oga_ruberboy_magician.zip, magician sequences walk, idle, attack, die (about 300 x 470) | 122 x 107 | walk 0-24; idle 0-24; attack 0-12; ko die 0, 4 ... 36 | attack + ko |
| `cow` | Cow | `cow.png` | itch-duckhive-cow.zip, Walk and Idle tiles (64 x 64) | 120 x 78 | walk 0-5; idle 0-5 | effects (no attack, no ko) |
| `goose` | Goose | `goose.png` | itch-duckhive-goose.zip, Walk, Idle and Flap tiles (64 x 64) | 102 x 84 | walk 0-3; idle 0-1; jump (Flap) 0-3 | effects (no attack, no ko) |

## SpriteCanvas (6 fighters, added in v13)

- Swordsman and Moss Knight: https://spritecanvas.itch.io/free-cc0-fantasy-sprite-sheets (licence line CC0 1.0 Universal, free at $0, checked 2026-12-04).
- Slime, Mushroom, Goblin and Golem: https://spritecanvas.itch.io/free-cc0-monster-sprites (same licence, free at $0, checked 2026-12-04).
- AI disclosure: both pages say the art was generated with AI in SpriteCanvas ("AI Disclosure: AI Assisted"), and the archives' own LICENSE.txt says so too.
- Notice: `public/assets/ITCH_SPRITECANVAS_LICENSE.txt`, the archive's LICENSE.txt copied byte-for-byte (the six folders' copies are identical).
- Archives (SHA-256 pinned): itch-spritecanvas-fantasy-sheets.zip, itch-spritecanvas-monsters.zip. Saved from each page's $0 Download button.
- Frames are read as uniform 8-column grids (`tile` mode), one cell size per character. The swordsman and Moss Knight face right. The four monsters face left in their art and are mirrored.
- No monster has a jump strip, so their jump and cheer lists are empty and the overlay moves the sprite.
- Not imported: Willyee's Dark Fantasy Pixel Pack (https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons). Its page says "Name your own price" with a $0 minimum and a CC0 licence line, but its $0 download is a JavaScript purchase flow that could not be completed in this run without an interactive browser approval. Skipped in v13; imported in v14 (see below). SpriteCanvas' effects packs are not characters and are not used.

| Catalog id | Label | File | Archive frames | Cell | Frames (in order) | Combat |
|---|---|---|---|---|---|---|
| `swordsman` | Swordsman | `swordsman.png` | swordsman-run, -idle, -jump, -attack (384 x 256) | 128 x 91 | walk 0-8 (run); idle 0-11; jump 4; cheer 4, 6 (jump); attack 0-7 | attack (no ko) |
| `moss-knight` | Moss Knight | `moss-knight.png` | moss-knight-walk, -idle, -jump, -attack (256 x 256) | 110 x 112 | walk 0-7; idle 0-7; jump 3; cheer 2, 4 (jump); attack 0-7 | attack (no ko) |
| `slime` | Slime | `slime.png` | monster-slime walk, idle, attack, death (178 x 164) | 128 x 79 | walk 0-11; idle 0-7; attack 0-11; ko death 0, 3 ... 15 | attack + ko |
| `mushroom` | Mushroom | `mushroom.png` | monster-mushroom walk, idle, attack, death (221 x 156) | 128 x 82 | walk 0-11; idle 0-7; attack 0-11; ko death 0, 3 ... 15 | attack + ko |
| `goblin` | Goblin | `goblin.png` | monster-goblin walk, idle, attack, death (298 x 291) | 128 x 110 | walk 0-11; idle 0-7; attack 0-11; ko death 0, 3 ... 15 | attack + ko |
| `golem` | Golem | `golem.png` (old alias), `golem-idle.png`, `golem-rest.png` | monster-golem walk, idle, attack, death (288 x 301) | 126 x 123 | walk 0-11; idle 0-7; attack 0-11; ko death 0, 3 ... 15 | attack + ko |

## Willyee Dark Fantasy pixel pack (30 fighters, added in v14)

- Source: https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons (licence line CC0, "name your own price" with a $0 minimum, downloaded at $0; checked 2026-12-04).
- AI disclosure: the page and the archive's README say every image was generated with Google Gemini from text prompts, then cut, cleaned and animated by hand.
- Notice: `public/assets/ITCH_WILLYEE_LICENSE.txt`, the archive's own LICENSE.txt (CC0 1.0 Universal) copied byte-for-byte.
- Archive: `LootStrike_Assets.zip` (SHA-256 pinned, saved by hand into `.asset-src/`). Weapon sprites, effects and the original sheets are not served.
- Layout: one horizontal strip per animation, frame n at x = n x frame width, read as `tile` frames. The 21 characters share a 144 x 112 cell; each monster has its own cell size, so each one is its own pack.
- Curated: 21 of the 54 characters and 9 of the 25 monsters (the bosses Frost Dragon and Plague Broodmother are two of the nine). The art faces right, so nothing is mirrored.
- Strip quirk: in the hellhound, lizardman, ogre, armored skeleton and ancient treant strips the last walk and idle cell is blank, and so is the last death cell, so those lists stop one frame early.
- Monsters have no jump strip, so their jump and cheer lists are empty and the overlay moves the sprite. The 21 characters have no cheer strip, so their cheer list is empty too.
- Scale: characters are fitted to 104 px tall; enemies are kept at native size (whole-number scale 1, as the art is 52 to 113 px tall), so Gargoyle and Hellhound are below 90 px tall; the two bosses are downscaled to 104 px.

| Catalog id | Label | File | Archive frames | Cell | Frames (in order) | Combat |
|---|---|---|---|---|---|---|
| `forest-archer` | Forest Archer | `forest-archer.png` | characters/char_01, walk, idle, jump, attack1, death | 128 x 94 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `blue-wizard` | Blue Wizard | `blue-wizard.png` | characters/char_02, walk, idle, jump, attack1, death | 128 x 97 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `backpack-scout` | Backpack Scout | `backpack-scout.png` | characters/char_03, walk, idle, jump, attack1, death | 128 x 81 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `gold-templar` | Gold Templar | `gold-templar.png` | characters/char_04, walk, idle, jump, attack1, death | 128 x 102 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `red-cape-knight` | Red Cape Knight | `red-cape-knight.png` | characters/char_07, walk, idle, jump, attack1, death | 128 x 98 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `bard` | Bard | `bard.png` | characters/char_10, walk, idle, jump, attack1, death | 128 x 102 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `hammer-barbarian` | Hammer Barbarian | `hammer-barbarian.png` | characters/char_11, walk, idle, jump, attack1, death | 128 x 81 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `crimson-huntress` | Crimson Huntress | `crimson-huntress.png` | characters/char_13, walk, idle, jump, attack1, death | 128 x 104 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `orb-mage` | Orb Mage | `orb-mage.png` | characters/char_18, walk, idle, jump, attack1, death | 126 x 87 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `winged-cleric` | Winged Cleric | `winged-cleric.png` | characters/char_21, walk, idle, jump, attack1, death | 128 x 91 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `orange-monk` | Orange Monk | `orange-monk.png` | characters/char_23, walk, idle, jump, attack1, death | 128 x 89 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `potion-alchemist` | Potion Alchemist | `potion-alchemist.png` | characters/char_24, walk, idle, jump, attack1, death | 128 x 104 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `green-hat-ranger` | Green Hat Ranger | `green-hat-ranger.png` | characters/char_28, walk, idle, jump, attack1, death | 128 x 99 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `gilded-knight` | Gilded Knight | `gilded-knight.png` | characters/char_31, walk, idle, jump, attack1, death | 128 x 98 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `red-mage` | Red Mage | `red-mage.png` | characters/char_34, walk, idle, jump, attack1, death | 128 x 71 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `goggled-gunner` | Goggled Gunner | `goggled-gunner.png` | characters/char_37, walk, idle, jump, attack1, death | 128 x 79 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `hooded-assassin` | Hooded Assassin | `hooded-assassin.png` | characters/char_38, walk, idle, jump, attack1, death | 128 x 100 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `red-brawler` | Red Brawler | `red-brawler.png` | characters/char_43, walk, idle, jump, attack1, death | 128 x 72 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `green-sorcerer` | Green Sorcerer | `green-sorcerer.png` | characters/char_47, walk, idle, jump, attack1, death | 128 x 89 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `bronze-giant` | Bronze Giant | `bronze-giant.png` (old alias), `bronze-giant-idle.png`, `bronze-giant-rest.png` | characters/char_52, walk, idle, jump, attack1, death | 126 x 82 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `scarf-archer` | Scarf Archer | `scarf-archer.png` | characters/char_54, walk, idle, jump, attack1, death | 128 x 104 | walk 0-4; idle 0-4; jump 1 (peak); attack 0-3; ko death 0-6 | jump + attack + ko |
| `grave-ghoul` | Grave Ghoul | `grave-ghoul.png` | enemies/ghoul, walk, idle, attack, death | 84 x 92 | walk 0-4; idle 0-9; attack 0-9; ko death 0-9 | attack + ko |
| `hellhound` | Hellhound | `hellhound.png` | enemies/hellhound, walk, idle, attack, death | 70 x 69 | walk 0-9; idle 0-9; attack 0-9; ko death 0-4 | attack + ko |
| `lizardman` | Lizardman | `lizardman.png` | enemies/lizardman, walk, idle, attack, death | 80 x 89 | walk 0-9; idle 0-9; attack 0-9; ko death 0-4 | attack + ko |
| `ogre` | Ogre | `ogre.png` | enemies/ogre, walk, idle, attack, death | 90 x 113 | walk 0-9; idle 0-9; attack 0-9; ko death 0-4 | attack + ko |
| `armored-skeleton` | Armored Skeleton | `armored-skeleton.png` | enemies/skeleton_warrior, walk, idle, attack, death | 72 x 85 | walk 0-9; idle 0-9; attack 0-9; ko death 0-4 | attack + ko |
| `gargoyle` | Gargoyle | `gargoyle.png` | enemies/gargoyle, walk, idle, attack, death | 52 x 74 | walk 0-9; idle 0-9; attack 0-9; ko death 0-9 | attack + ko |
| `ancient-treant` | Ancient Treant | `ancient-treant.png` (old alias), `ancient-treant-idle.png`, `ancient-treant-rest.png` | enemies/treant, walk, idle, attack, death | 88 x 103 | walk 0-9; idle 0-9; attack 0-9; ko death 0-4 | attack + ko |
| `frost-dragon` | Frost Dragon | `frost-dragon.png` (old alias), `frost-dragon-idle.png`, `frost-dragon-rest.png` | bosses/frost_dragon, walk, idle, cleave, death | 126 x 89 | walk 0-5; idle 0-5; attack 0-4; ko death 0-3 | attack + ko |
| `plague-broodmother` | Plague Broodmother | `plague-broodmother.png` | bosses/plague_broodmother, walk, idle, cleave, death | 128 x 89 | walk 0-5; idle 0-5; attack 0-5; ko death 0-3 | attack + ko |

## Willyee Sengoku and Xianxia pixel packs (39 fighters, added in v15)

- Sources: https://willyee.itch.io/sengoku-pixel-pack (Sengoku, 41 characters and 8 warlords; 25 curated) and https://willyee.itch.io/xianxia-pixel-pack (Xianxia, 9 heroes and 20 monsters; 14 curated). Both pages: licence line CC0, "name your own price" with a $0 minimum, downloaded at $0; checked 2026-12-04.
- AI disclosure: both pages and both archives' README say the art was generated with AI, then cut and cleaned by hand.
- Notice: `public/assets/ITCH_WILLYEE_LICENSE.txt`. Both archives' LICENSE.txt is the same CC0 1.0 text (SHA-256 of the copy matches the LootStrike copy), so the existing notice covers these packs and stays byte-for-byte.
- Archives (SHA-256 pinned, saved from each page's $0 download into `.asset-src/`): `Sengoku_Pixel_Pack.zip`, `Xianxia_Pixel_Pack_v2.1.zip`. Weapon, FX, terrain and backgrounds are not served.
- Layout: one PNG per frame in `characters/<name>_<action>_frames/`, each animation on one canvas. Frames are read by zip entry name. Sengoku heroes use the frame folders, not the Sengoku 'skills' sheets, and the Xianxia 'smooth' AI-video set is not used.
- Facing: in both packs the heroes face right and every monster and boss faces left, so `wyMob` and `wyBoss` mirror those (`faceRight`).
- Scale: every fighter is fitted to 104 px tall (`height`, area average).
- Not used: the Sengoku warlords Kenshin, Musashi and Hanzo (names and looks too close to known franchises), Xianxia bosses (no walk or idle set), the front-facing Stone Golem and Wood Treant, and the Bat and Water Ghost (too dark on the near-black background).
- No cheer strip, so cheer is empty. Monsters and bosses have no jump frame, so the overlay moves the sprite for jump.

### Sengoku (25 fighters)

| Catalog id | Label | File | Archive frames | Cell | Frames (in order) | Combat |
|---|---|---|---|---|---|---|
| `crimson-warlord` | Crimson Warlord | `crimson-warlord.png` | jp_hero_nobunaga (frame folders) | 128 x 83 | walk 0-3; idle 0-1; jump 0 (peak); attack 0-3; ko death 0-3 | jump + attack + ko |
| `coin-crest-lancer` | Coin Crest Lancer | `coin-crest-lancer.png` | jp_hero_yukimura (frame folders) | 128 x 77 | walk 0-3; idle 0-1; jump 0 (peak); attack 0-3; ko death 0-3 | jump + attack + ko |
| `crescent-helm-warlord` | Crescent Helm Warlord | `crescent-helm-warlord.png` | jp_hero_masamune (frame folders) | 128 x 88 | walk 0-3; idle 0-1; jump 0 (peak); attack 0-3; ko death 0-3 | jump + attack + ko |
| `antler-helm-warlord` | Antler Helm Warlord | `antler-helm-warlord.png` | jp_hero_tadakatsu (frame folders) | 126 x 77 | walk 0-3; idle 0-1; jump 0 (peak); attack 0-3; ko death 0-3 | jump + attack + ko |
| `spear-warlord` | Spear Warlord | `spear-warlord.png` | jp_hero_tomoe (frame folders) | 128 x 84 | walk 0-3; idle 0-1; jump 0 (peak); attack 0-3; ko death 0-3 | jump + attack + ko |
| `red-samurai` | Red Samurai | `red-samurai.png` | jp_hero_samurai (frame folders) | 128 x 78 | walk 0-3; idle 0-1; jump 0 (peak); attack 0-3; ko death 0-3 | jump + attack + ko |
| `scarf-ninja` | Scarf Ninja | `scarf-ninja.png` | jp_hero_ninja (frame folders) | 128 x 70 | walk 0-3; idle 0-1; jump 0 (peak); attack 0-3; ko death 0-3 | jump + attack + ko |
| `shrine-maiden` | Shrine Maiden | `shrine-maiden.png` | jp_hero_miko (frame folders) | 124 x 124 | walk 0-3; idle 0-1; jump 0 (peak); attack 0-3; ko death 0-3 | jump + attack + ko |
| `kunoichi` | Kunoichi | `kunoichi.png` | jp_hero_kunoichi (frame folders) | 128 x 96 | walk 0-3; idle 0-1; jump 0 (peak); attack 0-3; ko death 0-3 | jump + attack + ko |
| `onmyoji-mage` | Onmyoji Mage | `onmyoji-mage.png` | jp_hero_onmyoji (frame folders) | 128 x 72 | walk 0-3; idle 0-1; jump 0 (peak); attack 0-3; ko death 0-3 | jump + attack + ko |
| `blue-samurai` | Blue Samurai | `blue-samurai.png` | jp_hero_samurai_v_blue (frame folders) | 128 x 78 | walk 0-3; idle 0-1; jump 0 (peak); attack 0-3; ko death 0-3 | jump + attack + ko |
| `spear-ashigaru` | Spear Ashigaru | `spear-ashigaru.png` | jp_mob_ashigaru (frame folders) | 128 x 80 | walk 0-2; idle 0-2; attack 0-2; ko death 0-3 | attack + ko |
| `warrior-monk` | Warrior Monk | `warrior-monk.png` | jp_mob_warrior_monk (frame folders) | 128 x 80 | walk 0-2; idle 0-2; attack 0-2; ko death 0-3 | attack + ko |
| `kappa` | Kappa | `kappa.png` | jp_mob_kappa (frame folders) | 128 x 84 | walk 0-2; idle 0-2; attack 0-2; ko death 0-3 | attack + ko |
| `crow-tengu` | Crow Tengu | `crow-tengu.png` | jp_mob_tengu (frame folders) | 128 x 74 | walk 0-2; idle 0-2; attack 0-2; ko death 0-3 | attack + ko |
| `lantern-ghost` | Lantern Ghost | `lantern-ghost.png` | jp_mob_chochin (frame folders) | 126 x 82 | walk 0-2; idle 0-2; attack 0-2; ko death 0-3 | attack + ko |
| `fox-spirit` | Fox Spirit | `fox-spirit.png` | jp_mob_kitsune (frame folders) | 128 x 76 | walk 0-2; idle 0-2; attack 0-2; ko death 0-3 | attack + ko |
| `yuki-onna` | Yuki-onna | `yuki-onna.png` | jp_mob_yukionna (frame folders) | 126 x 54 | walk 0-2; idle 0-2; attack 0-2; ko death 0-3 | attack + ko |
| `umibozu` | Umibozu | `umibozu.png` | jp_mob_umibozu (frame folders) | 128 x 73 | walk 0-2; idle 0-2; attack 0-2; ko death 0-3 | attack + ko |
| `spider-yokai` | Spider Yokai | `spider-yokai.png` | jp_mob_jorogumo (frame folders) | 128 x 52 | walk 0-2; idle 0-2; attack 0-2; ko death 0-3 | attack + ko |
| `great-tengu` | Great Tengu | `great-tengu.png` | jp_boss_daitengu (frame folders) | 128 x 71 | walk 0-1; idle 0-1; attack 0-2; ko death 0-3 | attack + ko |
| `shuten-oni` | Shuten Oni | `shuten-oni.png` (old alias), `shuten-oni-idle.png`, `shuten-oni-rest.png` | jp_boss_shutendoji (frame folders) | 128 x 84 | walk 0-1; idle 0-1; attack 0-2; ko death 0-3 | attack + ko |
| `eight-head-serpent` | Eight Head Serpent | `eight-head-serpent.png` (old alias), `eight-head-serpent-idle.png`, `eight-head-serpent-rest.png` | jp_boss_orochi (frame folders) | 126 x 50 | walk 0-1; idle 0-1; attack 0-2; ko death 0-3 | attack + ko |
| `nine-tail-fox` | Nine Tail Fox | `nine-tail-fox.png` | jp_boss_tamamo (frame folders) | 128 x 73 | walk 0-1; idle 0-1; attack 0-2; ko death 0-3 | attack + ko |
| `serpent-maiden` | Serpent Maiden | `serpent-maiden.png` | jp_boss_kiyohime (frame folders) | 126 x 74 | walk 0-1; idle 0-1; attack 0-2; ko death 0-3 | attack + ko |

### Xianxia (14 fighters)

| Catalog id | Label | File | Archive frames | Cell | Frames (in order) | Combat |
|---|---|---|---|---|---|---|
| `robed-archer` | Robed Archer | `robed-archer.png` | xf_hero_archer (frame folders) | 128 x 79 | walk 0-3; idle 0-1; jump 0 (peak); attack 0-3; ko death 0-3 | jump + attack + ko |
| `fan-scholar` | Fan Scholar | `fan-scholar.png` | xf_hero_fanscholar (frame folders) | 128 x 70 | walk 0-3; idle 0-1; jump 0 (peak); attack 0-3; ko death 0-3 | jump + attack + ko |
| `red-swordswoman` | Red Swordswoman | `red-swordswoman.png` | xf_hero_heroine (frame folders) | 128 x 89 | walk 0-3; idle 0-1; jump 0 (peak); attack 0-3; ko death 0-3 | jump + attack + ko |
| `staff-monk` | Staff Monk | `staff-monk.png` | xf_hero_monk (frame folders) | 128 x 69 | walk 0-3; idle 0-1; jump 0 (peak); attack 0-3; ko death 0-3 | jump + attack + ko |
| `sabre-duelist` | Sabre Duelist | `sabre-duelist.png` | xf_hero_saber (frame folders) | 126 x 74 | walk 0-3; idle 0-1; jump 0 (peak); attack 0-3; ko death 0-3 | jump + attack + ko |
| `spear-guard` | Spear Guard | `spear-guard.png` | xf_hero_spearman (frame folders) | 128 x 63 | walk 0-3; idle 0-1; jump 0 (peak); attack 0-3; ko death 0-3 | jump + attack + ko |
| `twin-blade` | Twin Blade | `twin-blade.png` | xf_hero_twinblade (frame folders) | 126 x 98 | walk 0-3; idle 0-1; jump 0 (peak); attack 0-3; ko death 0-3 | jump + attack + ko |
| `fox-demon` | Fox Demon | `fox-demon.png` | xf_mob_foxdemon (frame folders) | 128 x 53 | walk 0-2; idle 0-2; attack 0-2; ko death 0-3 | attack + ko |
| `hopping-corpse` | Hopping Corpse | `hopping-corpse.png` | xf_mob_jiangshi (frame folders) | 128 x 71 | walk 0-2; idle 0-2; attack 0-2; ko death 0-3 | attack + ko |
| `shadow-wolf` | Shadow Wolf | `shadow-wolf.png` | xf_mob_wolf (frame folders) | 128 x 63 | walk 0-2; idle 0-2; attack 0-2; ko death 0-3 | attack + ko |
| `pale-ghost` | Pale Ghost | `pale-ghost.png` | xf_mob_ghost (frame folders) | 128 x 75 | walk 0-2; idle 0-2; attack 0-2; ko death 0-3 | attack + ko |
| `thunder-bird` | Thunder Bird | `thunder-bird.png` | xf_mob_thunderbird (frame folders) | 126 x 52 | walk 0-2; idle 0-2; attack 0-2; ko death 0-3 | attack + ko |
| `river-snake` | River Snake | `river-snake.png` | xf_mob_snake (frame folders) | 128 x 48 | walk 0-2; idle 0-2; attack 0-2; ko death 0-3 | attack + ko |
| `toad-spirit` | Toad Spirit | `toad-spirit.png` | xf_mob_toad (frame folders) | 128 x 44 | walk 0-2; idle 0-2; attack 0-2; ko death 0-3 | attack + ko |


## v16 additions (128 characters)

All 128 use the CC0 packs already listed above or the two new Kenney notices below. Sources:
https://kenney.nl/assets/platformer-art-deluxe, https://kenney.nl/assets/abstract-platformer,
https://kenney.nl/assets/platformer-art-extended-enemies, https://kenney.nl/assets/scribble-platformer,
https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons,
https://willyee.itch.io/sengoku-pixel-pack and https://willyee.itch.io/xianxia-pixel-pack.
The two new Kenney notices are `public/assets/KENNEY_EXTENDED_ENEMIES_LICENSE.txt` and
`public/assets/KENNEY_SCRIBBLE_LICENSE.txt` (both copied byte-for-byte from their archives; both state CC0).
The Platformer Art Deluxe notice is the existing `public/assets/KENNEY_PLATFORMER_ART_LICENSE.txt`.
Archives (SHA-256 pinned in `scripts/build-characters.ts`): kenney_platformer-art-deluxe.zip,
kenney_platformer-art-extended-enemies.zip, kenney_scribble-platformer.zip (Kenney, CC0);
LootStrike_Assets.zip, Sengoku_Pixel_Pack.zip, Xianxia_Pixel_Pack_v2.1.zip (willyee, CC0, AI-generated).

### Kenney reserve and Scribble shapes

| Catalog id | Label | File | Cell | Source |
|---|---|---|---|---|
| `yellow-alien` | Yellow Alien | `yellow-alien.png` | 70 x 86 | https://kenney.nl/assets/platformer-art-deluxe |
| `blob-grey` | Grey Blob | `blob-grey.png` | 128 x 90 | https://kenney.nl/assets/abstract-platformer |
| `hand-green` | Green Hand | `hand-green.png` | 16 x 16 | https://kenney.nl/assets/scribble-platformer |
| `hand-purple` | Purple Hand | `hand-purple.png` | 16 x 16 | https://kenney.nl/assets/scribble-platformer |
| `hand-red` | Red Hand | `hand-red.png` | 16 x 16 | https://kenney.nl/assets/scribble-platformer |
| `hand-yellow` | Yellow Hand | `hand-yellow.png` | 16 x 15 | https://kenney.nl/assets/scribble-platformer |
| `round-green` | Green Round | `round-green.png` | 42 x 62 | https://kenney.nl/assets/scribble-platformer |
| `round-purple` | Purple Round | `round-purple.png` | 42 x 62 | https://kenney.nl/assets/scribble-platformer |
| `round-red` | Red Round | `round-red.png` | 42 x 62 | https://kenney.nl/assets/scribble-platformer |
| `round-yellow` | Yellow Round | `round-yellow.png` | 42 x 62 | https://kenney.nl/assets/scribble-platformer |
| `square-green` | Green Square | `square-green.png` | 42 x 63 | https://kenney.nl/assets/scribble-platformer |
| `square-purple` | Purple Square | `square-purple.png` | 42 x 63 | https://kenney.nl/assets/scribble-platformer |
| `square-red` | Red Square | `square-red.png` | 42 x 63 | https://kenney.nl/assets/scribble-platformer |
| `square-yellow` | Yellow Square | `square-yellow.png` | 42 x 63 | https://kenney.nl/assets/scribble-platformer |

### Platformer Art Extended Enemies

| Catalog id | Label | File | Cell | Source |
|---|---|---|---|---|
| `bat` | Bat | `bat.png` | 88 x 48 | https://kenney.nl/assets/platformer-art-extended-enemies |
| `bee` | Bee | `bee.png` | 62 x 48 | https://kenney.nl/assets/platformer-art-extended-enemies |
| `fly` | Fly | `fly.png` | 66 x 45 | https://kenney.nl/assets/platformer-art-extended-enemies |
| `ghost` | Ghost | `ghost.png` | 52 x 73 | https://kenney.nl/assets/platformer-art-extended-enemies |
| `spider` | Spider | `spider.png` | 78 x 53 | https://kenney.nl/assets/platformer-art-extended-enemies |
| `worm` | Worm | `worm.png` | 64 x 23 | https://kenney.nl/assets/platformer-art-extended-enemies |
| `slime-green` | Green Slime | `slime-green.png` | 58 x 34 | https://kenney.nl/assets/platformer-art-extended-enemies |
| `slime-blue` | Blue Slime | `slime-blue.png` | 58 x 34 | https://kenney.nl/assets/platformer-art-extended-enemies |
| `snake` | Snake | `snake.png` | 64 x 23 | https://kenney.nl/assets/platformer-art-extended-enemies |
| `slime-block` | Slime Block | `slime-block.png` | 52 x 50 | https://kenney.nl/assets/platformer-art-extended-enemies |
| `grass-block` | Grass Block | `grass-block.png` | 72 x 70 | https://kenney.nl/assets/platformer-art-extended-enemies |
| `barnacle` | Barnacle | `barnacle.png` | 52 x 58 | https://kenney.nl/assets/platformer-art-extended-enemies |

### LootStrike leftover characters

| Catalog id | Label | File | Cell | Source |
|---|---|---|---|---|
| `ivory-cleric` | Ivory Cleric | `ivory-cleric.png` | 128 x 102 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `night-stalker` | Night Stalker | `night-stalker.png` | 128 x 79 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `white-acolyte` | White Acolyte | `white-acolyte.png` | 126 x 90 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `shadow-blade` | Shadow Blade | `shadow-blade.png` | 126 x 92 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `silver-shield-knight` | Silver Shield Knight | `silver-shield-knight.png` | 128 x 97 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `gold-acolyte` | Gold Acolyte | `gold-acolyte.png` | 128 x 93 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `moss-ranger` | Moss Ranger | `moss-ranger.png` | 128 x 91 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `dark-rogue` | Dark Rogue | `dark-rogue.png` | 128 x 99 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `amber-monk` | Amber Monk | `amber-monk.png` | 126 x 89 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `jade-archer` | Jade Archer | `jade-archer.png` | 128 x 92 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `amethyst-mage` | Amethyst Mage | `amethyst-mage.png` | 128 x 87 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `crimson-shade` | Crimson Shade | `crimson-shade.png` | 128 x 100 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `violet-wizard` | Violet Wizard | `violet-wizard.png` | 128 x 85 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `azure-knight` | Azure Knight | `azure-knight.png` | 126 x 102 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `royal-mage` | Royal Mage | `royal-mage.png` | 128 x 93 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `cedar-archer` | Cedar Archer | `cedar-archer.png` | 128 x 104 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `emerald-ranger` | Emerald Ranger | `emerald-ranger.png` | 128 x 86 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `plum-cleric` | Plum Cleric | `plum-cleric.png` | 126 x 98 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `sun-paladin` | Sun Paladin | `sun-paladin.png` | 128 x 82 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `lime-healer` | Lime Healer | `lime-healer.png` | 124 x 104 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `venom-rogue` | Venom Rogue | `venom-rogue.png` | 128 x 96 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `bone-archer` | Bone Archer | `bone-archer.png` | 128 x 103 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `cobalt-knight` | Cobalt Knight | `cobalt-knight.png` | 128 x 96 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `scarlet-knight` | Scarlet Knight | `scarlet-knight.png` | 126 x 102 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `teal-mage` | Teal Mage | `teal-mage.png` | 128 x 73 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `dusk-mage` | Dusk Mage | `dusk-mage.png` | 128 x 80 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `violet-assassin` | Violet Assassin | `violet-assassin.png` | 128 x 93 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `indigo-mage` | Indigo Mage | `indigo-mage.png` | 128 x 75 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `blood-warrior` | Blood Warrior | `blood-warrior.png` | 122 x 104 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `cyan-cleric` | Cyan Cleric | `cyan-cleric.png` | 126 x 94 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `ivory-knight` | Ivory Knight | `ivory-knight.png` | 128 x 96 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `bronze-archer` | Bronze Archer | `bronze-archer.png` | 128 x 83 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `gloom-rogue` | Gloom Rogue | `gloom-rogue.png` | 128 x 83 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |

### LootStrike leftover enemies and bosses

| Catalog id | Label | File | Cell | Source |
|---|---|---|---|---|
| `cave-bat` | Cave Bat | `cave-bat.png` | 38 x 47 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `giant-rat` | Giant Rat | `giant-rat.png` | 58 x 56 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `scorpion` | Scorpion | `scorpion.png` | 52 x 66 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `skeleton-archer` | Skeleton Archer | `skeleton-archer.png` | 82 x 90 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `ooze` | Ooze | `ooze.png` | 70 x 73 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `cave-spider` | Cave Spider | `cave-spider.png` | 52 x 65 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `spore` | Spore | `spore.png` | 72 x 74 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `wraith` | Wraith | `wraith.png` | 64 x 73 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `rotting-zombie` | Rotting Zombie | `rotting-zombie.png` | 74 x 76 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `goblin-brawler` | Goblin Brawler | `goblin-brawler.png` | 64 x 68 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `lava-colossus` | Lava Colossus | `lava-colossus.png` (old alias), `lava-colossus-idle.png`, `lava-colossus-rest.png` | 126 x 108 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `seraph` | Seraph | `seraph.png` (old alias), `seraph-idle.png`, `seraph-rest.png` | 128 x 107 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `skeleton-lord` | Skeleton Lord | `skeleton-lord.png` (old alias), `skeleton-lord-idle.png`, `skeleton-lord-rest.png` | 96 x 116 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `stone-golem` | Stone Golem | `stone-golem.png` (old alias), `stone-golem-idle.png`, `stone-golem-rest.png` | 128 x 122 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `thunder-titan` | Thunder Titan | `thunder-titan.png` (old alias), `thunder-titan-idle.png`, `thunder-titan-rest.png` | 120 x 117 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |
| `void-devourer` | Void Devourer | `void-devourer.png` (old alias), `void-devourer-idle.png`, `void-devourer-rest.png` | 128 x 109 | https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons |

### Sengoku leftover heroes, soldiers, yokai and variants

| Catalog id | Label | File | Cell | Source |
|---|---|---|---|---|
| `tamamo-court-lady` | Tamamo Court Lady | `tamamo-court-lady.png` | 128 x 76 | https://willyee.itch.io/sengoku-pixel-pack |
| `ninja-black` | Black Ninja | `ninja-black.png` | 128 x 70 | https://willyee.itch.io/sengoku-pixel-pack |
| `ninja-green` | Green Ninja | `ninja-green.png` | 128 x 70 | https://willyee.itch.io/sengoku-pixel-pack |
| `silver-samurai` | Silver Samurai | `silver-samurai.png` | 128 x 78 | https://willyee.itch.io/sengoku-pixel-pack |
| `matchlock-ashigaru` | Matchlock Ashigaru | `matchlock-ashigaru.png` | 128 x 60 | https://willyee.itch.io/sengoku-pixel-pack |
| `bakeneko` | Bakeneko | `bakeneko.png` | 128 x 60 | https://willyee.itch.io/sengoku-pixel-pack |
| `bandit` | Bandit | `bandit.png` | 126 x 91 | https://willyee.itch.io/sengoku-pixel-pack |
| `lantern-ghost-blue` | Blue Lantern Ghost | `lantern-ghost-blue.png` | 126 x 82 | https://willyee.itch.io/sengoku-pixel-pack |
| `lantern-ghost-purple` | Purple Lantern Ghost | `lantern-ghost-purple.png` | 126 x 82 | https://willyee.itch.io/sengoku-pixel-pack |
| `enemy-ninja` | Enemy Ninja | `enemy-ninja.png` | 128 x 63 | https://willyee.itch.io/sengoku-pixel-pack |
| `gaki` | Gaki | `gaki.png` | 128 x 90 | https://willyee.itch.io/sengoku-pixel-pack |
| `gashadokuro` | Gashadokuro | `gashadokuro.png` (old alias), `gashadokuro-idle.png`, `gashadokuro-rest.png` | 128 x 92 | https://willyee.itch.io/sengoku-pixel-pack |
| `hitotsume` | Hitotsume | `hitotsume.png` | 128 x 43 | https://willyee.itch.io/sengoku-pixel-pack |
| `ittan-momen` | Ittan-momen | `ittan-momen.png` | 128 x 45 | https://willyee.itch.io/sengoku-pixel-pack |
| `kamaitachi` | Kamaitachi | `kamaitachi.png` | 128 x 57 | https://willyee.itch.io/sengoku-pixel-pack |
| `kappa-blue` | Blue Kappa | `kappa-blue.png` | 128 x 84 | https://willyee.itch.io/sengoku-pixel-pack |
| `kasa-obake` | Kasa-obake | `kasa-obake.png` | 128 x 74 | https://willyee.itch.io/sengoku-pixel-pack |
| `fox-spirit-silver` | Silver Fox Spirit | `fox-spirit-silver.png` | 128 x 76 | https://willyee.itch.io/sengoku-pixel-pack |
| `nurikabe` | Nurikabe | `nurikabe.png` | 128 x 82 | https://willyee.itch.io/sengoku-pixel-pack |
| `red-oni` | Red Oni | `red-oni.png` | 128 x 81 | https://willyee.itch.io/sengoku-pixel-pack |
| `blue-oni` | Blue Oni | `blue-oni.png` | 128 x 81 | https://willyee.itch.io/sengoku-pixel-pack |
| `green-oni` | Green Oni | `green-oni.png` | 128 x 81 | https://willyee.itch.io/sengoku-pixel-pack |
| `rokurokubi` | Rokurokubi | `rokurokubi.png` | 126 x 45 | https://willyee.itch.io/sengoku-pixel-pack |
| `ronin-enemy` | Ronin Enemy | `ronin-enemy.png` | 128 x 71 | https://willyee.itch.io/sengoku-pixel-pack |

### Xianxia leftover heroes, monsters, variants and bosses

| Catalog id | Label | File | Cell | Source |
|---|---|---|---|---|
| `fallen-immortal` | Fallen Immortal | `fallen-immortal.png` (old alias), `fallen-immortal-idle.png`, `fallen-immortal-rest.png` | 128 x 68 | https://willyee.itch.io/xianxia-pixel-pack |
| `jiaolong` | Jiaolong | `jiaolong.png` (old alias), `jiaolong-idle.png`, `jiaolong-rest.png` | 128 x 66 | https://willyee.itch.io/xianxia-pixel-pack |
| `nine-tail-spirit` | Nine Tail Spirit | `nine-tail-spirit.png` (old alias), `nine-tail-spirit-idle.png`, `nine-tail-spirit-rest.png` | 128 x 60 | https://willyee.itch.io/xianxia-pixel-pack |
| `spear-guard-blue` | Blue Spear Guard | `spear-guard-blue.png` | 128 x 63 | https://willyee.itch.io/xianxia-pixel-pack |
| `spear-guard-brown` | Brown Spear Guard | `spear-guard-brown.png` | 128 x 63 | https://willyee.itch.io/xianxia-pixel-pack |
| `bamboo-beggar` | Bamboo Beggar | `bamboo-beggar.png` | 126 x 73 | https://willyee.itch.io/xianxia-pixel-pack |
| `wandering-swordsman` | Wandering Swordsman | `wandering-swordsman.png` | 126 x 79 | https://willyee.itch.io/xianxia-pixel-pack |
| `swordsman-black` | Black Swordsman | `swordsman-black.png` | 126 x 79 | https://willyee.itch.io/xianxia-pixel-pack |
| `swordsman-green` | Green Swordsman | `swordsman-green.png` | 126 x 79 | https://willyee.itch.io/xianxia-pixel-pack |
| `swordsman-red` | Red Swordsman | `swordsman-red.png` | 126 x 79 | https://willyee.itch.io/xianxia-pixel-pack |
| `bat-demon` | Bat Demon | `bat-demon.png` | 126 x 85 | https://willyee.itch.io/xianxia-pixel-pack |
| `foxfire` | Foxfire | `foxfire.png` | 128 x 58 | https://willyee.itch.io/xianxia-pixel-pack |
| `foxfire-green` | Green Foxfire | `foxfire-green.png` | 128 x 58 | https://willyee.itch.io/xianxia-pixel-pack |
| `foxfire-red` | Red Foxfire | `foxfire-red.png` | 128 x 58 | https://willyee.itch.io/xianxia-pixel-pack |
| `pale-ghost-crimson` | Crimson Ghost | `pale-ghost-crimson.png` | 128 x 75 | https://willyee.itch.io/xianxia-pixel-pack |
| `pale-ghost-gold` | Gold Ghost | `pale-ghost-gold.png` | 128 x 75 | https://willyee.itch.io/xianxia-pixel-pack |
| `pale-ghost-violet` | Violet Ghost | `pale-ghost-violet.png` | 128 x 75 | https://willyee.itch.io/xianxia-pixel-pack |
| `jade-golem` | Jade Golem | `jade-golem.png` (old alias), `jade-golem-idle.png`, `jade-golem-rest.png` | 128 x 76 | https://willyee.itch.io/xianxia-pixel-pack |
| `hopping-corpse-purple` | Purple Hopping Corpse | `hopping-corpse-purple.png` | 128 x 71 | https://willyee.itch.io/xianxia-pixel-pack |
| `hopping-corpse-red` | Red Hopping Corpse | `hopping-corpse-red.png` | 128 x 71 | https://willyee.itch.io/xianxia-pixel-pack |
| `paper-doll` | Paper Doll | `paper-doll.png` | 128 x 96 | https://willyee.itch.io/xianxia-pixel-pack |
| `peach-spirit` | Peach Spirit | `peach-spirit.png` | 128 x 76 | https://willyee.itch.io/xianxia-pixel-pack |
| `bone-soldier` | Bone Soldier | `bone-soldier.png` | 128 x 75 | https://willyee.itch.io/xianxia-pixel-pack |
| `heavenly-soldier` | Heavenly Soldier | `heavenly-soldier.png` | 128 x 66 | https://willyee.itch.io/xianxia-pixel-pack |
| `sword-spirit` | Sword Spirit | `sword-spirit.png` | 128 x 30 | https://willyee.itch.io/xianxia-pixel-pack |
| `sword-spirit-blood` | Blood Sword Spirit | `sword-spirit-blood.png` | 128 x 30 | https://willyee.itch.io/xianxia-pixel-pack |
| `sword-spirit-gold` | Gold Sword Spirit | `sword-spirit-gold.png` | 128 x 30 | https://willyee.itch.io/xianxia-pixel-pack |
| `jade-treant` | Jade Treant | `jade-treant.png` (old alias), `jade-treant-idle.png`, `jade-treant-rest.png` | 126 x 80 | https://willyee.itch.io/xianxia-pixel-pack |
| `water-ghost` | Water Ghost | `water-ghost.png` | 126 x 55 | https://willyee.itch.io/xianxia-pixel-pack |

## Cutout score set (tests/fixtures/cutout/)

Test pictures for scoring the automatic sprite cutout (docs/DEVELOPMENT.md "Cutout score set"), built by
`scripts/cutout-set.ts` and never shipped to the site. Each subject is a public-domain or CC0 cutout with an alpha
channel, scaled to fit a 256 x 192 or 192 x 256 picture and composited over a public-domain or CC0 photo or a flat
color; its truth mask (`<name>.mask.png`) is the cutout's alpha >= 128 (`mask_method` `alpha`). Landscapes are the
photo alone, kept whole (`mask_method` `whole`). The two characters marked repo art are the CC0 characters listed
above. Licenses were read from each Commons file page on the fetched date; `manifest.json` holds the same fields.

| Picture | Subject (source, author, license) | Background (source, author, license) | Mask |
|---|---|---|---|
| `bust-einstein-brick` | [Albert_Einstein_BnW.png](https://commons.wikimedia.org/wiki/File:Albert_Einstein_BnW.png), Modified with Photoshop by PM_Poon and later by Dantadd, Public domain | [Brick_Wall_Tarks.jpg](https://commons.wikimedia.org/wiki/File:Brick_Wall_Tarks.jpg), railyaal, CC0 | alpha |
| `bust-judge-kitchen` | [Lewis_M._Blanton,_U.S._Magistrate_Judge_(transparent_background).png](https://commons.wikimedia.org/wiki/File:Lewis_M._Blanton,_U.S._Magistrate_Judge_(transparent_background).png), United States District Court for the Eastern District of Missouri, Public domain | [Babcock_Theatre_Building,_Apartment_Kitchen,_Billings_MT,_2026.jpg](https://commons.wikimedia.org/wiki/File:Babcock_Theatre_Building,_Apartment_Kitchen,_Billings_MT,_2026.jpg), Chevsapher, CC0 | alpha |
| `bust-uniform-street` | [Bupati_Banyuwangi_Ipuk_Fiestiandani_2025.png](https://commons.wikimedia.org/wiki/File:Bupati_Banyuwangi_Ipuk_Fiestiandani_2025.png), Pemerintah Kabupaten Banyuwangi, Public domain | [Boundary_Wall_of_Blackfriars_on_Pusey_Lane.jpg](https://commons.wikimedia.org/wiki/File:Boundary_Wall_of_Blackfriars_on_Pusey_Lane.jpg), Camboxer, CC0 | alpha |
| `bust-sailor-beeches` | [160803-N-RY232-001_-_Navy_Working_Uniform_(NWU)_Type_III.png](https://commons.wikimedia.org/wiki/File:160803-N-RY232-001_-_Navy_Working_Uniform_(NWU)_Type_III.png), USN, Public domain | [Ehrenbach,_trail_in_beech_forest,_foliage.jpg](https://commons.wikimedia.org/wiki/File:Ehrenbach,_trail_in_beech_forest,_foliage.jpg), Gerda Arendt, CC0 | alpha |
| `full-sailor-park` | [160803-N-RY232-001_-_Navy_Working_Uniform_(NWU)_Type_III.png](https://commons.wikimedia.org/wiki/File:160803-N-RY232-001_-_Navy_Working_Uniform_(NWU)_Type_III.png), USN, Public domain | [AddisonParkTrunkBench.JPG](https://commons.wikimedia.org/wiki/File:AddisonParkTrunkBench.JPG), Simon Speed, CC0 | alpha |
| `full-sailor-sand` | [160803-N-RY232-002_-_Navy_Working_Uniform_(NWU)_Type_III.png](https://commons.wikimedia.org/wiki/File:160803-N-RY232-002_-_Navy_Working_Uniform_(NWU)_Type_III.png), MC1 Julia A. Casper, US Navy, Public domain | [Beach_sand_1.jpg](https://commons.wikimedia.org/wiki/File:Beach_sand_1.jpg), Swathi sri srinivasa raghavan, CC0 | alpha |
| `full-sailor-back-beeches` | [160803-N-RY232-003_-_Navy_Working_Uniform_(NWU)_Type_III.png](https://commons.wikimedia.org/wiki/File:160803-N-RY232-003_-_Navy_Working_Uniform_(NWU)_Type_III.png), USN, Public domain | [Ehrenbach,_trail_in_beech_forest,_foliage.jpg](https://commons.wikimedia.org/wiki/File:Ehrenbach,_trail_in_beech_forest,_foliage.jpg), Gerda Arendt, CC0 | alpha |
| `full-sailor-side-yellow-brick` | [160803-N-RY232-005_-_Navy_Working_Uniform_(NWU)_Type_III.png](https://commons.wikimedia.org/wiki/File:160803-N-RY232-005_-_Navy_Working_Uniform_(NWU)_Type_III.png), USN, Public domain | [BrickWall2026.jpg](https://commons.wikimedia.org/wiki/File:BrickWall2026.jpg), TheUltimateGrass, CC0 | alpha |
| `pet-terrier-kitchen` | [Transparent-jack-russell-puppy-dog.png](https://commons.wikimedia.org/wiki/File:Transparent-jack-russell-puppy-dog.png), PxHere.com, CC0 | [Babcock_Theatre_Building,_Apartment_Kitchen,_Billings_MT,_2026.jpg](https://commons.wikimedia.org/wiki/File:Babcock_Theatre_Building,_Apartment_Kitchen,_Billings_MT,_2026.jpg), Chevsapher, CC0 | alpha |
| `pet-cat-plaster` | [Cat_Stretch.png](https://commons.wikimedia.org/wiki/File:Cat_Stretch.png), Lisafern, CC0 | [Burgundy_rough_cast_finish_clean_seamless_plaster_building_wall_texture.jpg](https://commons.wikimedia.org/wiki/File:Burgundy_rough_cast_finish_clean_seamless_plaster_building_wall_texture.jpg), Sisters.seamless, CC0 | alpha |
| `pet-chameleon-beeches` | [ChameleonCutOut.png](https://commons.wikimedia.org/wiki/File:ChameleonCutOut.png), Caldwbr, CC0 | [Ehrenbach,_trail_in_beech_forest,_foliage.jpg](https://commons.wikimedia.org/wiki/File:Ehrenbach,_trail_in_beech_forest,_foliage.jpg), Gerda Arendt, CC0 | alpha |
| `pet-vulture-desert` | [Turkey_Vulture_transparent.png](https://commons.wikimedia.org/wiki/File:Turkey_Vulture_transparent.png), Lester Edison Lion Boggs, Public domain | [California_Desert_off_of_I10.jpg](https://commons.wikimedia.org/wiki/File:California_Desert_off_of_I10.jpg), Northwalker, CC0 | alpha |
| `drawing-anime-brick` | [Anime_girl_publicdomainq.png](https://commons.wikimedia.org/wiki/File:Anime_girl_publicdomainq.png), oksmith, CC0 | [Brick_Wall_Tarks.jpg](https://commons.wikimedia.org/wiki/File:Brick_Wall_Tarks.jpg), railyaal, CC0 | alpha |
| `drawing-singer-park` | [Virtual_singer.png](https://commons.wikimedia.org/wiki/File:Virtual_singer.png), paulliu, CC0 | [AddisonParkTrunkBench.JPG](https://commons.wikimedia.org/wiki/File:AddisonParkTrunkBench.JPG), Simon Speed, CC0 | alpha |
| `drawing-collie-street` | [Cartoon_Border_Collie.png](https://commons.wikimedia.org/wiki/File:Cartoon_Border_Collie.png), Bobby19456, CC0 | [Boundary_Wall_of_Blackfriars_on_Pusey_Lane.jpg](https://commons.wikimedia.org/wiki/File:Boundary_Wall_of_Blackfriars_on_Pusey_Lane.jpg), Camboxer, CC0 | alpha |
| `drawing-pixel-ogre-sand` | repo art `public/assets/ogre.png (https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons)`, willyee (itch.io), CC0, AI-generated, CC0-1.0 | [Beach_sand_1.jpg](https://commons.wikimedia.org/wiki/File:Beach_sand_1.jpg), Swathi sri srinivasa raghavan, CC0 | alpha |
| `drawing-toon-kitchen` | repo art `public/assets/toon-citizen.png (https://kenney.nl/assets/toon-characters)`, Kenney (kenney.nl), CC0, CC0-1.0 | [Babcock_Theatre_Building,_Apartment_Kitchen,_Billings_MT,_2026.jpg](https://commons.wikimedia.org/wiki/File:Babcock_Theatre_Building,_Apartment_Kitchen,_Billings_MT,_2026.jpg), Chevsapher, CC0 | alpha |
| `scene-wilderness` | [Alone_in_the_unspoilt_wilderness_(Unsplash).jpg](https://commons.wikimedia.org/wiki/File:Alone_in_the_unspoilt_wilderness_(Unsplash).jpg), David Marcu davidmarcu, CC0 | none (the photo is the picture) | whole |
| `scene-waterfall` | [Birkhott_Waterfall,_Muggleswick.jpg](https://commons.wikimedia.org/wiki/File:Birkhott_Waterfall,_Muggleswick.jpg), Beefy SAFC, CC0 | none (the photo is the picture) | whole |
| `scene-forest-trail` | [Forest_trail,_Oberlibbach.jpg](https://commons.wikimedia.org/wiki/File:Forest_trail,_Oberlibbach.jpg), Gerda Arendt, CC0 | none (the photo is the picture) | whole |
| `scene-desert` | [California_Desert_off_of_I10.jpg](https://commons.wikimedia.org/wiki/File:California_Desert_off_of_I10.jpg), Northwalker, CC0 | none (the photo is the picture) | whole |
| `flat-sailor-white` | [160803-N-RY232-004_-_Navy_Working_Uniform_(NWU)_Type_III.png](https://commons.wikimedia.org/wiki/File:160803-N-RY232-004_-_Navy_Working_Uniform_(NWU)_Type_III.png), USN, Public domain | flat color rgb(255,255,255) | alpha |
| `flat-collie-white` | [Running_cartoon_Border_Collie.png](https://commons.wikimedia.org/wiki/File:Running_cartoon_Border_Collie.png), Bobby19456, CC0 | flat color rgb(255,255,255) | alpha |
| `flat-books-grey` | [Girl-160172_1280.png](https://commons.wikimedia.org/wiki/File:Girl-160172_1280.png), Pixabay, CC0 | flat color rgb(232,232,232) | alpha |
| `flat-schoolgirl-blue` | [Moe_anime_girl_in_sailor_fuku.png](https://commons.wikimedia.org/wiki/File:Moe_anime_girl_in_sailor_fuku.png), Akane-K, CC0 | flat color rgb(190,215,240) | alpha |
| `flat-pixel-archer-teal` | repo art `public/assets/forest-archer.png (https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons)`, willyee (itch.io), CC0, AI-generated, CC0-1.0 | flat color rgb(40,140,130) | alpha |

Fetched 2026-12-21.

## Tap-to-select model (MediaPipe MagicTouch)

`scripts/sprite-score-tap.ts` downloads the MagicTouch interactive segmentation model
[magic_touch.tflite](https://storage.googleapis.com/mediapipe-models/interactive_segmenter/magic_touch/float32/1/magic_touch.tflite)
(float32, 6,227,884 bytes, SHA-256 `e24338a717c1b7ad8d159666677ef400babb7f33b8ad60c4d96db4ecf694cd25`) by Google,
Apache License 2.0 per its [model card](https://storage.googleapis.com/mediapipe-assets/Model%20Card%20MagicTouch.pdf)
("Licensed under Apache License, Version 2.0", dated Mar 13, 2023), linked from the
[Interactive Segmenter docs](https://developers.google.com/edge/mediapipe/solutions/vision/interactive_segmenter).
The fighter page fetches the model from that URL at the viewer's first tap and serves the runtime's wasm from its
own origin (copied from node_modules at build time). `scripts/sprite-score-tap.ts` caches the model in the git-ignored
`.asset-src/mediapipe/` and not in the repo. The runtime is the npm package
`@mediapipe/tasks-vision` 0.10.35 (Apache-2.0). Checked 2026-12-21.

## Pose model (MediaPipe Pose Landmarker lite)

`src/pose-files.ts` names the model for "Add walk moves" and `scripts/rig-score.ts`: Google's
[pose_landmarker_lite.task](https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task)
(float16, 5,777,746 bytes, SHA-256 `59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a`), Apache
License 2.0 per its [model card](https://storage.googleapis.com/mediapipe-assets/Model%20Card%20Pose%20Landmarker.pdf),
linked from the [Pose Landmarker docs](https://developers.google.com/edge/mediapipe/solutions/vision/pose_landmarker).
The fighter page fetches the model from that URL at the viewer's first use and serves the runtime's wasm from its own
origin. `scripts/rig-score.ts` caches the model in the git-ignored `.asset-src/mediapipe/` and not in the repo. The
runtime is `@mediapipe/tasks-vision` 0.10.35 (Apache-2.0). Checked 2026-12-22.

## Rig score set (tests/fixtures/rig/)

Test pictures for the pose+rig pilot (`scripts/rig-score.ts`), never shipped to the site. The 26 pictures in
`tests/fixtures/cutout/` are listed above. Six new full-body pictures are public domain or CC0 cutouts from Wikimedia
Commons, fitted to 192 x 256 over a flat color; their truth masks (`<name>.mask.png`) are the cutout's alpha >= 128
(`mask_method` `alpha`). Licenses were read from each Commons file page on 2026-12-22.

| Picture | Subject (source, author, license) | Mask |
|---|---|---|
| `side-amblett-left` | [Amblett-cutout-left.png](https://commons.wikimedia.org/wiki/File:Amblett-cutout-left.png), unknown author (Hamlet by Thompson and Taylor), Public domain | alpha |
| `side-amblett-right` | [Amblett-cutout-right.png](https://commons.wikimedia.org/wiki/File:Amblett-cutout-right.png), unknown author (Hamlet by Thompson and Taylor), Public domain | alpha |
| `arms-meter-man` | [Meter Man transparent.png](https://commons.wikimedia.org/wiki/File:Meter_Man_transparent.png), National Institute of Standards and Technology, Public domain | alpha |
| `cartoon-soccer-boy` | [Dibujo-20-2.png](https://commons.wikimedia.org/wiki/File:Dibujo-20-2.png), stilg4r (Open Clipart Library), CC0 | alpha |
| `cartoon-walking-girl` | [Paulliu a walking girl.png](https://commons.wikimedia.org/wiki/File:Paulliu_a_walking_girl.png), paulliu (Open Clip Art Library), CC0 | alpha |
| `photo-hitchcock` | [Alfred Hitchcock - 1960, no late admissions (transparent).png](https://commons.wikimedia.org/wiki/File:Alfred_Hitchcock_-_1960,_no_late_admissions_(transparent).png), photographer unknown (film promotion), Public domain | alpha |

`expect.json` labels the 15 `rig` pictures (the 4 full-sailor, `drawing-singer-park`, `drawing-toon-kitchen`,
`drawing-pixel-ogre-sand`, `flat-sailor-white`, `flat-pixel-archer-teal` and the 6 new) and the rest `single`.
