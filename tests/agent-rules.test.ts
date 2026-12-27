import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const SCRIPT = path.resolve("scripts/agent-rules.ts");
const SITE =
  'export default { owner: { login: "alice" }, builtinChannels: ["bobby"], bot: { production: "botty", test: "botty" }, ' +
  'origins: { production: "https://example.test", test: "https://test.example.test" }, channelDomains: { production: {}, test: {} } };\n';
const CLEAN_PACKAGE = JSON.stringify({ type: "module", scripts: {}, dependencies: {}, devDependencies: {} });

// Starts the real command line; resolves to its exit status, stdout and stderr.
function run(cwd: string, args: string[]) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { cwd });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

// Writes a temp repo root with the given files on top of a clean base, runs the checker there, and removes the root.
async function lint(files: Record<string, string>, args: string[] = []) {
  const dir = mkdtempSync(path.join(tmpdir(), "agent-rules-"));
  const base: Record<string, string> = {
    "package.json": CLEAN_PACKAGE,
    "site.config.js": SITE,
    "scripts/.keep": "",
    ...files,
  };
  try {
    for (const [name, content] of Object.entries(base)) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), content);
    }
    return await run(dir, args);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const expectRule = async (rule: string, files: Record<string, string>) => {
  const result = await lint(files);
  assert.notEqual(result.status, 0, "planted violation should fail");
  assert.match(result.stderr, new RegExp(`\\b${rule}:`));
};
// Plants each source in a file of its own, <stem>0.ts and up, and expects the rule to name every file.
const expectEach = async (rule: string, stem: string, sources: string[]) => {
  const result = await lint(Object.fromEntries(sources.map((source, i) => [`${stem}${i}.ts`, `${source}\n`])));
  assert.notEqual(result.status, 0, "planted violations should fail");
  sources.forEach((source, i) =>
    assert.match(result.stderr, new RegExp(`^${stem}${i}\\.ts:\\d+ ${rule}:`, "m"), `not caught: ${source}`),
  );
};
const expectClean = async (files: Record<string, string>) => {
  const result = await lint(files);
  assert.equal(result.status, 0, result.stderr);
};

test("mod-badges: mod badge ids only in server/badges.ts, .badges read only by the two readers", async () => {
  await Promise.all([
    expectRule("mod-badges", { "server/room.ts": 'const role = "moderator";\n' }),
    expectRule("mod-badges", { "server/room.ts": "const list = ev.badges;\n" }),
    expectEach("mod-badges", "server/x", [
      "const list = `${ev.badges.join()}`;",
      "const n = x! / ev.badges.length / c;",
      'const list = ev["badges"];',
      "const { badges } = ev;",
      "const sql = \"SELECT 1 FROM users WHERE role = 'moderator'\";",
      `const body = '{"set_id":"moderator"}';`,
    ]),
    expectClean({
      "server/badges.ts": 'export const MOD_BADGES = new Set(["moderator", "lead_moderator"]);\n',
      "server/eventsub.ts": "export const mod = ev.badges.some(Boolean);\n",
    }),
  ]);
});

test("casts-need-why: a cast, any or ! needs a reason on its line or the line above", async () => {
  await Promise.all([
    expectRule("casts-need-why", { "server/x.ts": "export const n = v as number;\n" }),
    expectClean({ "server/x.ts": "// v is a number once parsed\nexport const n = v as number;\n" }),
    // words in a regex and renames in an import list are not casts; a real one after either still counts
    expectClean({
      "server/x.ts":
        'import {\n  a as b,\n} from "./y.ts";\nexport const hit = b(/still shows d1 as the newest/, 1);\n',
    }),
    expectRule("casts-need-why", {
      "server/x.ts": 'import {\n  a as b,\n} from "./y.ts";\nexport const n = b as number;\n',
    }),
    expectRule("casts-need-why", { "server/x.ts": "export const n = f(/a as b/, v as number);\n" }),
    expectEach("casts-need-why", "server/x", [
      "export const n = a / (b as number) / c;",
      "export const n = a! / (b as number) / c;",
      "export function f(v: any): string {}",
      'export const n = JSON.parse("{}") as { a: string };',
      "export const n = v as [number, number];",
      "export const n = <number>v;",
      'export const n = new URL("https://a.test") as unknown;',
      "export const n = `${v as number}`;",
      "export const n = a[i!];",
      "export const n = i! + 1;",
      'const u = "https://a.test";\nexport const n = v as number;',
    ]),
    expectClean({ "server/x.ts": 'export const n = ["a"] as const;\nexport const help = "read a as b, or any";\n' }),
  ]);
});

test("wall-clock: Date.now and Math.random stay out of game.ts and room-*.ts", async () => {
  await Promise.all([
    expectRule("wall-clock", { "server/game.ts": "export const t = Date.now();\n" }),
    expectEach("wall-clock", "server/room-", [
      "export const t = `at ${Date.now()}`;",
      "export const t = a! / (b + Math.random()) / c;",
    ]),
    expectClean({ "server/game.ts": "// not Date.now()\nexport const next = (now: number) => now + 1;\n" }),
  ]);
});

