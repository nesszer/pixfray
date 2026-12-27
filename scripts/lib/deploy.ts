// The pure parts of scripts/deploy.ts (the local deploy wrapper, docs/LIVE_FIX.md "How releases work today"): its
// arguments, the dirty-tree rule, the version tag, reading `bunx cf` JSON, finding a live version's commit and the
// ancestry decision. tests/deploy.test.ts covers them. Git runs only through the `Git` function a caller passes in.

export type Mode = "test" | "production";
export type DeployOpts = { mode: Mode; force: boolean; dryRun: boolean; message: string; profile: string };

const USAGE = "usage: node scripts/deploy.ts [--mode test] [--force] [--dry-run] [--message M] [--profile P]";

/** The wrapper's flags. The Cloudflare profile is --profile, else CF_PROFILE, else `ness`. */
export function parseDeployArgs(argv: string[], env: Record<string, string | undefined> = {}): DeployOpts {
  const opts: DeployOpts = { mode: "production", force: false, dryRun: false, message: "", profile: "" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--force") opts.force = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--mode" || a === "--message" || a === "--profile") {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) throw new Error(`${a} needs a value\n${USAGE}`);
      if (a === "--mode") {
        if (value !== "test" && value !== "production") throw new Error(`--mode is test or production\n${USAGE}`);
        opts.mode = value;
      } else if (a === "--message") opts.message = value;
      else opts.profile = value;
    } else throw new Error(`unknown argument ${a}\n${USAGE}`);
  }
  opts.profile ||= env.CF_PROFILE || "ness";
  if (!/^[\w.-]+$/.test(opts.profile)) throw new Error("--profile is a profile name (letters, digits, . _ -)");
  return opts;
}

/** The files that make the tree unfit to deploy, from `git status --porcelain` (tracked changes and untracked
 *  files that are not git-ignored, since both would reach the build). Ignored files never show there. */
export function dirtyFiles(porcelain: string): string[] {
  return porcelain
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      const path = line.slice(3);
      return /[RC]/.test(line.slice(0, 2)) ? path.replace(/^.* -> /, "") : path;
    });
}

/** Production deploys only once the release cut has rolled every changes/ fragment into a version (docs/LIVE_FIX.md
 *  "Versions"); "" when it may. Staging rehearsals run from branches, which carry fragments, so test never refuses.
 *  The full deploy and `rollout start` both check it (localRefusal); --force doesn't override it. */
export function fragmentRefusal(mode: Mode, pending: string[]): string {
  if (mode !== "production" || !pending.length) return "";
  return (
    `refusing: changes/ still has ${pending.length} fragment(s) (${pending.join(", ")}); ` +
    "run the release cut first (bun run release:cut, merge that PR), then deploy from main"
  );
}

/** The checks on the checkout alone, before any network call: a dirty tree (`git status --porcelain`), then pending
 *  fragments on production. "" when the deploy may go on; --force overrides neither. `pending` lists changes/ and throws
 *  on an odd entry, so it runs on production only: staging carries fragments and never refuses because of them. */
export function localRefusal(mode: Mode, porcelain: string, pending: () => string[]): string {
  const dirty = dirtyFiles(porcelain);
  if (dirty.length) return `refusing: the tree has changes that would reach the build:\n  ${dirty.join("\n  ")}`;
  return fragmentRefusal(mode, mode === "production" ? pending() : []);
}

/** Runs a command with extra environment and a time limit; status null when it timed out or couldn't start. */
export type Runner = (
  cmd: string,
  args: string[],
  o: { env: Record<string, string | undefined>; timeoutMs: number },
) => { status: number | null };

export const FETCH_TIMEOUT_MS = 30_000;

/** `git fetch --quiet origin` that can't wait on a prompt: git asks for credentials on /dev/tty, not stdin, so
 *  GIT_TERMINAL_PROMPT=0 (and GCM_INTERACTIVE=never for Git Credential Manager) makes it fail instead, and the time
 *  limit stops an SSH passphrase prompt or a stalled network. true when the fetch worked. */
