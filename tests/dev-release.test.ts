// Deploy flow: scripts/release.ts logic against a fake Cloudflare API, and the workflow YAML files.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  parseArgs,
  planDeploy,
  planRollback,
  findVersionByTag,
  missingSecrets,
  mainVersion,
  run,
} from "../scripts/release.ts";
import type { Loose } from "./fakes.ts";

// The release script deploy.yml runs, as its own literal so a rename can follow it.
const RELEASE = "scripts/release.ts";

// The init api() in scripts/release.ts passes to the fake fetch.
type FakeInit = { method?: string; body?: string; headers: Record<string, string> };
// A workflow step and job as the YAML tests read them.
type Step = {
  id?: string;
  name?: string;
  run?: string;
  uses?: string;
  with?: { cache?: unknown; "no-cache"?: unknown };
};
type Job = { steps: Step[] };

const V = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;
const ENV = { CLOUDFLARE_API_TOKEN: "test-only-cf", CLOUDFLARE_ACCOUNT_ID: "a".repeat(32) };
const deployments = [
  { id: "d1", created_on: "2026-09-29T00:00:00Z", versions: [{ version_id: V(1), percentage: 100 }] },
  {
    id: "d3",
    created_on: "2026-10-01T00:00:00Z",
    versions: [
      { version_id: V(3), percentage: 90 },
      { version_id: V(2), percentage: 10 },
    ],
  },
  { id: "d2", created_on: "2026-09-30T00:00:00Z", versions: [{ version_id: V(2), percentage: 100 }] },
];

test("release arguments are validated", () => {
  assert.deepEqual(parseArgs(["deploy", "--target", "test", "--tag", "gh-1"]), {
    command: "deploy",
    target: "test",
    tag: "gh-1",
    percentage: 100,
    message: "",
  });
  assert.equal(parseArgs(["deploy", "--target", "production", "--percentage", "25"]).percentage, 25);
  assert.equal(parseArgs(["deploy", "--target", "production", "--tag", "x".repeat(40)]).tag.length, 25);
  for (const argv of [
    [],
    ["ship", "--target", "test"],
    ["deploy"],
    ["deploy", "--target", "staging"],
    ["deploy", "--target", "test", "--percentage", "50"],
    ["deploy", "--target", "production", "--percentage", "0"],
    ["deploy", "--target", "production", "--percentage", "1.5"],
    ["rollback", "--target", "test", "--version", "v1"],
    ["deploy", "--target", "test", "--force"],
  ])
    // node:assert treats an undefined matcher as "any error"; @types/node's overloads leave undefined out
    assert.throws(() => parseArgs(argv), undefined as never, argv.join(" "));
});

test("deploy and rollback plans pick the right versions", () => {
  assert.equal(mainVersion(deployments[1]), V(3));
  assert.deepEqual(planDeploy(deployments, V(4), 100), {
    previous: V(3),
    versions: [{ version_id: V(4), percentage: 100 }],
  });
  assert.deepEqual(planDeploy(deployments, V(4), 10), {
    previous: V(3),
    versions: [
      { version_id: V(4), percentage: 10 },
      { version_id: V(3), percentage: 90 },
    ],
  });
  assert.deepEqual(planDeploy([], V(4), 10).versions, [{ version_id: V(4), percentage: 100 }]);
  assert.deepEqual(planRollback(deployments), { previous: V(3), target: V(2) });
  assert.deepEqual(planRollback(deployments, V(1)), { previous: V(3), target: V(1) });
  assert.equal(planRollback([deployments[0]!]).target, null); // the fixture list has three entries
  const tagged = [
    { id: V(5), metadata: { created_on: "1" }, annotations: { "workers/tag": "gh-a" } },
    { id: V(6), metadata: { created_on: "2" }, annotations: { "workers/tag": "gh-a" } },
  ];
  assert.equal(findVersionByTag(tagged, "gh-a"), V(6));
  assert.equal(findVersionByTag([], "gh-a"), null);
  assert.deepEqual(missingSecrets({ resources: { bindings: [{ name: "AUTH_SECRET", type: "secret_text" }] } }), [
    "INTERNAL_SECRET",
  ]);
});

