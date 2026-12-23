// scripts/lib/rollout.ts: the gradual rollout's plans, refusals and cf output parsing (node scripts/deploy.ts rollout,
// docs/LIVE_FIX.md). No Cloudflare call: the cf outputs below are recorded from staging and trimmed.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  changedSince,
  checkFailureHint,
  type CfRunner,
  deploymentsListArgs,
  findVersionByTag,
  fragmentRefusal,
  guardChanged,
  isSplit,
  lifecycleExports,
  lifecycleFailure,
  lifecycleRefusal,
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
  restoreCommand,
  rollbackRefusal,
  splitArgs,
  splitRefusal,
  splitRoles,
  unverifiedCreate,
  uploadArgs,
  versionLine,
  type Deployment,
  type RolloutVersion,
} from "../scripts/lib/rollout.ts";
import type { Git } from "../scripts/lib/deploy.ts";
import * as release from "../scripts/release.ts";

const OLD = "318f590d-6cea-4647-94c1-8d780229923a",
  NEW = "5c1e0a3b-0000-4000-8000-00000000000a",
  OLDER = "99b366c3-487b-41da-bde9-f38c3afd456f";
const at = (n: number) => `2026-12-18T1${n}:00:00Z`;
const single = (id: string, n: number): Deployment => ({
  created_on: at(n),
  versions: [{ version_id: id, percentage: 100 }],
});
const splitOf = (n: number, ...versions: [string, number][]): Deployment => ({
  created_on: at(n),
  versions: versions.map(([version_id, percentage]) => ({ version_id, percentage })),
});
const sum = (d: { versions: { percentage: number }[] }) => d.versions.reduce((n, v) => n + v.percentage, 0);

test("release.ts re-exports the shared planners, so the GitHub job and the rollout run the same code", () => {
  assert.equal(release.planDeploy, planDeploy);
  assert.equal(release.planRollback, planRollback);
  assert.equal(release.missingSecrets, missingSecrets);
  assert.equal(release.findVersionByTag, findVersionByTag);
});

test("start, step and promote keep the split's order and sum to 100", () => {
  const history = [single(OLD, 1), single(OLDER, 0)];
  const start = planDeploy(history, NEW, 10);
  assert.deepEqual(start.versions, [
    { version_id: NEW, percentage: 10 },
    { version_id: OLD, percentage: 90 },
  ]);
  assert.equal(start.previous, OLD);
  const after10 = [splitOf(2, [NEW, 10], [OLD, 90]), ...history];
  const to60 = planDeploy(after10, NEW, 60);
  assert.deepEqual(to60.versions, [
    { version_id: NEW, percentage: 60 },
    { version_id: OLD, percentage: 40 },
  ]);
  // Past 50% the new version is the split's main one; before the fix that read as "already current" and jumped to 100%.
  const after60 = [splitOf(3, [NEW, 60], [OLD, 40]), ...after10];
  const to80 = planDeploy(after60, NEW, 80);
  assert.deepEqual(to80, {
    previous: OLD,
    versions: [
      { version_id: NEW, percentage: 80 },
      { version_id: OLD, percentage: 20 },
    ],
  });
  // a split someone made in the other order keeps that order
  const reversed = planDeploy([splitOf(2, [OLD, 70], [NEW, 30]), ...history], NEW, 50);
  assert.deepEqual(
    reversed.versions.map((v) => v.version_id),
    [OLD, NEW],
  );
  assert.deepEqual(planDeploy(after60, NEW, 100).versions, [{ version_id: NEW, percentage: 100 }]);
  for (const plan of [start, to60, to80, reversed]) assert.equal(sum(plan), 100);
});

test("rollback: during a split back to the version that served before it; after promote, the one before that", () => {
  const history = [single(OLD, 1), single(OLDER, 0)];
  // before the fix this skipped OLD (the split's main version) and went to OLDER
  assert.deepEqual(planRollback([splitOf(2, [NEW, 10], [OLD, 90]), ...history]), { previous: OLD, target: OLD });
  assert.equal(
    planRollback([splitOf(3, [NEW, 60], [OLD, 40]), splitOf(2, [NEW, 10], [OLD, 90]), ...history]).target,
    OLD,
  );
  const promoted = [single(NEW, 4), splitOf(3, [NEW, 60], [OLD, 40]), splitOf(2, [NEW, 10], [OLD, 90]), ...history];
  assert.deepEqual(planRollback(promoted), { previous: NEW, target: OLD });
  assert.equal(planRollback(promoted, OLDER).target, OLDER);
  assert.equal(planRollback([single(NEW, 1)]).target, null);
});

