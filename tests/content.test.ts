// Lane D: the static character catalog, its atlases, licenses and the reserve list.
// Run with: node --import ./tests/register.ts --test tests/content.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { readPng } from "../server/uploads.ts";
import type { Frame } from "../server/uploads.ts";

/** One entry of public/assets/characters.json, as the assertions below read it. */
type Character = {
  id: string;
  label: string;
  url: string;
  restUrl?: string;
  frames: Frame[];
  fps: number;
  anchor: { x: number; y: number };
  license: string;
  source: string;
  animations?: Record<string, Frame[]>;
  combatFallback?: string;
};

const root = new NodeURL("../", import.meta.url);
// Return type: under Workers + Node types, Buffer's toString(encoding) resolves to Uint8Array's toString(), so the
// signature names the call these tests make on the Buffer.
const read = (p: string): { toString(encoding: BufferEncoding): string } => readFileSync(new NodeURL(p, root));
const catalog: Character[] = JSON.parse(read("public/assets/characters.json").toString("utf8"));
const licenses = read("docs/ASSET_LICENSES.md").toString("utf8");
const rect = (f: Frame | undefined) =>
  f && [f.x, f.y, f.w, f.h].every(Number.isInteger) && f.w > 0 && f.h > 0 && f.x >= 0 && f.y >= 0;

test("the roster has the 15 launch characters plus every later import, with unique ids", () => {
  assert.ok(Array.isArray(catalog));
  assert.ok(catalog.length >= 15 && catalog.length <= 400, "got " + catalog.length);
  const labels = catalog.map((c) => c.label.toLowerCase());
  assert.equal(new Set(labels).size, labels.length, "labels are unique");
  const ids = catalog.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^[a-z0-9-]{1,40}$/);
  for (const id of ids) assert.doesNotMatch(id, /^c-/, "c- ids are reserved for custom uploads");
});

