// Traffic planning for Worker versions, shared by the GitHub release job (scripts/release.ts, which re-exports the
// planners) and the local gradual rollout (`node scripts/deploy.ts rollout ...`, docs/LIVE_FIX.md). Pure: it runs no
// git, network or Cloudflare call itself; a caller hands readDeployments the command runner and versionLine the `Git`
// function. tests/dev-release.test.ts and tests/rollout.test.ts cover it.
import { commitFromTag, parseDeployArgs, parseVersion, type DeployOpts, type Git, type Mode } from "./deploy.ts";

/** One traffic split of a deployment. */
export type Split = { version_id: string; percentage: number };
/** A Worker deployment (only the fields read here). */
export type Deployment = { id?: string; created_on?: string; message?: string; versions?: Split[] };
/** A Worker version as a versions list names it (only the fields read here). */
export type Version = { id: string; metadata?: { created_on?: string }; annotations?: Record<string, string> };
/** One version's detail: its bindings, which include the secrets. */
export type VersionDetail = { resources?: { bindings?: { name: string; type?: string }[] } };

export const REQUIRED_SECRETS = ["AUTH_SECRET", "INTERNAL_SECRET"];

// The main version of a deployment is the one carrying the most traffic.
export const mainVersion = (deployment: Deployment | undefined): string | null =>
  [...(deployment?.versions || [])].sort((a, b) => b.percentage - a.percentage)[0]?.version_id || null;
export const newestFirst = <T extends { created_on?: unknown }>(list: T[]): T[] =>
  [...list].sort((a, b) => String(b.created_on).localeCompare(String(a.created_on)));

export function findVersionByTag(versions: Version[] | undefined, tag: string): string | null {
  return (
    newestFirst((versions || []).map((v) => ({ ...v, created_on: v.metadata?.created_on }))).find(
      (v) => v.annotations?.["workers/tag"] === tag,
    )?.id || null
  );
}

/** Traffic for `newVersion` at `percentage`, the rest on the version serving now. When the newest deployment is
 *  already a split that holds `newVersion` (raising its share, or promoting it), the other version of that split
 *  is the one serving now, whatever its share, and the versions keep that split's order: Cloudflare then keeps
 *  every Durable Object already on the new version there (docs: gradual deployments with Durable Objects). */
export function planDeploy(
  deployments: Deployment[] | undefined,
  newVersion: string,
  percentage: number,
): { previous: string | null; versions: Split[] } {
  const latest = newestFirst(deployments || [])[0];
  const splits = latest?.versions || [];
  const inSplit = splits.length > 1 && splits.some((v) => v.version_id === newVersion);
  const current = inSplit ? splits.find((v) => v.version_id !== newVersion)?.version_id || null : mainVersion(latest);
  if (percentage === 100 || !current || current === newVersion)
    return { previous: current, versions: [{ version_id: newVersion, percentage: 100 }] };
  const share = (id: string) => (id === newVersion ? percentage : 100 - percentage);
  const order = inSplit
    ? splits.map((v) => v.version_id).filter((id) => id === newVersion || id === current)
    : [newVersion, current];
  return { previous: current, versions: order.map((id) => ({ version_id: id, percentage: share(id) })) };
}

/** The version a rollback sends 100% to: the requested one; during a split, the split's version that served all
 *  traffic before the split began; else the newest earlier deployment's main version that differs from now's. */
export function planRollback(
  deployments: Deployment[] | undefined,
  requested?: string,
): { previous: string | null; target: string | null } {
  const list = newestFirst(deployments || []),
    current = mainVersion(list[0]);
  if (requested) return { previous: current, target: requested };
  const splitIds = new Set((list[0]?.versions || []).map((v) => v.version_id));
  if (splitIds.size > 1) {
    const before = list.slice(1).find((d) => d.versions?.length === 1 && splitIds.has(d.versions[0]?.version_id ?? ""));
    const id = before?.versions?.[0]?.version_id;
    if (id) return { previous: current, target: id };
  }
  const earlier = list.slice(1).map(mainVersion);
  return { previous: current, target: earlier.find((id) => id && id !== current) || null };
}