test("arguments: actions, percent 1 to 99, version, hours and which flags each action takes", () => {
  const start = parseRolloutArgs(["rollout", "start"]);
  assert.equal(start.action, "start");
  assert.equal(start.percent, 10);
  assert.equal(start.deploy.mode, "production");
  assert.equal(start.deploy.profile, "ness");
  const test2 = parseRolloutArgs(["rollout", "start", "--mode", "test", "--percent", "25", "--force"], {
    CF_PROFILE: "p",
  });
  assert.deepEqual(
    [test2.deploy.mode, test2.percent, test2.deploy.force, test2.deploy.profile],
    ["test", 25, true, "p"],
  );
  assert.equal(parseRolloutArgs(["rollout", "step", "--percent", "99"]).percent, 99);
  assert.equal(parseRolloutArgs(["rollout", "rollback", "--version", OLD]).version, OLD);
  assert.equal(parseRolloutArgs(["rollout", "rollback", "--force"]).deploy.force, true);
  assert.equal(parseRolloutArgs(["rollout", "check", "--hours", "0.5"]).hours, 0.5);
  for (const argv of [
    ["rollout"],
    ["rollout", "ship"],
    ["deploy", "start"],
    ["rollout", "start", "--percent", "0"],
    ["rollout", "start", "--percent", "100"],
    ["rollout", "start", "--percent", "12.5"],
    ["rollout", "step"],
    ["rollout", "step", "--percent", "100"],
    ["rollout", "promote", "--percent", "50"],
    ["rollout", "promote", "--force"],
    ["rollout", "status", "--dry-run"],
    ["rollout", "rollback", "--version", "v1"],
    ["rollout", "rollback", "--percent", "5"],
    ["rollout", "check", "--hours", "100"],
    ["rollout", "start", "--mode", "staging"],
  ])
    // node:assert treats an undefined matcher as "any error"; @types/node's overloads leave undefined out
    assert.throws(() => parseRolloutArgs(argv), undefined as never, argv.join(" "));
});

test("refusals: pending fragments on production only, an active split, a Durable Object or Workflow change", () => {
  assert.match(
    fragmentRefusal("production", ["gradual-rollout.md"]),
    /release cut first.*gradual-rollout\.md|gradual-rollout\.md.*release cut/,
  );
  assert.equal(fragmentRefusal("test", ["gradual-rollout.md"]), "");
  assert.equal(fragmentRefusal("production", []), "");

  assert.equal(splitRefusal(single(OLD, 1)), "");
  assert.match(splitRefusal(splitOf(2, [NEW, 10], [OLD, 90])), /already active.*promote or rollout rollback/);
  assert.match(splitRefusal(splitOf(2, [NEW, 100], [OLD, 0])), /already active/);
  assert.equal(isSplit(null), false);

  const config = readFileSync("cloudflare.config.ts", "utf8");
  assert.deepEqual(lifecycleExports(config), [
    'AuthStore:durableObject({storage:"sqlite"})',
    'BackupWorkflow:workflow({name:name+"-backups"})',
    'ChannelRoom:durableObject({storage:"sqlite"})',
  ]);
  assert.equal(lifecycleRefusal(config, config.replace("ChannelRoom: exports", "ChannelRoom:   exports")), "");
  const added = config.replace(
    'AuthStore: exports.durableObject({ storage: "sqlite" }),',
    'AuthStore: exports.durableObject({ storage: "sqlite" }),\n        Lobby: exports.durableObject({ storage: "sqlite" }),',
  );
  assert.match(
    lifecycleRefusal(config, added),
    /\+ Lobby:durableObject.*use the full deploy: node scripts\/deploy\.ts/,
  );
  const renamed = config.replace("ChannelRoom: exports", "Room: exports");
  assert.match(lifecycleRefusal(config, renamed), /- ChannelRoom.*\+ Room/);
  assert.match(lifecycleRefusal(config, config.replace('name + "-backups"', 'name + "-daily"')), /BackupWorkflow/);
  assert.match(lifecycleRefusal(null, config), /can't read the live commit's cloudflare\.config\.ts/);

  assert.match(lifecycleFailure("✘ [ERROR] A request to the Cloudflare API failed. [code: 10211]"), /full deploy/);
  assert.match(lifecycleFailure("Version upload not allowed: Durable Object migration pending"), /full deploy/);
  assert.equal(lifecycleFailure("Authentication error [code: 10000]"), "");
});

test("upload and split commands: no secrets file, a version list summing to 100", () => {
  const up = uploadArgs({ mode: "test", profile: "ness" }, "branch-abc1234", "staging: branch abc1234 (0.18.14)");
  assert.deepEqual(up, [
    "cf",
    "--profile",
    "ness",
    "workers",
    "versions",
    "create",
    "--mode",
    "test",
    "--tag",
    "branch-abc1234",
    "--message",
    "staging: branch abc1234 (0.18.14)",
  ]);
  assert.ok(!uploadArgs({ mode: "production", profile: "ness" }, "t", "m").includes("--mode"));
  const versions = planDeploy([single(OLD, 1)], NEW, 10).versions;
  const args = splitArgs("ness", "nesszerra-mini-chat-test", versions, "rollout 10%");
  assert.deepEqual(args.slice(0, 8), [
    "cf",
    "--profile",
    "ness",
    "workers",
    "deployments",
    "create",
    "--worker",
    "nesszerra-mini-chat-test",
  ]);
  assert.deepEqual(JSON.parse(args.at(-1) ?? ""), {
    strategy: "percentage",
    versions,
    annotations: { "workers/message": "rollout 10%" },
  });
  for (const a of [up, args]) assert.ok(!a.some((x) => /secrets-file|wrangler/.test(x)));
  assert.throws(() => splitArgs("ness", "w", [{ version_id: NEW, percentage: 90 }], "m"), /summing to 100/);
  assert.throws(() => splitArgs("ness", "w", [{ version_id: "v1", percentage: 100 }], "m"), /UUIDs/);
  const hints = nextCommands("test", "split", NEW, "https://staging.pixfray.xyz").join("\n");
  assert.match(hints, /MINI_BASE_URL=https:\/\/staging\.pixfray\.xyz bun run test:prod -- --version-id 5c1e0a3b/);
  assert.match(hints, /node scripts\/logs\.ts --mode test --version 5c1e0a3b-\S+ --errors/);
  assert.match(
    nextCommands("production", "promoted", NEW, "https://pixfray.xyz").join("\n"),
    /^check: +bun run test:prod$/m,
  );
});

