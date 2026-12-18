// The app version and git commit this Worker was built from: public text bindings set by cloudflare.config.ts at build
// time (package.json version, `git rev-parse HEAD`). /api/health shows them so a deploy tool can tell what is live.
// A value of the wrong shape is never echoed: it reads as "unknown".
import type { Env } from "./env.ts";

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const COMMIT = /^[0-9a-f]{40}(?:-dirty)?$/;

export type BuildInfo = { version: string; commit: string };

export function buildInfo(env: Pick<Env, "BUILD_VERSION" | "BUILD_COMMIT">): BuildInfo {
  const version = env.BUILD_VERSION,
    commit = env.BUILD_COMMIT;
  return {
    version: typeof version === "string" && SEMVER.test(version) ? version : "unknown",
    commit: typeof commit === "string" && COMMIT.test(commit) ? commit : "unknown",
  };
}