const BOTH_SECRETS = [{ name: "AUTH_SECRET" }, { name: "INTERNAL_SECRET" }];

// versionBindings is the new version V(7); targetBindings is the rollback target V(2).
function fakeCloudflare(versionBindings = BOTH_SECRETS, targetBindings = BOTH_SECRETS) {
  // stub call records: the tests read them by property
  const calls: Loose[] = [];
  // api() always passes init with headers; the empty default only mirrors fetch's signature
  const fetch = async (url: string, init: FakeInit = {} as FakeInit) => {
    const u = new URL(url),
      method = init.method || "GET";
    calls.push({
      path: u.pathname,
      method,
      body: init.body ? JSON.parse(init.body) : undefined,
      auth: init.headers.Authorization,
    });
    const ok = (result: unknown) => new Response(JSON.stringify({ success: true, result }));
    if (u.pathname.endsWith("/deployments") && method === "GET") return ok({ deployments });
    if (u.pathname.endsWith("/deployments") && method === "POST") return ok({ id: "new" });
    if (u.pathname.endsWith("/versions"))
      return ok({
        items: [
          {
            id: V(7),
            metadata: { created_on: "2026-10-01T01:00:00Z" },
            annotations: { "workers/tag": "gh-abc1234-99" },
          },
        ],
      });
    if (u.pathname.endsWith("/versions/" + V(7))) return ok({ resources: { bindings: versionBindings } });
    if (u.pathname.endsWith("/versions/" + V(2))) return ok({ resources: { bindings: targetBindings } });
    return new Response(JSON.stringify({ success: false, errors: [{ message: "not found" }] }), { status: 404 });
  };
  return { calls, fetch };
}

test("deploy uploads, verifies secrets, then moves traffic on the right Worker", async () => {
  const cf = fakeCloudflare(),
    uploads: unknown[] = [],
    logs: string[] = [];
  const result = await run(
    parseArgs([
      "deploy",
      "--target",
      "production",
      "--percentage",
      "20",
      "--tag",
      "gh-abc1234-99",
      "--message",
      "promote #7",
    ]),
    ENV,
    { fetch: cf.fetch, upload: (o: unknown) => uploads.push(o), summary: (l: string[]) => logs.push(...l) },
  );
  assert.equal(uploads.length, 1);
  assert.equal(result.versionId, V(7));
  const post = cf.calls.find((c) => c.method === "POST");
  assert.equal(post.path, `/client/v4/accounts/${"a".repeat(32)}/workers/scripts/nesszerra-mini-chat/deployments`);
  assert.deepEqual(post.body, {
    strategy: "percentage",
    versions: [
      { version_id: V(7), percentage: 20 },
      { version_id: V(3), percentage: 80 },
    ],
    annotations: { "workers/message": "promote #7" },
  });
  assert.ok(cf.calls.every((c) => c.auth === "Bearer test-only-cf"));
  assert.ok(logs.some((l) => l.includes(V(7))));
  assert.ok(!logs.join("\n").includes("test-only-cf"));
});

test("deploy refuses to move traffic to a version without the Worker secrets", async () => {
  const cf = fakeCloudflare([{ name: "AUTH_SECRET" }]);
  await assert.rejects(
    run(parseArgs(["deploy", "--target", "test", "--tag", "gh-abc1234-99"]), ENV, {
      fetch: cf.fetch,
      upload() {},
      summary() {},
    }),
    /missing secrets INTERNAL_SECRET/,
  );
  assert.ok(!cf.calls.some((c) => c.method === "POST"));
  assert.ok(cf.calls.every((c) => c.path.includes("/nesszerra-mini-chat-test/")));
});

test("rollback points all traffic at the previous version; dry run changes nothing", async () => {
  const cf = fakeCloudflare();
  const plan = await run(parseArgs(["rollback", "--target", "production", "--message", "bad deploy"]), ENV, {
    fetch: cf.fetch,
    summary() {},
  });
  assert.equal(plan.target, V(2));
  assert.deepEqual(cf.calls.at(-1).body.versions, [{ version_id: V(2), percentage: 100 }]);
  const dry = fakeCloudflare();
  await run(parseArgs(["rollback", "--target", "test", "--dry-run"]), ENV, { fetch: dry.fetch, summary() {} });
  assert.ok(!dry.calls.some((c) => c.method === "POST"));
  await assert.rejects(
    run(parseArgs(["rollback", "--target", "test"]), {}, { fetch: dry.fetch }),
    /CLOUDFLARE_API_TOKEN/,
  );
});