// Recorded on staging 2026-12-18: `workers deployments list --worker nesszerra-mini-chat-test` (one entry shown),
// `workers versions list --worker-id ... --per-page 2` (a bare array) and `workers versions get` (trimmed).
const DEPLOYMENTS = JSON.stringify({
  deployments: [
    {
      id: "aaaa0000-0000-4000-8000-000000000001",
      source: "cf_cli",
      strategy: "percentage",
      annotations: { "workers/message": "rollout start", "workers/triggered_by": "deployment" },
      versions: [
        { version_id: NEW, percentage: 10 },
        { version_id: OLD, percentage: 90 },
      ],
      created_on: "2026-12-18T15:00:00.000000Z",
    },
    {
      id: "12c7f0d0-8210-47ff-a4d2-191a5eaf2a53",
      source: "cf_cli",
      strategy: "percentage",
      annotations: { "workers/message": "staging: branch 72acfba (0.18.14)", "workers/triggered_by": "upload" },
      versions: [{ version_id: OLD, percentage: 100 }],
      created_on: "2026-12-18T14:08:43.600841Z",
    },
  ],
});
const VERSION = (id: string, created: string, secrets: string[]) =>
  JSON.stringify({
    id,
    number: 307,
    annotations: { "workers/message": "staging: branch 72acfba (0.18.14)", "workers/tag": "branch-72acfba" },
    exports: { ChannelRoom: { type: "durable-object", storage: "sqlite" } },
    created_on: created,
    bindings: [
      { name: "ASSETS", type: "assets" },
      ...secrets.map((name) => ({ name, type: "secret_text" })),
      { name: "BUILD_VERSION", type: "plain_text", text: "0.18.14" },
    ],
    env: {
      BUILD_COMMIT: { type: "plain_text", text: "72acfba46b720fb9cb380da7be23c2d40fc41294" },
      BUILD_VERSION: { type: "plain_text", text: "0.18.14" },
    },
  });

test("parses the deployments list, versions list and versions get output", () => {
  const list = parseDeploymentList(DEPLOYMENTS);
  assert.equal(list.length, 2);
  assert.equal(list[0]?.message, "rollout start");
  assert.deepEqual(list[1]?.versions, [{ version_id: OLD, percentage: 100 }]);
  assert.equal(planRollback(list).target, OLD);
  assert.throws(() => parseDeploymentList("{}"), /no deployments array/);

  const versions = parseVersionList(
    JSON.stringify([
      { id: NEW, created_on: "2026-12-18T15:00:00Z", annotations: { "workers/tag": "branch-1f4da4c" } },
      { id: OLD, created_on: "2026-12-18T14:08:43Z", annotations: { "workers/tag": "branch-72acfba" } },
    ]),
  );
  assert.equal(findVersionByTag(versions, "branch-1f4da4c"), NEW);
  assert.equal(findVersionByTag(versions, "branch-0000000"), null);
  assert.throws(() => parseVersionList("{}"), /not an array/);

  const old = parseRolloutVersion(VERSION(OLD, "2026-12-18T14:08:43Z", ["AUTH_SECRET", "INTERNAL_SECRET"]));
  assert.deepEqual(
    [old.commit, old.version, old.tag],
    ["72acfba46b720fb9cb380da7be23c2d40fc41294", "0.18.14", "branch-72acfba"],
  );
  assert.deepEqual(missingSecrets(old.detail), []);
  const bare = parseRolloutVersion(VERSION(NEW, "2026-12-18T15:00:00Z", ["AUTH_SECRET"]));
  assert.deepEqual(missingSecrets(bare.detail), ["INTERNAL_SECRET"]);
  assert.deepEqual(splitRoles(list[0], { [NEW]: bare.createdOn, [OLD]: old.createdOn }), { next: NEW, old: OLD });
  assert.equal(splitRoles(list[1], {}), null);
});

const withId = (id: string, d: Deployment, message = ""): Deployment => ({ ...d, id, message });

