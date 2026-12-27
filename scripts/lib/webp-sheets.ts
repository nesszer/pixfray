// The built-in character sheets ship as lossless WebP under their PNG names (/assets/<name>.png): the same pixels in
// about 29% fewer bytes, with no URL change. vite.config.ts runs this on the built client files only; the PNGs in
// public/assets stay the source, and public/_headers names the type (Content-Type: image/webp).
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const CACHE = path.join("node_modules", ".cache", "webp-sheets");
// exact keeps the colours under fully transparent pixels.
const OPTIONS = { lossless: true, exact: true, effort: 4 };
const AT_ONCE = 2; // the build keeps to two native threads (package.json build)

export type Encode = (png: Uint8Array) => Promise<Uint8Array>;

/** Replaces every <out>/assets/<name>.png with WebP bytes. Every sheet, from the cache or new, is decoded and compared
 * with its PNG first; an error or a different pixel throws with the file name. */
export async function convertSheets(out: string, { cache = CACHE, encode }: { cache?: string; encode?: Encode } = {}) {
  const { default: sharp } = await import("sharp"); // here, so the dev server never loads it
  sharp.cache(false);
  sharp.concurrency(1);
  const toWebp: Encode = encode ?? ((png) => sharp(png).webp(OPTIONS).toBuffer());
  const pixels = (bytes: Uint8Array) => sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

  // Throws when the bytes are not a WebP with exactly the PNG's pixels.
  async function check(webp: Uint8Array, want: Awaited<ReturnType<typeof pixels>>) {
    if (Buffer.from(webp.subarray(8, 12)).toString("latin1") !== "WEBP") throw new Error("not a WebP");
    const got = await pixels(webp);
    if (
      got.info.width !== want.info.width ||
      got.info.height !== want.info.height ||
      Buffer.compare(got.data, want.data)
    )
      throw new Error("the WebP's pixels differ from the PNG's");
  }

  async function convert(name: string) {
    const file = path.join(out, "assets", name),
      png = await readFile(file),
      want = await pixels(png);
    const key = createHash("sha256")
        .update(JSON.stringify([OPTIONS, sharp.versions]))
        .update(png)
        .digest("hex"),
      entry = path.join(cache, key + ".webp");
    let webp: Uint8Array;
    try {
      webp = await readFile(entry);
      await check(webp, want);
    } catch {
      // not cached yet, or damaged: encode again
      webp = await toWebp(png);
      await check(webp, want);
      const part = `${entry}.${process.pid}.${name}`; // renamed when whole, so a stopped build leaves no half entry
      await writeFile(part, webp);
      await rename(part, entry);
    }
    await writeFile(file, webp);
    return { before: png.length, after: webp.length };
  }

  const entries = await readdir(path.join(out, "assets"), { withFileTypes: true });
  const names = entries.filter((e) => e.isFile() && e.name.endsWith(".png")).map((e) => e.name);
  if (!names.length) throw new Error(`webp-sheets: no sheets in ${out}/assets`);
  await mkdir(cache, { recursive: true });
  const total = { sheets: names.length, before: 0, after: 0 };
  for (let i = 0; i < names.length; i += AT_ONCE)
    await Promise.all(
      names.slice(i, i + AT_ONCE).map(async (name) => {
        const { before, after } = await convert(name).catch((error: unknown) => {
          throw new Error(`webp-sheets: /assets/${name}: ${error instanceof Error ? error.message : String(error)}`);
        });
        total.before += before;
        total.after += after;
      }),
    );
  return total;
}
