// Local deploy wrapper around `bunx cf` (docs/LIVE_FIX.md "How releases work today"):
//   node scripts/deploy.ts [--mode test] [--force] [--dry-run] [--message M] [--profile P]
//   node scripts/deploy.ts rollout start [--percent 10] | status | check | step --percent N | promote | rollback
// The full deploy refuses a dirty tree and, on production, pending changes/ fragments; tags the version
// `main-<sha7>` (or `branch-<sha7>`); and refuses when a live version's commit is not an ancestor of HEAD, so a
// deploy never silently undoes another session's work; --force overrides that and the production-from-main rule,
// never the dirty tree or the fragments. After the deploy it names any deploy that landed during the build. `rollout`
// runs the same checks, then uploads a version without deploying it and moves traffic in steps (scripts/lib/rollout.ts
// plans each split, shared with scripts/release.ts), refusing when the deployment it planned from changed meanwhile.
// It never passes --secrets-file and deploys only with the cf CLI. Worker names and origins come
// from site.config.js; pure helpers live in scripts/lib/deploy.ts and scripts/lib/rollout.ts.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { readFileSync } from "node:fs";
import site from "../site.config.js";
import { pendingFragments } from "./lib/changes.ts";
import { cfEnv, runAsync } from "./lib/cf.ts";
import { overrideHeader } from "./lib/prod-check.ts";
import {
  ancestry,
  branchRefusal,
  decide,
  defaultMessage,
  deployArgs,
  deployTag,
  fetchOrigin,
  liveCommit,
  localRefusal,
  parseDeployArgs,
  parseDeployments,
  parseVersion,
  type DeployOpts,
  type Git,
  type Runner,
} from "./lib/deploy.ts";
import {
  changedSince,
  checkFailureHint,
  type CfRunner,
  deploymentsListArgs,
  describe,
  findVersionByTag,
  guardChanged,
  isSplit,
  lifecycleFailure,
  lifecycleRefusal,
  mainVersion,
  missingSecrets,
  nextCommands,
  ourDeploymentId,
  parseDeploymentList,
  parseRolloutArgs,
  parseRolloutVersion,
  parseVersionList,
  planDeploy,
  planRollback,
  raceAfterCreate,
  readDeployments,
  replacedBy,
  rollbackRefusal,
  shown,
  soakLeft,
  splitArgs,
  splitRefusal,
  splitRoles,
  unverifiedCreate,
  uploadArgs,
  versionLine,
  type Deployment,
  type RolloutOpts,
  type RolloutVersion,
} from "./lib/rollout.ts";

const root = path.resolve(import.meta.dirname, "..");
const run = (cmd: string, args: string[], env?: NodeJS.ProcessEnv, timeout?: number) => {
  const r = spawnSync(cmd, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env, timeout });
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
};
const git: Git = (args) => run("git", args);
const runLimited: Runner = (cmd, args, o) => run(cmd, args, o.env, o.timeoutMs);
function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
// `bunx cf ...` JSON output; its stderr is passed on only on failure (cf prints no tokens there).
function cfJson(args: string[], env?: NodeJS.ProcessEnv): string {
  const r = run("bunx", ["cf", ...args], env);
  if (r.status !== 0) fail(`bunx cf ${args.join(" ")} failed (${r.status}):\n${r.stderr.trim()}`);
  return r.stdout;
}

/** One /api/health read: its commit and the server's Date header ("" when unreadable). `headers` pins a version. */
async function healthRead(
  origin: string,
  headers: Record<string, string> = {},
): Promise<{ commit: string; date: string }> {
  try {
    const r = await fetch(origin + "/api/health", { headers, signal: AbortSignal.timeout(10_000) });
    const body: unknown = await r.json();
    const commit =
      typeof body === "object" && body && "commit" in body && typeof body.commit === "string" ? body.commit : "";
    // Cloudflare always sends Date; the local clock stands in only for an answer without one.
    return { commit, date: r.headers.get("date") ?? new Date(Date.now()).toUTCString() };
  } catch {
    return { commit: "", date: "" };
  }
}