// rollout start plans its split from a list read before the build and upload; a deploy that landed meanwhile would
// lose its traffic without a word (review 2026-12-18-224806, issue 2). step, promote and rollback re-read too.
test("traffic moves only when the newest deployment is still the one the plan came from", () => {
  const seen = withId("d1", single(OLD, 1));
  assert.equal(changedSince("d1", [seen, withId("d0", single(OLDER, 0))]), "");
  const raced = [withId("d2", single(NEW, 2), "production: main abc1234 (0.18.15)"), seen];
  assert.match(changedSince("d1", raced), /changed while this ran \(planned from d1, now d2.*0\.18\.15.*not moved/);
  assert.match(changedSince("d1", []), /now none/);
  assert.equal(changedSince(undefined, []), "");
});

// The guard reads the newest deployment, then start reads the list again to plan. A deploy landing between the two
// reads became the plan's base and its own anchor, so changedSince couldn't see it (review 2026-12-18-231552).
test("rollout start refuses when the newest deployment changed since the deploy guard checked it", () => {
  const guarded = withId("d1", single(OLD, 1));
  assert.equal(guardChanged("d1", [guarded, withId("d0", single(OLDER, 0))]), "");
  const raced = [withId("d2", single(NEW, 2), "production: branch 5c1e0a3 (0.18.15)"), guarded];
  assert.match(
    guardChanged("d1", raced),
    /changed after the deploy guard checked it \(guard read d1, now d2: 5c1e0a3b.*100%.*0\.18\.15.*nothing was uploaded/,
  );
  assert.match(guardChanged(undefined, raced), /guard read none, now d2/);
  assert.equal(guardChanged(undefined, []), "");
  // start runs the check on the list it plans from, before the upload; the split's own re-read then compares
  // against that same list's newest deployment
  const source = readFileSync("scripts/deploy.ts", "utf8");
  const start = /if \(r\.action === "start"\) \{[\s\S]*?\n {2}\}\n/.exec(source)?.[0] || "";
  assert.match(start, /const list = deployments\(\);[\s\S]*guardChanged\(g\.deployment\?\.id, list\)/);
  assert.ok(start.indexOf("guardChanged(") < start.indexOf("uploadArgs("), "checked before anything is uploaded");
  assert.match(start, /split\(planDeploy\(list, [\s\S]*?, latest\)/);
});

// The full deploy can't re-check between its build and its deploy (one cf command), so it names what it replaced
// (issue 4).
test("after a full deploy: the deploys that landed between the guard's read and this one", () => {
  const seen = withId("d1", single(OLD, 1)),
    ours = withId("d3", single(NEW, 3));
  assert.deepEqual(replacedBy("d1", [ours, seen]), []);
  const theirs = withId("d2", single(OLDER, 2), "production: branch 1234567 (0.18.14)");
  const lines = replacedBy("d1", [ours, theirs, seen]);
  assert.match(lines[0] || "", /landed between the guard and this one/);
  assert.equal(lines.filter((l) => l.includes("deployment d2")).length, 1);
  assert.ok(!lines.some((l) => l.includes("deployment d1") || l.includes("deployment d3")));
  assert.match(lines.at(-1) || "", /rollback --version/);
  assert.equal(replacedBy(undefined, [ours]).length, 0, "the Worker's first deploy");
  assert.match(replacedBy(undefined, [ours, theirs]).join("\n"), /deployment d2/);
  assert.match(replacedBy("d1", [seen]).join("\n"), /still shows d1 as the newest/);
  assert.match(replacedBy("gone", [ours, theirs]).join("\n"), /deployment d2/, "an unlisted guard read over-reports");
});

// The window changedSince can't close: `workers deployments create` has no expected-deployment precondition (its body
// is strategy, versions, annotations; no ETag, no If-Match), so a deployment that lands between the last read and the
// create is already off traffic when the create returns. It gets named there, with the command that puts it back.
// `as const` on mode: RolloutTarget.mode is the literal union Mode, and a bare property would widen it to string here.
const target = { mode: "production" as const, profile: "ness", worker: "pixfray" };
test("after a create: what landed between the plan and the split is named, with the way back", () => {
  const seen = withId("d1", single(OLD, 1)),
    ours = withId("d3", splitOf(3, [NEW, 10], [OLD, 90])),
    theirs = withId("d2", single(OLDER, 2), "production: branch 1234567 (0.18.14)");
  assert.equal(
    raceAfterCreate("d1", "d3", [ours, seen], target),
    "",
    "our split landed on the deployment it planned from",
  );
  const lost = raceAfterCreate("d1", "d3", [ours, theirs, seen], target);
  assert.match(lost, /moved traffic off a deployment that landed between the plan and the create/);
  assert.match(lost, /deployment d2 2026-12-18T12:00:00Z: 99b366c3.*100%, "production: branch 1234567/);
  assert.match(
    lost,
    /once rollout status shows d3 is still the newest, this puts d2 back: node scripts\/deploy\.ts rollout rollback --profile ness --version 99b366c3-487b-41da-bde9-f38c3afd456f/,
    "the line says which deployment it checks first, and which one the command puts back",
  );
  assert.ok(!lost.includes("deployment d1"), "the deployment the plan came from is the one we meant to replace");
  assert.ok(!lost.includes("deployment d3"), "our own split is not the lost one");
  // two of them landed in the window
  const middle = withId("d3", splitOf(3, [NEW, 20], [OLD, 80]));
  assert.match(
    raceAfterCreate("d1", "d4", [withId("d4", single(NEW, 4)), middle, theirs, seen], target),
    /2 deployments that landed between the plan and the create/,
  );
  // a lost split can't be named by `--version` (one version), so its exact create is printed
  const theirSplit = withId("d2", splitOf(2, [OLDER, 40], [NEW, 60]), "another rollout");
  assert.match(
    raceAfterCreate("d1", "d3", [ours, theirSplit, seen], target),
    /bunx cf --profile ness workers deployments create --worker pixfray --body '\{"strategy":"percentage","versions":\[\{"version_id":"99b366c3[^"]*","percentage":40\},\{"version_id":"5c1e0a3b[^"]*","percentage":60\}\],"annotations":\{"workers\/message":"restore deployment d2"\}\}'/,
  );
  // a deployment newer than ours: theirs is live now, so nothing is put back over it
  const after = withId("d4", single(OLDER, 4), "production: main 9999999 (0.18.13)");
  const outran = raceAfterCreate("d1", "d3", [after, ours, seen], target);
  assert.match(outran, /a deployment landed after this split, so that one serves traffic now/);
  assert.match(outran, /deployment d4 .*0\.18\.13/);
  assert.ok(!outran.includes("this puts"), "no restore: that session won and its traffic stands");
  // the split is live but unlisted (a cf output without an id, or a list that hasn't caught up): say what wasn't checked
  assert.match(raceAfterCreate("d1", "d9", [ours, seen], target), /is not in the deployments list read after/);
  // no anchor to compare against (the plan came from nothing): only a newer deployment is worth naming
  assert.equal(raceAfterCreate(undefined, "d3", [ours, theirs, seen], target), "");
  assert.match(raceAfterCreate(undefined, "d3", [after, ours, theirs, seen], target), /landed after this split/);
  // a `seen` that has already scrolled out of the list over-reports rather than misses one
  assert.match(raceAfterCreate("d0", "d3", [ours, theirs], target), /deployment d2/);
});

// The list read the moment the create returned can lag the create (eventual consistency), which would report a split
// that did land as missing. It is read once more before that is said, and only before that.
test("a split missing from the first re-read is looked for once more before it is called unverified", () => {
  const seen = withId("d1", single(OLD, 1)),
    ours = withId("d3", splitOf(3, [NEW, 10], [OLD, 90]));
  let reads = 0;
  const late = () => {
    reads += 1;
    return [ours, seen];
  };
  assert.equal(
    raceAfterCreate("d1", "d3", [seen], target, late),
    "",
    "the second read shows the split, so the create is verified and nothing is reported",
  );
  assert.equal(reads, 1, "one extra read, only because the first missed");
  reads = 0;
  assert.match(
    raceAfterCreate("d1", "d3", [seen], target, () => {
      reads += 1;
      return [seen];
    }),
    /is not in the deployments list read after the create/,
  );
  assert.equal(reads, 1, "and the second read still misses it");
  reads = 0;
  assert.match(
    raceAfterCreate("d1", "d9", [ours, seen], target, () => {
      reads += 1;
      return [];
    }),
    /is not in the deployments list read after the create/,
    "the second read misses it too, so the split is called unverified",
  );
  assert.equal(reads, 1, "the reload runs for a missing id");
  reads = 0;
  // The caller couldn't pin our id down, which is what a list that lags the create looks like when cf printed no id
  // either: the second list is matched too (`identify`, the same ourDeploymentId the first read got).
  const versions = [
    { version_id: NEW, percentage: 10 },
    { version_id: OLD, percentage: 90 },
  ];
  const identify = (again: Deployment[]) => ourDeploymentId(undefined, versions, "", "d1", again);
  assert.equal(
    raceAfterCreate(
      "d1",
      "?",
      [seen],
      target,
      () => {
        reads += 1;
        return [ours, seen];
      },
      identify,
    ),
    "",
    "the second list carries the entry that matches what we sent, so the create is verified",
  );
  assert.equal(reads, 1, 'the reload runs for "?" as well: that is the lagging-list case it exists for');
  reads = 0;
  assert.match(
    raceAfterCreate("d1", "?", [ours, seen], target, () => {
      reads += 1;
      return [];
    }),
    /nothing was verified/,
    "without a matcher a second read still can't name it",
  );
  assert.equal(reads, 1, "and the id is looked for once more rather than skipped");
  reads = 0;
  assert.match(
    raceAfterCreate(
      "d1",
      "?",
      [ours, seen],
      target,
      () => {
        reads += 1;
        return [];
      },
      identify,
    ),
    /nothing was verified/,
    "the second list misses it too, so the split stays unverified",
  );
  assert.equal(reads, 1);
  reads = 0;
  // a printed id survives the re-read unchanged: identify returns what cf said, so the search is the same one
  assert.equal(
    raceAfterCreate(
      "d1",
      "d3",
      [seen],
      target,
      () => {
        reads += 1;
        return [ours, seen];
      },
      () => "d3",
    ),
    "",
    "an id cf printed is found on the second list",
  );
  assert.equal(reads, 1);
  reads = 0;
  // a second read that failed is said as a failed read, not as a list that lacks the split
  assert.match(
    raceAfterCreate("d1", "d3", [seen], target, () => {
      reads += 1;
      return undefined;
    }),
    /the deployments list was read again after the create and that read failed/,
    "the text says the read failed",
  );
  assert.equal(reads, 1);
  assert.doesNotMatch(
    raceAfterCreate("d1", "d3", [seen], target, () => undefined),
    /is not in the deployments list read after the create/,
    "never as a list that was read and came back without it",
  );
  assert.equal(raceAfterCreate("d1", "d3", [ours, seen], target, undefined), "", "no reload given: the old behaviour");
});

// The re-read after a split's create must not end the command: a cf call that fails and output the parser rejects both
// reach the caller as undefined, which is what lets it print the create first and then unverifiedCreate.
test("readDeployments reports a failed read as nothing, never as a throw or an exit", () => {
  const body = JSON.stringify({
    deployments: [
      {
        id: "d2",
        created_on: at(2),
        versions: [{ version_id: NEW, percentage: 100 }],
        annotations: { "workers/message": "rollout step" },
      },
    ],
  });
  const calls: string[][] = [];
  const run =
    (status: number | null, stdout: string): CfRunner =>
    (args) => {
      calls.push(args);
      return { status, stdout };
    };
  assert.deepEqual(readDeployments(run(0, body), "prof", "pixfray"), [
    { id: "d2", created_on: at(2), message: "rollout step", versions: [{ version_id: NEW, percentage: 100 }] },
  ]);
  assert.deepEqual(calls[0], deploymentsListArgs("prof", "pixfray"), "the arguments come from the shared list");
  assert.deepEqual(
    calls[0],
    ["--profile", "prof", "workers", "deployments", "list", "--worker", "pixfray", "--per-page", "10"],
    "the same list the pre-create read asks for",
  );
  assert.equal(readDeployments(run(1, ""), "prof", "pixfray"), undefined, "a non-zero cf exit is a failed read");
  assert.equal(readDeployments(run(null, ""), "prof", "pixfray"), undefined, "so is a call that never ran");
  assert.equal(readDeployments(run(0, "not json"), "prof", "pixfray"), undefined, "so is output that isn't JSON");
  assert.equal(readDeployments(run(0, "{}"), "prof", "pixfray"), undefined, "so is JSON with no deployments array");
});

// The create is the one-way step: a list read that fails after it is reported as an unverified create, never as a
// command that might not have moved traffic (scripts/deploy.ts prints the create before this line can run).
test("a create whose after-image could not be read says the create returned", () => {
  const named = unverifiedCreate("d7", [{ version_id: NEW, percentage: 10 }]);
  assert.match(named, /the create returned .* as d7/);
  assert.match(named, /could not be read afterwards, so nothing was verified/);
  assert.match(named, /A traffic move that did land stays live/);
  const unnamed = unverifiedCreate(undefined, [{ version_id: NEW, percentage: 10 }]);
  assert.match(unnamed, /as a deployment cf did not name/);
  assert.ok(!unnamed.includes("undefined"), "the missing id is said in words");
});

// cf's create output doesn't always carry the new deployment's id. Taking the newest list entry for ours would name
// another session's deployment as ours, and the restore line built on it points at traffic that is live on purpose.
test("the split's own id: what cf printed, else the one entry that matches what we sent", () => {
  const versions = [
      { version_id: NEW, percentage: 10 },
      { version_id: OLD, percentage: 90 },
    ],
    seen = withId("d1", single(OLD, 1)),
    mine = splitOf(3, [NEW, 10], [OLD, 90]),
    theirs = withId("d2", single(OLDER, 2), "production: branch 1234567 (0.18.14)");
  assert.equal(ourDeploymentId("d9", versions, "rollout start", "d1", [theirs, seen]), "d9", "cf printed it");
  assert.equal(
    ourDeploymentId(undefined, versions, "rollout start", "d1", [withId("d3", mine, "rollout start"), theirs, seen]),
    "d3",
    "ours is the entry that matches, not the newest one",
  );
  assert.equal(
    ourDeploymentId(undefined, versions, "rollout start", "d1", [theirs, withId("d3", mine, "rollout start"), seen]),
    "d3",
    "however the two are ordered",
  );
  assert.equal(ourDeploymentId(undefined, versions, "rollout start", "d1", [theirs, seen]), "?", "none matches");
  assert.equal(
    ourDeploymentId(undefined, versions, "rollout start", "d1", [
      withId("d4", mine, "rollout start"),
      withId("d3", mine, "rollout start"),
      seen,
    ]),
    "?",
    "two match: the create can't be told from a twin, so nothing is claimed",
  );
  assert.equal(
    ourDeploymentId(undefined, versions, "rollout step", "d1", [withId("d3", mine, "rollout start"), seen]),
    "?",
    "same traffic split, another message: not enough to call it ours",
  );
  assert.equal(
    ourDeploymentId(undefined, versions, "rollout start", "gone", [withId("d3", mine, "rollout start"), theirs]),
    "?",
    "the anchor isn't in the list, so nothing is known about which entries are newer than it",
  );
  assert.equal(
    ourDeploymentId(undefined, versions, "rollout start", undefined, [withId("d3", mine, "rollout start"), theirs]),
    "d3",
    "no anchor: the whole list is searched",
  );
});

test("the way back names a command that runs: rollback for one version, the exact split for two", () => {
  // `as const`: RolloutTarget.mode is the literal union Mode (see `target` above)
  const staging = { mode: "test" as const, profile: "ness", worker: "pixfray-test" };
  assert.equal(
    restoreCommand(target, withId("d2", single(OLDER, 2))),
    "node scripts/deploy.ts rollout rollback --profile ness --version 99b366c3-487b-41da-bde9-f38c3afd456f",
  );
  assert.equal(
    restoreCommand(staging, withId("d2", single(OLDER, 2))),
    "node scripts/deploy.ts rollout rollback --mode test --profile ness --version 99b366c3-487b-41da-bde9-f38c3afd456f",
  );
  const back = restoreCommand(staging, withId("d2", splitOf(2, [OLDER, 40], [NEW, 60])));
  assert.match(back, /^bunx cf --profile ness workers deployments create --worker pixfray-test --body '/);
  // the printed body is a create the wrapper itself would send, with the lost split's own shares
  assert.deepEqual(JSON.parse(back.slice(back.indexOf("'{") + 1, -1)).versions, [
    { version_id: OLDER, percentage: 40 },
    { version_id: NEW, percentage: 60 },
  ]);
  // a list entry no create can be built from (its shares don't sum to 100, or an id that isn't a version uuid) is said
  // in words: this line goes into a race report, and throwing here would lose the rest of it
  const broken = restoreCommand(target, withId("d2", splitOf(2, [OLDER, 40], [NEW, 40])));
  assert.match(broken, /^restore it by hand: /, broken);
  assert.ok(broken.includes(`${OLDER} 40%`) && broken.includes(`${NEW} 40%`), "it still names both halves");
  assert.equal(
    restoreCommand(target, withId("d2", { created_on: at(2), versions: [] })),
    "restore it by hand: no versions listed",
  );
  const racedBroken = raceAfterCreate(
    "d1",
    "d3",
    [
      withId("d3", splitOf(3, [NEW, 10], [OLD, 90])),
      withId("d2", splitOf(2, [OLDER, 40], [NEW, 40]), "another rollout"),
      withId("d1", single(OLD, 1)),
    ],
    target,
  );
  assert.match(racedBroken, /restore it by hand: /, "the race report carries the wording instead of a command");
});

// The check runs after the create, so it can't be the pre-create one (review 2026-12-18-224806 left the window open).
test("scripts/deploy.ts verifies the list again after the create it planned", () => {
  const source = readFileSync("scripts/deploy.ts", "utf8");
  const split = /const split = \(versions[\s\S]*?\n {2}\};/.exec(source)?.[0] || "";
  assert.ok(split, "the rollout's split helper is still the one place traffic moves");
  assert.match(split, /changedSince\(seen\.id, deployments\(\)\)/, "the narrow window is checked before the create");
  assert.ok(split.indexOf("changedSince(") < split.indexOf("cfJson(args"), "before the create");
  assert.ok(split.indexOf("cfJson(args") < split.indexOf("raceAfterCreate("), "and the rest after it");
  // the create is printed before the after-image is read, and that read cannot exit the command
  assert.ok(
    split.indexOf("cfJson(args") < split.indexOf("deployment ${printed"),
    "the create is reported before anything that can still fail",
  );
  assert.ok(split.indexOf("const after = again()") > split.indexOf("deployment ${printed"), "then the list is re-read");
  assert.match(split, /if \(!after\) fail\(unverifiedCreate\(/, "a failed re-read says the create returned");
  // which read that is: the one that reports instead of exiting, tested in readDeployments above
  assert.match(split, /const again = \(\) => readDeployments\(cfRead/, "the post-create read is the non-exiting one");
  assert.match(split, /raceAfterCreate\(\s*seen\.id,\s*id,\s*after,/, "named against the list read after the create");
  // the id it reports with: ours by content (versions + message among the entries newer than the anchor), not
  // "the newest entry", and the list is read once more before the split is called missing
  assert.ok(split.includes("ourDeploymentId("), "the id is matched, not assumed");
  assert.ok(!split.includes("after[0]?.id"), "the newest entry is never taken for ours");
  assert.match(split, /printed,\s*versions,\s*message,\s*seen\.id,\s*list\)/, "matched against what the create sent");
  assert.match(
    split,
    /raceAfterCreate\([\s\S]*?again,\s*namedOn,?\s*\)/,
    "the re-read and the matcher are handed to the checker",
  );
  assert.match(
    split,
    /named !== id\) console\.log\(`  the deployments list names this create \$\{named\}`\)/,
    "an id the second read names is still reported",
  );
});

// Session A promotes NEW, session B full-deploys LATER (which contains NEW): A's bare rollback would have sent 100% to
// NEW and undone B's deploy (issue 3).
test("a bare rollback undoes only a rollout: a split, or the promote right after one", () => {
  const LATER = "7a7a7a7a-0000-4000-8000-00000000000b";
  const history = [single(OLD, 1), single(OLDER, 0)];
  const during = [splitOf(2, [NEW, 10], [OLD, 90]), ...history];
  assert.equal(rollbackRefusal(during, "", false), "");
  const promoted = [withId("p", single(NEW, 3), "rollout promote"), ...during];
  assert.equal(rollbackRefusal(promoted, "", false), "");
  const fullOver = [withId("z", single(LATER, 4), "production: main 7a7a7a7 (0.18.16)"), ...promoted];
  assert.equal(planRollback(fullOver).target, NEW);
  assert.match(
    rollbackRefusal(fullOver, "", false),
    /7a7a7a7a-0000-4000-8000-00000000000b serves all traffic from deployment z.*0\.18\.16.*--version <uuid> or --force/,
  );
  assert.equal(rollbackRefusal(fullOver, NEW, false), "", "--version names the target");
  assert.equal(rollbackRefusal(fullOver, "", true), "", "--force after reading the commits");
  // a second bare rollback (the serving version came from the first one) refuses too
  const rolledBack = [withId("r", single(OLD, 3), "rollout rollback"), ...promoted.slice(1)];
  assert.match(rollbackRefusal(rolledBack, "", false), /not from a rollout promote/);
  assert.match(rollbackRefusal(history, "", false), /not from a rollout promote/);
  assert.equal(rollbackRefusal([], "", false), "");
});

// After a full deploy the check's failure line suggested a bare rollback, which then refused (review
// 2026-12-18-231552). The hint names a command that runs in each state.
test("rollout check's failure hint names a rollback that runs: bare in a rollout, --version after a full deploy", () => {
  const history = [single(OLD, 1), single(OLDER, 0)];
  const during = [splitOf(2, [NEW, 10], [OLD, 90]), ...history];
  const promoted = [withId("p", single(NEW, 3), "rollout promote"), ...during];
  for (const list of [during, promoted]) {
    assert.equal(checkFailureHint("production", list), "roll back with node scripts/deploy.ts rollout rollback");
    assert.equal(rollbackRefusal(list, "", false), "", "the suggested bare rollback runs");
  }
  assert.equal(checkFailureHint("test", during), "roll back with node scripts/deploy.ts rollout rollback --mode test");
  const fullDeploy = [withId("f", single(NEW, 2), "production: main 5c1e0a3 (0.18.15)"), ...history];
  const hint = checkFailureHint("production", fullDeploy);
  assert.match(hint, /bare rollback refuses/);
  assert.ok(hint.includes(`node scripts/deploy.ts rollout rollback --version ${OLD} `), hint);
  assert.ok(hint.includes("node scripts/deploy.ts rollout rollback --force"), hint);
  assert.equal(rollbackRefusal(fullDeploy, OLD, false), "", "the suggested --version rollback runs");
  assert.match(checkFailureHint("test", fullDeploy), /rollback --mode test --version /);
  assert.match(checkFailureHint("production", [single(NEW, 1)]), /--version <uuid>/, "no earlier version to name");
  // the check prints this hint, not a fixed bare rollback
  const source = readFileSync("scripts/deploy.ts", "utf8");
  assert.match(source, /rollout check: \$\{failed\} problem\(s\); \$\{checkFailureHint\(opts\.mode, list\)\}/);
});

// Release 0.18.15 (first real use): version 7322536f predates the BUILD_COMMIT binding and printed as "unknown commit
// (?)" in rollout status and check, while the deploy guard found 45dcb99 from its main-45dcb99 tag.
test("rollout status and check name a pre-binding version's commit from its tag, as the deploy guard does", () => {
  const SHA = "45dcb99" + "0".repeat(33);
  const git: Git = (args) =>
    args.join(" ") === "rev-parse --verify --quiet 45dcb99^{commit}"
      ? { status: 0, stdout: SHA + "\n" }
      : { status: 1, stdout: "" };
  const v = (commit: string, tag: string): RolloutVersion => ({
    id: OLD,
    commit,
    version: "",
    tag,
    message: "",
    createdOn: "",
    detail: {},
  });
  assert.equal(versionLine(v("", "main-45dcb99"), 90, git), `  ${OLD} 90%: ${SHA} (from tag) (?), tag main-45dcb99`);
  const bound = "a".repeat(40);
  assert.equal(
    versionLine({ ...v(bound, "main-aaaaaaa"), version: "0.18.15" }, 10, git),
    `  ${OLD} 10%: ${bound} (0.18.15), tag main-aaaaaaa`,
  );
  assert.match(
    versionLine(v("", "main-1234567"), 100, git),
    /: unknown commit \(\?\), tag main-1234567$/,
    "git lacks it",
  );
  assert.match(versionLine(v("", ""), 100, git), /: unknown commit \(\?\), tag none$/);
  // status, check and rollback all print through versionLine with the repo's git
  const source = readFileSync("scripts/deploy.ts", "utf8");
  assert.match(source, /versionLine\(v, share, git\)/);
});

// Release 0.18.15: rollout status on a single full-deploy version printed `undo: ... rollout rollback`, which
// rollbackRefusal refuses there. Status names the rollback that runs in each state.
test("rollout status's undo line is a rollback that runs: bare in a rollout, --version after a full deploy", () => {
  const history = [single(OLD, 1), single(OLDER, 0)];
  const during = [splitOf(2, [NEW, 10], [OLD, 90]), ...history];
  const promoted = [withId("p", single(NEW, 3), "rollout promote"), ...during];
  const fullDeploy = [withId("f", single(NEW, 2), "production: main 5c1e0a3 (0.18.15)"), ...history];
  const undoOf = (mode: "test" | "production", state: "split" | "promoted", list: Deployment[]) =>
    (nextCommands(mode, state, NEW, "https://pixfray.xyz", list).find((l) => l.startsWith("undo:")) || "").replace(
      /^undo: +/,
      "",
    );
  assert.equal(undoOf("production", "split", during), "node scripts/deploy.ts rollout rollback");
  assert.equal(undoOf("production", "promoted", promoted), "node scripts/deploy.ts rollout rollback");
  assert.equal(
    undoOf("production", "promoted", fullDeploy),
    `node scripts/deploy.ts rollout rollback --version ${OLD}`,
  );
  assert.equal(
    undoOf("test", "promoted", fullDeploy),
    `node scripts/deploy.ts rollout rollback --mode test --version ${OLD}`,
  );
  assert.equal(
    undoOf("production", "promoted", [single(NEW, 1)]),
    "node scripts/deploy.ts rollout rollback --version <uuid>",
  );
  // a rollout with so many steps that the list holds only splits: no earlier version to pick, so a bare one can't run
  const onlySplits = [splitOf(3, [NEW, 20], [OLD, 80]), splitOf(2, [NEW, 10], [OLD, 90])];
  assert.equal(planRollback(onlySplits).target, null);
  assert.equal(undoOf("production", "split", onlySplits), "node scripts/deploy.ts rollout rollback --version <uuid>");
  assert.match(checkFailureHint("production", onlySplits), /^roll back with .* --version <uuid>$/);
  // every suggested command passes rollbackRefusal
  for (const list of [during, promoted, fullDeploy]) {
    const version =
      /--version (\S+)/.exec(undoOf("production", isSplit(list[0]) ? "split" : "promoted", list))?.[1] || "";
    assert.equal(rollbackRefusal(list, version, false), "");
  }
  // status passes the deployments list it read
  const source = readFileSync("scripts/deploy.ts", "utf8");
  assert.match(source, /nextCommands\(opts\.mode, state, roles\?\.next \|\| mainOf\(latest\), origin, list\)/);
});
