// Renders the picker's ready thumbnails: public/assets/thumb/<id>.webp for every built-in character, the same picture
// the in-browser voxel thumbnail draws (src/voxthumb.ts over ui.ts composeLook). Run: bun run build:thumbs [--only id,id]
// The page that draws them is built here, served by the Vite dev server in headless Chrome, and never shipped.
// Also writes scripts/thumbs.json: per id, the sha256 of the idle frame's decoded pixels and its width and height, so a
// test can tell when a sheet changed and its picture is stale.
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, type Plugin } from "vite";
import { launchChrome } from "../tests/chrome.ts";
import { crop, decodePng, type Rect } from "./lib/png-io.ts";

type Frame = Rect;
type Catalog = { id: string; url: string; frames: Frame[]; animations: { idle?: Frame[] } };
type Thumbs = Record<string, { sha256: string; width: number; height: number }>;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "public/assets/thumb");
const thumbsJson = path.join(root, "scripts/thumbs.json");
const SIZE = 128;
const PAGE = "/__build-thumbs.html";

// The built-in characters: their url is exactly /assets/<id>.png (owner and uploaded characters are not pictured).
function builtIn(catalog: Catalog[]): Catalog[] {
  return catalog.filter((e) => e.url === "/assets/" + e.id + ".png");
}

// The idle frame: animations.idle[0], else the first frame (the same frame composeLook draws).
function idleFrame(entry: Catalog): Frame {
  const frame = entry.animations.idle?.[0] ?? entry.frames[0];
  if (!frame) throw new Error(entry.id + ": no frame");
  return frame;
}

function idleHash(entry: Catalog): Thumbs[string] {
  const sheet = decodePng(fs.readFileSync(path.join(root, "public", entry.url)));
  const frame = crop(sheet, idleFrame(entry));
  return {
    sha256: crypto.createHash("sha256").update(frame.data).digest("hex"),
    width: frame.width,
    height: frame.height,
  };
}

// The test page: imports the real modules from the served source, and nothing else.
const pageHtml = `<!doctype html><meta charset="utf-8"><body style="margin:0"><script type="module">
import { composeLook } from "/src/ui.ts";
import { voxThumb } from "/src/voxthumb.ts";
window.__thumbs = { composeLook, voxThumb };
</script>`;

function servePage(): Plugin {
  return {
    name: "build-thumbs-page",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== PAGE) return next();
        res.setHeader("Content-Type", "text/html");
        res.end(pageHtml);
      });
    },
  };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      // A TCP probe listens on a port, so address() is AddressInfo (its type also allows a pipe string).
      const port = (probe.address() as net.AddressInfo).port;
      probe.close(() => resolve(port));
    });
  });
}

type ThumbsApi = {
  composeLook: (e: unknown) => unknown;
  voxThumb: (c: HTMLCanvasElement, f: () => unknown) => boolean;
};

// Runs in the page: draws one look per id, one at a time, and returns each picture as base64 WebP.
async function drawAll({ ids, SIZE }: { ids: string[]; SIZE: number }): Promise<Record<string, string>> {
  // drawAll runs in the page, where window exposes __thumbs (set by servePage's entry); this file is typed for Node.
  const api = (window as unknown as { __thumbs: ThumbsApi }).__thumbs;
  // fetch().json() is untyped; only the id is read from the built-in catalog.
  const catalog = (await (await fetch("/assets/characters.json")).json()) as { id: string }[];
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const out: Record<string, string> = {};
  for (const id of ids) {
    const entry = catalog.find((e) => e.id === id);
    if (!entry) throw new Error("no catalog entry " + id);
    const make = () => api.composeLook(entry);
    const span = document.createElement("span");
    span.className = "thumb";
    span.style.cssText = "position:fixed;left:0;top:0;width:" + SIZE + "px;height:" + SIZE + "px";
    const canvas = document.createElement("canvas");
    canvas.className = "vox";
    canvas.width = canvas.height = SIZE;
    span.append(canvas);
    document.body.append(span);
    if (!api.voxThumb(canvas, make)) throw new Error("WebGL unavailable");
    for (let t = 0; !span.classList.contains("has-vox"); t++) {
      if (t > 300) throw new Error(id + ": no voxel picture after 15 s");
      await sleep(50);
    }
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/webp", 0.92));
    if (!blob) throw new Error(id + ": toBlob failed");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    out[id] = btoa(bin);
    span.remove();
  }
  return out;
}

async function main() {
  const onlyArg = process.argv.indexOf("--only");
  const only = onlyArg > -1 ? new Set((process.argv[onlyArg + 1] ?? "").split(",").filter(Boolean)) : null;
  // JSON.parse returns any; characters.json is written by build-characters.ts with the Catalog shape.
  const catalog = JSON.parse(fs.readFileSync(path.join(root, "public/assets/characters.json"), "utf8")) as Catalog[];
  const entries = builtIn(catalog).filter((e) => !only || only.has(e.id));
  if (only && entries.length !== only.size) throw new Error("--only names an unknown built-in character");

  const port = await freePort();
  const server = await createServer({
    root,
    logLevel: "error",
    plugins: [servePage()],
    server: { port, strictPort: true, host: "127.0.0.1" },
  });
  await server.listen();
  const browser = await launchChrome();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(`http://127.0.0.1:${port}${PAGE}`);
    // The page's window holds __thumbs once its module script has run; this file is typed for Node.
    await page.waitForFunction(() => Boolean((window as unknown as { __thumbs?: unknown }).__thumbs));
    const pictures = await page.evaluate(drawAll, { ids: entries.map((e) => e.id), SIZE });
    fs.mkdirSync(outDir, { recursive: true });
    const thumbs: Thumbs = fs.existsSync(thumbsJson) && only ? JSON.parse(fs.readFileSync(thumbsJson, "utf8")) : {};
    for (const entry of entries) {
      // Every id in entries was drawn, so its picture is present.
      fs.writeFileSync(path.join(outDir, entry.id + ".webp"), Buffer.from(pictures[entry.id]!, "base64"));
      thumbs[entry.id] = idleHash(entry);
    }
    fs.writeFileSync(thumbsJson, JSON.stringify(thumbs, null, 2) + "\n");
    console.log(`wrote ${entries.length} pictures to public/assets/thumb and scripts/thumbs.json`);
  } finally {
    await browser.close();
    await server.close();
  }
}

await main();