test("every entry has the CatalogEntry shape", () => {
  for (const c of catalog) {
    assert.equal(typeof c.label, "string", c.id);
    assert.ok(c.label.length > 0 && c.label.length <= 32, c.id);
    assert.match(c.url, /^\/assets\/[a-z0-9-]+\.png$/, c.id);
    if (c.restUrl) assert.match(c.restUrl, /^\/assets\/[a-z0-9-]+-rest\.png$/, c.id);
    assert.ok(Array.isArray(c.frames) && c.frames.length, c.id + " frames");
    assert.ok(Number.isInteger(c.fps) && c.fps >= 1 && c.fps <= 30, c.id + " fps");
    assert.deepEqual(c.anchor, { x: 0.5, y: 1 }, c.id);
    assert.equal(c.license, "CC0-1.0", c.id);
    assert.match(c.source, /^https:\/\//, c.id);
    for (const name of Object.keys(c.animations || {}))
      assert.ok(["idle", "walk", "attack", "ko", "jump", "cheer"].includes(name), c.id + " animation " + name);
    if (!c.animations?.attack)
      assert.equal(c.combatFallback, "effects", c.id + " has no attack frames, so it must be flagged for effects");
  }
});

test("every frame rectangle sits inside its atlas image", () => {
  for (const c of catalog) {
    const dims = (url: string) => {
      const file = new NodeURL("public" + url, root);
      assert.ok(existsSync(file), url + " exists");
      return readPng(new Uint8Array(readFileSync(file))); // also proves the file is a real PNG
    };
    const idle = dims(c.url),
      rest = c.restUrl ? dims(c.restUrl) : null;
    const all: [string, Frame[]][] = [["frames", c.frames], ...Object.entries(c.animations || {})];
    for (const [name, list] of all) {
      assert.ok(Array.isArray(list) && list.length, c.id + " " + name + " is a non-empty list");
      const sheet = rest && name !== "frames" && name !== "idle" ? rest : idle;
      for (const f of list) {
        assert.ok(rect(f), c.id + " " + name + " frame " + JSON.stringify(f));
        const outside = `${c.id} ${name} frame ${JSON.stringify(f)} outside ${sheet.width}x${sheet.height}`;
        assert.ok(f.x + f.w <= sheet.width && f.y + f.h <= sheet.height, outside);
      }
    }
  }
});

test("the 18 boss atlases split idle frames into url and walk/attack/ko into restUrl", () => {
  const split = catalog.filter((c) => c.restUrl);
  assert.equal(split.length, 18);
  assert.deepEqual(split.map((c) => c.id).sort(), [
    "ancient-treant",
    "bronze-giant",
    "eight-head-serpent",
    "fallen-immortal",
    "frost-dragon",
    "gashadokuro",
    "golem",
    "jade-golem",
    "jade-treant",
    "jiaolong",
    "lava-colossus",
    "nine-tail-spirit",
    "seraph",
    "shuten-oni",
    "skeleton-lord",
    "stone-golem",
    "thunder-titan",
    "void-devourer",
  ]);
  for (const c of split) {
    assert.equal(c.url, `/assets/${c.id}-idle.png`, c.id);
    assert.equal(c.restUrl, `/assets/${c.id}-rest.png`, c.id);
    assert.ok(c.animations?.idle?.length, c.id + " idle frames");
    assert.deepEqual(c.frames, c.animations?.idle, c.id + " frames are the idle frames");
    for (const name of ["walk", "attack", "ko"]) assert.ok(c.animations?.[name]?.length, c.id + " " + name);
    const restFile = new NodeURL("public" + c.restUrl, root);
    assert.ok(existsSync(restFile), c.restUrl + " exists");
  }
});

test("combat-ready characters exist and every character is licensed in ASSET_LICENSES.md", () => {
  const drawn = catalog.filter((c) => c.animations?.attack && c.animations?.ko).length;
  assert.ok(drawn >= 5, "at least five characters have drawn attack and ko frames");
  for (const c of catalog) {
    assert.ok(licenses.includes("`" + c.id + "`"), c.id + " is listed in ASSET_LICENSES.md");
    for (const url of [c.url, ...(c.restUrl ? [c.restUrl] : [])]) {
      // as string: split always returns at least one item, so pop() has one
      const file = url.split("/").pop() as string;
      assert.ok(licenses.includes(file), url + " file is listed in ASSET_LICENSES.md");
    }
    assert.ok(licenses.includes(c.source), c.source + " is listed in ASSET_LICENSES.md");
  }
  for (const notice of [
    "KENNEY_LICENSE.txt",
    "KENNEY_TOON_LICENSE.txt",
    "KENNEY_PLATFORMER_ART_LICENSE.txt",
    "KENNEY_NEW_PLATFORMER_LICENSE.txt",
    "KENNEY_PIXEL_PLATFORMER_LICENSE.txt",
    "KENNEY_ABSTRACT_PLATFORMER_LICENSE.txt",
    "OGA_PZUH_LICENSE.txt",
    "OGA_MOIKMELLAH_LICENSE.txt",
    "OGA_DEZRASDRAGONS_LICENSE.txt",
    "OGA_CHASERSGAMING_LICENSE.txt",
    "OGA_DRAKZLIN_LICENSE.txt",
    "OGA_ASHUUYA_LICENSE.txt",
    "OGA_IMOGIAGAMES_LICENSE.txt",
    "OGA_SOGOMN_LICENSE.txt",
    "OGA_PIXIVAN_LICENSE.txt",
    "OGA_SEGEL_LICENSE.txt",
    "OGA_NEMEZES_LICENSE.txt",
    "OGA_SOFTWARE_ATELIER_LICENSE.txt",
    "ITCH_IVORYRED_LICENSE.txt",
    "ITCH_DUCKHIVE_LICENSE.txt",
    "ITCH_THISBUTDRAGONS_LICENSE.txt",
    "OGA_RUBERBOY_LICENSE.txt",
    "OGA_CETHIEL_LICENSE.txt",
    "ITCH_ELESRECH_LICENSE.txt",
    "ITCH_SPRITECANVAS_LICENSE.txt",
    "ITCH_WILLYEE_LICENSE.txt",
    "KENNEY_JUMPER_LICENSE.txt",
    "KENNEY_EXTENDED_ENEMIES_LICENSE.txt",
    "KENNEY_SCRIBBLE_LICENSE.txt",
  ]) {
    const text = read("public/assets/" + notice).toString("utf8");
    assert.match(text, /CC0/, notice + " states CC0");
    assert.ok(licenses.includes(notice), notice + " is referenced");
  }
});

test("the privacy page says Cloudflare logs visits, with the IP address, for seven days", () => {
  const html = read("privacy/index.html").toString("utf8");
  assert.match(
    html,
    /<h2>Cloudflare logs visits for seven days<\/h2>\s*<p>[^<]*Cloudflare's log keeps your IP address, a rough location[^<]*gone after seven days\.<\/p>/,
  );
});

test("the terms page names the banned art, removal, no guarantees and no tie to Twitch, and every footer links it", () => {
  const html = read("terms/index.html").toString("utf8");
  for (const heading of [
    "Art and names that aren't allowed",
    "Sprites, records and channels can be removed",
    "PixFray comes with no guarantees",
    "PixFray isn't part of Twitch",
  ])
    assert.ok(html.includes("<h2>" + heading + "</h2>"), heading);
  // email_off keeps Cloudflare from swapping the address for "[email protected]", which needs a script to undo.
  assert.ok(html.includes('<!--email_off--><a href="mailto:%SITE_EMAIL%">%SITE_EMAIL%</a><!--/email_off-->'));
  for (const page of [
    "index",
    "intro/index",
    "start/index",
    "changelog/index",
    "privacy/index",
    "terms/index",
    "stream-avatars-alternative/index",
    "admin/index",
    "admin/dev/index",
    "public/404",
  ])
    assert.match(
      read(page + ".html").toString("utf8"),
      /<a href="\/terms\/"(?: aria-current="page")?>Terms<\/a>/,
      page,
    );
});

test("the privacy page says the first tap downloads the cutout model from Google", () => {
  const html = read("privacy/index.html").toString("utf8");
  assert.match(
    html,
    /The first tap on the fighter page's sprite maker downloads the cutout model from Google's storage\.googleapis\.com, which sees your IP address; viewers who never tap download nothing from it\./,
  );
  assert.match(
    html,
    /<h2>Adding a walk<\/h2>[\s\S]*Ticking Add a walk and tapping your character downloads a pose model from Google's storage\.googleapis\.com, which sees your IP address; viewers who never tick it download nothing for it\./,
  );
});
