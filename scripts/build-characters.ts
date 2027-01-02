// Builds the v3 built-in character atlases (public/assets/<id>.png) and their entries in public/assets/characters.json
// from the original CC0 source archives, and copies each pack's license notice byte-for-byte. Each one also gets its idle
// picture (public/assets/idle/<id>.png, scripts/build-idle.ts), which is what a still tile draws. Run `bun run build:thumbs`
// after a sheet changes: the picker's pictures (public/assets/thumb/) come from the sheets.
//
//   node scripts/build-characters.ts --download   fetch missing archives into .asset-src/ (sha256 checked), then build
//   node scripts/build-characters.ts              build from archives already in .asset-src/ (or ASSET_SRC=<dir>)
//   node scripts/build-characters.ts --check      verify archive hashes only
//   node scripts/build-characters.ts --only <pack,...>   build only those packs (with --download, fetch only them);
//                                                 every other catalog entry is left exactly as it is
//
// A frame is named one of four ways: a ZIP entry or file name; "<entry> tile <n>" on a pack with a uniform `sheet` grid;
// "auto <entry>#<band>.<n>" for frame n of row band <band> on a sheet without a grid, found by its transparent gaps
// (scripts/lib/sprite-slice.ts; "<entry>@x,y,w,h#..." slices only that region, and an empty <entry> is the pack file
// itself); or "meta <entry>#<sprite>" for a sprite listed in a Unity <entry>.meta file.
//
// Needs only Node (zlib/crypto/fs); the PNG and ZIP handling lives in scripts/lib/. Re-running is deterministic: the
// same archives always produce the same PNG bytes and the same JSON. The 15 launch characters (Kenney Platformer
// Characters, Toon Characters, Platformer Art Deluxe aliens) are never touched; only ids listed in CHARACTERS below
// are written, and they are always appended after the existing entries.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import * as png from "./lib/png-io.ts";
import { readZip, type Zip } from "./lib/zip-read.ts";
import { keyTopLeft, sliceSheet, unityRects, type SliceOptions } from "./lib/sprite-slice.ts";
import { idlePicture } from "./build-idle.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.resolve(process.env.ASSET_SRC || path.join(root, ".asset-src"));
const outDir = path.join(root, "public", "assets");
const catalogFile = path.join(outDir, "characters.json");
const args = new Set(process.argv.slice(2));
// --only <pack,...>: only these packs are downloaded and built; every other catalog entry is kept as it is.
const onlyAt = process.argv.indexOf("--only");
const only: string[] | undefined =
  onlyAt === -1 ? undefined : (process.argv[onlyAt + 1] ?? "").split(",").filter((p) => p.length > 0);
const MAX_FRAME = 128;

// ---------------------------------------------------------------- packs
// The pinned archives, in sha256sum format.
const SHA256 = new Map(
  `
553b907f3f0e505ab65f56f245ccaff3123c8fe3f3a0dfce9373b996bfc18cc2  kenney_new-platformer-pack-1.1.zip
d01a196dbe3cc964e00d83ba3b987df62f332dc9260c9f941b4fbcc9047130f4  kenney_pixel-platformer.zip
e435582cf1dc5b320e109f785397ca740c7039e1124d7849dff2e5171e6832df  kenney_abstract-platformer.zip
eca9d66cd3f31eb186e2e73fb531c0d9ff1283376ca5a5195680d4995ac35bf9  kenney_jumper-pack.zip
84a1355be8af79d9077c84ce90f536af8d5be9ab8e449d383122053c9cb089b7  oga_FreeKnight.zip
5c2370c9a107b4e86b290159a23ea16154fe5179d072fe8adf65a1ed08d07265  oga_SantaSprites.zip
2a58cb74be07b3cb677a9ed4a9f372bb01cbfc6abcfeb3ffdc8d3eb54ae98b89  oga_NinjaAdventure.zip
dee3c944f21cac7475d9f107d7055c07a7acdc4f2eb7612be48c2842417749d5  oga_AdventureGirl.zip
e60f863e5abdce6fcded54f6b82bbda752ba0b555bc69c76c7da42d692e7b47c  oga_CatnDog.zip
d6d005f32e6d64c4187c911be2e3f19ceab7ef915d70be432ce9cd8ef52abb33  oga_TempleRun.zip
facd021364fba2cfb25c21172ce890aea1bedbebab437be51c4426ee0dc9257d  oga_CuteGirlFiles.zip
386a223a9540f24654bc5d305369e5e390c80fd25d78f0b1c296f063375f39de  oga_JackFree.zip
6fa7c8de581b6f35029261f7f2dfe5dbe0a79c493ba960f7c932a741188d85c6  oga_NinjaGirl.zip
8ce021bdda109c2d0b32458d0c25511b4b02888cd41bcfb8d917676e54a3dcfb  oga_redhatfiles.zip
d105576e4fa1cba4ac54752176b9d5aa20fdc0be1cb41c30635e8845e28f99b1  oga_FlatBoy.zip
f9ae663c870a63c11fc3c4a825d420256503e98ad3351561e79af272aa7396e0  oga_RobotFree.zip
acc903a48fbfc3277ee5ffbea8a85682965c8ba728f21f799e17798aca4126d8  oga_turtle_4.png
a0b84c84bb0ab08d2f8d6eab7e998efa10a54c5866fc782865c442bb46073173  oga_FreeDinoSprite.zip
d38514c8fb37f1fc55ba9826dc3c65603cf00fc1af4535f98fd880cbdac4498e  oga_mvHumanWoman.zip
d97257856c82f3af1f65eac8ce77b9db26a4fc425f01eba6b5633c990c9f77f6  oga_maleBase_0.zip
61bdd92f896f5677fbfd99a2d020c3147fe6edff6dee0787040cf32c2c0d9961  oga_mvGoblin.zip
04ae2ba61db054d4a1ac445fe484d67700d5ec267b96dc687db2a9ddb1645d10  oga_skeletonBase.png
8533a7918016c9669e5e50fadefcc951e673937ba8278179c1e7fb13238c1100  oga_bloodSkeletonBase.png
575fa3f7a5c0890094abdf379d6b175ef31aa1ebfceed7818129b7a994df2225  oga_Samurai.zip
bcf4a55c9df19619a94bcadfc19926e9fbc1a2e901e6813ec412561614276d5c  oga_Pirate.zip
a1e8141ab90b784b0c9f210086b5abab0990dd386257d4a00485a813dcfc0fc2  oga_Mechanic.zip
11ae22a1a867f02aa9ca30a6b128a1006bb398d0c86a573741b14d4e3c29f307  oga_Ninja.zip
f4a9221088be4cf5235fe131778cbd11a5be812800991b86c3748668eae5ec08  oga_GentlemanSpy.zip
49597205f75ca24f53c98029db023fbbffdc0db49657a1db6fcb6e7790049e21  oga_SMSRPGSoldier.zip
1351fd949523e4b8d051efdb8d3db287ac29e0071b3562d9538b3e8aaa54aa85  oga_trooper_stripes_all.zip
97db9c3f79ae255950a317e4eb8f47aa972367ad2968dbbae3bcb44f8674c38a  oga_ashuuya_chibi-ninja-2d.zip
12b2b94d82e8dea5ade7a9647c5a3fdbfbd0095ed3d10614db6cc67eb8aecafd  oga_sheet-pixelchar-01.png
5350fa2883e8599438a990acac5d979ae124a3ecbb3ddefc2582605415a1c014  oga_sheet-pixelchar03-james.png
1ea6b881553c6dfb0ca08c965b0065abd570e80448ff34ffbb0a6a83e9d8af3f  oga_sheet-pixelchar-02.png
912bb7723297c10b94813fa5db44ed021148c3d1d83f220ced1cae544b188178  oga_spr_caveman_0_1.png
44be2d4388e8655635a6f854304a40981bd89c9132691935a1d2e8f5ab76c24e  oga_knight_hero_platfomer.zip
f7b19f54339214e935aa575a36cf98452e07805852e164c389bef2f975f86954  oga_samurai1.zip
5b100f92dd678cb3b266d49768a9958d90929837990fb7723e143314658cd288  oga_tffree1.zip
8a2449cfa2a9051424ff63f4d3ca11d05c0de885701a47dbde4c81e7d605421c  oga_free_rpg_sprites.zip
da315c1c8d75148db9986f45b03c3a75fe8c23d59a941827d8afb68f495530c5  oga_FighterMoustacheMan.zip
ad71a3bb3ff6b52acb69948b28e7831a8f29a0160e2d1313578e199ea7d5f6f9  oga_dog-platformer-fighter.zip
4efed813723e60f19579a2bf7b8868a232c0ab9eca19b85ee553d8260a2421f8  oga_AdvFormalGuy.zip
dab5d11e018739233be1dbc58433272f30547982deba9ebd521e0b3c4861bd8f  oga_cowboy-4-hires.zip
3e70fcaa33dc8263e99b52d863506cfce9219e1fdf9ae515e7221ed2e6540411  oga_cowboy-2-hires.zip
c700759ccc895a72b4414962648e7c76834bffc2cbbf87fb48fb88ca76934896  oga_Margery_Limited_0.zip
840add7aa57b7204a8b56733d606d1c369e49769bf3080f84ebb44e2f999e031  itch-ivoryred-the-archer.zip
bc2af9c2b68844e42dff586ece7768c6dcf4090076f9e07c3b14aa198e2a7307  itch-duckhive-super-clown-bro.zip
a93bf6133df0549f86fb228049eeaf604e251b59c8f55bdc73445b0a000aa428  itch-thisbutdragons-crypt-enemy-assets.zip
526fe7fe2950e799321182caa11c3de7279296e5df8b43b2be04e13417c4f2cf  oga_segel_mini-boxing.zip
f41b4b8bf0f1ee5637081f39b3ff5788c36422d4ec21d200baa88159df80daa9  oga_ruberboy_magician.zip
a6bc5d94913c9b27049381dc26373de05a5e2fd4eaee67b12e531e9224812732  itch-duckhive-cow.zip
77a1d609c5314e615668858ecd7f29997c1aaff9357f4c253a7180ee49477fca  itch-duckhive-goose.zip
2635bef5f15e89d1601975a7ca8012ce028fbe2dcdf67d7e87e1d1279ec95d4f  oga_cethiel_dragon.zip
41f3bdcaa035636ca464da5fc388aa4ffb054ff676e00fe0af7f7d43b56f991b  oga_cethiel_zombie.zip
76775e5876789a03168362ee343ff5672898e683f99d92b3af8bd9c784fad7b4  itch-duckhive-bunny.zip
d46811ae40dea67cdae4715b04cfb0d2a162543d32c90c26588508e9b501a963  itch-elesrech-pixel-monsters.zip
9373196b2ac3525a98fc29f210b7ccde715e001119f77af956461e0e1c6547e1  itch-spritecanvas-fantasy-sheets.zip
4f2aaf5918adc64b7c7b5ecffe1dd41537d083fa57d1a236e0eb72a94ff3bba6  itch-spritecanvas-monsters.zip
4b10e4c95da7c045a416b9d821071669d4eb9d27c60c63aa564bb12d0f41bb0c  LootStrike_Assets.zip
136d5aa9fd6eea4b754aac0d97314664a40fc9355b236b44a74924c5dc958093  Sengoku_Pixel_Pack.zip
76b73304cb3f961fc071b5cb4e15d9da9ab247c1e68bb98dd97211f5b50b2d8f  Xianxia_Pixel_Pack_v2.1.zip
232c5644858287181ff5b20107b1969064a2833dd4ab51a6a4c5997889d2720d  kenney_platformer-art-deluxe.zip
0f53103b4fabedbaa9ed2a4fcda3a906d5ad555f246e4387bcbb84582c202fba  kenney_platformer-art-extended-enemies.zip
ca8d9ba8c8a646e3d83b8fa595630f48022e98a328e22d1762a36ffd142df35d  kenney_scribble-platformer.zip
`
    .trim()
    .split("\n")
    .map((line) => line.split("  ").reverse() as [string, string]), // as: every line is "<sha256>  <file>"
);
// One source archive (or a single sprite sheet when `sheet` is set) and the license file copied out of it.
type Pack = {
  source: string;
  file: string;
  url: string;
  license?: { entry: string; out: string };
  sheet?: { w: number; h: number };
  manual?: true; // no direct file link (itch.io): the archive is saved by hand, see download()
};
const OGA = "https://opengameart.org/sites/default/files/";
// An OpenGameArt pack: its page under /content/ and the file name it is downloaded under.
const oga = (page: string, name: string, extra: Partial<Pack> = {}): Pack => ({
  source: "https://opengameart.org/content/" + page,
  file: "oga_" + name,
  url: OGA + name,
  ...extra,
});
// An itch.io pack: its page, saved by hand into .asset-src/ under `file` (its download links expire, so it is never fetched).
const itch = (page: string, file: string, extra: Partial<Pack> = {}): Pack => ({
  source: page,
  file,
  url: page,
  manual: true,
  ...extra,
});
// A Kenney pack: its page under /assets/<slug>, the archive under that page's media folder `dir` (file name
// kenney_<slug><version>.zip), and its License.txt copied to KENNEY_<name>_LICENSE.txt.
const kenney = (slug: string, dir: string, name: string, version = "", extra: Partial<Pack> = {}): Pack => ({
  source: "https://kenney.nl/assets/" + slug,
  file: `kenney_${slug}${version}.zip`,
  url: `https://kenney.nl/media/pages/assets/${slug}/${dir}/kenney_${slug}${version}.zip`,
  license: { entry: "License.txt", out: `KENNEY_${name}_LICENSE.txt` },
  ...extra,
});
// LootStrike Assets by willyee (itch.io, CC0; the page discloses AI generation). One archive holds every sprite.
// The licence is the archive's own LICENSE.txt, copied byte-for-byte.
const willyee = (w: number, h: number): Pack =>
  itch(
    "https://willyee.itch.io/dark-fantasy-pixel-pack-54-characters-25-monsters-455-weapons",
    "LootStrike_Assets.zip",
    {
      sheet: { w, h },
      license: { entry: "LootStrike_Assets/LICENSE.txt", out: "ITCH_WILLYEE_LICENSE.txt" },
    },
  );
