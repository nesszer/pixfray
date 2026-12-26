// Checks what the home page's shaders draw, by number: the film pass (src/intro/film.ts) and the bevel
// (src/intro/bevel.ts), each rendered alone at a fixed time on a known picture. A shader can compile and still draw the
// wrong thing, which no error message shows. Needs no dev server. Every render is also saved to screenshots/shader-*.png.
// Usage: node tests/shaders.ts [words in a check's name]      e.g. node tests/shaders.ts bevel
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { build } from "vite";
import { launchChrome } from "./chrome.ts";
import type { BevelShot, FilmShot, Shaders } from "./shaders-page.ts";
import { makePng } from "./upload-helpers.ts";

declare const window: { shaders: Shaders };
const root = path.join(import.meta.dirname, "..");
const only = process.argv.slice(2).join(" ");
const W = 720,
  H = 450;
// One Chrome with one page for each render that can run at once. The Chromes start while vite builds.
const PAGES = 4;
const launching = Promise.all(Array.from({ length: PAGES }, () => launchChrome()));
launching.catch(() => {}); // a failed launch is raised below, once the build is done
const failed: string[] = [];
let ran = 0;
try {
  const built = await build({
    root,
    configFile: false,
    logLevel: "error",
    build: {
      write: false,
      minify: false,
      lib: { entry: root + "/tests/shaders-page.ts", formats: ["iife"], name: "shadersPage" },
    },
  });
  const code = [built].flat().flatMap((b) => ("output" in b ? b.output : []))[0];
  assert.ok(code?.type === "chunk", "vite built no script");

  const browsers = await launching;
  const pages = await Promise.all(
    browsers.map(async (browser) => {
      const page = await browser.newPage();
      const broken: string[] = [];
      page.on("pageerror", (e) => broken.push(e.message));
      await page.addScriptTag({ content: code.code });
      assert.ok(await page.evaluate(() => "shaders" in window), "the page script stopped: " + broken.join("; "));
      return page;
    }),
  );
  // The pages not in use. A render takes one and gives it back, or waits for the next one given back.
  const free = [...pages];
  const waiting: ((page: Page) => void)[] = [];
  async function withPage<T>(render: (page: Page) => Promise<T>): Promise<T> {
    const page = free.pop() ?? (await new Promise<Page>((resolve) => waiting.push(resolve)));
    try {
      return await render(page);
    } finally {
      const next = waiting.shift();
      if (next) next(page);
      else free.push(page);
    }
  }
  fs.mkdirSync(root + "/screenshots", { recursive: true });

  // One render. at(channel, x, y) reads a pixel; mean and spread cover a box. x and y run 0 to 1 from the bottom left.
  type Box = [x0: number, y0: number, x1: number, y1: number];
  function picture(name: string, base64: string, normals = false) {
    const bytes = Buffer.from(base64, "base64");
    const px = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
    const value = (c: number, col: number, row: number) => px[(row * W + col) * 4 + c] ?? NaN;
    const show = (v: number) => Math.round(255 * Math.min(1, Math.max(0, normals ? v / 2 + 0.5 : v)));
    const pixel = (x: number, y: number) => {
      const row = H - 1 - y;
      return [show(value(0, x, row)), show(value(1, x, row)), show(value(2, x, row)), 255];
    };
    fs.writeFileSync(root + "/screenshots/shader-" + name + ".png", makePng(W, H, { pixel }));
    const list = (c: number, [x0, y0, x1, y1]: Box) => {
      const out: number[] = [];
      for (let row = Math.floor(y0 * H); row < Math.floor(y1 * H); row++)
        for (let col = Math.floor(x0 * W); col < Math.floor(x1 * W); col++) out.push(value(c, col, row));
      return out;
    };
    const mean = (c: number, box: Box) => {
      const values = list(c, box);
      return values.reduce((a, b) => a + b, 0) / values.length;
    };
    const spread = (c: number, box: Box) => {
      const values = list(c, box);
      const m = values.reduce((a, b) => a + b, 0) / values.length;
      return Math.sqrt(values.reduce((a, b) => a + (b - m) ** 2, 0) / values.length);
    };
    return {
      at: (c: number, x: number, y: number) => value(c, Math.floor(x * W), Math.floor(y * H)),
      list,
      mean,
      spread,
    };
  }
  const film = async (name: string, shot: FilmShot) =>
    picture(
      "film-" + name,
      await withPage((page) =>
        page.evaluate(({ s, w, h }: { s: FilmShot; w: number; h: number }) => window.shaders.film(s, w, h), {
          s: shot,
          w: W,
          h: H,
        }),
      ),
    );
  const bevel = async (name: string, shot: BevelShot) =>
    picture(
      "bevel-" + name,
      await withPage((page) =>
        page.evaluate(({ s, w, h }: { s: BevelShot; w: number; h: number }) => window.shaders.bevel(s, w, h), {
          s: shot,
          w: W,
          h: H,
        }),
      ),
      true,
    );

  const near = (got: number, want: number, slack: number, what: string) =>
    assert.ok(Math.abs(got - want) <= slack, `${what}: ${got.toFixed(4)}, expected ${want} ± ${slack}`);
  const between = (got: number, low: number, high: number, what: string) =>
    assert.ok(got >= low && got <= high, `${what}: ${got.toFixed(4)}, expected ${low} to ${high}`);
  async function check(name: string, run: () => Promise<void>) {
    if (!name.includes(only)) return;
    ran++;
    try {
      await run();
      console.log("ok    " + name);
    } catch (error) {
      failed.push(name);
      console.log("FAIL  " + name + "\n      " + (error instanceof Error ? error.message : String(error)));
    }
  }
  const [R, G, B] = [0, 1, 2];
  const CENTRE: Box = [0.45, 0.45, 0.55, 0.55];

  // Bevel shots: the frame is 2 units tall, so a one-unit cube spans 0.25 to 0.75 of the height.
  const X = (units: number) => 0.5 + units / (2 * (W / H)),
    Y = (units: number) => 0.5 + units / 2;
  type Picture = Awaited<ReturnType<typeof bevel>>;
  // half: the face's half width and height on screen; every edge leans outward by the same amount, the middle is flat
  function leansOut(p: Picture, [hx, hy]: [number, number], lean = 0.43) {
    const d = 0.03; // units in from the edge
    for (const [side, c, x, y, want] of [
      ["right", 0, hx - d, 0, lean],
      ["left", 0, d - hx, 0, -lean],
      ["top", 1, 0, hy - d, lean],
      ["bottom", 1, 0, d - hy, -lean],
    ] as const) {
      near(p.at(c, X(x), Y(y)), want, 0.05, side + " edge's lean");
      near(p.at(1 - c, X(x), Y(y)), 0, 0.02, side + " edge's lean along itself");
    }
    for (const [x, y] of [
      [0, 0],
      [hx - 0.15, 0],
      [0, hy - 0.15],
      [0.15 - hx, 0.15 - hy],
    ] as const)
      near(p.at(2, X(x), Y(y)), 1, 0.001, `flat part at ${x.toFixed(2)}, ${y.toFixed(2)}, facing the camera`);
  }

  await Promise.all([
    check("film: the middle keeps its brightness, all four corners darken alike", async () => {
      const p = await film("vignette", { image: "grey" });
      near(p.mean(G, CENTRE), 0.5, 0.003, "middle of a 0.5 grey picture");
      for (const [x, y] of [
        [0, 0],
        [0.97, 0],
        [0, 0.95],
        [0.97, 0.95],
      ] as const)
        near(p.mean(G, [x, y, x + 0.03, y + 0.05]), 0.285, 0.015, `corner at ${x}, ${y}`);
      near(p.mean(G, [0, 0.48, 0.02, 0.52]), 0.337, 0.015, "left edge, halfway up");
    }),
    check("film: colours pass through unswapped", async () => {
      const p = await film("colour", { image: "colour" });
      near(p.mean(R, CENTRE), 0.6, 0.004, "red of a 0.6, 0.5, 0.3 picture");
      near(p.mean(G, CENTRE), 0.5, 0.004, "green of a 0.6, 0.5, 0.3 picture");
      near(p.mean(B, CENTRE), 0.3, 0.004, "blue of a 0.6, 0.5, 0.3 picture");
      near(p.mean(3, CENTRE), 1, 0, "opacity");
    }),
    check("film: the grain is fine, even and moves", async () => {
      const a = await film("grain", { image: "grey" }),
        b = await film("grain-later", { image: "grey", time: 0.5 });
      between(a.spread(G, CENTRE), 0.006, 0.011, "grain spread");
      near(a.spread(R, CENTRE), a.spread(G, CENTRE), 0.0005, "red grain against green");
      // every pixel has its own grain: two neighbours in even noise 0.028 wide differ by a third of that on average
      const grain = a.list(G, CENTRE),
        across = 0.1 * W;
      for (const [step, side] of [
        [1, "beside"],
        [across, "above"],
      ] as const) {
        const gaps = grain.flatMap((v, i) => {
          const next = grain[i + step];
          return next === undefined || (step === 1 && (i + 1) % across === 0) ? [] : Math.abs(v - next);
        });
        near(gaps.reduce((x, y) => x + y, 0) / gaps.length, 0.028 / 3, 0.0015, "grain against the pixel " + side);
      }
      const later = b.list(G, CENTRE);
      const moved = a.list(G, CENTRE).filter((v, i) => Math.abs(v - (later[i] ?? NaN)) > 0.001).length / later.length;
      between(moved, 0.8, 1, "share of grain that changed half a second later");
    }),
    check("film: gain scales each colour, lift warms only the shadows", async () => {
      const gain = await film("gain", { image: "grey", gain: [1.2, 1, 0.6] });
      near(gain.mean(R, CENTRE), 0.6, 0.004, "red with gain 1.2");
      near(gain.mean(G, CENTRE), 0.5, 0.004, "green with gain 1");
      near(gain.mean(B, CENTRE), 0.3, 0.004, "blue with gain 0.6");
      const dark = await film("lift-black", { image: "black", lift: [0.1, 0.05, 0] });
      near(dark.mean(R, CENTRE), 0.1, 0.004, "red lift on black");
      near(dark.mean(G, CENTRE), 0.05, 0.004, "green lift on black");
      const mid = await film("lift-grey", { image: "grey", lift: [0.1, 0.05, 0] });
      near(mid.mean(R, CENTRE), 0.5, 0.004, "red lift on mid grey");
    }),
    check("film: the frame softens toward its corners, not in the middle", async () => {
      const p = await film("soft", { image: "stripes" });
      const contrast = (box: Box) => p.spread(G, box) / p.mean(G, box);
      between(contrast(CENTRE), 0.75, 0.85, "stripe contrast in the middle");
      between(contrast([0, 0, 0.05, 0.05]), 0, 0.4, "stripe contrast in the bottom left corner");
      between(contrast([0.95, 0.95, 1, 1]), 0, 0.4, "stripe contrast in the top right corner");
      // the softness stays fine: a hard edge near the frame's foot blurs over a few pixels, not dozens
      const edge = await film("soft-edge", { image: "edge" });
      const column = (col: number) => edge.mean(G, [col / W, 0, (col + 1) / W, 0.03]);
      const white = column(515);
      let blurred = 0;
      for (let col = 515; col < 565; col++) if (column(col) > 0.05 * white && column(col) < 0.95 * white) blurred++;
      between(blurred, 1, 6, "width of a blurred edge at the foot, pixels");
    }),
    check("film: a hit splits red and blue apart, outward from the middle", async () => {
      // how far across the white part reaches, in pixels: the picture turns black at 540
      const reach = (p: Awaited<ReturnType<typeof film>>, c: number) => {
        const row = p.list(c, [0.7, 0.45, 0.8, 0.55]);
        return 504 + (72 * row.reduce((a, b) => a + b, 0)) / row.length / p.mean(c, [0.7, 0.45, 0.74, 0.55]);
      };
      const calm = await film("hit-0", { image: "edge" }),
        hit = await film("hit-1", { image: "edge", hit: 1 });
      near(reach(calm, G) - reach(calm, R), 0.29, 0.25, "red shift with no hit, pixels");
      near(reach(hit, G) - reach(hit, R), 2.8, 0.5, "red shift on a hit, pixels");
      near(reach(hit, B) - reach(hit, G), 2.8, 0.5, "blue shift on a hit, pixels");
    }),
    check("bevel: every edge of a cube leans outward, the face stays flat", async () => {
      leansOut(await bevel("cube", {}), [0.5, 0.5]);
    }),
    check("bevel: amount sets the lean, 0 is a plain cube", async () => {
      leansOut(await bevel("amount-0", { amount: 0 }), [0.5, 0.5], 0);
      leansOut(await bevel("amount-low", { amount: 0.4 }), [0.5, 0.5], 0.22);
    }),
    check("bevel: a stretched instance keeps an even bevel, as wide as its short side allows", async () => {
      leansOut(await bevel("wide", { scale: [2, 1, 1] }), [1, 0.5]);
      leansOut(await bevel("tall", { scale: [1, 1.6, 1] }), [0.5, 0.8]);
    }),
    check("bevel: a turned cube's edges still lean outward on screen", async () => {
      for (const turnBy of ["instance", "mesh"] as const)
        leansOut(await bevel("turned-" + turnBy, { turn: 90, turnBy, scale: [1.6, 1, 1] }), [0.5, 0.8]);
    }),
    check("bevel: a thin cube and a cube's side face lean the same way", async () => {
      leansOut(await bevel("thin", { scale: [1, 1, 0.3] }), [0.5, 0.5]);
      leansOut(await bevel("side", { turn: 90, axis: "y", turnBy: "mesh" }), [0.5, 0.5]);
    }),
  ]);
} finally {
  await Promise.all((await launching.catch(() => [])).map((browser) => browser.close()));
}
if (!ran) {
  console.log(`no check's name has "${only}"`);
  process.exit(1);
}
if (failed.length) {
  console.log(`\n${failed.length} failed; see screenshots/shader-*.png`);
  process.exit(1);
}
console.log("shaders: ok");
