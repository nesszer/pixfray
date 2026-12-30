// Node tests in tsconfig.node.json load @cloudflare/workers-types ahead of @types/node, so global URL is the
// Workers URL while Node runtime passes its own URL to node:fs/promises readFile().
export {};
type GlobalURL = URL;
declare module "fs/promises" {
  function readFile(path: GlobalURL, options: BufferEncoding): Promise<string>;
}