const PACK_TABLE = {
  "kenney-new-platformer": kenney("new-platformer-pack", "1896103897-1764756702", "NEW_PLATFORMER", "-1.1"),
  "kenney-pixel-platformer": kenney("pixel-platformer", "33bb4921eb-1696667883", "PIXEL_PLATFORMER"),
  "kenney-abstract-platformer": kenney("abstract-platformer", "a8f4badcb5-1677579172", "ABSTRACT_PLATFORMER"),
  "kenney-jumper": kenney("jumper-pack", "4654b2d2e5-1677666699", "JUMPER"),
  // Platformer Art Complete Pack (CC0); its license notice already ships as KENNEY_PLATFORMER_ART_LICENSE.txt.
  "kenney-platformer-art-deluxe": {
    source: "https://kenney.nl/assets/platformer-art-deluxe",
    file: "kenney_platformer-art-deluxe.zip",
    url: "https://kenney.nl/media/pages/assets/platformer-art-deluxe/cb30f83169-1677696393/kenney_platformer-art-deluxe.zip",
  },
  "kenney-platformer-art-extended-enemies": kenney(
    "platformer-art-extended-enemies",
    "38f1885b37-1677696504",
    "EXTENDED_ENEMIES",
    "",
    { license: { entry: "license.txt", out: "KENNEY_EXTENDED_ENEMIES_LICENSE.txt" } },
  ),
  "kenney-scribble-platformer": kenney("scribble-platformer", "d2a7aaf79a-1674932936", "SCRIBBLE"),
  // OpenGameArt packs by pzUH. The archives carry no license file; the CC0 statement is on each OpenGameArt page and is
  // recorded in public/assets/OGA_PZUH_LICENSE.txt (written by hand, not generated here).
  "oga-knight": oga("the-knight-free-sprite", "FreeKnight.zip"),
  "oga-santa": oga("santa-claus-free-sprites", "SantaSprites.zip"),
  "oga-ninja": oga("ninja-adventure-free-sprite", "NinjaAdventure.zip"),
  "oga-adventure-girl": oga("adventurer-girl-free-sprite", "AdventureGirl.zip", { url: OGA + "Adventure%20Girl.zip" }),
  "oga-cat-dog": oga("cat-dog-free-sprites", "CatnDog.zip"),
  "oga-temple-run": oga("temple-run-free-sprite", "TempleRun.zip"),
  "oga-cute-girl": oga("cute-girl-free-sprites", "CuteGirlFiles.zip"),
  "oga-jack": oga("jack-o-lantern-free-sprite", "JackFree.zip"),
  "oga-ninja-girl": oga("ninja-girl-free-sprite", "NinjaGirl.zip"),
  "oga-red-hat-boy": oga("red-hat-boy-free-sprites", "redhatfiles.zip"),
  "oga-flat-boy": oga("the-boy-free-sprites", "FlatBoy.zip"),
  "oga-robot": oga("the-robot-free-sprite", "RobotFree.zip"),
  // A single sprite sheet rather than an archive: `sheet` gives the tile size, and frames are named "tile <n>" (left to right).
  // The CC0 statement is on the OpenGameArt page, recorded in public/assets/OGA_SOGOMN_LICENSE.txt (written by hand).
  "oga-turtle": oga("animated-turtle", "turtle_4.png", { sheet: { w: 32, h: 32 } }),
  "oga-dino": oga("free-dino-sprites", "FreeDinoSprite.zip"),
  // MV Platformer by MoikMellah (OpenGameArt): 32 x 64 frames on 10-column sheets, read as tiles (see `mvCell`). The
  // female and male archives hold full sheets and bare skin-tone bases; the goblin archive holds the goblin classes.
  // The CC0 statement is recorded in public/assets/OGA_MOIKMELLAH_LICENSE.txt (written by hand, not generated here).
  "oga-mv-woman": oga("mv-platformer-female-32x64", "mvHumanWoman.zip", { sheet: { w: 32, h: 64 } }),
  "oga-mv-man": oga("mv-platformer-male-32x64", "maleBase_0.zip", { sheet: { w: 32, h: 64 } }),
  "oga-mv-goblin": oga("goblin-corps-mv-platformer-set", "mvGoblin.zip", { sheet: { w: 32, h: 64 } }),
  "oga-mv-skeleton": oga("mv-platformer-skeleton", "skeletonBase.png", { sheet: { w: 32, h: 64 } }),
  "oga-mv-skeleton-blood": oga("mv-platformer-skeleton", "bloodSkeletonBase.png", { sheet: { w: 32, h: 64 } }),
  // OpenGameArt packs by DezrasDragons (CC0). Each archive holds 1x to 5x PNG sets; the 1x frames (about 40 x 29) are used.
  // The CC0 statement is recorded in public/assets/OGA_DEZRASDRAGONS_LICENSE.txt (written by hand, not generated here).
  "oga-dezras-samurai": oga("samurai-animated", "Samurai.zip"),
  "oga-dezras-pirate": oga("classic-pirate-captain-animated", "Pirate.zip"),
  "oga-dezras-mechanic": oga("mechanic-animated", "Mechanic.zip"),
  "oga-dezras-ninja": oga("ninja-animated", "Ninja.zip"),
  "oga-dezras-spy": oga("gentleman-spy-animated", "GentlemanSpy.zip"),
  // OpenGameArt pack by Chasersgaming (CC0). The archive holds 16 x 24 single frames and 4-frame strips, sliced with `sheet`.
  // The CC0 statement is recorded in public/assets/OGA_CHASERSGAMING_LICENSE.txt (written by hand, not generated here).
  "oga-chasers-soldier": oga("rpg-asset-character-soldier-sms", "SMSRPGSoldier.zip", {
    url: OGA + "SMS%20RPG%20Soldier%20FREE%20Files.zip",
    sheet: { w: 16, h: 24 },
  }),
  // OpenGameArt pack by drakzlin (CC0). The archive has no licence file, so its CC0 statement is recorded in
  // public/assets/OGA_DRAKZLIN_LICENSE.txt (by hand).
  // A 32 x 32 sprite sheet, one strip per action in the archive's Trooper folder: frames are "<entry> tile <n>".
  "oga-space-soldier": oga("space-soldier-sprite-sheet-32x32", "trooper_stripes_all.zip", { sheet: { w: 32, h: 32 } }),
  // ashuuya's archive holds one sheet per action, each an even row of touching frames, read as "auto" frames of one cell
  // region each; no licence file (notice by hand: OGA_ASHUUYA_LICENSE.txt).
  "oga-chibi-ninja": oga("2d-chibi-ninja-8-actions", "ashuuya_chibi-ninja-2d.zip"),
  // ImogiaGames single sheets: 8 px wide cells whose sprites touch, so they are read as tiles (8 x 16; Frank's 8 x 18).
  // The file names don't follow the page numbers: page 02 James is sheet-pixelchar03-james.png, page 03 Frank is
  // sheet-pixelchar-02.png. Notice by hand: OGA_IMOGIAGAMES_LICENSE.txt.
  "oga-pixel-onur": oga("pixel-character-01-onur", "sheet-pixelchar-01.png", { sheet: { w: 8, h: 16 } }),
  "oga-pixel-james": oga("pixel-character-02-james", "sheet-pixelchar03-james.png", { sheet: { w: 8, h: 16 } }),
  "oga-pixel-frank": oga("pixel-character-03-frank", "sheet-pixelchar-02.png", { sheet: { w: 8, h: 18 } }),
  // Chasersgaming's labelled caveman sheet: one 32 px row per action, read as "auto" frames of each row's region.
  // Notice by hand: OGA_CHASERSGAMING_LICENSE.txt.
  "oga-caveman": oga("character-animations-caveman", "spr_caveman_0_1.png"),
  // PixiVan's Knight Hero Platformer strips (CC0): one zip, 22 x 24 cells, one strip per action, read as tiles. No licence
  // file in the archive; the notice is written by hand (public/assets/OGA_PIXIVAN_LICENSE.txt).
  "oga-knight-hero": oga("knight-hero-platformer-animation-pack", "knight_hero_platfomer.zip", {
    sheet: { w: 22, h: 24 },
  }),
  // Segel's OpenGameArt packs (CC0). No licence statement in the archives; notice by hand (public/assets/OGA_SEGEL_LICENSE.txt).
  "oga-samurai-segel": oga("samurai-character", "samurai1.zip"),
  "oga-trainee-knight": oga("trainee-knight-character", "tffree1.zip"),
  "oga-rpg-adventurer": oga("adventurer-and-slime-game-sprites", "free_rpg_sprites.zip"),
  // nemezes's OpenGameArt packs (CC0): full-size cartoon frames, scaled down to 104 px tall. Notice by hand: OGA_NEMEZES_LICENSE.txt.
  "oga-moustache-man": oga("fighter-moustache-man", "FighterMoustacheMan.zip"),
  "oga-dog-fighter": oga("dog-platformer-fighter", "dog-platformer-fighter.zip", {
    url: OGA + "dog%20platformer%20fighter.zip",
  }),
  "oga-formal-adventurer": oga("formal-adventurer-guy", "AdvFormalGuy.zip"),
  // software_atelier's OpenGameArt packs (CC0): 24 px and 45 px pixel art, read as whole frames. Notice by hand: OGA_SOFTWARE_ATELIER_LICENSE.txt.
  "oga-cowboy-gunslinger": oga("cowboy", "cowboy-4-hires.zip", { url: OGA + "Cowboy%204%20HiRes_0.zip" }),
  "oga-gangster": oga("gangster", "cowboy-2-hires.zip", { url: OGA + "Cowboy%202%20HiRes_0.zip" }),
  "oga-margery": oga("margery-limited", "Margery_Limited_0.zip"),
  // itch.io packs (CC0, free at $0 through the page's "name your own price" download). Notices by hand: ITCH_*_LICENSE.txt.
  "itch-archer": itch("https://ivoryred.itch.io/rpg-miniatures-the-archer", "itch-ivoryred-the-archer.zip", {
    sheet: { w: 72, h: 48 },
  }),
  "itch-super-clown-bro": itch("https://duckhive.itch.io/super-clown-bro", "itch-duckhive-super-clown-bro.zip", {
    sheet: { w: 64, h: 64 },
  }),
  "itch-crypt-spider": itch(
    "https://thisbutdragons.itch.io/crypt-platformer-enemy-assets",
    "itch-thisbutdragons-crypt-enemy-assets.zip",
    { sheet: { w: 24, h: 24 } },
  ),
  // Segel's Mini Boxing Character (CC0): full frames, read from the Lite folder. Notice: OGA_SEGEL_LICENSE.txt.
  "oga-segel-mini-boxing": oga("mini-boxing-character", "segel_mini-boxing.zip", { url: OGA + "MiniBoxing.zip" }),
  // Ruberboy's Wizard (CC0), a DragonBones render: frames per sequence (canvas sizes differ). Notice: OGA_RUBERBOY_LICENSE.txt.
  "oga-ruberboy-magician": oga("wizard-characteranimated", "ruberboy_magician.zip", { url: OGA + "magician_v1.0.zip" }),
  // Duckhive's Cow and Goose (itch.io, CC0, free). 64 x 64 tiles; notices in ITCH_DUCKHIVE_LICENSE.txt.
  "itch-duckhive-cow": itch("https://duckhive.itch.io/cow", "itch-duckhive-cow.zip", { sheet: { w: 64, h: 64 } }),
  "itch-duckhive-goose": itch("https://duckhive.itch.io/goose", "itch-duckhive-goose.zip", { sheet: { w: 64, h: 64 } }),
  // Cethiel (OpenGameArt, CC0): the dragon is one PNG per frame; the zombie is a 384 x 288 grid per animation (21 cells a row).
  // Notice by hand (the archives carry no licence file): OGA_CETHIEL_LICENSE.txt.
  "oga-cethiel-dragon": oga("dragon-fully-animated", "cethiel_dragon.zip", {
    url: OGA + "Dragon%20-%20Fully%20Animated.zip",
  }),
  "oga-cethiel-zombie": oga("zombie-fully-animated", "cethiel_zombie.zip", {
    url: OGA + "zombie_-_fully_animated.zip",
    sheet: { w: 384, h: 288 },
  }),
  // Duckhive's Bunny (itch.io, CC0, free download at $0). 64 px tiles. Notice: ITCH_DUCKHIVE_LICENSE.txt.
  "itch-duckhive-bunny": itch("https://duckhive.itch.io/bunny", "itch-duckhive-bunny.zip", { sheet: { w: 64, h: 64 } }),
  // elesrech's Pixel Monsters & Enemies (itch.io, CC0, free at $0): one strip per action, read as "auto" frames.
  // Notice: ITCH_ELESRECH_LICENSE.txt.
  "itch-elesrech-monsters": itch(
    "https://elesrech.itch.io/pixel-monsters-enemies-asset-pack",
    "itch-elesrech-pixel-monsters.zip",
  ),
  // SpriteCanvas (itch.io, CC0, free at $0; the art is AI-generated and the pages say so). Each archive holds one PNG per
  // animation in a uniform 8-column grid, so each pack names its cell size and reads "<entry> tile <n>". The archive's own
  // LICENSE.txt (identical in every folder) is copied byte-for-byte to ITCH_SPRITECANVAS_LICENSE.txt.
  "itch-spritecanvas-swordsman": itch(
    "https://spritecanvas.itch.io/free-cc0-fantasy-sprite-sheets",
    "itch-spritecanvas-fantasy-sheets.zip",
    {
      sheet: { w: 384, h: 256 },
      license: { entry: "swordsman/LICENSE.txt", out: "ITCH_SPRITECANVAS_LICENSE.txt" },
    },
  ),
  "itch-spritecanvas-moss-knight": itch(
    "https://spritecanvas.itch.io/free-cc0-fantasy-sprite-sheets",
    "itch-spritecanvas-fantasy-sheets.zip",
    {
      sheet: { w: 256, h: 256 },
      license: { entry: "moss-knight/LICENSE.txt", out: "ITCH_SPRITECANVAS_LICENSE.txt" },
    },
  ),
  "itch-spritecanvas-slime": itch(
    "https://spritecanvas.itch.io/free-cc0-monster-sprites",
    "itch-spritecanvas-monsters.zip",
    {
      sheet: { w: 178, h: 164 },
      license: { entry: "monster-slime/LICENSE.txt", out: "ITCH_SPRITECANVAS_LICENSE.txt" },
    },
  ),
  "itch-spritecanvas-mushroom": itch(
    "https://spritecanvas.itch.io/free-cc0-monster-sprites",
    "itch-spritecanvas-monsters.zip",
    {
      sheet: { w: 221, h: 156 },
      license: { entry: "monster-mushroom/LICENSE.txt", out: "ITCH_SPRITECANVAS_LICENSE.txt" },
    },
  ),
  "itch-spritecanvas-goblin": itch(
    "https://spritecanvas.itch.io/free-cc0-monster-sprites",
    "itch-spritecanvas-monsters.zip",
    {
      sheet: { w: 298, h: 291 },
      license: { entry: "monster-goblin/LICENSE.txt", out: "ITCH_SPRITECANVAS_LICENSE.txt" },
    },
  ),
  "itch-spritecanvas-golem": itch(
    "https://spritecanvas.itch.io/free-cc0-monster-sprites",
    "itch-spritecanvas-monsters.zip",
    {
      sheet: { w: 288, h: 301 },
      license: { entry: "monster-golem/LICENSE.txt", out: "ITCH_SPRITECANVAS_LICENSE.txt" },
    },
  ),
  "itch-willyee-characters": willyee(144, 112),
  "itch-willyee-grave-ghoul": willyee(90, 100),
  "itch-willyee-hellhound": willyee(74, 76),
  "itch-willyee-lizardman": willyee(86, 98),
  "itch-willyee-ogre": willyee(94, 120),
  "itch-willyee-armored-skeleton": willyee(78, 92),
  "itch-willyee-gargoyle": willyee(60, 80),
  "itch-willyee-ancient-treant": willyee(94, 110),
  "itch-willyee-frost-dragon": willyee(274, 192),
  "itch-willyee-plague-broodmother": willyee(298, 212),
  "itch-willyee-bat": willyee(44, 54),
  "itch-willyee-rat": willyee(64, 62),
  "itch-willyee-scorpion": willyee(58, 74),
  "itch-willyee-skel-archer": willyee(88, 96),
  "itch-willyee-slime": willyee(76, 80),
  "itch-willyee-spider": willyee(58, 72),
  "itch-willyee-spore": willyee(76, 82),
  "itch-willyee-wraith": willyee(70, 80),
  "itch-willyee-zombie": willyee(80, 84),
  "itch-willyee-goblin": willyee(68, 76),
  "itch-willyee-lava-colossus": willyee(276, 238),
  "itch-willyee-seraph": willyee(266, 226),
  "itch-willyee-skeleton-lord": willyee(184, 220),
  "itch-willyee-stone-golem": willyee(220, 212),
  "itch-willyee-thunder-titan": willyee(246, 240),
  "itch-willyee-void-devourer": willyee(316, 270),
  // Sengoku Pixel Pack and Xianxia Pixel Pack by willyee (itch.io, CC0; AI-generated, disclosed on both pages). One PNG per frame.
  "itch-willyee-sengoku": itch("https://willyee.itch.io/sengoku-pixel-pack", "Sengoku_Pixel_Pack.zip", {
    license: { entry: "Sengoku_Pixel_Pack/LICENSE.txt", out: "ITCH_WILLYEE_LICENSE.txt" },
  }),
  "itch-willyee-xianxia": itch("https://willyee.itch.io/xianxia-pixel-pack", "Xianxia_Pixel_Pack_v2.1.zip", {
    license: { entry: "Xianxia_Pixel_Pack/LICENSE.txt", out: "ITCH_WILLYEE_LICENSE.txt" },
  }),
} satisfies Record<string, Pack>;
type PackId = keyof typeof PACK_TABLE;
const PACKS: Record<PackId, Pack> = PACK_TABLE;