test("file-size: a server or src file may not pass 800 lines", async () => {
  await Promise.all([
    expectRule("file-size", { "server/big.ts": "const a = 1;\n".repeat(801) }),
    expectClean({ "server/big.ts": "const a = 1;\n".repeat(800) }),
  ]);
});

test("server-imports-src: server code never imports from src/", async () => {
  await Promise.all([
    expectRule("server-imports-src", { "server/x.ts": 'import { f } from "../src/served/x.ts";\n' }),
    expectRule("server-imports-src", { "server/x.ts": 'const m = await import(\n  "../src/served/x.ts"\n);\n' }),
    expectClean({ "server/x.ts": 'import { g } from "./y.ts";\n' }),
  ]);
});

test("site-literals: a site login or domain is read from site.config.js, not typed", async () => {
  await Promise.all([
    expectRule("site-literals", { "server/x.ts": 'const login = "alice";\n' }),
    expectRule("site-literals", { "server/x.ts": "const url = `https://example.test/play/?c=${c}`;\n" }),
    expectEach("site-literals", "src/x", [
      "const sql = `SELECT * FROM channels WHERE login = 'alice'`;",
      'const html = `<input value="alice">`;',
    ]),
    expectClean({ "server/x.ts": 'const text = "malice, or alice in a sentence";\n' }),
    expectClean({ "server/x.ts": "const login = site.owner.login;\n" }),
  ]);
});

test("no-wrangler: deploys go through cf, never wrangler", async () => {
  await Promise.all([
    expectRule("no-wrangler", { "package.json": JSON.stringify({ scripts: { deploy: "wrangler deploy" } }) }),
    expectClean({ "package.json": JSON.stringify({ scripts: { deploy: "bunx cf deploy" } }) }),
  ]);
});

test("order-by-tiebreak: a timestamp-only ORDER BY adds a second key", async () => {
  await Promise.all([
    expectRule("order-by-tiebreak", { "server/q.ts": 'const sql = "SELECT a FROM t ORDER BY created_at";\n' }),
    expectClean({ "server/q.ts": 'const sql = "SELECT a FROM t ORDER BY created_at, rowid";\n' }),
  ]);
});

test("exact-deps: every dependency version is an exact x.y.z", async () => {
  await Promise.all([
    expectRule("exact-deps", { "package.json": JSON.stringify({ type: "module", dependencies: { zod: "^3.0.0" } }) }),
    expectClean({ "package.json": JSON.stringify({ type: "module", dependencies: { zod: "3.0.0" } }) }),
  ]);
});

test("agents-size: AGENTS.md is at most 8192 bytes", async () => {
  await Promise.all([
    expectRule("agents-size", { "AGENTS.md": "x".repeat(8193) }),
    expectClean({ "AGENTS.md": "x".repeat(8192) }),
  ]);
});

test("coderabbit-names: names with () in .coderabbit.yaml are defined in a .ts file", async () => {
  await Promise.all([
    expectRule("coderabbit-names", { ".coderabbit.yaml": "review: call missingThing()\n" }),
    expectClean({
      ".coderabbit.yaml": "review: call launchChrome()\n",
      "tests/chrome.ts": "export function launchChrome() {}\n",
    }),
  ]);
});

test("--update refuses an increase unless --allow-increase is passed, then a drop is noted", async () => {
  const cast: Record<string, string> = { "server/x.ts": "export const n = v as number;\n" };
  const refused = await lint(cast, ["--update"]);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /refused: casts-need-why server\/x\.ts/);

  const dir = mkdtempSync(path.join(tmpdir(), "agent-rules-update-"));
  try {
    const seed = (files: Record<string, string>) => {
      for (const [name, content] of Object.entries({
        "package.json": CLEAN_PACKAGE,
        "site.config.js": SITE,
        "scripts/.keep": "",
        ...files,
      })) {
        mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        writeFileSync(path.join(dir, name), content);
      }
    };
    seed(cast);
    assert.equal((await run(dir, ["--update", "--allow-increase"])).status, 0);
    const baseline = JSON.parse(readFileSync(path.join(dir, "scripts/agent-rules.baseline.json"), "utf8")) as Record<
      string,
      Record<string, number>
    >;
    assert.deepEqual(baseline["casts-need-why"], { "server/x.ts": 1 });

    seed({ "server/x.ts": "// v is a number once parsed\nexport const n = v as number;\n" });
    const dropped = await run(dir, []);
    assert.equal(dropped.status, 0, dropped.stderr);
    assert.match(
      dropped.stdout,
      /casts-need-why server\/x\.ts dropped from 1 to 0; run node scripts\/agent-rules\.ts --update/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("order-by-tiebreak: quoted and camelCase timestamp keys count too", async () => {
  await Promise.all([
    expectRule("order-by-tiebreak", {
      "server/feed.ts": "const sql = 'SELECT a FROM t ORDER BY \"created_at\" DESC';\n",
    }),
    expectRule("order-by-tiebreak", { "server/feed.ts": "const sql = 'SELECT a FROM t ORDER BY createdAt';\n" }),
    expectClean({ "server/feed.ts": "const sql = 'SELECT a FROM t ORDER BY \"created_at\", rowid';\n" }),
    expectClean({ "server/feed.ts": "const sql = 'SELECT a FROM t ORDER BY name';\n" }),
  ]);
});
