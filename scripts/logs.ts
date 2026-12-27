#!/usr/bin/env node
// Reads the room and Worker debug lines from Workers Logs (server/tracker.ts prints each as JSON). See docs/LIVE_FIX.md.
// Usage: node scripts/logs.ts [--mode test] [--channel nesszers] [--source alarm] [--hours 6] [--limit 100]
//        [--profile P] [--version <uuid>] [--errors]
// Needs `bunx cf` signed in to the account (--profile, else CF_PROFILE, picks the profile when it has more than one).
// --version keeps one Worker version's events ($workers.scriptVersion.id); --errors reads error-level lines and
// exceptions instead of the debug lines (scripts/deploy.ts rollout check). Prints only the log fields, never account
// or request metadata.
import { execFileSync } from "node:child_process";
import siteConfig from "../site.config.js";
import { maskPrivatePath } from "../server/private-path.ts";
import { cfEnv } from "./lib/cf.ts";
import { terminalSafe } from "./lib/terminal-text.ts";

/** One Workers Logs event, as far as this script reads it. JSON console lines arrive parsed under `source`. */
type LogEvent = {
  timestamp?: number;
  source?: { [field: string]: unknown };
  $workers?: { scriptName?: string; outcome?: string };
  $metadata?: { id?: string; message?: string; level?: string };
};
type Leaf = { key: string; operation: string; type: string; value?: string };
// a group is true when any (or) or every (and) of its filters is true; a nested group needs kind: "group" (else 400)
type Filter = Leaf | { kind: "group"; filterCombination: "or"; filters: Filter[] };

const argv = process.argv.slice(2);
const flags: Record<string, string> = {};
const SWITCHES = new Set(["help", "errors"]); // flags that take no value
for (let i = 0; i < argv.length; i++) {
  const m = /^--([a-z]+)(?:=(.*))?$/.exec(argv[i] ?? "");
  const name = m?.[1] ?? "";
  if (m) flags[name] = m[2] ?? (SWITCHES.has(name) ? "1" : (argv[++i] ?? "")); // a flag without "=" takes the next argument
}
if ("help" in flags || argv[0] === "help") {
  console.log("node scripts/logs.ts [--mode test] [--channel <login>] [--source <log>] [--hours 6] [--limit 100]");
  console.log("  [--profile <cf profile>] [--version <worker version uuid>] [--errors]");
  console.log(
    "sources: room worker command warn alarm duel chat event signup (event, signup and 'heard' lines are only here)",
  );
  process.exit(0);
}
const script = flags.mode === "test" ? siteConfig.workers.test : siteConfig.workers.production;
const hours = Math.min(72, Math.max(0.1, Number(flags.hours) || 6)); // Workers Logs keeps 3 days
const limit = Math.min(2000, Math.max(1, Number(flags.limit) || 100));
const profile = flags.profile || process.env.CF_PROFILE || "";
if (profile && !/^[\w.-]+$/.test(profile)) throw new Error("--profile is a profile name (letters, digits, . _ -)");
const version = flags.version || "";
if (version && !/^[0-9a-f-]{36}$/.test(version)) throw new Error("--version is a Worker version UUID");

const eq = (key: string, value: string): Filter => ({ key, operation: "eq", type: "string", value });
const common: Filter[] = [
  eq("$workers.scriptName", script),
  ...(version ? [eq("$workers.scriptVersion.id", version)] : []),
  ...(flags.channel ? [eq("channel", flags.channel)] : []),
];
// Filters are ANDed. --errors is ONE query: an or-group of error-level lines and exceptions, joined to the common
// filters. The group needs kind: "group"; without it the API answers 400.
const wanted: Filter =
  "errors" in flags
    ? {
        kind: "group",
        filterCombination: "or",
        filters: [eq("$metadata.level", "error"), eq("$workers.outcome", "exception")],
      }
    : // the bare field name matches the parsed JSON field (checked on staging: "source.log" matches nothing)
      flags.source
      ? eq("log", flags.source)
      : { key: "log", operation: "exists", type: "string" };