// ---------------------------------------------------------------- characters
// Frame names in a folder. `p(dir)(name, list)` -> "dir/name (3).png"; `u(dir)(name, list)` -> "dir/name__003.png".
type Names = (name: string, list: number[]) => string[];
function p(dir: string): Names {
  return (name, list) => list.map((i) => `${dir}${name} (${i}).png`);
}
function u(dir: string): Names {
  return (name, list) => list.map((i) => `${dir}${name}__${String(i).padStart(3, "0")}.png`);
}
const range = (a: number, b: number): number[] => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const odds = (to: number): number[] => range(1, to).filter((i) => i % 2 === 1); // 1, 3, 5 ... up to `to`

// Source file names per animation (zip entries, or "tile <n>" for a sheet).
type Frames = { walk: string[]; idle: string[]; jump: string[]; cheer: string[]; attack?: string[]; ko?: string[] };
// Where hats go when it isn't the top of the figure, as fractions of the cell (src/served/hats.ts).
type Head = { top: number; left: number; right: number };
type Character = Frames & {
  id: string;
  label: string;
  pack: PackId;
  fps: number;
  scale: { height?: number; smooth?: number; pixel?: number };
  head?: Head;
  // How "auto" frames are found (see sliceSheet); key "top-left" first makes the sheet's top-left colour transparent.
  slice?: SliceOptions & { key?: "top-left" };
  // Mirror every frame left to right before it is cropped and placed, for a figure drawn facing left.
  flip?: boolean;
  // Only a chat boss fight shows it (server/boss.ts); viewers can't pick it.
  boss?: true;
};

// scale: {height: px} fits the walk/idle height to px (area-average downscale), {smooth: n} integer bilinear upscale,
// {pixel: n} integer nearest-neighbour upscale (pixel art), {} native size. Nothing may end up above 128 x 128.
function char(pack: PackId, fps: number, scale: Character["scale"], id: string, label: string, o: Frames): Character {
  return { id, label, pack, fps, scale, ...o };
}
const npp = (colour: string, id: string, label: string): Character => {
  const d = `Sprites/Characters/Default/character_${colour}_`;
  return char("kenney-new-platformer", 6, {}, id, label, {
    walk: [`${d}walk_a.png`, `${d}walk_b.png`],
    idle: [`${d}idle.png`],
    jump: [`${d}jump.png`],
    cheer: [`${d}front.png`, `${d}jump.png`],
    ko: [`${d}hit.png`],
  });
};
const ENEMIES = "Sprites/Enemies/Default/";
const nppBug = (name: string, id: string, label: string, jump: string, extra: Partial<Character> = {}): Character => ({
  ...char("kenney-new-platformer", 6, { smooth: 2 }, id, label, {
    walk: [`${ENEMIES}${name}_walk_a.png`, `${ENEMIES}${name}_walk_b.png`],
    idle: [`${ENEMIES}${name}_rest.png`],
    jump: [`${ENEMIES}${jump}.png`],
    cheer: [`${ENEMIES}${name}_rest.png`, `${ENEMIES}${jump}.png`],
  }),
  ...extra,
});
const tiles = (list: string[]): string[] => list.map((t) => `Tiles/Characters/tile_${t}.png`);
const pixel = (a: string, b: string, id: string, label: string): Character =>
  char("kenney-pixel-platformer", 6, { pixel: 4 }, id, label, {
    walk: tiles([a, b]),
    idle: tiles([a]),
    jump: tiles([b]),
    cheer: tiles([a, b]),
  });
const blob = (colour: string, id: string, label: string): Character => {
  const d = `PNG/Players/Player ${colour}/player${colour}_`;
  return char("kenney-abstract-platformer", 10, { smooth: 2 }, id, label, {
    walk: range(1, 5).map((i) => `${d}walk${i}.png`),
    idle: [`${d}stand.png`],
    jump: [`${d}up2.png`],
    cheer: [`${d}up1.png`, `${d}up2.png`],
    ko: [`${d}hit.png`, `${d}dead.png`],
  });
};

// Platformer Art Complete Pack alien (Yellow; the Beige, Blue, Green and Pink ones are launch entries in characters.json).
const alien = (colour: string, id: string, label: string): Character => {
  const d = `Extra animations and enemies/Alien sprites/alien${colour}_`;
  return char("kenney-platformer-art-deluxe", 8, {}, id, label, {
    walk: [`${d}walk1.png`, `${d}walk2.png`],
    idle: [`${d}stand.png`],
    jump: [`${d}jump.png`],
    cheer: [`${d}stand.png`, `${d}jump.png`],
    ko: [`${d}hurt.png`],
  });
};
// Scribble Platformer: one 64 x 64 picture, used for walk and idle.
const scribble = (shape: string, colour: string, id: string, label: string): Character =>
  char("kenney-scribble-platformer", 6, {}, id, label, {
    walk: [`PNG/Default/character_${shape}${colour}.png`],
    idle: [`PNG/Default/character_${shape}${colour}.png`],
    jump: [],
    cheer: [],
  });
// Platformer Art Extended Enemies: one PNG per pose in Enemy sprites/.
const kenneyEnemy = (
  id: string,
  label: string,
  o: { walk: string[]; idle: string[]; attack?: string[]; ko?: string[] },
): Character =>
  char("kenney-platformer-art-extended-enemies", 6, {}, id, label, {
    walk: o.walk.map((f) => `Enemy sprites/${f}.png`),
    idle: o.idle.map((f) => `Enemy sprites/${f}.png`),
    jump: [],
    cheer: [],
    ...(o.attack ? { attack: o.attack.map((f) => `Enemy sprites/${f}.png`) } : {}),
    ...(o.ko ? { ko: o.ko.map((f) => `Enemy sprites/${f}.png`) } : {}),
  });
// pzUH characters are big (400-900 px) side views: scaled down to ~104 px tall. 10 fps over 10 frames = one stride per second.
// Columns after the label: the frame names, walk [name, frames], Idle frames, the Jump frame, then cheer's distance either
// side of the jump frame (`spread`, default 2) and the optional attack and ko [name, frames].
type PzMore = { spread?: number; attack?: [string, number[]]; ko?: [string, number[]] };
function pz(
  pack: PackId,
  id: string,
  label: string,
  f: Names,
  walk: [string, number[]],
  idle: number[],
  jump: number,
  { spread = 2, attack, ko }: PzMore = {},
): Character {
  return char(pack, 10, { height: 104 }, id, label, {
    walk: f(...walk),
    idle: f("Idle", idle),
    jump: f("Jump", [jump]),
    cheer: f("Jump", [jump - spread, jump + spread]),
    ...(attack ? { attack: f(...attack) } : {}),
    ...(ko ? { ko: f(...ko) } : {}),
  });
}

// Kenney Jumper Pack: big flat-colour sprites, scaled down like the pzUH ones. Frame lists are file names without ".png".
const jumper = (dir: string, id: string, label: string, o: Frames): Character => {
  // as: fromEntries returns a string-keyed record; it maps each frame list of o to the same key, so it is Frames again
  const files = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.map((n) => `PNG/${dir}/${n}.png`)]));
  return char("kenney-jumper", 6, { height: 104 }, id, label, files as Frames);
};
// A Jumper Pack figure with name_walk1/2, name_stand and name_jump frames.
const walker = (name: string, cheer: string, ko?: string): Frames => ({
  walk: [`${name}_walk1`, `${name}_walk2`],
  idle: [`${name}_stand`],
  jump: [`${name}_jump`],
  cheer: [`${name}_${cheer}`, `${name}_jump`],
  ...(ko ? { ko: [`${name}_${ko}`] } : {}),
});

// MV Platformer sheets (MoikMellah). `mvCell(entry)(r, c)` names the frame in row r, column c of a sheet; `entry` is the
// ZIP entry, or "" when the pack file is the sheet itself. Rows and columns follow each archive's frameGuide.png.
type Cell = (r: number, c: number) => string;
const mvCell =
  (entry: string): Cell =>
  (r, c) =>
    (entry ? entry + " " : "") + "tile " + (r * 10 + c);
// Human-shaped sheets (classes, bare bases, skeletons): row 0 idle and walk, row 1 jump, row 2 strikes, row 5 hurt and KO.
const mvHuman = (f: Cell): Frames => ({
  idle: [f(0, 0)],
  walk: [1, 2, 3, 4, 5, 6].map((c) => f(0, c)),
  jump: [f(1, 8)],
  cheer: [f(1, 7), f(1, 9)],
  attack: [f(2, 4), f(2, 5), f(2, 6)],
  ko: [f(5, 1), f(5, 2), f(5, 4)],
});
// Goblin sheets are four rows high: the jump is in row 0 and the KO in row 1.
const mvGoblin = (f: Cell): Frames => ({
  idle: [f(0, 0)],
  walk: [1, 2, 3, 4, 5, 6].map((c) => f(0, c)),
  jump: [f(0, 8)],
  cheer: [f(0, 7), f(0, 9)],
  attack: [f(2, 4), f(2, 5), f(2, 6)],
  ko: [f(1, 3), f(1, 6)],
});
const mvFighter = (pack: PackId, id: string, label: string, frames: Frames): Character =>
  char(pack, 8, { pixel: 2 }, id, label, frames);
const mvWoman = (id: string, label: string, file: string) =>
  mvFighter("oga-mv-woman", id, label, mvHuman(mvCell("mvHumanWoman/" + file)));
const mvMan = (id: string, label: string, file: string) =>
  mvFighter("oga-mv-man", id, label, mvHuman(mvCell("maleBase/" + file)));
const mvGob = (id: string, label: string, file: string) =>
  mvFighter("oga-mv-goblin", id, label, mvGoblin(mvCell("mvGoblin/" + file)));

// DezrasDragons sets: frames are "1x/<name>_<n>.png" in the archive.
const dezSeq = (name: string, n: number): string[] => range(0, n - 1).map((i) => `1x/${name}_${i}.png`);
const dezFighter = (
  pack: PackId,
  id: string,
  label: string,
  o: { run: number; idle: number; jump: number; attack: number; cheer: number[]; pixel: number },
): Character =>
  char(pack, 8, { pixel: o.pixel }, id, label, {
    walk: dezSeq("run", o.run),
    idle: dezSeq("idle", o.idle),
    jump: dezSeq("jump", o.jump),
    cheer: o.cheer.map((i) => `1x/jump_${i}.png`),
    attack: dezSeq("attack", o.attack),
  });
// Chasersgaming soldier: "<archive folder>/<entry> tile <n>" names a 16 x 24 cell of a strip or a single frame.
const SOLDIER = "SMS RPG Soldier FREE Files/";
const soldierTiles = (entry: string, n: number): string[] => range(0, n - 1).map((i) => `${SOLDIER}${entry} tile ${i}`);

// ashuuya's chibi ninja: frame i of an action sheet whose frames are w x h cells in one row.
const ninja =
  (sheet: string, w: number, h: number) =>
  (list: number[]): string[] =>
    list.map((i) => `auto ${sheet}_spritesheet.png@${i * w},0,${w},${h}#0.0`);
// ImogiaGames sheets: row r, column c of an 8-column tile grid.
const imogia = (cells: [number, number][]): string[] => cells.map(([r, c]) => "tile " + (r * 8 + c));
// hit: the column of row 6 that shows the figure (Frank's row starts with the skeleton flash).
const imogiaFighter = (pack: PackId, id: string, label: string, hit = 0): Character =>
  char(pack, 8, { pixel: 6 }, id, label, {
    walk: imogia([
      [3, 0],
      [3, 1],
      [3, 2],
      [3, 3],
    ]),
    idle: imogia([[3, 0]]),
    jump: imogia([
      [4, 0],
      [4, 1],
    ]),
    cheer: imogia([
      [4, 0],
      [5, 0],
    ]),
    attack: imogia([
      [5, 0],
      [5, 1],
      [5, 2],
    ]),
    ko: imogia([
      [6, hit],
      [7, 0],
    ]),
  });
// Chasersgaming caveman: frame n of the 32 px row r (the row's label text comes after its frames). From row 1 on, the
// figures sit 1 px lower than the 32 px grid (y 33-64, 65-96, ...), so those regions start 1 px lower.
const cave = (r: number, list: number[]): string[] =>
  list.map((n) => `auto @0,${r * 32 + (r > 0 ? 1 : 0)},256,32#0.${n}`);
const TROOPER = "Trooper/spr_trooper_";
// Each strip holds as many 32 x 32 frames as its name says (walk, jump, attack: 8; idle, killed: 4).
const trooper = (name: string, n: number): string[] =>
  range(0, n - 1).map((i) => `${TROOPER}${name}_strip${n}.png tile ${i}`);

// Frame names for the PixiVan and Segel packs: `seq(dir, stem, list)` -> "dir/stem_003.png"; `sheetTiles(entry, list)` -> "entry tile n".
const seq = (dir: string, stem: string, list: number[]): string[] =>
  list.map((i) => `${dir}${stem}_${String(i).padStart(3, "0")}.png`);
const sheetTiles = (entry: string, list: number[]): string[] => list.map((i) => `${entry} tile ${i}`);
const TRAINEE = "TFFree1 Trainee Knight/PNG_/Trainee Knight/";
const RPG = "Free RPG Sprites/PNG_/ADVENTURER/";

// Dragon frames are one PNG each, numbered from 001: every `step`th frame of the first `count`.
const dragonFrames = (dir: string, count: number, step: number): string[] =>
  range(0, count - 1)
    .filter((i) => i % step === 0)
    .map((i) => `Dragon - Fully Animated/${dir}/${String(i + 1).padStart(3, "0")}.png`);
const zombieTiles = (entry: string, n: number): string[] =>
  range(0, n - 1).map((i) => `Zombie - Fully Animated/${entry} tile ${i}`);
// Frame i of an n-frame strip w px wide, 32 px tall. The frames touch, so the strip is cut into n equal columns.
const pixelMonster = (strip: string, w: number, n: number): string[] =>
  range(0, n - 1).map((i) => `auto Pixel_Monsters&Enemies-Asset_Pack/${strip}@${(i * w) / n},0,${w / n},32#0.0`);