async function captureWarnings(fn: () => Promise<unknown>): Promise<{ warnings: string[] }> {
  const saved = console.warn,
    warnings: string[] = [];
  console.warn = (...parts: unknown[]) => warnings.push(parts.join(" "));
  try {
    await fn();
  } finally {
    console.warn = saved;
  }
  return { warnings };
}

test("rollback reads the target's secrets first and moves traffic when both are there", async () => {
  const cf = fakeCloudflare();
  await run(parseArgs(["rollback", "--target", "production", "--version", V(2)]), ENV, {
    fetch: cf.fetch,
    summary() {},
  });
  const read = cf.calls.findIndex((c) => c.method === "GET" && c.path.endsWith("/versions/" + V(2)));
  const post = cf.calls.findIndex((c) => c.method === "POST");
  assert.ok(read >= 0 && read < post);
  assert.deepEqual(cf.calls[post].body.versions, [{ version_id: V(2), percentage: 100 }]);
});

test("rollback refuses a target missing INTERNAL_SECRET and moves no traffic", async () => {
  const cf = fakeCloudflare(undefined, [{ name: "AUTH_SECRET" }]);
  await assert.rejects(
    run(parseArgs(["rollback", "--target", "production", "--version", V(2)]), ENV, { fetch: cf.fetch, summary() {} }),
    (error: Error) =>
      /missing secrets INTERNAL_SECRET/.test(error.message) && /Traffic was not moved/.test(error.message),
  );
  assert.ok(!cf.calls.some((c) => c.method === "POST"));
});

test("rollback refuses a target missing both secrets and names both", async () => {
  const cf = fakeCloudflare(undefined, []);
  await assert.rejects(
    run(parseArgs(["rollback", "--target", "production", "--version", V(2)]), ENV, { fetch: cf.fetch, summary() {} }),
    /missing secrets AUTH_SECRET, INTERNAL_SECRET/,
  );
  assert.ok(!cf.calls.some((c) => c.method === "POST"));
});

test("rollback with no version checks the previous version's secrets before moving traffic", async () => {
  const cf = fakeCloudflare(undefined, [{ name: "INTERNAL_SECRET" }]);
  await assert.rejects(
    run(parseArgs(["rollback", "--target", "production"]), ENV, { fetch: cf.fetch, summary() {} }),
    /missing secrets AUTH_SECRET/,
  );
  assert.ok(cf.calls.some((c) => c.method === "GET" && c.path.endsWith("/versions/" + V(2))));
  assert.ok(!cf.calls.some((c) => c.method === "POST"));
});

test("rollback warns and still moves traffic when the target's details can't be read", async () => {
  const cf = fakeCloudflare();
  let reads = 0;
  // api() always passes init with headers; the empty default only mirrors fetch's signature
  const fetch = async (url: string, init: FakeInit = {} as FakeInit) => {
    if (new URL(url).pathname.endsWith("/versions/" + V(2))) {
      reads += 1;
      return new Response(JSON.stringify({ success: false, errors: [{ message: "boom" }] }), { status: 500 });
    }
    return cf.fetch(url, init);
  };
  const { warnings } = await captureWarnings(() =>
    run(parseArgs(["rollback", "--target", "production", "--version", V(2)]), ENV, { fetch, summary() {} }),
  );
  assert.equal(reads, 1);
  assert.ok(warnings.some((w) => /could not read/.test(w) && /secrets/.test(w)));
  assert.deepEqual(cf.calls.at(-1).body.versions, [{ version_id: V(2), percentage: 100 }]);
});