export function fetchOrigin(run: Runner, env: Record<string, string | undefined>): boolean {
  const quiet = { ...env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
  return run("git", ["fetch", "--quiet", "origin"], { env: quiet, timeoutMs: FETCH_TIMEOUT_MS }).status === 0;
}

/** The version tag: `main-<sha7>` for a commit on origin/main, else `branch-<sha7>`; within release.ts's 25 chars. */
export function deployTag(sha: string, onMain: boolean): string {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("not a commit sha: " + sha);
  return (onMain ? "main-" : "branch-") + sha.slice(0, 7);
}

/** The default version message, in the shape earlier deploys used ("staging: main 45dcb99 (0.18.14)"). */
export function defaultMessage(mode: Mode, tag: string, version: string): string {
  return `${mode === "test" ? "staging" : "production"}: ${tag.replace("-", " ")} (${version})`;
}

/** Why production refuses this commit ("" when it may deploy): production deploys from main (docs/DEVELOPMENT.md). */
export function branchRefusal(mode: Mode, onMain: boolean, force: boolean): string {
  if (mode !== "production" || onMain || force) return "";
  return "refusing: production deploys commits on origin/main only (merge the PR first, or --force for a hotfix)";
}

/** The `bunx cf` arguments for the deploy. Never --secrets-file: the Worker keeps its secrets. */
export function deployArgs(opts: Pick<DeployOpts, "mode" | "profile">, tag: string, message: string): string[] {
  return [
    "cf",
    "--profile",
    opts.profile,
    "deploy",
    ...(opts.mode === "test" ? ["--mode", "test"] : []),
    "--tag",
    tag,
    "--message",
    message,
  ];
}

export type LiveSplit = { versionId: string; percentage: number };
export type LiveDeployment = { id: string; message: string; versions: LiveSplit[] };

export type Json = Record<string, unknown>;
export const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
export const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** The newest deployment from `bunx cf workers deployments list --worker <name> --per-page 1` output:
 *  `{deployments:[{id, annotations:{"workers/message"}, versions:[{version_id, percentage}], created_on}]}`.
 *  null when the Worker has no deployment; throws on any other shape. */
export function parseDeployments(output: string): LiveDeployment | null {
  const data: unknown = JSON.parse(output);
  const list = isObject(data) ? data.deployments : undefined;
  if (!Array.isArray(list)) throw new Error("deployments list: no deployments array");
  const d: unknown = list[0];
  if (d === undefined) return null;
  if (!isObject(d) || !Array.isArray(d.versions)) throw new Error("deployments list: unreadable deployment");
  const versions = d.versions.map((v: unknown) => {
    if (!isObject(v) || typeof v.version_id !== "string" || typeof v.percentage !== "number")
      throw new Error("deployments list: unreadable version split");
    return { versionId: v.version_id, percentage: v.percentage };
  });
  const annotations = isObject(d.annotations) ? d.annotations : {};
  return { id: text(d.id), message: text(annotations["workers/message"]), versions };
}

export type VersionInfo = { id: string; commit: string; tag: string; message: string };

/** What `bunx cf workers versions get <id> --worker-id <name>` says about a version: its BUILD_COMMIT text binding
 *  (`env.BUILD_COMMIT = {type:"plain_text", text}`, or the `bindings` list form) and its tag and message
 *  annotations. commit is "" when the version has none (deploys before the binding existed). */
export function parseVersion(output: string): VersionInfo {
  const data: unknown = JSON.parse(output);
  if (!isObject(data) || typeof data.id !== "string") throw new Error("versions get: unreadable version");
  const env = isObject(data.env) ? data.env : {};
  const fromEnv = isObject(env.BUILD_COMMIT) ? text(env.BUILD_COMMIT.text) : "";
  const fromList = Array.isArray(data.bindings)
    ? text(data.bindings.find((b: unknown) => isObject(b) && b.name === "BUILD_COMMIT")?.text)
    : "";
  const annotations = isObject(data.annotations) ? data.annotations : {};
  return {
    id: data.id,
    commit: fromEnv || fromList,
    tag: text(annotations["workers/tag"]),
    message: text(annotations["workers/message"]),
  };
}

/** The short sha in a tag this wrapper (or an earlier hand deploy) wrote: `main-<sha7>` or `branch-<sha7>`. */
export function shaFromTag(tag: string): string {
  return /^(?:main|branch)-([0-9a-f]{7,40})$/.exec(tag)?.[1] || "";
}

const FULL = /^[0-9a-f]{40}(?:-dirty)?$/;

/** A Git runner: exit status and stdout of `git <args>` in the repo. */
export type Git = (args: string[]) => { status: number | null; stdout: string };

/** The full sha of the commit named by a version's `main-`/`branch-` tag, when git knows it; else "". Versions
 *  deployed before the BUILD_COMMIT binding carry only the tag. The deploy guard (liveCommit) and `rollout status`
 *  and `check` (versionLine) both read it here. */
export function commitFromTag(tag: string, git: Git): string {
  const short = shaFromTag(tag);
  if (!short) return "";
  const r = git(["rev-parse", "--verify", "--quiet", short + "^{commit}"]);
  const sha = r.stdout.trim();
  return r.status === 0 && /^[0-9a-f]{40}$/.test(sha) ? sha : "";
}

/** A live version's cloudflare.config.ts at its commit; null when the sha is not plain hex, so it never reaches git. */
export function liveConfigAt(sha: string, git: Git): ReturnType<Git> | null {
  if (!/^[0-9a-f]{7,40}$/.test(sha)) return null;
  return git(["show", `${sha}:cloudflare.config.ts`]);
}

export type LiveCommit = {
  versionId: string;
  percentage: number;
  message: string;
  /** a 40-char sha, maybe with -dirty, or "" when unknown */
  commit: string;
  /** where the commit came from */
  source: "binding" | "health" | "tag" | "unknown";
};

/** A live version's commit: its BUILD_COMMIT binding; else, for a version serving all traffic, the commit
 *  /api/health reports; else the sha in its `main-`/`branch-` tag when git knows it (deploys before this change);
 *  else unknown. */
export function liveCommit(split: LiveSplit, version: VersionInfo, healthCommit: string, git: Git): LiveCommit {
  const base = { versionId: split.versionId, percentage: split.percentage, message: version.message };
  if (FULL.test(version.commit)) return { ...base, commit: version.commit, source: "binding" };
  if (split.percentage === 100 && FULL.test(healthCommit)) return { ...base, commit: healthCommit, source: "health" };
  const fromTag = commitFromTag(version.tag, git);
  if (fromTag) return { ...base, commit: fromTag, source: "tag" };
  return { ...base, commit: "", source: "unknown" };
}

export type Ancestry = { ancestor: boolean; undone: string[] };

/** Whether `live` is an ancestor of `head`, and the commits deploying `head` would undo (`git log --oneline
 *  head..live`). An unknown commit, an object git doesn't have and a `-dirty` build all count as not an ancestor. */
export function ancestry(git: Git, live: string, head: string): Ancestry {
  if (!/^[0-9a-f]{40}$/.test(live)) return { ancestor: false, undone: [] };
  const r = git(["merge-base", "--is-ancestor", live, head]);
  if (r.status === 0) return { ancestor: true, undone: [] };
  const log = git(["log", "--oneline", `${head}..${live}`]);
  return { ancestor: false, undone: log.status === 0 ? log.stdout.split("\n").filter(Boolean) : [] };
}

export type Decision = { go: boolean; lines: string[] };

/** The guard: go when every live version's commit is an ancestor of HEAD; otherwise refuse, naming each bad
 *  version, its commit and what would be undone, unless --force (then go with the same lines as a warning). */
export function decide(live: Array<LiveCommit & Ancestry>, head: string, force: boolean): Decision {
  const bad = live.filter((v) => !v.ancestor);
  if (!bad.length) return { go: true, lines: [] };
  const lines = bad.flatMap((v) => {
    const what = v.commit
      ? v.commit.endsWith("-dirty")
        ? `was built from ${v.commit} (a tree with local changes)`
        : `runs ${v.commit}, which is not an ancestor of HEAD ${head}`
      : "runs an unknown commit (no BUILD_COMMIT binding, health commit or main-/branch- tag)";
    return [
      `live version ${v.versionId} (${v.percentage}%, message "${v.message}") ${what}`,
      ...(v.undone.length ? ["  deploying would undo:", ...v.undone.map((c) => "    " + c)] : []),
    ];
  });
  lines.push(
    force
      ? "--force: deploying anyway"
      : "refusing to deploy; read the lines above, then rerun with --force if replacing it is intended",
  );
  return { go: force, lines };
}