// Sprites that face left in their art: the frames are mirrored (Character.flip).
const faceRight = (c: Character): Character => ({ ...c, flip: true });
// SpriteCanvas (itch.io, CC0, AI-generated). Frames are "tile <n>" in row-major order (8 per row). The swordsman and Moss Knight
// face right; the four monsters face left in their art and are mirrored (faceRight). Monsters have no jump strip, so jump and cheer are empty.
const scTiles = (entry: string, list: number[]): string[] => list.map((i) => `${entry} tile ${i}`);
const scMonster = (pack: PackId, dir: string, id: string, label: string): Character =>
  faceRight(
    char(pack, 10, { height: 104 }, id, label, {
      walk: scTiles(dir + "walk.png", range(0, 11)),
      idle: scTiles(dir + "idle.png", range(0, 7)),
      jump: [],
      cheer: [],
      attack: scTiles(dir + "attack.png", range(0, 11)),
      ko: scTiles(dir + "death.png", [0, 3, 6, 9, 12, 15]),
    }),
  );
const scSwordsman = char("itch-spritecanvas-swordsman", 12, { height: 104 }, "swordsman", "Swordsman", {
  walk: scTiles("swordsman/swordsman-run.png", range(0, 8)),
  idle: scTiles("swordsman/swordsman-idle.png", range(0, 11)),
  jump: scTiles("swordsman/swordsman-jump.png", [4]),
  cheer: scTiles("swordsman/swordsman-jump.png", [4, 6]),
  attack: scTiles("swordsman/swordsman-attack.png", range(0, 7)),
});
const scMoss = char("itch-spritecanvas-moss-knight", 8, { height: 104 }, "moss-knight", "Moss Knight", {
  walk: scTiles("moss-knight/moss-knight-walk.png", range(0, 7)),
  idle: scTiles("moss-knight/moss-knight-idle.png", range(0, 7)),
  jump: scTiles("moss-knight/moss-knight-jump.png", [3]),
  cheer: scTiles("moss-knight/moss-knight-jump.png", [2, 4]),
  attack: scTiles("moss-knight/moss-knight-attack.png", range(0, 7)),
});

// LootStrike Assets (willyee): one horizontal strip per animation, frame n at x = n * frame width. Each strip is read as
// "<entry> tile <n>" on a pack whose sheet is that cell size. The 21 characters share one 144 x 112 cell; each monster
// has its own cell size, so each one is a pack of its own. The art faces right.
const wzTiles = (entry: string, n: number): string[] => range(0, n - 1).map((i) => `${entry} tile ${i}`);
const wzHuman = (
  id: string,
  label: string,
  dir: string,
  n: { walk: number; idle: number; attack: number; death: number },
): Character => {
  const e = (anim: string) => `LootStrike_Assets/characters/${dir}/${anim}.png`;
  return char("itch-willyee-characters", 10, { height: 104 }, id, label, {
    walk: wzTiles(e("walk"), n.walk),
    idle: wzTiles(e("idle"), n.idle),
    jump: [`${e("jump")} tile 1`], // the peak frame of the 3-frame jump strip
    cheer: [],
    attack: wzTiles(e("attack1"), n.attack),
    ko: wzTiles(e("death"), n.death),
  });
};
const wzBeast = (
  pack: PackId,
  id: string,
  label: string,
  dir: string,
  scale: Character["scale"],
  n: { walk: number; idle: number; attack: number; ko: number },
  atk: string,
  ko: string,
): Character => {
  const e = (anim: string) => `LootStrike_Assets/${dir}/${anim}.png`;
  return char(pack, 10, scale, id, label, {
    walk: wzTiles(e("walk"), n.walk),
    idle: wzTiles(e("idle"), n.idle),
    jump: [],
    cheer: [],
    attack: wzTiles(e(atk), n.attack),
    ko: wzTiles(e(ko), n.ko),
  });
};
// Sengoku and Xianxia Pixel Packs (willyee): one PNG per frame, numbered from 00, in a folder per animation:
// "<pack>/characters/<name>_<anim>_frames/<name>_<anim>_00.png". Heroes, mobs and bosses each have fixed frame counts.
type WyPack = "itch-willyee-sengoku" | "itch-willyee-xianxia";
const wyFrames = (pack: WyPack, name: string, anim: string, n: number): string[] => {
  const root = pack === "itch-willyee-sengoku" ? "Sengoku_Pixel_Pack" : "Xianxia_Pixel_Pack";
  const stem = `${name}_${anim}`;
  return range(0, n - 1).map((i) => `${root}/characters/${stem}_frames/${stem}_${String(i).padStart(2, "0")}.png`);
};
const wyHero = (pack: WyPack, id: string, label: string, name: string): Character =>
  char(pack, 8, { height: 104 }, id, label, {
    walk: wyFrames(pack, name, "walk", 4),
    idle: wyFrames(pack, name, "idle", 2),
    jump: wyFrames(pack, name, "jump", 1),
    cheer: [],
    attack: wyFrames(pack, name, "attack", 4),
    ko: wyFrames(pack, name, "death", 4),
  });
// Every monster and boss in these packs is drawn facing left; the heroes face right.
const wyMob = (pack: WyPack, id: string, label: string, name: string): Character =>
  faceRight(
    char(pack, 6, { height: 104 }, id, label, {
      walk: wyFrames(pack, name, "move", 3),
      idle: wyFrames(pack, name, "idle", 3),
      jump: [],
      cheer: [],
      attack: wyFrames(pack, name, "attack", 3),
      ko: wyFrames(pack, name, "death", 4),
    }),
  );
const wyBoss = (pack: WyPack, id: string, label: string, name: string): Character =>
  faceRight(
    char(pack, 6, { height: 104 }, id, label, {
      walk: wyFrames(pack, name, "move", 2),
      idle: wyFrames(pack, name, "idle", 2),
      jump: [],
      cheer: [],
      attack: wyFrames(pack, name, "attack_a", 3),
      ko: wyFrames(pack, name, "death", 4),
    }),
  );
