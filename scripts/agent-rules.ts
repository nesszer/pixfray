// Agent rules: checks that keep the guard rails in AGENTS.md and the docs true. A hard rule fails on any hit. A ratchet
// rule counts hits per file and fails only when a file rises above its entry in scripts/agent-rules.baseline.json, so
// existing debt can shrink but not grow. Run from the repo root: node scripts/agent-rules.ts [--update [--allow-increase]]
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

interface Hit {
  file: string;
  line: number;
  message: string;
}
interface RuleInfo {
  name: string;
  fix: string;
}
interface HardRule extends RuleInfo {
  run(ctx: Context): Hit[];
}
interface RatchetResult {
  hits: Hit[];
  counts: Record<string, number>;
}
interface RatchetRule extends RuleInfo {
  limit: number;
  run(ctx: Context): RatchetResult;
}
interface SiteValues {
  logins: string[];
  domains: string[];
}
interface Context {
  site: SiteValues;
}
interface SiteShape {
  owner: { login: string };
  builtinChannels: string[];
  bot: Record<string, string>;
  origins: Record<string, string>;
  channelDomains: Record<string, Record<string, unknown>>;
}
type Baseline = Record<string, Record<string, number>>;
interface Measured extends RatchetResult {
  rule: RatchetRule;
}

const BASELINE = "scripts/agent-rules.baseline.json";
const SELF = "scripts/agent-rules.ts";
const SKIP_DIRS = new Set([".git", "node_modules", "dist", ".wrangler", ".cloudflare"]);
const BADGE_READERS = new Set(["server/eventsub.ts", "server/sentry-rules.ts"]);
const LINE_LIMIT = 800;
const AGENTS_BYTE_LIMIT = 8192;
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/; // x.y.z with an optional tag
const ORDER_BY = /\bORDER\s+BY\b([\s\S]*?)(?=\bLIMIT\b|[`"';)]|$)/gi; // up to LIMIT or the end of the SQL string
const TIE_UNSAFE_KEY = /(^|_)(at|time)$|_seen$/i; // timestamps: two rows can share one
const CAST = /\sas\s+(?!const\b)[A-Za-z_$]/; // ' as Type' cast, not 'as const'
const ANY_TYPE = /[:<,|&]\s*any\b(?![\w$])/; // any used as a type
const NON_NULL = /\)!|\]!|[\w$]!(?=[.);,])/; // postfix ! before . ) ; or ,
// A regex literal: after a character no division can follow, so "a / b / c" stays code.
const REGEX = /(^|[(,=:[!&|?{};])(\s*)\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\[])+\/[a-z]*/g;

const exists = (file: string): boolean => existsSync(path.join(process.cwd(), file));
const readText = (file: string): string => readFileSync(path.join(process.cwd(), file), "utf8");
const linesOf = (file: string): string[] => readText(file).split("\n");
const lineOf = (file: string, needle: string): number => {
  const index = linesOf(file).findIndex((text) => text.includes(needle));
  return index < 0 ? 1 : index + 1;
};
// JSON objects only: arrays and scalars read as empty.
const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}; // JSON object, checked above
const readJson = (file: string): Record<string, unknown> => (exists(file) ? asRecord(JSON.parse(readText(file))) : {});
const isComment = (text: string): boolean => /^\s*(\/\/|\/\*|\*)/.test(text);
const dropComment = (text: string): string => text.replace(/(^|\s)\/\/.*$/, "");
const codeOf = (text: string): string =>
  dropComment(text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""').replace(REGEX, '$1$2""'));
const stringsOf = (text: string): string[] =>
  [...dropComment(text).matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1] ?? m[2] ?? "");
const countByFile = (hits: Hit[]): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const hit of hits) counts[hit.file] = (counts[hit.file] ?? 0) + 1;
  return counts;
};

let cachedFiles: string[] | undefined;
function walk(rel: string, out: string[]): string[] {
  for (const entry of readdirSync(path.join(process.cwd(), rel), { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const next = rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) walk(next, out);
    else out.push(next);
  }
  return out;
}
const allFiles = (): string[] => (cachedFiles ??= walk("", []).sort());
const tsWhere = (pattern: RegExp): string[] => allFiles().filter((file) => file.endsWith(".ts") && pattern.test(file));

const modBadges: HardRule = {
  name: "mod-badges",
  fix: "use MOD_BADGES from server/badges.ts, and read .badges only in server/eventsub.ts or server/sentry-rules.ts",
  run: () => {
    const hits: Hit[] = [];
    for (const file of tsWhere(/^(?!tests\/)/)) {
      if (file === SELF) continue;
      linesOf(file).forEach((text, i) => {
        if (isComment(text)) return;
        if (file !== "server/badges.ts" && /["'`](lead_moderator|moderator)["'`]/.test(dropComment(text)))
          hits.push({ file, line: i + 1, message: "mod badge id written as a string literal" });
        if (/\.badges\b/.test(codeOf(text)) && !BADGE_READERS.has(file))
          hits.push({ file, line: i + 1, message: ".badges read outside the two badge readers" });
      });
    }
    return hits;
  },
};