/** Reads /api/health with `headers` until it reports `commit` 3 times in a row. Exits 1 at once when that takes over 60 s. */
async function settle(origin: string, commit: string, headers: Record<string, string>, label: string): Promise<void> {
  const until = Date.now() + 60_000;
  let run = 0;
  for (;;) {
    const now = await healthRead(origin, headers);
    run = now.commit === commit ? run + 1 : 0;
    if (run >= 3) return;
    if (Date.now() > until)
      fail(
        `${label} did not report ${commit} 3 times in a row within 60 s (last answer: ${now.commit || "no commit"})`,
      );
    await new Promise((resolve) => setTimeout(resolve, run ? 1000 : 3000));
  }
}

async function healthCommit(origin: string): Promise<string> {
  try {
    const r = await fetch(origin + "/api/health", { signal: AbortSignal.timeout(10_000) });
    const body: unknown = await r.json();
    return typeof body === "object" && body && "commit" in body && typeof body.commit === "string" ? body.commit : "";
  } catch {
    return "";
  }
}

// Read /api/health until it reports `commit` `streak` times in a row (up to 60 s). A traffic change reaches every
// Cloudflare location within seconds, not at once: on staging the first matching read after a promote was followed
// by an old one, so the rollout steps ask for 10 in a row.
async function waitForHealth(origin: string, commit: string, version: string, streak = 1) {
  const until = Date.now() + 60_000;
  let run = 0;
  for (;;) {
    const now = await healthCommit(origin);
    run = now === commit ? run + 1 : 0;
    if (run >= streak) {
      console.log(
        `${origin}/api/health reports ${commit} (${version})${streak > 1 ? `, ${streak} reads in a row` : ""}`,
      );
      return;
    }
    if (Date.now() > until) fail(`${origin}/api/health still reports ${now || "no commit"} after 60 s, not ${commit}`);
    await new Promise((resolve) => setTimeout(resolve, run ? 1000 : 3000));
  }
}

/** The checks every deploy and `rollout start` run first (docs/LIVE_FIX.md "The deploy wrapper" 1 to 4); exits on
 *  a refusal. */
async function guard(opts: DeployOpts) {
  const worker = site.workers[opts.mode],
    origin = site.origins[opts.mode];
  const label = opts.mode === "test" ? "staging" : "production";

  // 1. a clean tree (tracked changes and untracked files that are not ignored would both reach the build), and on
  // production no pending changes/ fragment, so production always runs a cut version
  const local = localRefusal(
    opts.mode,
    git(["status", "--porcelain"]).stdout,
    pendingFragments(path.join(root, "changes")),
  );
  if (local) fail(local);

  // 2. HEAD and its tag
  // A failed fetch (offline, no access) leaves local refs: a stale origin/main can only make the guard stricter
  // (production refuses, staging tags branch-, a live commit git lacks refuses), so it warns and goes on.
  // The fetch can't wait on a credential prompt and gives up after 30 s (fetchOrigin).
  if (!fetchOrigin(runLimited, process.env))
    console.warn("warning: git fetch origin failed; using local refs (origin/main and commits may be stale)");
  const head = git(["rev-parse", "HEAD"]).stdout.trim();
  const onMain = git(["merge-base", "--is-ancestor", "HEAD", "origin/main"]).status === 0;
  const tag = deployTag(head, onMain);
  const version: string = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
  const message = opts.message || defaultMessage(opts.mode, tag, version);
  const notMain = branchRefusal(opts.mode, onMain, opts.force);
  if (notMain) fail(notMain);
  console.log(`${label} ${worker}: HEAD ${head} (${version}), tag ${tag}`);

  // 3. what is live, per version in the current deployment
  const profile = ["--profile", opts.profile];
  const deployment = parseDeployments(
    cfJson([...profile, "workers", "deployments", "list", "--worker", worker, "--per-page", "1"]),
  );
  const health = await healthCommit(origin);
  const live = (deployment?.versions || []).map((split) => {
    const info = parseVersion(
      cfJson([...profile, "workers", "versions", "get", split.versionId, "--worker-id", worker]),
    );
    const commit = liveCommit(split, info, health, git);
    return { ...commit, ...ancestry(git, commit.commit, head) }; // a -dirty build is never an ancestor
  });
  if (!deployment) console.log("no live deployment yet");
  for (const v of live)
    console.log(
      `live ${v.versionId} ${v.percentage}%: ${v.commit || "unknown commit"} (from ${v.source}), "${v.message}"`,
    );

  // 4. the guard
  const decision = decide(live, head, opts.force);
  for (const line of decision.lines) (decision.go ? console.warn : console.error)(line);
  if (!decision.go) process.exit(1);
  return { worker, origin, head, tag, version, message, deployment, live };
}