// Bun parses the YAML (YAML 1.2, so `on` stays a string). Bun runs every script here, so a missing Bun fails the
// test instead of skipping it.
function loadYaml(file: string) {
  const out = spawnSync(
    "bun",
    ["-e", "console.log(JSON.stringify(Bun.YAML.parse(await Bun.file(process.argv[1]).text())))", file],
    { encoding: "utf8" },
  );
  if (out.error || out.status !== 0) assert.fail("YAML did not parse: " + (out.error?.message || out.stderr));
  return JSON.parse(out.stdout);
}

test("deploy workflow parses and exposes the inputs /api/dev dispatches", () => {
  const wf = loadYaml(".github/workflows/deploy.yml");
  const on = wf.on;
  const inputs = on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(inputs).sort(), [
    "hotfix",
    "operation",
    "percentage",
    "reason",
    "request_id",
    "sha",
    "target",
    "version_id",
  ]);
  assert.deepEqual(inputs.operation.options, ["deploy", "rollback"]);
  assert.deepEqual(inputs.target.options, ["test", "production"]);
  assert.deepEqual(Object.keys(wf.jobs).sort(), ["check", "release", "rollback"]);
  assert.deepEqual(wf.permissions, { contents: "read" });
  assert.match(wf["run-name"], /inputs\.request_id/);
  for (const job of Object.values<Job>(wf.jobs))
    for (const step of job.steps) {
      // Untrusted inputs must reach shell only through env.
      if (step.run) assert.doesNotMatch(step.run, /\$\{\{/, step.name || step.run);
    }
  const src = readFileSync(".github/workflows/deploy.yml", "utf8");
  assert.ok(src.includes("node " + RELEASE + " deploy"), "deploy.yml runs " + RELEASE + " deploy");
  assert.ok(src.includes("node " + RELEASE + " rollback"), "deploy.yml runs " + RELEASE + " rollback");
});

test("deploy workflow keeps the Cloudflare token out of check and deploys the commit check verified", () => {
  const wf = loadYaml(".github/workflows/deploy.yml");
  const { check, release } = wf.jobs;
  const tokenJobs = Object.keys(wf.jobs).filter((job) => JSON.stringify(wf.jobs[job]).includes("CLOUDFLARE_API_TOKEN"));
  assert.deepEqual(tokenJobs, ["release", "rollback"]);
  assert.equal(check.environment, undefined, "check has no environment");
  assert.deepEqual(check.permissions, { contents: "read" });
  const tokenSteps = release.steps.filter((s: Step) => JSON.stringify(s).includes("CLOUDFLARE_API_TOKEN"));
  assert.deepEqual(tokenSteps, [release.steps.at(-1)]);
  const releaseRuns = release.steps.map((s: Step) => s.run || "").join("\n");
  assert.doesNotMatch(releaseRuns, /\bbun (run (check|format|lint|test|typecheck)|test)\b/);
  assert.equal(release.needs, "check");
  assert.equal(check.outputs.sha, "${{ steps.verify.outputs.sha }}");
  const index = (match: (s: Step) => boolean) => check.steps.findIndex(match);
  const verify = index((s: Step) => s.id === "verify");
  const install = index((s: Step) => s.run === "bun install --frozen-lockfile");
  const runCheck = index((s: Step) => s.run === "bun run check");
  assert.ok(verify >= 0 && verify < install && install < runCheck, "verify runs before install and check");
  const checkout = release.steps.find((s: Step) => String(s.uses).startsWith("actions/checkout@"));
  assert.equal(checkout.with.ref, "${{ needs.check.outputs.sha }}");
  assert.equal(release.if, "inputs.operation == 'deploy'", "release never runs after check fails");
  assert.deepEqual(release.permissions, { contents: "read" });
  assert.doesNotMatch(JSON.stringify(check), /secrets\./, "check reads no secrets");
  assert.equal(release.env.VERIFIED_SHA, "${{ needs.check.outputs.sha }}");
  assert.match(releaseRuns, /test "\$SHA" = "\$VERIFIED_SHA"/, "release re-checks the checkout");
  const restoresCache = (s: Step) =>
    String(s.uses).startsWith("actions/cache") ||
    (String(s.uses).startsWith("oven-sh/setup-bun@") && s.with?.["no-cache"] !== true) ||
    (String(s.uses).startsWith("actions/setup-node@") && s.with?.cache !== undefined);
  assert.deepEqual(release.steps.filter(restoresCache), [], "release restores no cache check or CI could write");
});

test("deploy workflow runs rollbacks only from the base branch, before any checkout", () => {
  const { rollback } = loadYaml(".github/workflows/deploy.yml").jobs;
  assert.equal(rollback.env.REF_NAME, "${{ github.ref_name }}");
  assert.match(rollback.steps[0].run, /\[ "\$REF_NAME" = "\$BASE_BRANCH" \] \|\| \{[^}]*exit 1; \}/);
});