const filters: Filter[] = [...common, wanted];
// 50 is the page size when no top-level limit is sent. A short page whose length is a multiple of 50 may be a server
// cap, so the loop asks again.
const PAGE = 50;

const to = Date.now(),
  from = to - hours * 3_600_000,
  events: LogEvent[] = [],
  seen = new Set<string>();
let offset: string | undefined;
let got = 0;
while (got < limit) {
  const body = {
    queryId: "pixfray-logs",
    timeframe: { from, to },
    view: "events",
    dry: true,
    // the size goes at the top level: the API ignores parameters.limit
    limit: Math.min(2000, limit - got),
    parameters: { datasets: ["cloudflare-workers"], filters },
    ...(offset ? { offset } : {}),
  };
  let out: string;
  try {
    const auth = profile ? ["--profile", profile] : [];
    out = execFileSync("bunx", ["cf", ...auth, "observability", "telemetry", "query", "--body", JSON.stringify(body)], {
      encoding: "utf8",
      maxBuffer: 100_000_000,
      stdio: ["ignore", "pipe", "pipe"],
      env: cfEnv(),
    });
  } catch (e) {
    // the CLI's own message names what to fix (signed out, wrong account); the body never holds a secret
    const message = String((e as { stderr?: unknown }).stderr || e).slice(0, 400); // as: execFileSync errors carry stderr
    console.error("cf observability query failed:", terminalSafe(message));
    process.exit(1);
  }
  // A log answer that is not a finished query with an events list fails the run: it must never read as healthy.
  const answer = out.indexOf("{");
  if (answer < 0) {
    console.error("cf observability query returned no JSON answer (is `bunx cf` signed in?)");
    process.exit(1);
  }
  let parsed: { run?: { status?: unknown }; events?: { events?: unknown } };
  try {
    parsed = JSON.parse(out.slice(answer)) as typeof parsed; // as: each field below is checked before use
  } catch {
    console.error("cf observability query returned JSON that does not parse");
    process.exit(1);
  }
  if (parsed.run?.status !== "COMPLETED") {
    console.error("cf observability query did not complete (status: " + String(parsed.run?.status ?? "none") + ")");
    process.exit(1);
  }
  if (!Array.isArray(parsed.events?.events)) {
    console.error("cf observability query returned no events list");
    process.exit(1);
  }
  const page = parsed.events.events as LogEvent[]; // as: the list is checked as an array above
  if (!page.length) break;
  got += page.length;
  for (const e of page) {
    const id = e.$metadata?.id;
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    events.push(e);
  }
  // Stop on a short page (the API answers in pages of 50), a missing or repeated cursor, or a full count.
  const next = page.at(-1)?.$metadata?.id;
  if (page.length % PAGE !== 0 || !next || next === offset) break;
  offset = next;
}

// Cloudflare keeps each request's full path; the private webhook address (server/eventsub.ts eventsubPath) stays out of
// terminals and transcripts.
const printable = (value: string) => terminalSafe(maskPrivatePath(value));

events.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
for (const e of events) {
  const { log, message, ...rest } = e.source || {};
  const at = new Date(e.timestamp || 0).toISOString().replace("T", " ").slice(0, 19);
  const extra = Object.keys(rest).length ? " " + printable(JSON.stringify(rest)) : "";
  // an exception or a plain console.error line has no tracker `log` field; name its level and Cloudflare's message
  const kind = log ?? (e.$workers?.outcome === "exception" ? "exception" : e.$metadata?.level);
  console.log(
    `${at} ${printable(String(kind)).padEnd(7)} ${printable(String(message ?? e.$metadata?.message ?? ""))}${extra}`,
  );
}
const channel = flags.channel ? ", channel " + flags.channel : "";
const only = (version ? ", version " + version : "") + ("errors" in flags ? ", errors only" : "");
console.error(`${events.length} lines from ${script}, last ${hours} h${channel}${only}`);
