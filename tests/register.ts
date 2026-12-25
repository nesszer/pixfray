// Preloaded into every test process (package.json test:unit:run): a compile cache under node_modules/.cache that later
// runs reuse, and the stub for the Workers-only "cloudflare:workers" module.
import { readdirSync, rmSync } from "node:fs";
import { enableCompileCache, registerHooks } from "node:module";
import path from "node:path";
import { resolve } from "./cloudflare-test-loader.ts";

const cache = path.join(import.meta.dirname, "..", "node_modules", ".cache", "node-compile-cache");
// Tests import files from fresh temp folders, which adds some entries every run: start over before they pile up.
try {
  if (readdirSync(cache, { recursive: true }).length > 3000) rmSync(cache, { recursive: true, force: true });
} catch {
  // no cache yet, or another test process is writing or clearing it: a later run clears it
}
enableCompileCache(cache);
process.env["NODE_COMPILE_CACHE"] ??= cache; // the node processes that tests start share it
registerHooks({ resolve });
