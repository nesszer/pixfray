// The local dev server's secrets. A fresh clone or worktree has no .dev.vars (git ignores it), and without one
// /api/health answers 503, so `bun run dev` (vite.config.ts) writes one with random throwaway values. A file that is
// already there is never read or changed.
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

/** Writes .dev.vars in `root` unless it exists. True when it wrote one. */
export function ensureDevVars(root: string) {
  const secret = () => randomBytes(32).reduce((hex, byte) => hex + byte.toString(16).padStart(2, "0"), "");
  const text = `AUTH_SECRET=${secret()}
INTERNAL_SECRET=${secret()}
TWITCH_CLIENT_ID=local-dev-client-id
TWITCH_CLIENT_SECRET=local-dev-client-secret
`;
  try {
    writeFileSync(join(root, ".dev.vars"), text, { flag: "wx", mode: 0o600 });
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") return false;
    throw error;
  }
}