async function fullDeploy(opts: DeployOpts) {
  const g = await guard(opts);
  // 5. deploy
  const args = deployArgs(opts, g.tag, g.message);
  if (opts.dryRun) {
    console.log(`dry run: would run ${shown(args)}`);
    process.exit(0);
  }
  const deployed = spawnSync("bunx", args, { cwd: root, stdio: "inherit" });
  if (deployed.status !== 0) fail(`bunx cf deploy failed (${deployed.status})`);
  // 6. wait for the site to report HEAD
  await waitForHealth(g.origin, g.head, g.version);
  // 7. `cf deploy` builds and deploys in one command, so the guard can't re-check right before the deploy. A deploy
  // that landed during the build was replaced by this one: name it instead of letting it vanish.
  const worker = site.workers[opts.mode];
  const after = parseDeploymentList(
    cfJson(["--profile", opts.profile, "workers", "deployments", "list", "--worker", worker, "--per-page", "10"]),
  );
  const replaced = replacedBy(g.deployment?.id, after);
  if (replaced.length) fail(replaced.join("\n"));
}

async function rollout(r: RolloutOpts) {
  const opts = r.deploy,
    worker = site.workers[opts.mode],
    origin = site.origins[opts.mode],
    profile = ["--profile", opts.profile];
  const label = opts.mode === "test" ? "staging" : "production";
  const deployments = (): Deployment[] =>
    parseDeploymentList(cfJson(deploymentsListArgs(opts.profile, worker), cfEnv()));
  const cfRead: CfRunner = (args) => run("bunx", ["cf", ...args], cfEnv());
  const versionOf = (id: string): RolloutVersion =>
    parseRolloutVersion(cfJson([...profile, "workers", "versions", "get", id, "--worker-id", worker], cfEnv()));
  const say = (v: RolloutVersion, share: number | string) => console.log(versionLine(v, share, git));
  // The versions are read at the same time (one cf call each); the answers keep the order of `ids`.
  const versionsOf = async (ids: string[]): Promise<RolloutVersion[]> => {
    const distinct = [...new Set(ids)];
    const calls = distinct.map((id) => [...profile, "workers", "versions", "get", id, "--worker-id", worker]);
    const answers = await Promise.all(
      calls.map((args) => runAsync("bunx", ["cf", ...args], { cwd: root, env: cfEnv() })),
    );
    const byId = new Map<string, RolloutVersion>();
    distinct.forEach((id, i) => {
      const a = answers[i];
      if (!a || a.status !== 0)
        fail(`bunx cf ${(calls[i] ?? []).join(" ")} failed (${a?.status}):\n${(a?.stderr || "").trim()}`);
      try {
        byId.set(id, parseRolloutVersion(a.stdout));
      } catch (error) {
        fail(`bunx cf workers versions get ${id} printed no version: ${String(error)}`);
      }
    });
    return ids.map((id) => {
      const v = byId.get(id);
      if (!v) fail(`no version read for ${id}`);
      return v;
    });
  };
  // Move traffic, or print what would move on --dry-run. `seen` is the deployment the plan came from: when the
  // newest deployment is another one now, traffic doesn't move (changedSince), and when one moved in between the two
  // calls, the create still took it off traffic, so the list is read again after it (raceAfterCreate).
  const split = (versions: { version_id: string; percentage: number }[], message: string, seen: Deployment) => {
    const args = splitArgs(opts.profile, worker, versions, message);
    if (opts.dryRun) {
      console.log(`dry run: would run ${shown(args)}`);
      process.exit(0);
    }
    const changed = changedSince(seen.id, deployments());
    if (changed) fail(changed);
    const out = cfJson(args.slice(1));
    const printed = /"id"\s*:\s*"([^"]+)"/.exec(out)?.[1];
    // The create is the one-way step, so it is reported before anything that can still fail: `step`, `promote` and
    // `rollback` replan from the newest deployment, and a run that ends in a plain "deployments list failed" after
    // the split landed reads as one that moved nothing - rerunning it moves traffic a second time.
    console.log(`${label} ${worker}: deployment ${printed || "cf printed no id"}: ${describe(versions)}`);
    // The after-image is read without cfJson's exit (readDeployments, scripts/lib/rollout.ts): its failure is a
    // report about a create that landed, not a command that did nothing.
    const again = () => readDeployments(cfRead, opts.profile, worker);
    // the new deployment's id: what cf printed, else the single entry newer than `seen` carrying exactly this split
    // under exactly this message. "?" when the list can't pick ours out - naming the newest entry would name
    // another session's deployment as ours (ourDeploymentId). The re-read raceAfterCreate does can still name it, so
    // `named` keeps whatever a list did pin down and the run says which entry was ours.
    let named = "";
    const namedOn = (list: Deployment[]) => {
      const found = ourDeploymentId(printed, versions, message, seen.id, list);
      if (found !== "?") named = found;
      return found;
    };
    const after = again();
    if (!after) fail(unverifiedCreate(printed, versions));
    const id = namedOn(after);
    if (id !== (printed || "?")) console.log(`  the deployments list names this create ${id}`);
    // The create has no expected-deployment precondition, so the check above can shrink the race window but not close
    // it: name what landed inside it (scripts/lib/rollout.ts, raceAfterCreate), reading the list once more and naming
    // our entry on it before reporting the split missing.
    const raced = raceAfterCreate(
      seen.id,
      id,
      after,
      { mode: opts.mode, profile: opts.profile, worker },
      again,
      namedOn,
    );
    if (raced) fail(raced);
    else if (named && named !== id) console.log(`  the deployments list names this create ${named}`);
  };
  // the roles and the versions they were read from, so promote need not read the list or a version again
  const rolesOf = async (list: Deployment[]) => {
    const latest = list[0];
    const versions = await versionsOf((latest?.versions || []).map((v) => v.version_id));
    const roles = splitRoles(latest, Object.fromEntries(versions.map((v) => [v.id, v.createdOn])));
    return { roles, versions };
  };

  if (r.action === "start") {
    const g = await guard(opts); // includes the pending-fragment refusal on production
    const list = deployments();
    const latest = list[0];
    if (!latest) fail("refusing: no live deployment; the first deploy is the full one: node scripts/deploy.ts");
    // the guard checked live commits against g.deployment; plan only from that same deployment
    const refusals = [guardChanged(g.deployment?.id, list) || splitRefusal(latest)];
    // the version serving all traffic now (a split was refused above); its commit's config is the one to compare
    const liveSha = (g.live[0]?.commit || "").replace(/-dirty$/, "");
    const liveConfig = liveSha ? git(["show", `${liveSha}:cloudflare.config.ts`]) : null;
    refusals.push(
      lifecycleRefusal(
        liveConfig && liveConfig.status === 0 ? liveConfig.stdout : null,
        readFileSync(path.join(root, "cloudflare.config.ts"), "utf8"),
      ),
    );
    const refused = refusals.filter(Boolean);
    if (refused.length) fail(refused.join("\n"));
    const message = g.message + ` (rollout ${r.percent}%)`;
    const upload = uploadArgs(opts, g.tag, message);
    if (opts.dryRun) {
      console.log(`dry run: would run ${shown(upload)}`);
      console.log(
        `dry run: then send ${r.percent}% to the new version, ${100 - r.percent}% to ${g.live[0]?.versionId}`,
      );
      process.exit(0);
    }
    // stdout (the build) streams; stderr is kept to tell a Durable Object lifecycle refusal from other failures
    const up = spawnSync("bunx", upload, { cwd: root, stdio: ["ignore", "inherit", "pipe"], encoding: "utf8" });
    if (up.stderr) process.stderr.write(up.stderr);
    if (up.status !== 0)
      fail(lifecycleFailure(up.stderr || "") || `bunx cf workers versions create failed (${up.status})`);
    const versions = parseVersionList(
      cfJson([...profile, "workers", "versions", "list", "--worker-id", worker, "--per-page", "10"]),
    );
    const id = findVersionByTag(versions, g.tag);
    if (!id) fail(`uploaded version with tag ${g.tag} not found in the versions list; traffic was not moved`);
    const info = versionOf(id);
    const missing = missingSecrets(info.detail);
    if (missing.length) fail(`new version ${id} is missing secrets ${missing.join(", ")}; traffic was not moved`);
    if (info.commit !== g.head)
      fail(`new version ${id} reports commit ${info.commit}, not HEAD ${g.head}; traffic was not moved`);
    console.log(`uploaded ${id} (tag ${g.tag}, ${info.commit}); secrets present`);
    split(planDeploy(list, id, r.percent).versions, message, latest);
    for (const line of nextCommands(opts.mode, "split", id, origin)) console.log(line);
    return;
  }

  const list = deployments();
  const latest = list[0];
  if (!latest) fail(`${label} ${worker} has no deployment`);

  if (r.action === "status" || r.action === "check") {
    console.log(`${label} ${worker}: deployment ${latest.id}, ${latest.created_on}, "${latest.message}"`);
    const live = latest.versions || [];
    const infos = (await versionsOf(live.map((v) => v.version_id))).map((info, i) => ({
      share: live[i]?.percentage ?? "?",
      info,
    }));
    for (const { info, share } of infos) say(info, share);
    const roles = splitRoles(latest, Object.fromEntries(infos.map(({ info }) => [info.id, info.createdOn])));
    if (roles) console.log(`  rolling out ${roles.next}, previous ${roles.old}`);
    else if (isSplit(latest)) console.log("  a split this tool didn't plan (not two versions)");
    if (r.action === "status") {
      const state = roles ? "split" : "promoted";
      for (const line of nextCommands(opts.mode, state, roles?.next || mainOf(latest), origin, list)) console.log(line);
      return;
    }
    // --soak: wait until the newest deployment has served that long, and until every live version with a commit
    // reports it on its own URL; then the deployment list must still be the same one (a newer one moves traffic too).
    if (r.soak !== null) {
      const pinned = infos.filter(({ info }) => /^[0-9a-f]{40}$/.test(info.commit));
      const first = await healthRead(origin);
      const left = soakLeft(r.soak, latest.created_on, first.date);
      console.log(`soak: waiting ${Math.ceil(left / 1000)} s until deployment ${latest.id} has served ${r.soak} s`);
      await Promise.all([
        new Promise((resolve) => setTimeout(resolve, left)),
        ...pinned.map(({ info }) =>
          settle(
            origin,
            info.commit,
            { "Cloudflare-Workers-Version-Overrides": overrideHeader(worker, info.id) },
            info.id,
          ),
        ),
      ]);
      const after = readDeployments(cfRead, opts.profile, worker);
      if (!after) fail("the deployments list could not be read after the soak; run check again");
      if (after[0]?.id !== latest.id)
        fail(
          `the newest deployment changed during the soak (${latest.id} is now ${after[0]?.id || "none"}); run check again`,
        );
    }
    // check: the smoke test pinned to each live version, then Workers Logs errors for the new one; reads only.
    // They run at the same time; their output is printed afterwards, in the same order as before.
    const smokeRuns = infos.map(({ info }) => {
      const expect = /^[0-9a-f]{40}$/.test(info.commit)
        ? ["--expect-commit", info.commit, ...(info.version ? ["--expect-version", info.version] : [])]
        : ["--no-expect"];
      return { id: info.id, args: ["tests/prod-check.ts", ...expect, "--version-id", info.id] };
    });
    const watched = roles?.next || mainOf(latest);
    const logArgs = [
      "scripts/logs.ts",
      ...(opts.mode === "test" ? ["--mode", "test"] : []),
      "--profile",
      opts.profile,
      "--version",
      watched,
      "--errors",
      "--hours",
      String(r.hours),
    ];
    const [smokes, logs] = await Promise.all([
      Promise.all(
        smokeRuns.map(async (s) => ({
          ...s,
          result: await runAsync("node", s.args, {
            cwd: root,
            env: { ...process.env, MINI_BASE_URL: origin },
          }),
        })),
      ),
      runAsync("node", logArgs, { cwd: root, env: process.env }),
    ]);
    let failed = 0;
    for (const smoke of smokes) {
      console.log(`\n== smoke test pinned to ${smoke.id}: node ${smoke.args.join(" ")}`);
      process.stdout.write(smoke.result.stdout);
      process.stderr.write(smoke.result.stderr);
      if (smoke.result.status !== 0) failed++;
    }
    console.log(`\n== Workers Logs errors for ${watched}: node ${logArgs.join(" ")}`);
    if (logs.status !== 0) {
      console.error(logs.stderr.trim());
      failed++;
    } else {
      const lines = logs.stdout.split("\n").filter(Boolean);
      for (const line of lines) console.log("  " + line);
      console.log(`  ${lines.length} error line(s) in the last ${r.hours} h`);
      if (lines.length) failed++;
    }
    if (failed) fail(`\nrollout check: ${failed} problem(s); ${checkFailureHint(opts.mode, list)}`);
    console.log("\nrollout check: smoke tests pass on every live version and the new version logged no errors");
    return;
  }

  if (r.action === "step" || r.action === "promote") {
    const { roles, versions } = await rolesOf(list);
    if (!roles) fail(`refusing: no rollout split is active (${describe(latest.versions || [])}); start one first`);
    // promote's commit check uses the version read above, so nothing can fail between the split and the health wait
    const info = versions.find((v) => v.id === roles.next);
    if (r.action === "promote" && !info) fail(`no version read for ${roles.next}`);
    const share = r.action === "promote" ? 100 : r.percent;
    const plan = planDeploy(list, roles.next, share);
    split(plan.versions, opts.message || `rollout ${r.action}: ${roles.next} ${share}%`, latest);
    if (r.action === "step") {
      for (const line of nextCommands(opts.mode, "split", roles.next, origin)) console.log(line);
      return;
    }
    if (info && /^[0-9a-f]{40}$/.test(info.commit)) await waitForHealth(origin, info.commit, info.version, 10);
    for (const line of nextCommands(opts.mode, "promoted", roles.next, origin)) console.log(line);
    return;
  }

  // rollback: 100% back on the previous version; uploads nothing and builds nothing
  const plan = planRollback(list, r.version || undefined);
  if (!plan.target) fail("no earlier version to roll back to; pass --version <uuid>");
  console.log(`${label} ${worker}: rollback from ${describe(latest.versions || [])} to ${plan.target} 100%`);
  const serving = latest.versions || [];
  const read = await versionsOf([plan.target, ...serving.map((v) => v.version_id)]);
  const info = read[0];
  if (!info) fail(`no version read for ${plan.target}`);
  console.log(`  serving (deployment ${latest.id}, "${latest.message}"):`);
  serving.forEach((v, i) => {
    const s = read[i + 1];
    if (!s) fail(`no version read for ${v.version_id}`);
    say(s, v.percentage);
    console.log(`    message "${s.message}"`);
  });
  console.log("  rolling back to:");
  say(info, 100);
  console.log(`    message "${info.message}"`);
  const refused = rollbackRefusal(list, r.version, opts.force);
  if (refused) fail(refused);
  const missing = missingSecrets(info.detail);
  if (missing.length)
    fail(`rollback target ${plan.target} is missing secrets ${missing.join(", ")}; traffic was not moved`);
  split([{ version_id: plan.target, percentage: 100 }], opts.message || `rollout rollback to ${plan.target}`, latest);
  if (/^[0-9a-f]{40}$/.test(info.commit)) await waitForHealth(origin, info.commit, info.version, 10);
  for (const line of nextCommands(opts.mode, "rolled-back", plan.target, origin)) console.log(line);
}

const mainOf = (d: Deployment) => mainVersion(d) || "";

try {
  const argv = process.argv.slice(2);
  if (argv[0] === "rollout") await rollout(parseRolloutArgs(argv, process.env));
  else await fullDeploy(parseDeployArgs(argv, process.env));
} catch (error) {
  fail(String(error instanceof Error ? error.message : error));
}
