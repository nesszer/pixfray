import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
import type { Plugin } from "vite";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import site from "./site.config.js";
import { ensureDevVars } from "./scripts/lib/dev-vars.ts";
import { injectServedVersion, linkServed, servedSources, servedVersion, stripServed } from "./scripts/lib/served.ts";
import { MEDIAPIPE_DIR, MEDIAPIPE_FILES, MEDIAPIPE_VERSION } from "./src/tap-files.ts";
import { convertSheets } from "./scripts/lib/webp-sheets.ts";
import { TERMS_VERSION } from "./server/terms-version.ts";
// Multi-page build: index.html (fighter page, /?channel=), "/admin/", "/admin/dev/", "/changelog/", "/privacy/", "/terms/", "/stream-avatars-alternative/",
// start/index.html (3D arena home page at "/"), start/onboarding/index.html (streamer sign-up at "/start/" with ?confirm=, ?error= or ?switch=), intro/index.html (example duel, served at "/play/").
// Add new pages here as extra inputs; files in public/ are copied as-is.
// The pages' HTML names the site through tokens filled in from site.config.js, so a copy of PixFray needs no HTML edits:
// %SITE_CHANNEL% (default channel), %SITE_OWNER% (owner login), %SITE_EMAIL% (owner's contact email), %SITE_ORIGIN%, %SITE_HOST% and %SITE_TEST_ORIGIN% (production and test sites), %SITE_MEDIA% (video storage), %SITE_SOURCE% (this copy's source code) and %TERMS_VERSION% (from server/terms-version.ts).
const SITE_TOKENS = {
  SITE_CHANNEL: site.defaultChannel,
  SITE_OWNER: site.owner.login,
  SITE_EMAIL: site.owner.email,
  SITE_ORIGIN: site.origins.production,
  SITE_HOST: new URL(site.origins.production).host,
  SITE_TEST_ORIGIN: site.origins.test,
  SITE_MEDIA: site.media,
  TERMS_VERSION,
  SITE_SOURCE: site.source,
};
const TOKEN_RE = new RegExp("%(" + Object.keys(SITE_TOKENS).join("|") + ")%", "g");
const siteTokens = {
  name: "site-tokens",
  transformIndexHtml: {
    order: "pre",
    handler: (html) => html.replace(TOKEN_RE, (m, k: keyof typeof SITE_TOKENS) => SITE_TOKENS[k] ?? m),
  },
} satisfies Plugin;
// The pages' design sheet (public/dashboard.css) and the owner page's (public/dev.css) keep fixed names for the
// not-found page, open pages and the dev server. For the built pages they also go to /assets/build/ under a content
// hash, so a second visit paints from the browser's cache instead of asking the server first (docs/CONTRACTS.md §2).
// The sheets lose their comments and spare spaces only: Vite's CSS minifier (cssMinify) rewrites rules and moved page
// padding on phones.
const STRING = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/.source;
const squeeze = (css: string) =>
  css
    .replace(new RegExp(STRING + String.raw`|/\*[\s\S]*?\*/`, "g"), (_, str?: string) => str ?? "")
    .replace(new RegExp(STRING + String.raw`|\s+`, "g"), (_, str?: string) => str ?? " ")
    .replace(
      new RegExp(STRING + String.raw`|\s*([{};])\s*`, "g"),
      (_, str?: string, mark?: string) => str ?? mark ?? "",
    )
    .trim();