export function missingSecrets(versionDetail: VersionDetail | null | undefined): string[] {
  const names = new Set((versionDetail?.resources?.bindings || []).map((b) => b.name));
  return REQUIRED_SECRETS.filter((n) => !names.has(n));
}

// --- the local rollout (`node scripts/deploy.ts rollout <action>`) ---

export const ROLLOUT_ACTIONS = ["start", "status", "check", "step", "promote", "rollback"] as const;
export type RolloutAction = (typeof ROLLOUT_ACTIONS)[number];
export type RolloutOpts = {
  action: RolloutAction;
  /** start: the new version's share (default 10); step: the share to move to */
  percent: number;
  /** rollback: the version to send 100% to */
  version: string;
  /** check: how many hours of logs to read */
  hours: number;
  /** check: wait until the newest deployment has served this many seconds (and every live version reports its commit); null = no wait */
  soak: number | null;
  deploy: DeployOpts;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ROLLOUT_USAGE =
  "usage: node scripts/deploy.ts rollout start [--percent 10] | status | check [--hours 1] [--soak <seconds>] | step --percent N |" +
  " promote | rollback [--version <uuid>] [--force]  (each also takes --mode test, --profile P; start, step, promote and" +
  " rollback take --dry-run and --message M; start takes --force)";

/** `rollout <action>` and its flags; the shared flags go through parseDeployArgs. */
export function parseRolloutArgs(argv: string[], env: Record<string, string | undefined> = {}): RolloutOpts {
  const [word, action, ...rest] = argv;
  if (word !== "rollout") throw new Error(ROLLOUT_USAGE);
  if (!ROLLOUT_ACTIONS.some((a) => a === action)) throw new Error(`unknown rollout action ${action}\n${ROLLOUT_USAGE}`);
  // checked by the line above
  const act = action as RolloutAction;
  const shared: string[] = [];
  let percent = "",
    version = "",
    hours = "";
  // null when --soak is not given; "" when it is given empty, which is refused below
  let soakText: string | null = null;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? "";
    if (a === "--percent" || a === "--version" || a === "--hours" || a === "--soak") {
      const value = rest[++i];
      if (value === undefined || value.startsWith("--")) throw new Error(`${a} needs a value\n${ROLLOUT_USAGE}`);
      if (a === "--percent") percent = value;
      else if (a === "--version") version = value;
      else if (a === "--soak") soakText = value;
      else hours = value;
    } else shared.push(a);
  }
  const deploy = parseDeployArgs(shared, env);
  const allowed: Record<RolloutAction, string[]> = {
    start: ["percent", "force", "dryRun", "message"],
    status: [],
    check: ["hours", "soak"],
    step: ["percent", "dryRun", "message"],
    promote: ["dryRun", "message"],
    rollback: ["version", "force", "dryRun", "message"],
  };
  const given: Record<string, boolean> = {
    percent: percent !== "",
    version: version !== "",
    hours: hours !== "",
    soak: soakText !== null,
    force: deploy.force,
    dryRun: deploy.dryRun,
    message: deploy.message !== "",
  };
  for (const [flag, set] of Object.entries(given))
    if (set && !allowed[act].includes(flag)) throw new Error(`rollout ${act} doesn't take --${flag}\n${ROLLOUT_USAGE}`);
  if (act === "step" && !percent) throw new Error("rollout step needs --percent N (1 to 99)");
  const share = percent ? Number(percent) : 10;
  if (!Number.isInteger(share) || share < 1 || share > 99)
    throw new Error("--percent must be an integer from 1 to 99 (promote moves to 100)");
  if (version && !UUID.test(version)) throw new Error("--version must be a Worker version UUID");
  const h = hours ? Number(hours) : 1;
  if (!(h >= 0.1 && h <= 72)) throw new Error("--hours must be from 0.1 to 72 (Workers Logs keeps 3 days)");
  if (soakText !== null && !/^\d+$/.test(soakText))
    throw new Error("--soak must be a whole number of seconds\n" + ROLLOUT_USAGE);
  const soak = soakText === null ? null : Number(soakText);
  if (soak !== null && soak > 3600) throw new Error("--soak must be from 0 to 3600 seconds\n" + ROLLOUT_USAGE);
  return { action: act, percent: share, version, hours: h, deploy, soak };
}