const castsNeedWhy: RatchetRule = {
  name: "casts-need-why",
  fix: "add a // comment on that line or the line above saying why the cast, any or ! is safe",
  limit: 0,
  run: () => {
    const hits: Hit[] = [];
    for (const file of tsWhere(/^(server|src|scripts|tests)\//)) {
      const lines = linesOf(file);
      let inNames = false; // inside a multi-line import { or export { list, where "a as b" renames
      lines.forEach((text, i) => {
        if (inNames) {
          inNames = !text.includes("}");
          return;
        }
        if (/^\s*(import|export)\s+(type\s+)?\{[^}]*$/.test(text)) {
          inNames = true;
          return;
        }
        if (isComment(text) || (/^\s*(import|export)\b/.test(text) && !text.includes("="))) return;
        const code = codeOf(text);
        if (!(CAST.test(code) || ANY_TYPE.test(code) || NON_NULL.test(code))) return;
        const explained = /\/\/|\/\*/.test(text) || /\/\/|\/\*/.test(lines[i - 1] ?? "");
        if (!explained) hits.push({ file, line: i + 1, message: "cast, any or ! without a reason" });
      });
    }
    return { hits, counts: countByFile(hits) };
  },
};

const wallClock: RatchetRule = {
  name: "wall-clock",
  fix: "take now or rng as a parameter instead of reading the clock or RNG in this file",
  limit: 0,
  run: () => {
    const hits: Hit[] = [];
    for (const file of tsWhere(/^server\/(game\.ts|room-[^/]*\.ts)$/)) {
      linesOf(file).forEach((text, i) => {
        if (isComment(text)) return;
        for (const match of codeOf(text).matchAll(/Date\.now\(\)|Math\.random\(\)/g))
          hits.push({ file, line: i + 1, message: `${match[0]} in a rule file` });
      });
    }
    return { hits, counts: countByFile(hits) };
  },
};

const fileSize: RatchetRule = {
  name: "file-size",
  fix: "split the file by job into modules; a file over 800 lines may not grow past its baseline",
  limit: LINE_LIMIT,
  run: () => {
    const hits: Hit[] = [];
    const counts: Record<string, number> = {};
    for (const file of tsWhere(/^(server|src)\//)) {
      const lines = linesOf(file);
      const size = lines.at(-1) === "" ? lines.length - 1 : lines.length;
      counts[file] = size;
      if (size > LINE_LIMIT) hits.push({ file, line: 1, message: `${size} lines, over ${LINE_LIMIT}` });
    }
    return { hits, counts };
  },
};

const serverImportsSrc: HardRule = {
  name: "server-imports-src",
  fix: "move the shared code into server/ or types/ so the Worker never imports from src/",
  run: () => {
    const hits: Hit[] = [];
    for (const file of tsWhere(/^server\//)) {
      linesOf(file).forEach((text, i) => {
        const code = dropComment(text);
        if (/\b(import|from)\b|import\(/.test(code) && /["'][^"']*\/src\//.test(code))
          hits.push({ file, line: i + 1, message: "imports a path under src/" });
      });
    }
    return hits;
  },
};

// Served modules load in the browser one by one as /<name>.js, so they can't import site.config.js. The overlay's
// bot list keeps the bot login as a literal; tests/served.test.ts fails when it drifts from server/chat-bots.ts.
const SITE_LITERAL_EXEMPT = new Set(["src/served/chat-bots.ts"]);

const siteLiterals: HardRule = {
  name: "site-literals",
  fix: "read the login or domain from site.config.js instead of writing it as a string literal",
  run: ({ site }) => {
    const hits: Hit[] = [];
    for (const file of tsWhere(/^(server|src)\//)) {
      if (SITE_LITERAL_EXEMPT.has(file)) continue;
      linesOf(file).forEach((text, i) => {
        if (isComment(text)) return;
        for (const literal of stringsOf(text).map((value) => value.toLowerCase())) {
          const login = site.logins.find((value) => value.toLowerCase() === literal);
          const domain = site.domains.find((value) => literal.includes(value.toLowerCase()));
          if (login ?? domain)
            hits.push({ file, line: i + 1, message: `string literal "${login ?? domain}" is a site value` });
        }
      });
    }
    return hits;
  },
};

const noWrangler: HardRule = {
  name: "no-wrangler",
  fix: "deploy with bunx cf, never wrangler",
  run: () => {
    const hits: Hit[] = [];
    for (const [name, command] of Object.entries(asRecord(readJson("package.json")["scripts"]))) {
      if (typeof command === "string" && /wrangler/i.test(command))
        hits.push({
          file: "package.json",
          line: lineOf("package.json", `"${name}"`),
          message: `script ${name} runs wrangler`,
        });
    }
    const checked = allFiles().filter(
      (file) => (file.startsWith("scripts/") && file !== SELF) || file.startsWith(".github/workflows/"),
    );
    for (const file of checked) {
      linesOf(file).forEach((text, i) => {
        if (/wrangler/i.test(text)) hits.push({ file, line: i + 1, message: "names wrangler" });
      });
    }
    return hits;
  },
};

const orderByTiebreak: HardRule = {
  name: "order-by-tiebreak",
  fix: "add a second sort key, e.g. , rowid, so rows with the same time keep one order",
  run: () => {
    const hits: Hit[] = [];
    for (const file of tsWhere(/^(server|src|scripts)\//)) {
      const content = linesOf(file).join("\n");
      for (const match of content.matchAll(ORDER_BY)) {
        const keys = (match[1] ?? "")
          .split(",")
          .map((key) => key.trim())
          .filter(Boolean);
        if (keys.length !== 1) continue;
        const column =
          (keys[0] ?? "")
            .replace(/\s+(ASC|DESC)\b.*$/i, "")
            .split(".")
            .pop() ?? "";
        if (!TIE_UNSAFE_KEY.test(column)) continue;
        const line = content.slice(0, match.index ?? 0).split("\n").length;
        hits.push({
          file,
          line,
          message: `ORDER BY ${column} is the only key, so equal times can come back in any order`,
        });
      }
    }
    return hits;
  },
};

const exactDeps: HardRule = {
  name: "exact-deps",
  fix: "pin the version to an exact x.y.z, with no ^, ~, ranges, tags or git refs",
  run: () => {
    const pkg = readJson("package.json");
    const hits: Hit[] = [];
    for (const section of ["dependencies", "devDependencies"]) {
      for (const [name, version] of Object.entries(asRecord(pkg[section]))) {
        if (typeof version === "string" && EXACT_VERSION.test(version)) continue;
        hits.push({
          file: "package.json",
          line: lineOf("package.json", `"${name}"`),
          message: `${name} is ${JSON.stringify(version)}`,
        });
      }
    }
    return hits;
  },
};

const agentsSize: HardRule = {
  name: "agents-size",
  fix: "move the detail into docs/ and link it from AGENTS.md",
  run: () => {
    if (!exists("AGENTS.md")) return [];
    const bytes = new TextEncoder().encode(readText("AGENTS.md")).length;
    return bytes > AGENTS_BYTE_LIMIT
      ? [{ file: "AGENTS.md", line: 1, message: `${bytes} bytes, over ${AGENTS_BYTE_LIMIT}` }]
      : [];
  },
};

const coderabbitNames: HardRule = {
  name: "coderabbit-names",
  fix: "rename it to a function that exists in the repo, or drop the () name",
  run: () => {
    if (!exists(".coderabbit.yaml")) return [];
    const defined = new Set<string>();
    for (const file of tsWhere(/./)) {
      for (const match of readText(file).matchAll(/\b(?:function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)) {
        if (match[1]) defined.add(match[1]);
      }
    }
    const hits: Hit[] = [];
    linesOf(".coderabbit.yaml").forEach((text, i) => {
      for (const match of text.matchAll(/\b([A-Za-z_$][\w$]*)\(\)/g)) {
        if (match[1] && !defined.has(match[1]))
          hits.push({ file: ".coderabbit.yaml", line: i + 1, message: `${match[1]}() is not defined in any .ts file` });
      }
    });
    return hits;
  },
};

const HARD_RULES: HardRule[] = [
  modBadges,
  serverImportsSrc,
  siteLiterals,
  noWrangler,
  orderByTiebreak,
  exactDeps,
  agentsSize,
  coderabbitNames,
];
const RATCHET_RULES: RatchetRule[] = [castsNeedWhy, wallClock, fileSize];

async function loadSite(): Promise<SiteValues> {
  if (!exists("site.config.js")) return { logins: [], domains: [] };
  // site.config.js is typed by types/site.ts through its @ts-check header, so its shape is trusted here.
  const { default: site } = (await import(pathToFileURL(path.join(process.cwd(), "site.config.js")).href)) as {
    default: SiteShape;
  };
  return {
    logins: [site.owner.login, ...site.builtinChannels, ...Object.values(site.bot)],
    domains: [
      ...Object.values(site.origins).map((origin) => new URL(origin).hostname),
      ...Object.values(site.channelDomains).flatMap((byHost) => Object.keys(byHost)),
    ],
  };
}

function readBaseline(): Baseline {
  if (!exists(BASELINE)) return {};
  return JSON.parse(readText(BASELINE)) as Baseline; // written only by --update, in this shape
}

const formatHit = (rule: RuleInfo, hit: Hit): string =>
  `${hit.file}:${hit.line} ${rule.name}: ${hit.message} (fix: ${rule.fix})`;

// A ratchet file passes while its count is at or under its baseline entry (the rule's limit when it has none).
function judge(measured: Measured, baseline: Baseline): { problems: string[]; notes: string[] } {
  const { rule, hits, counts } = measured;
  const recorded = baseline[rule.name] ?? {};
  const allowed = (file: string): number => recorded[file] ?? rule.limit;
  const notes: string[] = [];
  for (const file of new Set([...Object.keys(counts), ...Object.keys(recorded)])) {
    const now = counts[file] ?? 0;
    if (file in recorded && now < allowed(file))
      notes.push(
        `${rule.name} ${file} dropped from ${allowed(file)} to ${now}; run node scripts/agent-rules.ts --update`,
      );
  }
  const problems = hits
    .filter((hit) => (counts[hit.file] ?? 0) > allowed(hit.file))
    .map((hit) => `${formatHit(rule, hit)} (baseline ${allowed(hit.file)}, now ${counts[hit.file] ?? 0})`);
  return { problems, notes };
}

function update(measured: Measured[], baseline: Baseline, allowIncrease: boolean): number {
  const next: Baseline = {};
  const increases: string[] = [];
  for (const { rule, counts } of measured) {
    const recorded = baseline[rule.name] ?? {};
    const entry: Record<string, number> = {};
    for (const [file, now] of Object.entries(counts)) {
      const before = recorded[file] ?? rule.limit;
      if (now > before) increases.push(`${rule.name} ${file}: ${before} -> ${now}`);
      if (now > rule.limit) entry[file] = now;
    }
    next[rule.name] = entry;
  }
  if (increases.length && !allowIncrease) {
    for (const line of increases) console.error(`refused: ${line}`);
    console.error("the baseline only moves down; fix the new hits, or pass --allow-increase to accept them");
    return 1;
  }
  writeFileSync(path.join(process.cwd(), BASELINE), `${JSON.stringify(next, null, 2)}\n`);
  for (const line of increases) console.log(`accepted increase: ${line}`);
  console.log(`wrote ${BASELINE}`);
  return 0;
}

async function main(args: string[]): Promise<number> {
  const ctx: Context = { site: await loadSite() };
  const baseline = readBaseline();
  const measured: Measured[] = RATCHET_RULES.map((rule) => ({ rule, ...rule.run(ctx) }));
  if (args.includes("--update")) return update(measured, baseline, args.includes("--allow-increase"));
  const problems = HARD_RULES.flatMap((rule) => rule.run(ctx).map((hit) => formatHit(rule, hit)));
  const notes: string[] = [];
  for (const item of measured) {
    const judged = judge(item, baseline);
    problems.push(...judged.problems);
    notes.push(...judged.notes);
  }
  for (const note of notes) console.log(`note: ${note}`);
  for (const problem of problems) console.error(problem);
  return problems.length ? 1 : 0;
}

process.exitCode = await main(process.argv.slice(2));