const hashedDesign = {
  name: "hashed-design",
  apply: "build",
  enforce: "pre",
  transformIndexHtml: {
    order: "pre",
    handler: (html) => html.replace(/ href="(\/(?:dashboard|dev)\.css)"/g, (_, url: string) => ` href="/public${url}"`),
  },
  transform(code, id) {
    if (!id.split("?")[0]?.endsWith(".css")) return;
    return { code: squeeze(code), map: null };
  },
} satisfies Plugin;
// Vite puts a page's own sheet (intro.css) before the shared design sheet and both after the scripts. The design sheet
// has to come first, as in the source HTML, or its rules win over the page's.
const designFirst = {
  name: "design-first",
  apply: "build",
  transformIndexHtml: {
    order: "post",
    handler: (html, { path }) => {
      const sheets = html.match(/<link rel="stylesheet"[^>]*>/g) ?? [],
        design = sheets.filter((tag) => tag.includes("/assets/build/dashboard-")),
        font = /<link rel="preload"[^>]*as="font"[^>]*>/.exec(html)?.[0];
      if (design.length !== 1 || !font) throw new Error(`design-first: ${path} has ${design.length} design sheets`);
      for (const tag of sheets) html = html.replace(tag, "");
      return html.replace(font, () => [font, ...design, ...sheets.filter((tag) => !design.includes(tag))].join("\n"));
    },
  },
} satisfies Plugin;
// The overlay and the other modules loaded by a fixed URL (/overlay.js, /hats.js, /upload.js, ...) live in src/served/
// as .js or .ts and are served as plain JavaScript at the site root under the same names (scripts/lib/served.ts).
// Their URLs never change between deploys and OBS's browser keeps running cached code after a reload, so the build
// adds ?v=<hash of the served code> to every reference between them and in public/*.html, and each deploy with new
// overlay code loads fresh modules. The dev server serves them unversioned and uncached, so an edit shows on reload.
const servedDev = {
  name: "served-modules-dev",
  apply: "serve",
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const name = /^\/([\w-]+)\.js(?:\?|$)/.exec(req.url || "")?.[1];
      const modules = servedSources(),
        module = modules.find((m) => m.name === name);
      if (!module) return next();
      try {
        const code = await stripServed(module.file, readFileSync(module.file, "utf8"));
        res.setHeader("Content-Type", "text/javascript");
        res.setHeader("Cache-Control", "no-cache");
        res.end(
          linkServed(
            code,
            modules.map((m) => m.name),
            "",
          ),
        );
      } catch (error) {
        next(error);
      }
    });
  },
} satisfies Plugin;
/** Every .html file under dir, at any depth. */
function htmlFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...htmlFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".html")) out.push(full);
  }
  return out;
}
const servedBuild = {
  name: "served-modules",
  apply: "build",
  async closeBundle() {
    if (this.environment && this.environment.name !== "client") return;
    const out = this.environment ? this.environment.config.build.outDir : "dist";
    if (!existsSync(out)) throw new Error(`served-modules: build output ${out} is missing`);
    const modules = await Promise.all(
      servedSources().map(async ({ name, file }) => ({
        name,
        code: await stripServed(file, readFileSync(file, "utf8")),
      })),
    );
    const names = modules.map((m) => m.name),
      v = servedVersion(modules);
    for (const { name, code } of modules) writeFileSync(join(out, name + ".js"), linkServed(code, names, v));
    const publicHtml = readdirSync("public").filter((f) => f.endsWith(".html"));
    // Every built page (Vite's and public/*.html) gets the version meta, so the runtime loaders use the same ?v=.
    for (const file of htmlFiles(out)) {
      let text = readFileSync(file, "utf8");
      if (publicHtml.includes(basename(file))) text = linkServed(text, names, v);
      writeFileSync(file, injectServedVersion(text, v));
    }
  },
} satisfies Plugin;
// Tap-to-select (src/tap-worker.ts) loads MediaPipe's wasm runtime from this origin at MEDIAPIPE_DIR. The build copies
// only the files the worker loads from node_modules next to the bundles (not checked into git), and the dev server
// serves them from there. The installed package must be the version src/tap-files.ts names.
const MEDIAPIPE_SRC = join("node_modules", "@mediapipe", "tasks-vision");
function mediapipeFiles() {
  const installed: string = JSON.parse(readFileSync(join(MEDIAPIPE_SRC, "package.json"), "utf8")).version;
  if (installed !== MEDIAPIPE_VERSION)
    throw new Error(`mediapipe: node_modules has ${installed}, src/tap-files.ts names ${MEDIAPIPE_VERSION}`);
  return MEDIAPIPE_FILES.map((name) => ({ name, file: join(MEDIAPIPE_SRC, "wasm", name) }));
}
const mediapipe = {
  name: "mediapipe-wasm",
  configureServer(server) {
    const files = mediapipeFiles();
    server.middlewares.use((req, res, next) => {
      const url = (req.url || "").split("?")[0] || "",
        hit = files.find((f) => url === MEDIAPIPE_DIR + "/" + f.name);
      if (!hit) return next();
      res.setHeader("Content-Type", hit.name.endsWith(".wasm") ? "application/wasm" : "text/javascript");
      res.end(readFileSync(hit.file));
    });
  },
  closeBundle() {
    if (this.environment && this.environment.name !== "client") return;
    if (this.meta.watchMode) return;
    const out = join(this.environment ? this.environment.config.build.outDir : "dist", MEDIAPIPE_DIR);
    mkdirSync(out, { recursive: true });
    for (const { name, file } of mediapipeFiles()) copyFileSync(file, join(out, name));
  },
} satisfies Plugin;
// The character sprite sheets are sent as lossless WebP under their .png names (scripts/lib/webp-sheets.ts).
const webpSheets = {
  name: "webp-sheets",
  apply: "build",
  async closeBundle() {
    if (this.environment && this.environment.name !== "client") return;
    const { sheets, before, after } = await convertSheets(
      this.environment ? this.environment.config.build.outDir : "dist",
    );
    console.log(`webp-sheets: ${sheets} sheets, ${before} -> ${after} bytes`);
  },
} satisfies Plugin;

export default defineConfig(({ command, isPreview }) => {
  if (command === "serve" && !isPreview && ensureDevVars(import.meta.dirname))
    console.log("Wrote .dev.vars with random throwaway values: this checkout had none.");
  return {
    // MINI_PERSIST points local DO/KV state at another folder (tests/e2e use .cloudflare/e2e-state so they never share a dev server's state).
    plugins: [
      siteTokens,
      hashedDesign,
      designFirst,
      servedDev,
      servedBuild,
      mediapipe,
      webpSheets,
      cloudflare(process.env.MINI_PERSIST ? { persistState: { path: process.env.MINI_PERSIST } } : {}),
    ],
    // Hashed bundles go to /assets/build/, with the built pages' design sheet (hashed-design), which public/_headers
    // caches for a year; public/assets/ keeps fixed names, which public/_headers caches for a day at most.
    environments: {
      client: {
        build: {
          assetsDir: "assets/build",
          cssMinify: false,
          rollupOptions: {
            input: {
              main: "index.html",
              admin: "admin/index.html",
              dev: "admin/dev/index.html",
              start: "start/index.html",
              onboarding: "start/onboarding/index.html",
              changelog: "changelog/index.html",
              privacy: "privacy/index.html",
              terms: "terms/index.html",
              alternative: "stream-avatars-alternative/index.html",
              intro: "intro/index.html",
            },
          },
        },
      },
    },
    server: { host: "127.0.0.1", port: Number(process.env.MINI_PORT) || 5173, strictPort: true },
    // src/tap-worker.ts is only reached at a tap, after the dev server scanned the pages: listed here, its dependency is
    // bundled at start instead of on the first tap (which would reload the page mid-tap).
    optimizeDeps: { include: ["@mediapipe/tasks-vision"] },
  };
});