/** Milliseconds a `--soak` wait still has to run: the soak minus how long the deployment has served by the server's
 *  clock (the health reply's Date). A missing or unreadable createdOn or Date waits the whole soak. */
export function soakLeft(soakSeconds: number, createdOn: string | undefined, serverDate: string | undefined): number {
  const full = soakSeconds * 1000;
  const from = Date.parse(createdOn ?? "");
  const served = Date.parse(serverDate ?? "");
  if (Number.isNaN(from) || Number.isNaN(served)) return full;
  return Math.min(full, Math.max(0, full - (served - from)));
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** Every deployment in `bunx cf workers deployments list --worker <name>` output, newest first. */
export function parseDeploymentList(output: string): Deployment[] {
  const data: unknown = JSON.parse(output);
  const list = isObject(data) ? data.deployments : undefined;
  if (!Array.isArray(list)) throw new Error("deployments list: no deployments array");
  return newestFirst(
    list.map((d: unknown) => {
      if (!isObject(d) || !Array.isArray(d.versions)) throw new Error("deployments list: unreadable deployment");
      const versions = d.versions.map((v: unknown) => {
        if (!isObject(v) || typeof v.version_id !== "string" || typeof v.percentage !== "number")
          throw new Error("deployments list: unreadable version split");
        return { version_id: v.version_id, percentage: v.percentage };
      });
      const annotations = isObject(d.annotations) ? d.annotations : {};
      return {
        id: text(d.id),
        created_on: text(d.created_on),
        message: text(annotations["workers/message"]),
        versions,
      };
    }),
  );
}

/** A `bunx cf <args>` call that reports its exit status and stdout instead of ending the process. */
export type CfRunner = (args: string[]) => { status: number | null; stdout: string };

/** The `workers deployments list` arguments a rollout read uses, so the re-read after a create can't ask for a
 *  different list than the check before it. */
export const deploymentsListArgs = (profile: string, worker: string): string[] => [
  "--profile",
  profile,
  "workers",
  "deployments",
  "list",
  "--worker",
  worker,
  "--per-page",
  "10",
];

/** The deployments list, or undefined when the call failed or its output isn't a list. The rollout re-reads the list
 *  after a split's create, and that read is a report, not a command that did nothing: a non-zero `cf` exit or output
 *  the parser rejects must reach the caller as a failed read (scripts/deploy.ts, raceAfterCreate), never as an exit
 *  that swallows the create's id. */
export function readDeployments(run: CfRunner, profile: string, worker: string): Deployment[] | undefined {
  const r = run(deploymentsListArgs(profile, worker));
  if (r.status !== 0) return undefined;
  try {
    return parseDeploymentList(r.stdout);
  } catch {
    return undefined;
  }
}

/** `bunx cf workers versions list --worker-id <name>` output (a bare array, newest first) in the Version shape
 *  findVersionByTag reads. */
export function parseVersionList(output: string): Version[] {
  const data: unknown = JSON.parse(output);
  if (!Array.isArray(data)) throw new Error("versions list: not an array");
  return data.filter(isObject).map((v) => ({
    id: text(v.id),
    metadata: { created_on: text(v.created_on) },
    annotations: Object.fromEntries(
      Object.entries(isObject(v.annotations) ? v.annotations : {}).map(([k, val]) => [k, text(val)]),
    ),
  }));
}

export type RolloutVersion = {
  id: string;
  commit: string;
  version: string;
  tag: string;
  message: string;
  createdOn: string;
  /** the version's bindings, for missingSecrets */
  detail: VersionDetail;
};

/** What `bunx cf workers versions get <id> --worker-id <name>` says: the commit and tag (parseVersion), the
 *  BUILD_VERSION text binding, when it was created, and its binding names from both the `bindings` list and `env`. */
export function parseRolloutVersion(output: string): RolloutVersion {
  const base = parseVersion(output);
  // parseVersion has checked that this parses to an object with an id
  const data = JSON.parse(output) as Json;
  const env = isObject(data.env) ? data.env : {};
  const list = Array.isArray(data.bindings) ? data.bindings.filter(isObject) : [];
  const fromList = text(list.find((b) => b.name === "BUILD_VERSION")?.text);
  const names = new Map<string, string>();
  for (const b of list) if (text(b.name)) names.set(text(b.name), text(b.type));
  for (const [name, b] of Object.entries(env)) if (isObject(b)) names.set(name, text(b.type));
  return {
    ...base,
    version: (isObject(env.BUILD_VERSION) ? text(env.BUILD_VERSION.text) : "") || fromList,
    createdOn: text(data.created_on),
    detail: { resources: { bindings: [...names].map(([name, type]) => ({ name, type })) } },
  };
}

/** A deployment that is a split: more than one version, or one version below 100%. */
export const isSplit = (d: Deployment | null | undefined): boolean =>
  (d?.versions?.length ?? 0) > 1 || (d?.versions || []).some((v) => v.percentage !== 100);

/** The new and old version of a split: the newer upload is the one being rolled out. */
export function splitRoles(
  d: Deployment | null | undefined,
  createdOn: Record<string, string>,
): { next: string; old: string } | null {
  if (!isSplit(d) || (d?.versions?.length ?? 0) !== 2) return null;
  const [a, b] = (d?.versions || []).map((v) => v.version_id);
  if (!a || !b) return null;
  return String(createdOn[a]).localeCompare(String(createdOn[b])) >= 0 ? { next: a, old: b } : { next: b, old: a };
}

/** Why `rollout start` must not run on top of the newest deployment ("" when it may). */
export function splitRefusal(d: Deployment | null | undefined): string {
  if (!isSplit(d)) return "";
  const shares = (d?.versions || []).map((v) => `${v.version_id} ${v.percentage}%`).join(", ");
  return `refusing: a split is already active (${shares}); run rollout promote or rollout rollback first`;
}

/** Pending fragments refuse production; it lives with the full deploy's checks, which `rollout start` runs too. */
export { fragmentRefusal } from "./deploy.ts";

/** Why traffic must not move ("" when it may): the newest deployment is no longer `seenId`, the one this command
 *  read and planned from. `rollout start` builds and uploads between the two reads, so another session's deploy can
 *  land meanwhile; moving traffic from the old plan would silently drop it. */
export function changedSince(seenId: string | undefined, now: Deployment[]): string {
  const latest = newestFirst(now)[0];
  if ((latest?.id || "") === (seenId || "")) return "";
  return (
    `refusing: the newest deployment changed while this ran (planned from ${seenId || "none"}, now ${latest?.id || "none"}` +
    `: ${describe(latest?.versions || [])}, "${latest?.message || ""}"); traffic was not moved. Run rollout status, then start again`
  );
}

/** The pieces of a `cf workers deployments create` that its message has to name. */
export type RolloutTarget = { mode: Mode; profile: string; worker: string };

/** A `bunx cf ...` argument list as one line, quoted the way the rollout prints a planned command, so it pastes into
 *  a shell. */
export const shown = (args: string[]): string => "bunx " + args.map((a) => (/[\s"{]/.test(a) ? `'${a}'` : a)).join(" ");

/** The same traffic split, however the two lists are ordered or built. */
const sameSplit = (a: Split[], b: Split[]): boolean => {
  const key = (v: Split[]) =>
    JSON.stringify(v.map((x) => [x.version_id, x.percentage]).sort((x, y) => String(x[0]).localeCompare(String(y[0]))));
  return key(a) === key(b);
};

/** Which deployment our create made: `printed` when cf said, otherwise the one entry newer than the anchor
 *  `seenId` that carries exactly the versions we sent under exactly the message we sent. `seenId` missing from the
 *  list means the list can't say which side of our create an entry is on, and a tie or a miss is left as "?":
 *  naming the newest entry would name another session's deployment as ours, and the race report built on it points
 *  a restore command at a deployment that is live on purpose. */
export function ourDeploymentId(
  printed: string | undefined,
  versions: Split[],
  message: string,
  seenId: string | undefined,
  list: Deployment[],
): string {
  if (printed) return printed;
  const anchor = seenId ? list.findIndex((d) => d.id === seenId) : -1;
  if (seenId && anchor === -1) return "?";
  const newer = anchor === -1 ? list : list.slice(0, anchor);
  const mine = newer.filter((d) => d.message === message && sameSplit(d.versions || [], versions));
  return mine.length === 1 ? mine[0]?.id || "?" : "?";
}

/** The command that puts the lost deployment `lost` back on traffic. One version: the wrapper's rollback, which takes
 *  a version. A split: its exact `cf` create, since `rollout rollback --version` names one version and would drop the
 *  other half of that split. A deployment the list describes so badly that no create can be built from it is said in
 *  words instead: this line goes into a failure report, and a throw here would hide the rest of it. */
export function restoreCommand(o: RolloutTarget, lost: Deployment): string {
  const versions = lost.versions || [];
  const only = versions.length === 1 ? versions[0]?.version_id : "";
  if (only)
    return `node scripts/deploy.ts rollout rollback${o.mode === "test" ? " --mode test" : ""} --profile ${o.profile} --version ${only}`;
  try {
    return shown(splitArgs(o.profile, o.worker, versions, `restore deployment ${lost.id || ""}`));
  } catch {
    // a list entry we can't build a create from (its shares don't sum to 100); say what to put back in words
    // rather than lose the race report this line belongs to
    return `restore it by hand: ${describe(versions) || "no versions listed"}`;
  }
}

/** The line for a create that returned while its after-image could not be read: say the traffic move was asked for,
 *  so the run doesn't end as a bare "deployments list failed" that reads as a command that never moved anything.
 *  `step`, `promote` and `rollback` replan from the newest deployment, and a rerun of one of those after such a line
 *  moves traffic a second time. */
export function unverifiedCreate(printed: string | undefined, versions: Split[]): string {
  return (
    `check rollout status: the create returned ${describe(versions)}` +
    ` as ${printed || "a deployment cf did not name"}, but the deployments list could not be read afterwards, so ` +
    "nothing was verified about it. A traffic move that did land stays live"
  );
}

/** Why a split that already landed has to be reported ("" when it didn't race): `read` is the deployments list
 *  re-read after the create, `oursId` the split's own id ("?" when the caller couldn't pin it down, see
 *  ourDeploymentId) and `seenId` the deployment it was planned from; `reload` reads the list again, used only before
 *  reporting the split missing, and `identify` names our entry on that second list (ourDeploymentId against it) for
 *  the case where the first list lagged so badly that nothing pinned ours down. A reload that returns nothing is
 *  reported as a read that failed, not as a split missing from a list it never got. `changedSince` narrows the window
 *  between the read and the write but can't close it:
 *  the create API takes only `strategy`, `versions` and annotations, with no expected-deployment field, no ETag and no
 *  If-Match
 *  (https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/deployments/methods/create/),
 *  so a deployment that lands inside the window is moved off traffic by a plan that never saw it. This names it, with
 *  the command that puts it back, and says so when a deployment landed after ours instead (theirs is live now). */
export function raceAfterCreate(
  seenId: string | undefined,
  oursId: string,
  read: Deployment[],
  o: RolloutTarget,
  reload?: () => Deployment[] | undefined,
  identify?: (again: Deployment[]) => string,
): string {
  // A list read the moment the create returned can still lag the create, which would report a split that did land as
  // missing, and it can lag so far that the entry `ourDeploymentId` matches is missing too - the "?" the caller
  // handed us is exactly that case. Ask once more, and name ourselves on that second list, before saying nothing was
  // verified.
  let list = read;
  let mine = oursId;
  let at = list.findIndex((d) => d.id === mine);
  let unread = false;
  if (at === -1 && reload) {
    const again = reload();
    if (again) {
      // the re-read may pin an id the first list couldn't; a "?" there leaves the one we came with
      const probe = identify?.(again) || "?";
      const wanted = probe !== "?" ? probe : oursId;
      const found = again.findIndex((d) => d.id === wanted);
      if (found !== -1) {
        list = again;
        mine = wanted;
        at = found;
      }
    } else unread = true;
  }
  if (at === -1)
    return (
      `check rollout status: this split (${mine === "?" ? "its id was not in cf's output" : mine}) ` +
      (unread
        ? "could not be checked: the deployments list was read again after the create and that read failed"
        : "is not in the deployments list read after the create") +
      ", so nothing was verified about it. A traffic move that did land stays live"
    );
  const anchor = seenId ? list.findIndex((d) => d.id === seenId) : -1;
  const lost = seenId ? list.slice(at + 1, anchor === -1 ? list.length : anchor) : [];
  const newer = list.slice(0, at);
  if (!lost.length && !newer.length) return "";
  const listed = (d: Deployment | undefined) =>
    `deployment ${d?.id || "?"} ${d?.created_on || ""}: ${describe(d?.versions || [])}, "${d?.message || ""}"`;
  const lines = [];
  const [newest] = lost;
  if (lost.length) {
    lines.push(
      `this split (${describe(list[at]?.versions || [])}) moved traffic off ` +
        `${lost.length === 1 ? "a deployment" : `${lost.length} deployments`} that landed between the plan and the create:`,
      ...lost.map((d) => `  ${listed(d)}`),
    );
    if (newest)
      lines.push(
        `  once rollout status shows ${mine} is still the newest, this puts ${newest.id || "?"} back: ` +
          `${restoreCommand(o, newest)}`,
      );
  }
  if (newer.length)
    lines.push(
      `${newer.length === 1 ? "a deployment landed" : `${newer.length} deployments landed`} after this split, so that one serves traffic now:`,
      ...newer.map((d) => `  ${listed(d)}`),
    );
  lines.push("run rollout status, check HEAD against the commit it names, then move traffic again");
  return lines.join("\n");
}

/** Why `rollout start` must not plan from the list it just read ("" when it may): the newest deployment is no longer
 *  `guardId`, the one the deploy guard checked live commits against. Between the guard's read and this one another
 *  session can deploy; planning from that deploy would split it with a version whose commit the guard never compared
 *  to it, and changedSince (anchored on this read) would not notice. */
export function guardChanged(guardId: string | undefined, now: Deployment[]): string {
  const latest = newestFirst(now)[0];
  if ((latest?.id || "") === (guardId || "")) return "";
  return (
    `refusing: the newest deployment changed after the deploy guard checked it (guard read ${guardId || "none"}, now ` +
    `${latest?.id || "none"}: ${describe(latest?.versions || [])}, "${latest?.message || ""}"); nothing was uploaded. ` +
    "Run rollout status, then start again"
  );
}

/** The rollback command that runs now: bare when rollbackRefusal lets it (a split, or right after a promote) and the
 *  list still names an earlier version, else `--version` with the version a bare rollback would pick (`<uuid>` when
 *  there is none). */
export function rollbackCommand(mode: Mode, deployments: Deployment[] | undefined): string {
  const cmd = `node scripts/deploy.ts rollout rollback${mode === "test" ? " --mode test" : ""}`;
  const { target } = planRollback(deployments);
  if (target && !rollbackRefusal(deployments, "", false)) return cmd;
  return `${cmd} --version ${target || "<uuid>"}`;
}

/** The command `rollout check` suggests when a check fails: rollbackCommand, and after a full deploy, another
 *  session's change or an earlier rollback (where a bare rollback refuses) also the `--force` form. */
export function checkFailureHint(mode: Mode, deployments: Deployment[] | undefined): string {
  const cmd = `node scripts/deploy.ts rollout rollback${mode === "test" ? " --mode test" : ""}`;
  if (!rollbackRefusal(deployments, "", false)) return `roll back with ${rollbackCommand(mode, deployments)}`;
  return (
    "the serving version didn't come from a rollout promote, so a bare rollback refuses; read rollout status, then " +
    `roll back with ${rollbackCommand(mode, deployments)} (or ${cmd} --force)`
  );
}

/** After a full deploy: the deployments that landed between the one the guard read (`seenId`) and ours (the
 *  newest), which ours replaced without their commits being checked. A `seenId` not in the list counts everything
 *  before ours, so the lines over-report rather than miss one. */
export function replacedBy(seenId: string | undefined, after: Deployment[]): string[] {
  const list = newestFirst(after);
  const at = seenId ? list.findIndex((d) => d.id === seenId) : list.length;
  if (at === 0)
    return [`the deployments list still shows ${seenId} as the newest; run rollout status to see this deploy`];
  const between = (at === -1 ? list : list.slice(0, at)).slice(1);
  if (!between.length) return [];
  return [
    `another deploy landed between the guard and this one, and this one replaced it:`,
    ...between.map((d) => `  deployment ${d.id} ${d.created_on}: ${describe(d.versions || [])}, "${d.message || ""}"`),
    "check that HEAD contains its commit (rollout status, git log); put it back with rollout rollback --version <uuid>",
  ];
}

/** Why `rollout rollback` without --version must not run ("" when it may). It undoes only a rollout: during a
 *  split, or when the version serving all traffic got there by promoting the split right before it. Otherwise the
 *  serving version came from a full deploy or another session's change, so "the version before it" may undo someone
 *  else's work: pass --version <uuid> to name the target, or --force after reading the printed commits. */
export function rollbackRefusal(deployments: Deployment[] | undefined, requested: string, force: boolean): string {
  if (requested || force) return "";
  const [latest, before] = newestFirst(deployments || []);
  if (!latest || isSplit(latest)) return "";
  const serving = mainVersion(latest);
  // promoted: the serving version was in the split right before, and isn't the one that served before that split
  // (a rollback lands there)
  const prior = newestFirst(deployments || [])
    .slice(2)
    .find((d) => !isSplit(d));
  const inSplit = isSplit(before) && (before?.versions || []).some((v) => v.version_id === serving);
  if (inSplit && mainVersion(prior) !== serving) return "";
  return (
    `refusing: ${serving} serves all traffic from deployment ${latest.id} ("${latest.message || ""}"), not from a ` +
    "rollout promote, so rolling back may undo another deploy; read the commits above, then pass --version <uuid> or --force"
  );
}

const FULL_DEPLOY =
  "use the full deploy: node scripts/deploy.ts (docs/LIVE_FIX.md 'Before the first use': version uploads can't change Durable Object classes)";

/** The Durable Object and Workflow exports cloudflare.config.ts declares: `<name>:<kind>(<args>)`, whitespace
 *  removed, sorted. A version upload can't change this lifecycle, so any difference needs the full deploy. */
export function lifecycleExports(configText: string): string[] {
  const out: string[] = [];
  for (const m of configText.matchAll(/(\w+)\s*:\s*exports\.(durableObject|workflow)\s*\(([^)]*)\)/g))
    out.push(`${m[1]}:${m[2]}(${(m[3] ?? "").replace(/\s+/g, "")})`);
  return out.sort();
}

/** Why the split can't carry HEAD's Durable Object or Workflow classes ("" when it can). `liveConfig` null: the
 *  live commit's cloudflare.config.ts can't be read, so nothing can be compared. */
export function lifecycleRefusal(liveConfig: string | null, headConfig: string): string {
  if (liveConfig === null)
    return `refusing: can't read the live commit's cloudflare.config.ts to compare Durable Object exports; ${FULL_DEPLOY}`;
  const live = lifecycleExports(liveConfig),
    head = lifecycleExports(headConfig);
  const removed = live.filter((e) => !head.includes(e)),
    added = head.filter((e) => !live.includes(e));
  if (!removed.length && !added.length) return "";
  const what = [...removed.map((e) => "- " + e), ...added.map((e) => "+ " + e)].join(", ");
  return `refusing: the Durable Object/Workflow exports change (${what}); ${FULL_DEPLOY}`;
}

/** A failed `cf workers versions create` that Cloudflare refused for a Durable Object lifecycle change (10211). */
export function lifecycleFailure(stderr: string): string {
  return /\b10211\b|durable object[^\n]*(migration|lifecycle)|(migration|lifecycle)[^\n]*durable object/i.test(stderr)
    ? `refusing: Cloudflare rejected the upload for a Durable Object lifecycle change; ${FULL_DEPLOY}`
    : "";
}

/** The `bunx cf` arguments that upload a version without deploying it. Never --secrets-file. */
export function uploadArgs(opts: Pick<DeployOpts, "mode" | "profile">, tag: string, message: string): string[] {
  return [
    "cf",
    "--profile",
    opts.profile,
    "workers",
    "versions",
    "create",
    ...(opts.mode === "test" ? ["--mode", "test"] : []),
    "--tag",
    tag,
    "--message",
    message,
  ];
}

/** The `bunx cf` arguments that point traffic at `versions`. */
export function splitArgs(profile: string, worker: string, versions: Split[], message: string): string[] {
  const sum = versions.reduce((n, v) => n + v.percentage, 0);
  if (sum !== 100 || !versions.every((v) => UUID.test(v.version_id)))
    throw new Error("a deployment's shares must be version UUIDs summing to 100");
  const body = { strategy: "percentage", versions, annotations: { "workers/message": message } };
  return [
    "cf",
    "--profile",
    profile,
    "workers",
    "deployments",
    "create",
    "--worker",
    worker,
    "--body",
    JSON.stringify(body),
  ];
}

export const describe = (versions: Split[]): string =>
  versions.map((v) => `${v.version_id} ${v.percentage}%`).join(", ");

/** One version's line in `rollout status`, `check` and `rollback`. A version without a BUILD_COMMIT binding (deployed
 *  before it existed) shows the commit its `main-`/`branch-` tag names, through the deploy guard's lookup. */
export function versionLine(v: RolloutVersion, share: number | string, git: Git): string {
  const fromTag = v.commit ? "" : commitFromTag(v.tag, git);
  const commit = v.commit || (fromTag ? `${fromTag} (from tag)` : "unknown commit");
  return `  ${v.id} ${share}%: ${commit} (${v.version || "?"}), tag ${v.tag || "none"}`;
}

/** The commands to run next, printed after each step. `deployments` (the list `rollout status` read) makes the undo
 *  line rollbackCommand's, so it never names a bare rollback that refuses; without it (right after start, step
 *  or promote) the line is the bare rollback. The rolled-back state prints no undo line. */
export function nextCommands(
  mode: Mode,
  state: "split" | "promoted" | "rolled-back",
  next: string,
  origin: string,
  deployments?: Deployment[],
): string[] {
  const m = mode === "test" ? " --mode test" : "";
  const base = mode === "test" ? `MINI_BASE_URL=${origin} ` : "";
  const undo = deployments ? rollbackCommand(mode, deployments) : `node scripts/deploy.ts rollout rollback${m}`;
  if (state === "split")
    return [
      `check:    node scripts/deploy.ts rollout check${m}`,
      `  soak:   node scripts/deploy.ts rollout check${m} --soak <seconds>   (waits until this split has served that long, then checks)`,
      `  or:     ${base}bun run test:prod -- --version-id ${next}   and   node scripts/logs.ts${m} --version ${next} --errors --hours 1`,
      `raise:    node scripts/deploy.ts rollout step${m} --percent 50`,
      `promote:  node scripts/deploy.ts rollout promote${m}`,
      `undo:     ${undo}`,
    ];
  if (state === "promoted") return [`check:    ${base}bun run test:prod`, `undo:     ${undo}`];
  return [`check:    ${base}bun run test:prod -- --no-expect`, `again:    node scripts/deploy.ts rollout start${m}`];
}