const bossOnly = (c: Character): Character => ({ ...c, boss: true });
const CHARACTERS: Character[] = [
  pz("oga-knight", "knight", "Knight", p("png/"), ["Walk", range(1, 10)], range(1, 10), 5, {
    attack: ["Attack", [1, 3, 5, 7, 9]],
    ko: ["Dead", [1, 4, 7, 10]],
  }),
  pz("oga-santa", "santa", "Santa", p("png/"), ["Walk", range(1, 13)], odds(15), 8, { spread: 3 }),
  pz("oga-ninja", "ninja", "Ninja", u("png/"), ["Run", range(0, 9)], range(0, 9), 5, {
    attack: ["Attack", [0, 2, 4, 6, 8]],
    ko: ["Dead", [0, 3, 6, 9]],
  }),
  pz("oga-adventure-girl", "cowgirl", "Cowgirl", p("png/"), ["Run", range(1, 8)], range(1, 10), 5, {
    attack: ["Melee", range(1, 7)],
    ko: ["Dead", [1, 4, 7, 10]],
  }),
  pz("oga-temple-run", "cowboy", "Cowboy", u(""), ["Run", range(0, 9)], range(0, 9), 5),
  pz("oga-cat-dog", "cat", "Cat", p("png/cat/"), ["Walk", range(1, 10)], range(1, 10), 4, { ko: ["Hurt", [4]] }),
  pz("oga-cat-dog", "dog", "Dog", p("png/dog/"), ["Walk", range(1, 10)], range(1, 10), 4, { ko: ["Hurt", [4]] }),
  pz("oga-dino", "dino", "Dino", p("png/"), ["Walk", range(1, 10)], range(1, 10), 6, { ko: ["Dead", [1, 3, 5, 8]] }),
  pz("oga-cute-girl", "cute-girl", "Cute Girl", p("png/"), ["Walk", odds(19)], odds(15), 15, {
    spread: 7,
    ko: ["Dead", [1, 10, 20, 30]],
  }),
  pz("oga-jack", "pumpkin", "Pumpkin", p("png/"), ["Walk", range(1, 10)], range(1, 10), 5, {
    ko: ["Dead", [1, 4, 7, 10]],
  }),
  pz("oga-ninja-girl", "ninja-girl", "Ninja Girl", u("png/"), ["Run", range(0, 9)], range(0, 9), 5, {
    attack: ["Attack", [0, 2, 4, 6, 8]],
    ko: ["Dead", [0, 3, 6, 9]],
  }),
  pz("oga-red-hat-boy", "red-hat-boy", "Red Hat Boy", p("png/"), ["Run", range(1, 8)], range(1, 10), 6),
  pz("oga-flat-boy", "flat-boy", "Kid", p("png/"), ["Walk", odds(15)], odds(15), 8, { spread: 3 }),
  pz("oga-robot", "robot", "Gold Robot", p("png/"), ["Run", range(1, 8)], range(1, 10), 5, {
    attack: ["Melee", range(1, 8)],
    ko: ["Dead", [1, 4, 7, 10]],
  }),
  jumper("Players", "bunny-brown", "Brown Bunny", walker("bunny1", "ready", "hurt")),
  jumper("Players", "bunny-purple", "Purple Bunny", walker("bunny2", "ready", "hurt")),
  jumper("Enemies", "spike-man", "Spike Man", walker("spikeMan", "stand")),
  jumper("Enemies", "fly-man", "Propeller", {
    walk: ["flyMan_fly", "flyMan_still_fly"],
    idle: ["flyMan_stand"],
    jump: ["flyMan_jump"],
    cheer: ["flyMan_stand", "flyMan_jump"],
  }),
  {
    ...jumper("Enemies", "wing-man", "Wing Bird", {
      walk: [1, 2, 3, 4, 5, 4, 3, 2].map((i) => `wingMan${i}`),
      idle: ["wingMan1"],
      jump: ["wingMan3"],
      cheer: ["wingMan1", "wingMan5"],
    }),
    fps: 12,
  },
  npp("green", "npp-mint", "Mint Astronaut"),
  npp("purple", "npp-violet", "Violet Astronaut"),
  npp("pink", "npp-rose", "Rose Astronaut"),
  npp("yellow", "npp-gold", "Gold Astronaut"),
  npp("beige", "npp-sand", "Sand Astronaut"),
  nppBug("ladybug", "npp-ladybug", "Ladybug", "ladybug_fly"),
  nppBug("snail", "npp-snail", "Snail", "snail_walk_b"),
  nppBug("mouse", "npp-mouse", "Mouse", "mouse_walk_b"),
  nppBug("frog", "npp-frog", "Frog", "frog_jump", {
    fps: 4,
    walk: [`${ENEMIES}frog_idle.png`, `${ENEMIES}frog_jump.png`],
  }),
  pixel("0000", "0001", "pixel-green", "Pixel Green"),
  pixel("0002", "0003", "pixel-blue", "Pixel Blue"),
  pixel("0004", "0005", "pixel-pink", "Pixel Pink"),
  pixel("0006", "0007", "pixel-yellow", "Pixel Yellow"),
  pixel("0009", "0010", "pixel-diver", "Pixel Diver"),
  pixel("0011", "0012", "pixel-block", "Angry Block"),
  pixel("0015", "0016", "pixel-spike", "Spike Helmet"),
  pixel("0021", "0022", "pixel-bot", "Pixel Robot"),
  { ...pixel("0024", "0025", "pixel-bat", "Pixel Bat"), walk: tiles(["0024", "0025", "0026", "0025"]) },
  blob("Blue", "blob-blue", "Blue Blob"),
  blob("Green", "blob-green", "Green Blob"),
  blob("Red", "blob-red", "Red Blob"),
  {
    ...char("oga-turtle", 6, { pixel: 4 }, "turtle", "Turtle", {
      walk: ["tile 0", "tile 1", "tile 2", "tile 3"],
      idle: ["tile 0"],
      jump: ["tile 1"],
      cheer: ["tile 0", "tile 2"],
    }),
    head: { top: 0, left: 0.73, right: 0.98 }, // the head pokes out on the right; the top of the figure is shell
  },
  mvWoman("mv-woman-cleric", "MV Woman Cleric", "full/cleric.png"),
  mvWoman("mv-woman-knight", "MV Woman Knight", "full/knight.png"),
  mvWoman("mv-woman-mage", "MV Woman Mage", "full/mage.png"),
  mvWoman("mv-woman-ninja", "MV Woman Ninja", "full/ninja.png"),
  mvWoman("mv-woman-thief", "MV Woman Thief", "full/thief.png"),
  mvWoman("mv-woman-warrior", "MV Woman Warrior", "full/warrior.png"),
  mvMan("mv-man-adventurer", "MV Man Adventurer", "full/advnt_full.png"),
  mvMan("mv-man-ninja", "MV Man Ninja", "full/ninja_full.png"),
  mvFighter("oga-mv-skeleton", "mv-skeleton", "MV Skeleton", mvHuman(mvCell(""))),
  mvFighter("oga-mv-skeleton-blood", "mv-skeleton-blood", "MV Skeleton (Bloody)", mvHuman(mvCell(""))),
  mvGob("goblin-peasant", "Goblin Peasant", "full/goblin.peasant.png"),
  mvGob("goblin-soldier", "Goblin Soldier", "full/goblin.soldier.png"),
  mvGob("goblin-guard", "Goblin Guard", "full/goblin.guard.png"),
  mvGob("goblin-knight", "Goblin Knight", "full/goblin.knight.png"),
  mvGob("goblin-lord", "Goblin Lord", "full/goblin.lord.png"),
  mvGob("goblin-battle-lord", "Goblin Battle Lord", "full/goblin.battleLord.png"),
  mvGob("goblin-mage", "Goblin Mage", "full/goblin.mage.png"),
  mvGob("goblin-assassin", "Goblin Assassin", "full/goblin.assassin.png"),
  mvGob("goblin-samurai", "Goblin Samurai", "full/goblin.samurai.png"),
  mvGob("goblin-centurion", "Goblin Centurion", "full/goblin.centurion.png"),
  // DezrasDragons (1x frames): run is the walk cycle, and the cheer is two jump frames. Scaled up by `pixel`.
  dezFighter("oga-dezras-samurai", "samurai-warrior", "Samurai Warrior", {
    run: 6,
    idle: 4,
    jump: 4,
    attack: 4,
    cheer: [1, 3],
    pixel: 4,
  }),
  dezFighter("oga-dezras-pirate", "pirate-captain", "Pirate Captain", {
    run: 6,
    idle: 4,
    jump: 6,
    attack: 5,
    cheer: [1, 3],
    pixel: 4,
  }),
  dezFighter("oga-dezras-mechanic", "mechanic", "Mechanic", {
    run: 6,
    idle: 4,
    jump: 4,
    attack: 3,
    cheer: [0, 1],
    pixel: 4,
  }),
  dezFighter("oga-dezras-ninja", "shadow-ninja", "Shadow Ninja", {
    run: 6,
    idle: 4,
    jump: 4,
    attack: 3,
    cheer: [0, 3],
    pixel: 5,
  }),
  dezFighter("oga-dezras-spy", "gentleman-spy", "Gentleman Spy", {
    run: 6,
    idle: 4,
    jump: 4,
    attack: 3,
    cheer: [1, 3],
    pixel: 5,
  }),
  // Chasersgaming RPG Soldier (east-facing frames from the archive; the frames are 16 x 24 cells in strips).
  char("oga-chasers-soldier", 8, { pixel: 4 }, "rpg-soldier", "RPG Soldier", {
    walk: soldierTiles("WALK/SMS_Soldier_WALK_EAST_strip4.png", 4),
    idle: soldierTiles("IDLE/SMS_Soldier_IDLE_EAST_strip4.png", 4),
    jump: soldierTiles("JUMP single frames/SMS_Soldier_JUMP_EAST.png", 1),
    cheer: [
      ...soldierTiles("IDLE/SMS_Soldier_IDLE_EAST_strip4.png", 1),
      ...soldierTiles("JUMP single frames/SMS_Soldier_JUMP_EAST.png", 1),
    ],
    attack: [
      ...soldierTiles("ATTACK PUNCH or add knife single frames/SMS_Soldier_ATTACKPUNCH_EAST.png", 1),
      ...soldierTiles("ATTACK KICK  single frames/SMS_Soldier_ATTACKKICK_EAST.png", 1),
    ],
    ko: soldierTiles("HIT HURT single frames/SMS_Soldier_HITHURT_EAST.png", 1),
  }),
  // drakzlin's trooper strips (32 x 32 cells, facing right): walk 8, idle 4, jump 8, attack 8, killed 4.
  char("oga-space-soldier", 10, { pixel: 4 }, "space-soldier", "Space Soldier", {
    walk: trooper("walk", 8),
    idle: trooper("idle", 4),
    jump: trooper("jump", 8),
    cheer: [trooper("jump", 8)[0]!, trooper("jump", 8)[4]!],
    attack: trooper("attack", 8),
    ko: trooper("killed", 4),
  }),
  // ashuuya's chibi ninja (3/4 view, facing right): run 6 frames of 79 px, idle 2 of 64, jump and fall 67, sword 8 of 86.
  // The walk sheet faces the viewer, so walk uses run; hurt and death frames overlap unevenly, so there is no ko. The
  // other sword frames reach across their cell edges, so only 0, 1 and 5 are used.
  char("oga-chibi-ninja", 10, { height: 104 }, "chibi-ninja", "Chibi Ninja", {
    walk: ninja("run", 79, 124)(range(0, 5)),
    idle: ninja("idle", 64, 124)([0, 1]),
    jump: ninja("jumpfall", 67, 123)([0, 1]),
    cheer: ninja("jumpfall", 67, 123)([0, 1]),
    attack: ninja("attack-sword", 86, 124)([0, 1, 5]),
  }),
  // ImogiaGames: row 3 walk side, 4 jump and fall, 5 attack, 6 hit, 7 death.
  imogiaFighter("oga-pixel-onur", "pixel-onur", "Onur"),
  imogiaFighter("oga-pixel-james", "pixel-james", "James"),
  imogiaFighter("oga-pixel-frank", "pixel-frank", "Frank", 1),
  // Chasersgaming caveman rows: 0 walk, 2 idle, 3 attack, 5 death, 6 falling (arms up), 9 jumping.
  char("oga-caveman", 8, { pixel: 3 }, "caveman", "Caveman", {
    walk: cave(0, range(0, 5)),
    idle: cave(2, [0]),
    jump: [...cave(9, range(0, 3)), ...cave(6, [0])],
    cheer: [...cave(6, [0]), ...cave(9, [2])],
    attack: cave(3, range(0, 3)),
    ko: cave(5, range(0, 4)),
  }),
  // PixiVan: the strips are 22 px per frame (tile 0 of Jump and of Hit Back is blank); walk the Walk strip, jump is Jump's second frame, no attack (the attack strips are
  // 30 px tall, so they don't fit the sheet's cell).
  char("oga-knight-hero", 10, { pixel: 5 }, "hero-knight", "Hero Knight", {
    walk: sheetTiles("Knight Hero Platfomer/Walk.png", range(0, 5)),
    idle: sheetTiles("Knight Hero Platfomer/Combat Ready Idle.png", range(0, 4)),
    jump: sheetTiles("Knight Hero Platfomer/Jump.png", [1]),
    cheer: sheetTiles("Knight Hero Platfomer/Jump.png", [1, 2]),
    ko: sheetTiles("Knight Hero Platfomer/Hit Back.png", range(1, 5)),
  }),
  // Segel: full frames facing right; Run is the walk cycle.
  char("oga-samurai-segel", 10, { height: 104 }, "ronin", "Ronin", {
    walk: seq("Samurai1/02-Run/", "__Samurai1_Run", range(0, 7)),
    idle: seq("Samurai1/01-Idle/", "__Samurai1_Idle", range(0, 9)),
    jump: seq("Samurai1/05-Jump&Fall/", "__Samurai1_Jump", [0]),
    cheer: [
      ...seq("Samurai1/05-Jump&Fall/", "__Samurai1_Jump", [0]),
      ...seq("Samurai1/05-Jump&Fall/", "__Samurai1_Fall", [0]),
    ],
    attack: seq("Samurai1/04-Attack/Attack1/", "__Samurai1_Attack1", range(0, 7)),
    ko: seq("Samurai1/07-Dead/", "__Samurai1_Dead", range(0, 7)),
  }),
  char("oga-trainee-knight", 10, { height: 104 }, "trainee-knight", "Trainee Knight", {
    walk: seq(TRAINEE + "02-Run/", "__TRAINEE_Run", range(0, 9)),
    idle: seq(TRAINEE + "01-Idle/", "__TRAINEE_Idle", range(0, 11)),
    jump: seq(TRAINEE + "05-Jump & Fall/", "__TRAINEE_Jump", [0]),
    cheer: [
      ...seq(TRAINEE + "05-Jump & Fall/", "__TRAINEE_Jump", [0]),
      ...seq(TRAINEE + "05-Jump & Fall/", "__TRAINEE_Fall", [0]),
    ],
    attack: seq(TRAINEE + "03-Attack/No Effect/", "__TRAINEE_Attack", range(0, 7)),
    ko: seq(TRAINEE + "07-Dead/", "__TRAINEE_Dead", range(0, 7)),
  }),
  char("oga-rpg-adventurer", 10, { height: 104 }, "sword-adventurer", "Sword Adventurer", {
    walk: seq(RPG + "02-Run/", "FR_Adventurer_Run", range(0, 9)),
    idle: seq(RPG + "01-Idle/Normal/", "FR_Adventurer_Idle", range(0, 11)),
    jump: seq(RPG + "04-Jump&Fall/", "FR_Adventurer_JumpUp", [0]),
    cheer: [
      ...seq(RPG + "04-Jump&Fall/", "FR_Adventurer_JumpUp", [0]),
      ...seq(RPG + "04-Jump&Fall/", "FR_Adventurer_JumpFall", [0]),
    ],
    attack: seq(RPG + "03-Slash/", "FR_Adventurer_Slash", range(0, 7)),
    ko: seq(RPG + "07-Dead/", "FR_Adventurer_Dead", range(0, 8)),
  }),
  // nemezes: full frames facing right, scaled to 104 px tall. Walk is walking1; attack is the atack set; cheer is jump then fall.
  char("oga-moustache-man", 10, { height: 104 }, "moustache-man", "Moustache Man", {
    walk: seq("FighterMoustacheMan/walking1/", "walking1", range(0, 14)),
    idle: seq("FighterMoustacheMan/StandIdle1/", "StandIdle1", range(0, 7)),
    jump: seq("FighterMoustacheMan/", "jump", [0]),
    cheer: [...seq("FighterMoustacheMan/", "jump", [0]), ...seq("FighterMoustacheMan/", "falling", [0])],
    attack: seq("FighterMoustacheMan/atack/", "atack", range(0, 7)),
  }),
  char("oga-dog-fighter", 10, { height: 104 }, "dog-fighter", "Dog Fighter", {
    walk: seq("dog platformer fighter/walking/", "walking", range(0, 14)),
    idle: seq("dog platformer fighter/Idle1/", "idle1", range(0, 7)),
    jump: seq("dog platformer fighter/jump1/", "jump1", [0]),
    cheer: [
      ...seq("dog platformer fighter/jump1/", "jump1", [0]),
      ...seq("dog platformer fighter/jump2/", "jump2", [0]),
    ],
    attack: seq("dog platformer fighter/Punch/", "punch", range(0, 7)),
  }),
  char("oga-formal-adventurer", 10, { height: 104 }, "formal-adventurer", "Formal Adventurer", {
    walk: seq("AdvFormalGuy/", "walking", range(0, 13)),
    idle: seq("AdvFormalGuy/", "idle-stand", range(0, 7)),
    jump: seq("AdvFormalGuy/", "jump", [0]),
    cheer: [...seq("AdvFormalGuy/", "jump", [0]), ...seq("AdvFormalGuy/", "falling", [0])],
    attack: seq("AdvFormalGuy/", "atack", range(0, 5)),
  }),
  // software_atelier: 45 px frames whose figure is about 42 px tall, scaled up 2x with nearest neighbour (4x would overflow the 128 px cell).
  char("oga-cowboy-gunslinger", 10, { pixel: 2 }, "cowboy-gunslinger", "Cowboy Gunslinger", {
    walk: range(0, 3).map((i) => "Cowboy 4 HiRes/Cowboy4_walk with gun_" + i + ".png"),
    idle: range(0, 3).map((i) => "Cowboy 4 HiRes/Cowboy4_idle with gun_" + i + ".png"),
    jump: ["Cowboy 4 HiRes/Cowboy4_jump without gun_0.png"],
    cheer: range(0, 3).map((i) => "Cowboy 4 HiRes/Cowboy4_jump shoot_" + i + ".png"),
    attack: range(0, 3).map((i) => "Cowboy 4 HiRes/Cowboy4_shoot_" + i + ".png"),
  }),
  char("oga-gangster", 10, { pixel: 2 }, "gangster", "Gangster", {
    walk: range(0, 3).map((i) => "Cowboy2_walk with gun_" + i + ".png"),
    idle: range(0, 3).map((i) => "Cowboy2_idle with gun_" + i + ".png"),
    jump: ["Cowboy2_jump without gun_0.png"],
    cheer: range(0, 3).map((i) => "Cowboy2_jump shoot_" + i + ".png"),
    attack: range(0, 3).map((i) => "Cowboy2_shoot_" + i + ".png"),
  }),
  // software_atelier's 24 x 26 pixel figure, scaled up 4x with nearest neighbour.
  char("oga-margery", 10, { pixel: 4 }, "margery", "Margery", {
    walk: range(0, 5).map((i) => "Margery_Run Right_" + i + ".png"),
    idle: ["Margery_Idle Right_0.png", "Margery_Idle Right_1.png"],
    jump: ["Margery_Jump Right_0.png"],
    cheer: ["Margery_Jump Right_0.png", "Margery_Idle Right_1.png"],
  }),
  // itch.io (CC0). IvoryRed's archer: a 16 px figure in 72 x 48 cells, scaled up 6x. Its attack and death sets reach wider than
  // the walk and would overflow the 128 px cell, so the archer has no attack or ko.
  char("itch-archer", 10, { pixel: 6 }, "archer", "Archer", {
    walk: range(0, 2).map((i) => "archer pack Rpg Miniatures/Walk/Archer walk Sheet.png tile " + i),
    idle: range(0, 4).map((i) => "archer pack Rpg Miniatures/Idle/Archer idle Sheet.png tile " + i),
    jump: range(0, 1).map((i) => "archer pack Rpg Miniatures/Jump/Archer  Jump Sheet.png tile " + i),
    cheer: range(0, 1)
      .map((i) => "archer pack Rpg Miniatures/Jump/Archer  Jump Sheet.png tile " + i)
      .concat("archer pack Rpg Miniatures/Idle/Archer idle Sheet.png tile 0"),
  }),
  // DuckHive's 16 px clown in 64 x 64 cells, scaled up 6x. Walk_Run holds four walk frames; Hurt is the ko.
  char("itch-super-clown-bro", 10, { pixel: 6 }, "super-clown-bro", "Super Clown Bro", {
    walk: range(0, 3).map((i) => "Walk_Run.png tile " + i),
    idle: ["Idle.png tile 0"],
    jump: ["Jump.png tile 0"],
    cheer: ["Jump.png tile 0", "Idle.png tile 0"],
    ko: ["Hurt.png tile 0"],
  }),
  // This But Dragons' spider in 24 x 24 cells: 15 px tall, so scaled up 5x (6x would be 132 px wide, over the cell).
  char("itch-crypt-spider", 10, { pixel: 5 }, "crypt-spider", "Crypt Spider", {
    walk: range(0, 4).map((i) => "Crypt Enemy Sprites/Spider/Spider Move.png tile " + i),
    idle: range(0, 2).map((i) => "Crypt Enemy Sprites/Spider/Spider Idle.png tile " + i),
    jump: ["Crypt Enemy Sprites/Spider/Spider Jump.png tile 0"],
    cheer: ["Crypt Enemy Sprites/Spider/Spider Jump.png tile 0", "Crypt Enemy Sprites/Spider/Spider Jump.png tile 5"],
  }),
  // Segel (CC0, OpenGameArt). Full 499 x 489 frames, one shared canvas, scaled to 105 px tall. No jump or cheer frames;
  // the overlay moves the sprite for those.
  char("oga-segel-mini-boxing", 10, { height: 105 }, "segel-mini-boxing", "Mini Boxer", {
    walk: range(0, 9).map((i) => "MiniBoxingSpriteLite/Walk/__Boxing04_Walk_" + String(i).padStart(3, "0") + ".png"),
    idle: range(0, 9).map((i) => "MiniBoxingSpriteLite/Idle/__Boxing04_Idle_" + String(i).padStart(3, "0") + ".png"),
    jump: [],
    cheer: [],
    attack: range(0, 5).map(
      (i) => "MiniBoxingSpriteLite/PunchRight/__Boxing04_PunchRight_" + String(i).padStart(3, "0") + ".png",
    ),
    ko: range(0, 9).map((i) => "MiniBoxingSpriteLite/KO/__Boxing04_KO_" + String(i).padStart(3, "0") + ".png"),
  }),
  // Ruberboy (CC0, OpenGameArt): DragonBones frames from the magician archive. Walk and idle are 25 frames each; the
  // death sequence is every fourth of its 37 frames to keep the atlas small.
  char("oga-ruberboy-magician", 12, { height: 105 }, "ruberboy-wizard", "Ruberboy Wizard", {
    walk: range(0, 24).map((i) => "magician/sequences/walk/Armature_walk_" + String(i).padStart(2, "0") + ".png"),
    idle: range(0, 24).map((i) => "magician/sequences/idle/Armature_idle_" + String(i).padStart(2, "0") + ".png"),
    jump: [],
    cheer: [],
    attack: range(0, 12).map((i) => "magician/sequences/attack/Armature_attack_" + String(i).padStart(2, "0") + ".png"),
    ko: range(0, 9).map((i) => "magician/sequences/die/Armature_die_" + String(i * 4).padStart(2, "0") + ".png"),
  }),
  // Duckhive (itch.io, CC0). The cow is 20 px wide in its 64 px tile, so the largest scale that fits 128 px is 6x (78 px tall).
  char("itch-duckhive-cow", 8, { pixel: 6 }, "cow", "Cow", {
    walk: range(0, 5).map((i) => "Walk.png tile " + i),
    idle: range(0, 5).map((i) => "Idle.png tile " + i),
    jump: [],
    cheer: [],
  }),
  // Duckhive's goose. Its Flap loop stands in for the jump frames. Pixel 3: the flap's wings make pixel 4 136 px wide.
  char("itch-duckhive-goose", 8, { pixel: 3 }, "goose", "Goose", {
    walk: range(0, 3).map((i) => "Walk.png tile " + i),
    idle: range(0, 1).map((i) => "Idle.png tile " + i),
    jump: range(0, 3).map((i) => "Flap.png tile " + i),
    cheer: [],
  }),
  // Cethiel's Dragon (CC0, OpenGameArt): 725 x 445 frames facing left. Wide (about 2 : 1), so the cell width sets the scale.
  faceRight(
    char("oga-cethiel-dragon", 8, { height: 104 }, "dragon", "Dragon", {
      walk: dragonFrames("Walking", 161, 10),
      idle: dragonFrames("Idle", 161, 20),
      jump: [],
      cheer: [],
      attack: dragonFrames("Attack 1", 161, 10),
      ko: dragonFrames("Death", 301, 30),
    }),
  ),
  // Cethiel's Zombie (CC0, OpenGameArt): the first 10 cells of each animation's 384 x 288 grid.
  char("oga-cethiel-zombie", 8, { height: 104 }, "zombie-walker", "Zombie Walker", {
    walk: zombieTiles("Zombie - Walk - Small.png", 10),
    idle: zombieTiles("Zombie - Idle Battle - Small.png", 10),
    jump: [],
    cheer: [],
    attack: zombieTiles("Zombie - Attack 1 - Small.png", 10),
    ko: zombieTiles("Zombie - Death - Small.png", 10),
  }),
  // Duckhive's Bunny (CC0, itch.io): 64 px tiles, the Walk and Idle sets. Faces left. Turn is not a jump, so there is none.
  faceRight(
    char("itch-duckhive-bunny", 8, { pixel: 5 }, "bunny-hip-hop", "Hip Hop Bunny", {
      walk: range(0, 3).map((i) => "Walk.png tile " + i),
      idle: range(0, 1).map((i) => "Idle.png tile " + i),
      jump: [],
      cheer: [],
    }),
  ),
  // elesrech's monsters (CC0, itch.io): 24 to 32 px frames, scaled up 3x. Every one faces left in the pack, so they are
  // flipped. Each has a walk loop; the cultist has no idle strip, so its walk frames stand in for idle.
  faceRight(
    char("itch-elesrech-monsters", 8, { pixel: 3 }, "pixel-skeleton", "Pixel Skeleton", {
      walk: pixelMonster("04_skeleton/04_skeleton_pink_walk.png", 32, 2),
      idle: pixelMonster("04_skeleton/04_skeleton_pink_idle.png", 32, 2),
      jump: [],
      cheer: [],
    }),
  ),
  faceRight(
    char("itch-elesrech-monsters", 8, { pixel: 3 }, "pixel-skeleton-warrior", "Skeleton Warrior", {
      walk: pixelMonster("05_skeleton_warrior/skeleton_warrior_pink_walk.png", 32, 2),
      idle: pixelMonster("05_skeleton_warrior/skeleton_warrior_pink_idle.png", 32, 2),
      jump: [],
      cheer: [],
    }),
  ),
  faceRight(
    char("itch-elesrech-monsters", 8, { pixel: 3 }, "pixel-ghoul", "Pixel Ghoul", {
      walk: pixelMonster("07_ghoul/07_ghoul_green_walk.png", 32, 2),
      idle: pixelMonster("07_ghoul/07_ghoul_green_idle.png", 32, 2),
      jump: [],
      cheer: [],
    }),
  ),
  faceRight(
    char("itch-elesrech-monsters", 8, { pixel: 3 }, "pixel-zombie", "Pixel Zombie", {
      walk: pixelMonster("08_zombie/08_zombie_blue_walk.png", 32, 2),
      idle: pixelMonster("08_zombie/08_zombie_blue_idle.png", 32, 2),
      jump: [],
      cheer: [],
    }),
  ),
  faceRight(
    char("itch-elesrech-monsters", 8, { pixel: 3 }, "pixel-goblin", "Pixel Goblin", {
      walk: pixelMonster("09_goblin/09_goblin_blue_walk.png", 32, 2),
      idle: pixelMonster("09_goblin/09_goblin_blue_idle.png", 32, 2),
      jump: [],
      cheer: [],
    }),
  ),
  faceRight(
    char("itch-elesrech-monsters", 8, { pixel: 3 }, "pixel-demon", "Pixel Demon", {
      walk: pixelMonster("12_demon/12_demon_red_walk.png", 48, 2),
      idle: pixelMonster("12_demon/12_demon_red_idle.png", 48, 2),
      jump: [],
      cheer: [],
    }),
  ),
  faceRight(
    char("itch-elesrech-monsters", 8, { pixel: 3 }, "pixel-hyena", "Pixel Hyena", {
      walk: pixelMonster("20_hyena/20_hyena_blue_walk.png", 128, 4),
      idle: pixelMonster("20_hyena/20_hyena_blue_idle.png", 64, 2),
      jump: [],
      cheer: [],
    }),
  ),
  faceRight(
    char("itch-elesrech-monsters", 8, { pixel: 3 }, "pixel-raptor", "Pixel Raptor", {
      walk: pixelMonster("18_raptor/18_raptor_green_walk.png", 64, 2),
      idle: pixelMonster("18_raptor/18_raptor_green_idle.png", 64, 2),
      jump: [],
      cheer: [],
    }),
  ),
  faceRight(
    char("itch-elesrech-monsters", 8, { pixel: 3 }, "pixel-triceratops", "Pixel Triceratops", {
      walk: pixelMonster("19_triceratops/19_triceratops_pink_walk.png", 64, 2),
      idle: pixelMonster("19_triceratops/19_triceratops_pink_idle.png", 64, 2),
      jump: [],
      cheer: [],
    }),
  ),
  faceRight(
    char("itch-elesrech-monsters", 8, { pixel: 3 }, "pixel-toad", "Pixel Toad", {
      walk: pixelMonster("14_toad/14_toad_green_walk.png", 64, 2),
      idle: pixelMonster("14_toad/14_toad_green_idle.png", 64, 2),
      jump: [],
      cheer: [],
    }),
  ),
  faceRight(
    char("itch-elesrech-monsters", 8, { pixel: 3 }, "pixel-cultist", "Pixel Cultist", {
      walk: pixelMonster("17_cultist/17_cultist_blue_walk.png", 64, 2),
      idle: pixelMonster("17_cultist/17_cultist_blue_walk.png", 64, 2),
      jump: [],
      cheer: [],
    }),
  ),
  scSwordsman,
  scMoss,
  scMonster("itch-spritecanvas-slime", "monster-slime/monster-slime-", "slime", "Slime"),
  scMonster("itch-spritecanvas-mushroom", "monster-mushroom/monster-mushroom-", "mushroom", "Mushroom"),
  scMonster("itch-spritecanvas-goblin", "monster-goblin/monster-goblin-", "goblin", "Goblin"),
  scMonster("itch-spritecanvas-golem", "monster-golem/monster-golem-", "golem", "Golem"),
  wzHuman("forest-archer", "Forest Archer", "char_01", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("blue-wizard", "Blue Wizard", "char_02", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("backpack-scout", "Backpack Scout", "char_03", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("gold-templar", "Gold Templar", "char_04", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("red-cape-knight", "Red Cape Knight", "char_07", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("bard", "Bard", "char_10", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("hammer-barbarian", "Hammer Barbarian", "char_11", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("crimson-huntress", "Crimson Huntress", "char_13", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("orb-mage", "Orb Mage", "char_18", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("winged-cleric", "Winged Cleric", "char_21", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("orange-monk", "Orange Monk", "char_23", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("potion-alchemist", "Potion Alchemist", "char_24", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("green-hat-ranger", "Green Hat Ranger", "char_28", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("gilded-knight", "Gilded Knight", "char_31", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("red-mage", "Red Mage", "char_34", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("goggled-gunner", "Goggled Gunner", "char_37", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("hooded-assassin", "Hooded Assassin", "char_38", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("red-brawler", "Red Brawler", "char_43", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("green-sorcerer", "Green Sorcerer", "char_47", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("bronze-giant", "Bronze Giant", "char_52", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("scarf-archer", "Scarf Archer", "char_54", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzBeast(
    "itch-willyee-grave-ghoul",
    "grave-ghoul",
    "Grave Ghoul",
    "enemies/ghoul",
    { pixel: 1 },
    { walk: 5, idle: 10, attack: 10, ko: 10 },
    "attack",
    "death",
  ),
  wzBeast(
    "itch-willyee-hellhound",
    "hellhound",
    "Hellhound",
    "enemies/hellhound",
    { pixel: 1 },
    { walk: 10, idle: 10, attack: 10, ko: 5 },
    "attack",
    "death",
  ),
  wzBeast(
    "itch-willyee-lizardman",
    "lizardman",
    "Lizardman",
    "enemies/lizardman",
    { pixel: 1 },
    { walk: 10, idle: 10, attack: 10, ko: 5 },
    "attack",
    "death",
  ),
  wzBeast(
    "itch-willyee-ogre",
    "ogre",
    "Ogre",
    "enemies/ogre",
    { pixel: 1 },
    { walk: 10, idle: 10, attack: 10, ko: 5 },
    "attack",
    "death",
  ),
  wzBeast(
    "itch-willyee-armored-skeleton",
    "armored-skeleton",
    "Armored Skeleton",
    "enemies/skeleton_warrior",
    { pixel: 1 },
    { walk: 10, idle: 10, attack: 10, ko: 5 },
    "attack",
    "death",
  ),
  wzBeast(
    "itch-willyee-gargoyle",
    "gargoyle",
    "Gargoyle",
    "enemies/gargoyle",
    { pixel: 1 },
    { walk: 10, idle: 10, attack: 10, ko: 10 },
    "attack",
    "death",
  ),
  wzBeast(
    "itch-willyee-ancient-treant",
    "ancient-treant",
    "Ancient Treant",
    "enemies/treant",
    { pixel: 1 },
    { walk: 10, idle: 10, attack: 10, ko: 5 },
    "attack",
    "death",
  ),
  wzBeast(
    "itch-willyee-frost-dragon",
    "frost-dragon",
    "Frost Dragon",
    "bosses/frost_dragon",
    { height: 104 },
    { walk: 6, idle: 6, attack: 5, ko: 4 },
    "cleave",
    "death",
  ),
  wzBeast(
    "itch-willyee-plague-broodmother",
    "plague-broodmother",
    "Plague Broodmother",
    "bosses/plague_broodmother",
    { height: 104 },
    { walk: 6, idle: 6, attack: 6, ko: 4 },
    "cleave",
    "death",
  ),
  wyHero("itch-willyee-sengoku", "crimson-warlord", "Crimson Warlord", "jp_hero_nobunaga"),
  wyHero("itch-willyee-sengoku", "coin-crest-lancer", "Coin Crest Lancer", "jp_hero_yukimura"),
  wyHero("itch-willyee-sengoku", "crescent-helm-warlord", "Crescent Helm Warlord", "jp_hero_masamune"),
  wyHero("itch-willyee-sengoku", "antler-helm-warlord", "Antler Helm Warlord", "jp_hero_tadakatsu"),
  wyHero("itch-willyee-sengoku", "spear-warlord", "Spear Warlord", "jp_hero_tomoe"),
  wyHero("itch-willyee-sengoku", "red-samurai", "Red Samurai", "jp_hero_samurai"),
  wyHero("itch-willyee-sengoku", "scarf-ninja", "Scarf Ninja", "jp_hero_ninja"),
  wyHero("itch-willyee-sengoku", "shrine-maiden", "Shrine Maiden", "jp_hero_miko"),
  wyHero("itch-willyee-sengoku", "kunoichi", "Kunoichi", "jp_hero_kunoichi"),
  wyHero("itch-willyee-sengoku", "onmyoji-mage", "Onmyoji Mage", "jp_hero_onmyoji"),
  wyHero("itch-willyee-sengoku", "blue-samurai", "Blue Samurai", "jp_hero_samurai_v_blue"),
  wyMob("itch-willyee-sengoku", "spear-ashigaru", "Spear Ashigaru", "jp_mob_ashigaru"),
  wyMob("itch-willyee-sengoku", "warrior-monk", "Warrior Monk", "jp_mob_warrior_monk"),
  wyMob("itch-willyee-sengoku", "kappa", "Kappa", "jp_mob_kappa"),
  wyMob("itch-willyee-sengoku", "crow-tengu", "Crow Tengu", "jp_mob_tengu"),
  wyMob("itch-willyee-sengoku", "lantern-ghost", "Lantern Ghost", "jp_mob_chochin"),
  wyMob("itch-willyee-sengoku", "fox-spirit", "Fox Spirit", "jp_mob_kitsune"),
  wyMob("itch-willyee-sengoku", "yuki-onna", "Yuki-onna", "jp_mob_yukionna"),
  wyMob("itch-willyee-sengoku", "umibozu", "Umibozu", "jp_mob_umibozu"),
  wyMob("itch-willyee-sengoku", "spider-yokai", "Spider Yokai", "jp_mob_jorogumo"),
  wyBoss("itch-willyee-sengoku", "great-tengu", "Great Tengu", "jp_boss_daitengu"),
  wyBoss("itch-willyee-sengoku", "shuten-oni", "Shuten Oni", "jp_boss_shutendoji"),
  wyBoss("itch-willyee-sengoku", "eight-head-serpent", "Eight Head Serpent", "jp_boss_orochi"),
  wyBoss("itch-willyee-sengoku", "nine-tail-fox", "Nine Tail Fox", "jp_boss_tamamo"),
  wyBoss("itch-willyee-sengoku", "serpent-maiden", "Serpent Maiden", "jp_boss_kiyohime"),
  wyHero("itch-willyee-xianxia", "robed-archer", "Robed Archer", "xf_hero_archer"),
  wyHero("itch-willyee-xianxia", "fan-scholar", "Fan Scholar", "xf_hero_fanscholar"),
  wyHero("itch-willyee-xianxia", "red-swordswoman", "Red Swordswoman", "xf_hero_heroine"),
  wyHero("itch-willyee-xianxia", "staff-monk", "Staff Monk", "xf_hero_monk"),
  wyHero("itch-willyee-xianxia", "sabre-duelist", "Sabre Duelist", "xf_hero_saber"),
  wyHero("itch-willyee-xianxia", "spear-guard", "Spear Guard", "xf_hero_spearman"),
  wyHero("itch-willyee-xianxia", "twin-blade", "Twin Blade", "xf_hero_twinblade"),
  wyMob("itch-willyee-xianxia", "fox-demon", "Fox Demon", "xf_mob_foxdemon"),
  wyMob("itch-willyee-xianxia", "hopping-corpse", "Hopping Corpse", "xf_mob_jiangshi"),
  wyMob("itch-willyee-xianxia", "shadow-wolf", "Shadow Wolf", "xf_mob_wolf"),
  wyMob("itch-willyee-xianxia", "pale-ghost", "Pale Ghost", "xf_mob_ghost"),
  wyMob("itch-willyee-xianxia", "thunder-bird", "Thunder Bird", "xf_mob_thunderbird"),
  wyMob("itch-willyee-xianxia", "river-snake", "River Snake", "xf_mob_snake"),
  wyMob("itch-willyee-xianxia", "toad-spirit", "Toad Spirit", "xf_mob_toad"),
  // v16: Kenney reserve, LootStrike leftovers, Sengoku yokai/soldiers/variants, Xianxia originals/variants.
  alien("Yellow", "yellow-alien", "Yellow Alien"),
  blob("Grey", "blob-grey", "Grey Blob"),
  scribble("hand", "Green", "hand-green", "Green Hand"),
  scribble("hand", "Purple", "hand-purple", "Purple Hand"),
  scribble("hand", "Red", "hand-red", "Red Hand"),
  scribble("hand", "Yellow", "hand-yellow", "Yellow Hand"),
  scribble("round", "Green", "round-green", "Green Round"),
  scribble("round", "Purple", "round-purple", "Purple Round"),
  scribble("round", "Red", "round-red", "Red Round"),
  scribble("round", "Yellow", "round-yellow", "Yellow Round"),
  scribble("square", "Green", "square-green", "Green Square"),
  scribble("square", "Purple", "square-purple", "Purple Square"),
  scribble("square", "Red", "square-red", "Red Square"),
  scribble("square", "Yellow", "square-yellow", "Yellow Square"),
  kenneyEnemy("bat", "Bat", { walk: ["bat", "bat_fly"], idle: ["bat_hang"], ko: ["bat_hit", "bat_dead"] }),
  kenneyEnemy("bee", "Bee", { walk: ["bee", "bee_fly"], idle: ["bee"], ko: ["bee_hit", "bee_dead"] }),
  kenneyEnemy("fly", "Fly", { walk: ["fly", "fly_fly"], idle: ["fly"], ko: ["fly_hit", "fly_dead"] }),
  kenneyEnemy("ghost", "Ghost", {
    walk: ["ghost", "ghost_normal"],
    idle: ["ghost_normal"],
    ko: ["ghost_hit", "ghost_dead"],
  }),
  kenneyEnemy("spider", "Spider", {
    walk: ["spider_walk1", "spider_walk2"],
    idle: ["spider"],
    ko: ["spider_hit", "spider_dead"],
  }),
  kenneyEnemy("worm", "Worm", { walk: ["worm", "worm_walk"], idle: ["worm"], ko: ["worm_hit", "worm_dead"] }),
  kenneyEnemy("slime-green", "Green Slime", {
    walk: ["slimeGreen", "slimeGreen_walk"],
    idle: ["slimeGreen"],
    ko: ["slimeGreen_hit", "slimeGreen_squashed", "slimeGreen_dead"],
  }),
  kenneyEnemy("slime-blue", "Blue Slime", {
    walk: ["slimeBlue", "slimeBlue_blue"],
    idle: ["slimeBlue"],
    ko: ["slimeBlue_hit", "slimeBlue_squashed", "slimeBlue_dead"],
  }),
  kenneyEnemy("snake", "Snake", { walk: ["snake", "snake_walk"], idle: ["snake"], ko: ["snake_hit", "snake_dead"] }),
  kenneyEnemy("slime-block", "Slime Block", {
    walk: ["slimeBlock"],
    idle: ["slimeBlock"],
    ko: ["slimeBlock_hit", "slimeBlock_dead"],
  }),
  kenneyEnemy("grass-block", "Grass Block", {
    walk: ["grassBlock", "grassBlock_jump"],
    idle: ["grassBlock"],
    ko: ["grassBlock_hit", "grassBlock_dead"],
  }),
  kenneyEnemy("barnacle", "Barnacle", {
    walk: ["barnacle", "barnacle_bite"],
    idle: ["barnacle"],
    attack: ["barnacle_bite"],
    ko: ["barnacle_hit", "barnacle_dead"],
  }),
  wzHuman("ivory-cleric", "Ivory Cleric", "char_05", { walk: 5, idle: 5, attack: 3, death: 7 }),
  wzHuman("night-stalker", "Night Stalker", "char_06", { walk: 5, idle: 5, attack: 3, death: 7 }),
  wzHuman("white-acolyte", "White Acolyte", "char_08", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("shadow-blade", "Shadow Blade", "char_09", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("silver-shield-knight", "Silver Shield Knight", "char_12", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("gold-acolyte", "Gold Acolyte", "char_14", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("moss-ranger", "Moss Ranger", "char_15", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("dark-rogue", "Dark Rogue", "char_16", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("amber-monk", "Amber Monk", "char_17", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("jade-archer", "Jade Archer", "char_19", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("amethyst-mage", "Amethyst Mage", "char_20", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("crimson-shade", "Crimson Shade", "char_22", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("violet-wizard", "Violet Wizard", "char_25", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("azure-knight", "Azure Knight", "char_26", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("royal-mage", "Royal Mage", "char_27", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("cedar-archer", "Cedar Archer", "char_29", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("emerald-ranger", "Emerald Ranger", "char_30", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("plum-cleric", "Plum Cleric", "char_32", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("sun-paladin", "Sun Paladin", "char_33", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("lime-healer", "Lime Healer", "char_35", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("venom-rogue", "Venom Rogue", "char_36", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("bone-archer", "Bone Archer", "char_39", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("cobalt-knight", "Cobalt Knight", "char_40", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("scarlet-knight", "Scarlet Knight", "char_41", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("teal-mage", "Teal Mage", "char_42", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("dusk-mage", "Dusk Mage", "char_44", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("violet-assassin", "Violet Assassin", "char_45", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("indigo-mage", "Indigo Mage", "char_46", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("blood-warrior", "Blood Warrior", "char_48", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("cyan-cleric", "Cyan Cleric", "char_49", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("ivory-knight", "Ivory Knight", "char_50", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("bronze-archer", "Bronze Archer", "char_51", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzHuman("gloom-rogue", "Gloom Rogue", "char_53", { walk: 5, idle: 5, attack: 4, death: 7 }),
  wzBeast(
    "itch-willyee-bat",
    "cave-bat",
    "Cave Bat",
    "enemies/bat",
    { pixel: 1 },
    { walk: 10, idle: 10, attack: 10, ko: 10 },
    "attack",
    "death",
  ),
  wzBeast(
    "itch-willyee-rat",
    "giant-rat",
    "Giant Rat",
    "enemies/rat",
    { pixel: 1 },
    { walk: 10, idle: 10, attack: 10, ko: 10 },
    "attack",
    "death",
  ),
  wzBeast(
    "itch-willyee-scorpion",
    "scorpion",
    "Scorpion",
    "enemies/scorpion",
    { pixel: 1 },
    { walk: 10, idle: 10, attack: 10, ko: 5 },
    "attack",
    "death",
  ),
  wzBeast(
    "itch-willyee-skel-archer",
    "skeleton-archer",
    "Skeleton Archer",
    "enemies/skel_archer",
    { pixel: 1 },
    { walk: 10, idle: 10, attack: 10, ko: 10 },
    "attack",
    "death",
  ),
  wzBeast(
    "itch-willyee-slime",
    "ooze",
    "Ooze",
    "enemies/slime",
    { pixel: 1 },
    { walk: 10, idle: 10, attack: 10, ko: 5 },
    "attack",
    "death",
  ),
  wzBeast(
    "itch-willyee-spider",
    "cave-spider",
    "Cave Spider",
    "enemies/spider",
    { pixel: 1 },
    { walk: 10, idle: 10, attack: 10, ko: 10 },
    "attack",
    "death",
  ),
  wzBeast(
    "itch-willyee-spore",
    "spore",
    "Spore",
    "enemies/spore",
    { pixel: 1 },
    { walk: 10, idle: 10, attack: 10, ko: 10 },
    "attack",
    "death",
  ),
  wzBeast(
    "itch-willyee-wraith",
    "wraith",
    "Wraith",
    "enemies/wraith",
    { pixel: 1 },
    { walk: 10, idle: 10, attack: 10, ko: 5 },
    "attack",
    "death",
  ),
  wzBeast(
    "itch-willyee-zombie",
    "rotting-zombie",
    "Rotting Zombie",
    "enemies/zombie",
    { pixel: 1 },
    { walk: 10, idle: 10, attack: 10, ko: 5 },
    "attack",
    "death",
  ),
  wzBeast(
    "itch-willyee-goblin",
    "goblin-brawler",
    "Goblin Brawler",
    "enemies/goblin",
    { pixel: 1 },
    { walk: 10, idle: 10, attack: 10, ko: 5 },
    "attack",
    "death",
  ),
  bossOnly(
    wzBeast(
      "itch-willyee-lava-colossus",
      "lava-colossus",
      "Lava Colossus",
      "bosses/lava_colossus",
      { height: 104 },
      { walk: 6, idle: 6, attack: 6, ko: 4 },
      "cleave",
      "death",
    ),
  ),
  bossOnly(
    wzBeast(
      "itch-willyee-seraph",
      "seraph",
      "Seraph",
      "bosses/seraph",
      { height: 104 },
      { walk: 6, idle: 6, attack: 6, ko: 4 },
      "cleave",
      "death",
    ),
  ),
  bossOnly(
    wzBeast(
      "itch-willyee-skeleton-lord",
      "skeleton-lord",
      "Skeleton Lord",
      "bosses/skeleton_lord",
      { height: 104 },
      { walk: 10, idle: 10, attack: 10, ko: 10 },
      "cleave",
      "death",
    ),
  ),
  bossOnly(
    wzBeast(
      "itch-willyee-stone-golem",
      "stone-golem",
      "Stone Golem",
      "bosses/stone_golem",
      { height: 104 },
      { walk: 10, idle: 10, attack: 10, ko: 10 },
      "cleave",
      "death",
    ),
  ),
  bossOnly(
    wzBeast(
      "itch-willyee-thunder-titan",
      "thunder-titan",
      "Thunder Titan",
      "bosses/thunder_titan",
      { height: 104 },
      { walk: 7, idle: 7, attack: 7, ko: 4 },
      "cleave",
      "death",
    ),
  ),
  bossOnly(
    wzBeast(
      "itch-willyee-void-devourer",
      "void-devourer",
      "Void Devourer",
      "bosses/void_devourer",
      { height: 104 },
      { walk: 6, idle: 6, attack: 6, ko: 4 },
      "cleave",
      "death",
    ),
  ),
  wyBoss("itch-willyee-sengoku", "tamamo-court-lady", "Tamamo Court Lady", "jp_boss_tamamo_human"),
  wyHero("itch-willyee-sengoku", "ninja-black", "Black Ninja", "jp_hero_ninja_v_black"),
  wyHero("itch-willyee-sengoku", "ninja-green", "Green Ninja", "jp_hero_ninja_v_green"),
  wyHero("itch-willyee-sengoku", "silver-samurai", "Silver Samurai", "jp_hero_samurai_v_silver"),
  wyMob("itch-willyee-sengoku", "matchlock-ashigaru", "Matchlock Ashigaru", "jp_mob_ashigaru_gun"),
  wyMob("itch-willyee-sengoku", "bakeneko", "Bakeneko", "jp_mob_bakeneko"),
  wyMob("itch-willyee-sengoku", "bandit", "Bandit", "jp_mob_bandit"),
  wyMob("itch-willyee-sengoku", "lantern-ghost-blue", "Blue Lantern Ghost", "jp_mob_chochin_v_blue"),
  wyMob("itch-willyee-sengoku", "lantern-ghost-purple", "Purple Lantern Ghost", "jp_mob_chochin_v_purple"),
  wyMob("itch-willyee-sengoku", "enemy-ninja", "Enemy Ninja", "jp_mob_enemy_ninja"),
  wyMob("itch-willyee-sengoku", "gaki", "Gaki", "jp_mob_gaki"),
  bossOnly(wyMob("itch-willyee-sengoku", "gashadokuro", "Gashadokuro", "jp_mob_gashadokuro")),
  wyMob("itch-willyee-sengoku", "hitotsume", "Hitotsume", "jp_mob_hitotsume"),
  wyMob("itch-willyee-sengoku", "ittan-momen", "Ittan-momen", "jp_mob_ittan"),
  wyMob("itch-willyee-sengoku", "kamaitachi", "Kamaitachi", "jp_mob_kamaitachi"),
  wyMob("itch-willyee-sengoku", "kappa-blue", "Blue Kappa", "jp_mob_kappa_v_blue"),
  wyMob("itch-willyee-sengoku", "kasa-obake", "Kasa-obake", "jp_mob_kasaobake"),
  wyMob("itch-willyee-sengoku", "fox-spirit-silver", "Silver Fox Spirit", "jp_mob_kitsune_v_silver"),
  wyMob("itch-willyee-sengoku", "nurikabe", "Nurikabe", "jp_mob_nurikabe"),
  wyMob("itch-willyee-sengoku", "red-oni", "Red Oni", "jp_mob_oni"),
  wyMob("itch-willyee-sengoku", "blue-oni", "Blue Oni", "jp_mob_oni_v_blue"),
  wyMob("itch-willyee-sengoku", "green-oni", "Green Oni", "jp_mob_oni_v_green"),
  wyMob("itch-willyee-sengoku", "rokurokubi", "Rokurokubi", "jp_mob_rokurokubi"),
  wyMob("itch-willyee-sengoku", "ronin-enemy", "Ronin Enemy", "jp_mob_ronin_enemy"),
  bossOnly(wyBoss("itch-willyee-xianxia", "fallen-immortal", "Fallen Immortal", "xf_boss_fallenimmortal")),
  bossOnly(wyBoss("itch-willyee-xianxia", "jiaolong", "Jiaolong", "xf_boss_jiaolong")),
  bossOnly(wyBoss("itch-willyee-xianxia", "nine-tail-spirit", "Nine Tail Spirit", "xf_boss_ninetail")),
  wyHero("itch-willyee-xianxia", "spear-guard-blue", "Blue Spear Guard", "xf_hero_spearman_v_blue"),
  wyHero("itch-willyee-xianxia", "spear-guard-brown", "Brown Spear Guard", "xf_hero_spearman_v_brown"),
  wyHero("itch-willyee-xianxia", "bamboo-beggar", "Bamboo Beggar", "xf_hero_staffbeggar"),
  wyHero("itch-willyee-xianxia", "wandering-swordsman", "Wandering Swordsman", "xf_hero_swordsman"),
  wyHero("itch-willyee-xianxia", "swordsman-black", "Black Swordsman", "xf_hero_swordsman_v_black"),
  wyHero("itch-willyee-xianxia", "swordsman-green", "Green Swordsman", "xf_hero_swordsman_v_green"),
  wyHero("itch-willyee-xianxia", "swordsman-red", "Red Swordsman", "xf_hero_swordsman_v_red"),
  wyMob("itch-willyee-xianxia", "bat-demon", "Bat Demon", "xf_mob_bat"),
  wyMob("itch-willyee-xianxia", "foxfire", "Foxfire", "xf_mob_foxfire"),
  wyMob("itch-willyee-xianxia", "foxfire-green", "Green Foxfire", "xf_mob_foxfire_v_green"),
  wyMob("itch-willyee-xianxia", "foxfire-red", "Red Foxfire", "xf_mob_foxfire_v_red"),
  wyMob("itch-willyee-xianxia", "pale-ghost-crimson", "Crimson Ghost", "xf_mob_ghost_v_crimson"),
  wyMob("itch-willyee-xianxia", "pale-ghost-gold", "Gold Ghost", "xf_mob_ghost_v_gold"),
  wyMob("itch-willyee-xianxia", "pale-ghost-violet", "Violet Ghost", "xf_mob_ghost_v_violet"),
  bossOnly(wyMob("itch-willyee-xianxia", "jade-golem", "Jade Golem", "xf_mob_golem")),
  wyMob("itch-willyee-xianxia", "hopping-corpse-purple", "Purple Hopping Corpse", "xf_mob_jiangshi_v_purple"),
  wyMob("itch-willyee-xianxia", "hopping-corpse-red", "Red Hopping Corpse", "xf_mob_jiangshi_v_red"),
  wyMob("itch-willyee-xianxia", "paper-doll", "Paper Doll", "xf_mob_paperdoll"),
  wyMob("itch-willyee-xianxia", "peach-spirit", "Peach Spirit", "xf_mob_peachspirit"),
  wyMob("itch-willyee-xianxia", "bone-soldier", "Bone Soldier", "xf_mob_skeleton"),
  wyMob("itch-willyee-xianxia", "heavenly-soldier", "Heavenly Soldier", "xf_mob_soldier"),
  wyMob("itch-willyee-xianxia", "sword-spirit", "Sword Spirit", "xf_mob_swordspirit"),
  wyMob("itch-willyee-xianxia", "sword-spirit-blood", "Blood Sword Spirit", "xf_mob_swordspirit_v_blood"),
  wyMob("itch-willyee-xianxia", "sword-spirit-gold", "Gold Sword Spirit", "xf_mob_swordspirit_v_gold"),
  bossOnly(wyMob("itch-willyee-xianxia", "jade-treant", "Jade Treant", "xf_mob_treant")),
  wyMob("itch-willyee-xianxia", "water-ghost", "Water Ghost", "xf_mob_waterghost"),
];

// ---------------------------------------------------------------- sources
const sha256 = (buf: Buffer): string => crypto.createHash("sha256").update(buf).digest("hex");

async function download() {
  fs.mkdirSync(srcDir, { recursive: true });
  for (const [name, pack] of Object.entries(PACKS)) {
    if (only && !only.includes(name)) continue;
    const file = path.join(srcDir, pack.file);
    if (fs.existsSync(file)) continue;
    if (pack.manual) {
      console.log("manual download: save " + pack.file + " from " + pack.source + " into " + srcDir);
      continue;
    }
    console.log("download " + name + " <- " + pack.url);
    const res = await fetch(pack.url, { headers: { "user-agent": "mini-chat-asset-build" } });
    if (!res.ok) throw new Error(name + ": HTTP " + res.status);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }
}

// A pack's opened source: frame images by name, whole decoded images by entry ("" for the pack file itself, cached),
// and the archive itself when it is a ZIP (for the license file and .meta files).
type Source = { image: (name: string) => png.Image; raw: (entry: string) => png.Image; zip?: Zip };
const sources = new Map<PackId, Source>();
function open(pack: PackId): Source {
  const { file, sheet } = PACKS[pack];
  const known = sources.get(pack);
  if (known) return known;
  const full = path.join(srcDir, file);
  if (!fs.existsSync(full)) throw new Error("missing " + full + " (run with --download)");
  const buf = fs.readFileSync(full);
  if (sha256(buf) !== SHA256.get(file))
    throw new Error(file + " sha256 " + sha256(buf) + " does not match the pinned " + SHA256.get(file));
  const zip = file.endsWith(".zip") ? readZip(buf) : undefined;
  const decoded = new Map<string, png.Image>();
  const raw = (entry: string): png.Image => {
    if (entry && !zip) throw new Error(file + " is not a ZIP: " + entry);
    const img = decoded.get(entry) ?? png.decodePng(entry ? zip!.read(entry) : buf); // !: an entry name only comes with a ZIP
    decoded.set(entry, img);
    return img;
  };
  let source: Source;
  if (sheet) {
    // A sheet is one file, or one ZIP entry: a frame is named "tile <n>" or "<entry> tile <n>" (n counts from the top left).
    const tile = (img: png.Image, n: number) => {
      const cols = Math.floor(img.width / sheet.w);
      return png.crop(img, { x: (n % cols) * sheet.w, y: Math.floor(n / cols) * sheet.h, ...sheet });
    };
    source = {
      image: (name) => {
        const m = /^(?:(.+) )?tile (\d+)$/.exec(name);
        if (!m) throw new Error("not a sheet frame: " + name);
        const [, entry = "", n] = m;
        return tile(raw(entry), Number(n));
      },
      raw,
      ...(zip ? { zip } : {}),
    };
  } else {
    // A ZIP's frames are its entries; a single image (with "auto" frames only) has none.
    const image = (name: string) => {
      if (!zip) throw new Error(file + " is not a ZIP: " + name);
      return png.decodePng(zip.read(name));
    };
    source = { image, raw, ...(zip ? { zip } : {}) };
  }
  sources.set(pack, source);
  return source;
}

// A whole sheet for "auto" and "meta" frames, keyed when the character asks for it (cached per pack, entry and key).
const sheets = new Map<string, png.Image>();
function sheetOf(c: Character, entry: string): png.Image {
  const id = c.pack + "|" + entry + "|" + (c.slice?.key ?? "");
  const img =
    sheets.get(id) ?? (c.slice?.key === "top-left" ? keyTopLeft : (i: png.Image) => i)(open(c.pack).raw(entry));
  sheets.set(id, img);
  return img;
}
// The frames sliceSheet finds on a sheet or a region of it, cached per sheet, region and options.
const slices = new Map<string, png.Rect[][]>();
// "auto <entry>[@x,y,w,h]#<band>.<n>" and "meta <entry>#<sprite>" frames (see the header); undefined for other names.
function slicedFrame(c: Character, name: string): png.Image | undefined {
  const auto = /^auto (.*?)(?:@(\d+),(\d+),(\d+),(\d+))?#(\d+)\.(\d+)$/.exec(name);
  if (auto) {
    const [, entry = "", x, y, w, h, band, n] = auto;
    const full = sheetOf(c, entry);
    const sheet = x ? png.crop(full, { x: Number(x), y: Number(y), w: Number(w), h: Number(h) }) : full;
    const id = [c.pack, entry, x, y, w, h, JSON.stringify(c.slice ?? {})].join("|");
    const bands = slices.get(id) ?? sliceSheet(sheet, c.slice);
    slices.set(id, bands);
    const rect = bands[Number(band)]?.[Number(n)];
    if (!rect)
      throw new Error(
        `${c.id}: ${name}: the sheet has ${bands.length} bands of ${bands.map((b) => b.length).join(", ")} frames`,
      );
    return png.crop(sheet, rect);
  }
  const meta = /^meta (.+)#(.+)$/.exec(name);
  if (meta) {
    const [, entry = "", sprite = ""] = meta;
    const zip = open(c.pack).zip;
    if (!zip) throw new Error(c.id + ": " + name + ": the pack is not a ZIP");
    const sheet = sheetOf(c, entry);
    const rect = unityRects(zip.read(entry + ".meta").toString("utf8"), sheet.height).get(sprite);
    if (!rect) throw new Error(c.id + ": " + name + ": no such sprite in " + entry + ".meta");
    return png.crop(sheet, rect);
  }
  return undefined;
}

// One source frame: its canvas size, the bounds of its opaque pixels and the decoded image.
type Frame = { canvas: { w: number; h: number }; box: png.Rect; img: png.Image };
function loadFrame(c: Character, name: string): Frame {
  const source = slicedFrame(c, name) ?? open(c.pack).image(name);
  const img = c.flip ? png.flipX(source) : source;
  const box = png.alphaBounds(img);
  if (!box) throw new Error(c.pack + ": " + name + " is empty");
  return { canvas: { w: img.width, h: img.height }, box, img };
}

// ---------------------------------------------------------------- atlas
const ATLAS_ORDER = ["walk", "idle", "jump", "attack", "ko", "cheer"] as const; // as const: the frame list keys
const JSON_ORDER = ["idle", "walk", "jump", "cheer", "attack", "ko"] as const; // as const: the frame list keys
// Chat bosses (BOSSES in server/boss.ts): their idle frames ship in <id>-idle.png, the rest in <id>-rest.png, so the
// overlay draws the boss body as soon as the small idle sheet arrives and prefetches the rest during the entrance.
const BOSS_IDS = new Set([
  "golem",
  "frost-dragon",
  "ancient-treant",
  "shuten-oni",
  "eight-head-serpent",
  "bronze-giant",
  "lava-colossus",
  "thunder-titan",
  "void-devourer",
  "seraph",
  "skeleton-lord",
  "stone-golem",
  "gashadokuro",
  "fallen-immortal",
  "jiaolong",
  "nine-tail-spirit",
  "jade-golem",
  "jade-treant",
]);
// BOSS_IDS is the same 18 ids as server/boss.ts BOSSES (tests/content.test.ts checks the catalog's restUrl for each).
const REST_ORDER = ["walk", "jump", "attack", "ko", "cheer"] as const;

function buildCharacter(c: Character) {
  const order = [...new Set(ATLAS_ORDER.flatMap((r) => c[r] ?? []))]; // unique source files, in atlas order
  const frames = new Map<string, Frame>(order.map((f) => [f, loadFrame(c, f)]));
  // !: order holds every walk and idle file and frames has an entry for each; walk is never empty, so base[0] exists
  const base = [...c.walk, ...c.idle].map((f) => frames.get(f)!);
  const first = base[0]!; // !: walk is never empty
  // Walk and idle frames that share a canvas keep the body on one column (no sway); other frames centre on their own bounds.
  const onFirstCanvas = (f: Frame) => f.canvas.w === first.canvas.w && f.canvas.h === first.canvas.h;
  const sameCanvas = base.every(onFirstCanvas);
  const cx = sameCanvas
    ? (Math.min(...base.map((f) => f.box.x)) + Math.max(...base.map((f) => f.box.x + f.box.w))) / 2
    : 0;
  const anchored = (f: Frame) => sameCanvas && onFirstCanvas(f);
  const left = (f: Frame) => (anchored(f) ? cx - f.box.x : f.box.w / 2),
    right = (f: Frame) => (anchored(f) ? f.box.x + f.box.w - cx : f.box.w / 2);

  const { pixel, smooth, height } = c.scale;
  const mode = pixel ? "pixel" : smooth ? "smooth" : "area";
  let scale = pixel ?? smooth ?? (height ? height / Math.max(...base.map((f) => f.box.h)) : 1);
  const all = [...frames.values()];
  const dims = () => ({
    halfW: Math.ceil(Math.max(...all.map((f) => Math.max(left(f), right(f)))) * scale),
    h: Math.ceil(Math.max(...all.map((f) => f.box.h)) * scale),
  });
  let d = dims();
  while (mode === "area" && (d.halfW * 2 > MAX_FRAME || d.h > MAX_FRAME)) {
    scale *= 0.98;
    d = dims();
  }
  const cw = d.halfW * 2,
    ch = d.h;
  if (cw > MAX_FRAME || ch > MAX_FRAME) throw new Error(c.id + ": cell " + cw + "x" + ch + " exceeds " + MAX_FRAME);

  const drawAtlas = (list: string[]) => {
    const atlas = png.blank(cw * list.length, ch);
    list.forEach((name, i) => {
      const f = frames.get(name)!; // !: frames has an entry for every name in order
      let img = png.crop(f.img, f.box);
      if (mode === "pixel") img = png.resizeNearest(img, scale);
      else if (mode === "smooth") img = png.resizeBilinear(img, scale);
      else if (scale !== 1)
        img = png.resizeArea(img, Math.max(1, Math.round(f.box.w * scale)), Math.max(1, Math.round(f.box.h * scale)));
      const dx = anchored(f) ? d.halfW - Math.round(left(f) * scale) : Math.floor((cw - img.width) / 2);
      png.blit(atlas, img, i * cw + Math.max(0, Math.min(cw - img.width, dx)), ch - img.height);
    });
    const rects = new Map(list.map((f, i) => [f, { x: i * cw, y: 0, w: cw, h: ch }]));
    const of = (sources: string[]): png.Rect[] => sources.map((f) => rects.get(f)!); // !: every source is in this atlas
    return { png: png.encodePng(atlas), of };
  };
  const common = {
    id: c.id,
    label: c.label,
    fps: c.fps,
    anchor: { x: 0.5, y: 1 },
    license: "CC0-1.0",
    source: PACKS[c.pack].source,
    ...(c.head ? { head: c.head } : {}), // where hats go (src/served/hats.ts), when it isn't the top of the figure
    ...(c.attack ? {} : { combatFallback: "effects" }),
    ...(c.boss ? { boss: true } : {}),
  };
  if (BOSS_IDS.has(c.id) && c.idle.length) {
    const idleOrder = [...new Set(c.idle)];
    const restOrder = [...new Set(REST_ORDER.flatMap((r) => c[r] ?? []))];
    const idle = drawAtlas(idleOrder),
      rest = drawAtlas(restOrder);
    const entry = {
      ...common,
      url: "/assets/" + c.id + "-idle.png",
      restUrl: "/assets/" + c.id + "-rest.png",
      frames: idle.of(c.idle),
      animations: Object.fromEntries(
        JSON_ORDER.flatMap((k) => {
          if (!c[k]?.length) return [];
          return [[k, k === "idle" ? idle.of(c[k]) : rest.of(c[k])]];
        }),
      ),
    };
    return {
      entry,
      png: idle.png,
      restPng: rest.png,
      cell: cw + " x " + ch,
      frames: idleOrder.length + restOrder.length,
    };
  }
  const sheet = drawAtlas(order);
  const entry = {
    ...common,
    url: "/assets/" + c.id + ".png",
    frames: sheet.of(c.walk),
    animations: Object.fromEntries(JSON_ORDER.flatMap((k) => (c[k]?.length ? [[k, sheet.of(c[k])]] : []))),
  };
  return { entry, png: sheet.png, cell: cw + " x " + ch, frames: order.length };
}

// ---------------------------------------------------------------- main
if (only) {
  if (only.length === 0) throw new Error("--only needs one or more pack names");
  for (const p of only) if (!(p in PACKS)) throw new Error("--only: unknown pack " + p);
}
const targets = CHARACTERS.filter((c) => !only || only.includes(c.pack));
if (args.has("--download")) await download();
if (args.has("--check")) {
  for (const { file } of Object.values(PACKS)) {
    const full = path.join(srcDir, file);
    const hash = fs.existsSync(full) ? sha256(fs.readFileSync(full)) : "missing".padEnd(64);
    console.log(`${hash}  ${file}  ${hash === SHA256.get(file) ? "ok" : "MISMATCH"}`);
  }
  process.exit(0);
}

const ids = new Set(targets.map((c) => c.id));
const duplicate = CHARACTERS.find((c, i) => CHARACTERS.findIndex((o) => o.id === c.id) !== i);
if (duplicate) throw new Error("duplicate id " + duplicate.id);
const existing = JSON.parse(fs.readFileSync(catalogFile, "utf8")).filter((e: { id: string }) => !ids.has(e.id));
fs.mkdirSync(path.join(outDir, "idle"), { recursive: true });
const built = targets.map((c) => {
  const r = buildCharacter(c);
  if ("restPng" in r) {
    fs.writeFileSync(path.join(outDir, c.id + "-idle.png"), r.png);
    fs.writeFileSync(path.join(outDir, c.id + "-rest.png"), r.restPng);
    // The old <id>.png full sheet stays on disk as a cache-compatibility alias for old cached catalogs/open pages.
  } else fs.writeFileSync(path.join(outDir, c.id + ".png"), r.png);
  fs.writeFileSync(path.join(outDir, "idle", c.id + ".png"), idlePicture(r.png, r.entry));
  const size = Math.round(r.png.length / 1024);
  console.log(
    `${c.id.padEnd(16)}${c.label.padEnd(18)}${`cell ${r.cell}`.padEnd(14)}${`${r.frames} frames`.padEnd(11)}${size} KB`,
  );
  return r.entry;
});
fs.writeFileSync(catalogFile, JSON.stringify([...existing, ...built], null, 2)); // no final newline

for (const pack of new Set(targets.map((c) => c.pack))) {
  const { license } = PACKS[pack],
    zip = open(pack).zip;
  if (!license || !zip) continue;
  const text = zip.read(license.entry);
  const target = path.join(outDir, license.out);
  if (!fs.existsSync(target) || !fs.readFileSync(target).equals(text)) fs.writeFileSync(target, text);
}
if (!fs.existsSync(path.join(outDir, "OGA_PZUH_LICENSE.txt")))
  console.warn("warning: public/assets/OGA_PZUH_LICENSE.txt is missing");
console.log(`\n${built.length} characters written; catalog now has ${existing.length + built.length} entries.`);
