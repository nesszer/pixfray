import type { TestContext } from "node:test";

/** A caches.default kept in a Map by URL, installed as the global for one test. */
export function fakeCaches(t: TestContext, { broken = false } = {}) {
  const stored = new Map<string, Response>();
  const cache = {
    match: async (key: Request) => (broken ? Promise.reject(new Error("cache down")) : stored.get(key.url)?.clone()),
    put: async (key: Request, r: Response) => {
      if (broken) throw new Error("cache down");
      stored.set(key.url, r);
    },
  };
  Object.defineProperty(globalThis, "caches", { value: { default: cache }, configurable: true });
  t.after(() => Reflect.deleteProperty(globalThis, "caches"));
  return stored;
}