test("CircleCI runs every check in one job on pinned tools and holds no secrets or deploys", () => {
  const file = ".circleci/config.yml";
  const { jobs, workflows } = loadYaml(file);
  assert.deepEqual(Object.keys(jobs), ["check"]);
  assert.deepEqual(workflows.ci.jobs, ["check"]);
  assert.match(jobs.check.docker[0].image, /@sha256:[0-9a-f]{64}$/, "the image is pinned by digest");
  assert.deepEqual(jobs.check.steps[0], { checkout: { method: "full" } }, "the secret scan sees the whole history");
  // as: a step is a string, { run: string } or { run: { command } }; anything else has no command to read
  const runs = (jobs.check.steps as { run?: string | { command: string } }[]).map(({ run }) =>
    typeof run === "object" ? run.command : (run ?? ""),
  );
  for (const command of ["bun install --frozen-lockfile", "bun run check", "bunx cf build", "bun run audit"])
    assert.ok(runs.includes(command), command);
  assert.ok(runs.includes("gitleaks git --config .gitleaks.toml --redact --no-banner ."), "the secret scan can fail");
  const downloads = runs.join("\n");
  assert.equal(downloads.match(/curl /g)?.length, downloads.match(/sha256sum -c/g)?.length, "each download is checked");
  assert.doesNotMatch(readFileSync(file, "utf8"), /CLOUDFLARE|release\.ts|\bcontext:|_cache:/);
});

test("CI workflow runs on fork PRs into main and by hand in one job, scans for secrets and never sees secrets", () => {
  const wf = loadYaml(".github/workflows/ci.yml");
  const on = wf.on;
  assert.deepEqual(
    Object.keys(on).sort(),
    ["pull_request", "workflow_dispatch"],
    "no push trigger: every change reaches main through a PR that already ran CI",
  );
  assert.deepEqual(on.pull_request.branches, ["main"], "only PRs into main start a run");
  assert.deepEqual(Object.keys(wf.jobs), ["test"], "one job, so a run bills one rounded-up minute count");
  assert.equal(
    wf.jobs.test.if,
    "github.event_name == 'workflow_dispatch' || github.event.pull_request.head.repo.fork",
    "CircleCI checks the repo's own branches",
  );
  assert.equal(wf.concurrency["cancel-in-progress"], true);
  assert.ok(wf.jobs.test.steps.some((s: Step) => s.run === "bun run check"));
  const audited = wf.jobs.test.steps.some((s: Step) => s.run === "bun run audit");
  assert.ok(audited, "dependencies are audited");
  const scan = wf.jobs.test;
  assert.equal(scan.steps[0].with["fetch-depth"], 0, "the secret scan sees the whole history");
  const pinned = scan.steps.some((s: Step) => /sha256sum -c/.test(s.run || ""));
  assert.ok(pinned, "the gitleaks binary is checksum-pinned");
  assert.ok(scan.steps.some((s: Step) => /gitleaks git --config \.gitleaks\.toml --redact/.test(s.run || "")));
  assert.doesNotMatch(readFileSync(".github/workflows/ci.yml", "utf8"), /secrets\./);
});

test("rollback takes no percentage and deploy takes no version", () => {
  assert.equal(parseArgs(["rollback", "--target", "production"]).command, "rollback");
  assert.throws(
    () => parseArgs(["rollback", "--target", "production", "--percentage", "50"]),
    /rollback does not take --percentage/,
  );
  assert.throws(
    () => parseArgs(["deploy", "--target", "production", "--version", "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa"]),
    /deploy does not take --version/,
  );
});
