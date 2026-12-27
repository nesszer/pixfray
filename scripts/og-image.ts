// Renders the link previews Twitch and Discord show (1200x630): public/og.png for pixfray.xyz and public/og-start.png
// for the streamer page /start/. With a file name it renders only that one: node scripts/og-image.ts og-start.png
// Uses only the site's own character art and font. Rerun after adding characters: node scripts/og-image.ts
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { launchChrome } from "../tests/chrome.ts";

const root = new URL("../public/", import.meta.url);
// The fields of public/assets/characters.json this script reads.
type Cell = { x: number; y: number; w: number; h: number };
type CatalogEntry = { id: string; url: string; frames: Cell[]; animations?: { idle?: Cell[]; attack?: Cell[] } };
const catalog: CatalogEntry[] = JSON.parse(readFileSync(new URL("assets/characters.json", root), "utf8"));
const picks = ["adventurer", "toon-ranger", "alien-pink", "soldier", "toon-robot", "zombie", "alien-green"];
type Pose = "idle" | "attack";
const sprite = (id: string, tall = 190, pose: Pose = "idle", at = 0): string => {
  const c = catalog.find((x) => x.id === id),
    f = c?.animations?.[pose]?.[at] || c?.frames[0];
  if (!c || !f) throw new Error("no character frame for " + id);
  const sheet = new URL(c.url.slice(1), root),
    sheetHeight = readFileSync(sheet).readUInt32BE(20), // from the PNG's IHDR chunk
    scale = tall / f.h;
  return `<div class="s" style="width:${f.w * scale}px;height:${tall}px;background:url(${sheet}) -${f.x * scale}px -${f.y * scale}px/auto ${tall * (sheetHeight / f.h)}px"></div>`;
};
const html = `<!doctype html><html><head><style>
@font-face { font-family: Fraunces; src: url(${new URL("assets/fonts/fraunces-latin.woff2", root)}) format('woff2'); font-weight: 100 900; }
html, body { margin: 0; width: 1200px; height: 630px; background: #17110c; color: #f2e8d5; font-family: system-ui, sans-serif; }
.wrap { box-sizing: border-box; height: 630px; padding: 72px 80px 0; border-bottom: 12px solid #c9a45c; display: flex; flex-direction: column; }
h1 { margin: 0; font: 650 112px/1 Fraunces, serif; color: #c9a45c; letter-spacing: -1px; }
p { margin: 20px 0 0; font-size: 36px; color: #d6c6a8; }
.row { margin-top: auto; display: flex; align-items: flex-end; justify-content: space-between; padding-bottom: 36px; border-bottom: 2px solid #6b5234; }
.s { flex: none; }
</style></head><body><div class="wrap">
<h1>PixFray</h1><p>Pick your fighter and duel in the Twitch chats you watch.</p>
<div class="row">${picks.map((id) => sprite(id)).join("")}</div></div></body></html>`;

// The streamer page: a duel in the night arena under the page's promise.
const startHtml = `<!doctype html><html><head><style>
@font-face { font-family: Fraunces; src: url(${new URL("assets/fonts/fraunces-latin.woff2", root)}) format('woff2'); font-weight: 100 900; }
html, body { margin: 0; width: 1200px; height: 630px; overflow: hidden; background: #0d0906 url(${new URL("assets/scene/island.webp", root)}) center 40% / 1400px auto; color: #f2e8d5; font-family: system-ui, sans-serif; }
h1 { position: absolute; left: 0; right: 0; top: 44px; margin: 0; text-align: center; font: 650 92px/1 Fraunces, serif; letter-spacing: -1.5px; text-shadow: 0 4px 0 #0d0906, 0 0 40px #0d0906; }
h1 b { color: #c9a45c; font-weight: inherit; }
.floor { position: absolute; left: 0; right: 0; bottom: 0; height: 118px; background: linear-gradient(#33261a, #0d0906); border-top: 4px solid #6b5234; }
.s { position: absolute; image-rendering: pixelated; }
.a, .b { position: absolute; bottom: 74px; } .a { left: 130px; } .s { bottom: 0; left: 0; }
.b { right: 130px; transform: scaleX(-1); }
.name { position: absolute; bottom: 24px; padding: 6px 16px; background: #0d0906; border-radius: 4px; font-size: 28px; font-weight: 650; }
</style></head><body><h1>Your Twitch chat,<br><b>in the ring</b></h1><div class="floor"></div>
<div class="b">${sprite("shuten-oni", 330)}</div><div class="a">${sprite("crimson-warlord", 330, "attack", 2)}</div>
<div class="name" style="left: 330px">you</div><div class="name" style="right: 330px">your chat</div></body></html>`;

const browser = await launchChrome();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
const folder = mkdtempSync(join(tmpdir(), "og-")); // file:// so the art and font load
for (const [name, source] of [
  ["og.png", html],
  ["og-start.png", startHtml],
] as const) {
  if (process.argv[2] && process.argv[2] !== name) continue;
  const file = join(folder, name + ".html");
  writeFileSync(file, source);
  await page.goto(pathToFileURL(file).href, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: new URL(name, root).pathname.replace(/^\/([A-Z]:)/, "$1") });
  console.log("wrote public/" + name);
}
await browser.close();
