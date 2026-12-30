// Node tests in tsconfig.node.json load @cloudflare/workers-types ahead of @types/node, so global URL is the
// Workers URL while Node runtime passes its own URL to node:fs/promises readFile().
// This bridge lets readFile(new URL(...), "utf8") typecheck in those tests without weakening either URL type.
export {};

type GlobalURL = URL;

declare module "fs/promises" {
  function readFile(path: GlobalURL, options: BufferEncoding): Promise<string>;
}
