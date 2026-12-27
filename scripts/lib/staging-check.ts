// The pure parts of tests/staging-check.ts (the no-browser staging check, docs/DEVTOOLS.md): which site it may talk
// to, where the dev token comes from, what public/_headers promises for a path, the live snapshot's shape, which
// channel fake chat may use, and the PASS/FAIL/SKIP lines. tests/staging-check.test.ts covers them; no network here.
import os from "node:os";
import path from "node:path";
import { edgeLimited, parseArenaSnapshot } from "../../src/served/parse.ts";
import type { SiteConfig } from "../../types/site.ts";

/** One check's line in the report. */
type Outcome = "PASS" | "FAIL" | "SKIP";
export type CheckResult = { name: string; outcome: Outcome; ms: number; detail: string };

/** The site's address without a trailing slash, from MINI_BASE_URL or the test origin in site.config.js. */
export function baseUrl(env: Record<string, string | undefined>, config: Pick<SiteConfig, "origins">): string {
  return (env.MINI_BASE_URL || config.origins.test).replace(/\/+$/, "");
}

/** Why this check must not run against `base` (a production origin or production channel domain), or "" when it may. */
export function productionRefusal(base: string, config: Pick<SiteConfig, "origins" | "channelDomains">): string {
  const key = (name: string) => name.toLowerCase().replace(/\.$/, "");
  let host: string;
  try {
    host = key(new URL(base).hostname);
  } catch {
    return `not a URL: ${base}`;
  }
  const production = [
    new URL(config.origins.production).hostname,
    ...Object.keys(config.channelDomains.production || {}),
  ].map(key);
  return production.includes(host) ? `refusing to run against production (${host}); this check is test-site only` : "";
}

/** Where the dev token file is: MINI_SECRETS, else ~/.pixfray/secrets.test.json (as scripts/devtools.ts reads it). */
export function secretsPath(env: Record<string, string | undefined>, home = os.homedir()): string {
  return env.MINI_SECRETS || path.join(home, ".pixfray", "secrets.test.json");
}

/** DEV_TOOLS_TOKEN from the environment, else from the secrets file's JSON text; "" when neither has one. */
export function devToken(env: Record<string, string | undefined>, fileText: string | null): string {
  if (env.DEV_TOOLS_TOKEN) return env.DEV_TOOLS_TOKEN;
  if (!fileText) return "";
  try {
    // JSON.parse is typed any; only a string DEV_TOOLS_TOKEN is read
    const value: unknown = JSON.parse(fileText)?.DEV_TOOLS_TOKEN;
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

/** The text with every secret (8 characters or more) replaced by [redacted], so an error line can't show the token. */
export function redact(text: string, secrets: (string | undefined)[]): string {
  let out = text;
  for (const secret of secrets) if (secret && secret.length >= 8) out = out.split(secret).join("[redacted]");
  return out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[redacted]");
}

/** One rule of public/_headers: a path pattern and the headers it sets. */
type HeaderRule = { pattern: string; headers: Record<string, string> };

/** public/_headers as rules: a line at column 0 starts a pattern, an indented `Name: value` line adds to it. */
export function parseHeadersFile(text: string): HeaderRule[] {
  const rules: HeaderRule[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) rules.push({ pattern: line.trim(), headers: {} });
    else {
      const rule = rules.at(-1),
        at = line.indexOf(":");
      if (rule && at > 0) rule.headers[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
    }
  }
  return rules;
}

/** A _headers pattern as Cloudflare reads it: `*` matches anything, `:name` one path segment. */
function patternRegex(pattern: string): RegExp {
  const source = pattern
    .split(/(\*|:[A-Za-z]\w*)/)
    .map((part) => (part === "*" ? ".*" : part.startsWith(":") ? "[^/]+" : part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp("^" + source + "$");
}

/** The headers public/_headers sets on `pathname`, lower-case names; two rules that set one header join with ", ". */
export function headersFor(rules: HeaderRule[], pathname: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rule of rules)
    if (patternRegex(rule.pattern).test(pathname))
      for (const [name, value] of Object.entries(rule.headers))
        out[name] = out[name] ? out[name] + ", " + value : value;
  return out;
}

/** What differs between the expected headers and the answer's: one line per header, empty when they all match. */
export function headerProblems(actual: Headers, expected: Record<string, string>, only?: string[]): string[] {
  const problems: string[] = [];
  for (const [name, value] of Object.entries(expected)) {
    if (only && !only.includes(name)) continue;
    const got = actual.get(name);
    if (got === null) problems.push(`${name} missing (want "${value}")`);
    else if (got.trim() !== value) problems.push(`${name} is "${got}" (want "${value}")`);
  }
  return problems;
}

/** Whether a repeat read came from the edge cache (X-PixFray-Edge: hit, server/edge-cache.ts). */
export const edgeHit = (headers: Headers): boolean => headers.get("x-pixfray-edge") === "hit";

/** Why a live socket's first frame (JSON text) is not this channel's snapshot, or "" when it is. */
export function snapshotProblem(text: string, channel: string): string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return "not JSON: " + text.slice(0, 80);
  }
  const parsed = parseArenaSnapshot(value);
  if (!parsed.ok) return parsed.error;
  // parseArenaSnapshot passed the object through; type and channel are the server's fields it doesn't read
  const top = value as { type?: unknown; channel?: unknown };
  if (top.type !== "snapshot") return `type is ${String(top.type)}, not snapshot`;
  if (top.channel !== channel) return `channel is ${String(top.channel)}, not ${channel}`;
  return "";
}

/** A channel's chat as public /api/state shows it (local: the test site's fake chat subscription). */
export type PublicChat = { connected?: boolean; status?: string; bot?: boolean; local?: boolean };
const LIVE_STATUSES = ["enabled", "pending", "webhook_callback_verification_pending"];

/** Why fake chat must not use a channel with this chat, or "" when it may: real Twitch chat that is on or pending. */
export function realChatReason(chat: PublicChat | null | undefined): string {
  if (!chat) return "no chat state";
  if (chat.bot) return "the PixFray bot posts in its chat";
  if (chat.local) return ""; // the room's own fake chat subscription from an earlier run
  if (chat.connected) return "chat is connected to Twitch";
  if (LIVE_STATUSES.includes(String(chat.status || ""))) return `its Twitch subscription is ${chat.status}`;
  return "";
}

/** The first channel whose chat isn't real (realChatReason), with why each one before it was passed over. */
export async function pickChatChannel(
  channels: string[],
  readChat: (channel: string) => Promise<PublicChat | null>,
): Promise<{ channel: string; passed: string[] }> {
  const passed: string[] = [];
  for (const channel of channels) {
    let why: string;
    try {
      why = realChatReason(await readChat(channel));
    } catch (error) {
      why = "state unreadable: " + (error instanceof Error ? error.message : String(error));
    }
    if (!why) return { channel, passed };
    passed.push(`${channel}: ${why}`);
  }
  return { channel: "", passed };
}

/**
 * Flags: --channel <c>, --chat-channel <c>, --no-chat, --wait [seconds] (wait for the live build first; 120 when bare,
 * 1 to 600), --expect-commit <sha> (the commit to wait for; only with --wait).
 */
export type Flags = {
  channel: string;
  chatChannel: string;
  noChat: boolean;
  noRestore: boolean;
  wait?: number;
  expectCommit?: string;
};
export function parseFlags(argv: string[], defaultChannel: string): Flags {
  const flags: Flags = { channel: defaultChannel, chatChannel: "", noChat: false, noRestore: false };
  for (let i = 0; i < argv.length; i++) {
    const [name, inline] = (argv[i] ?? "").split("=", 2) as [string, string | undefined]; // split always has one item
    const value = () => {
      const v = inline ?? argv[++i] ?? "";
      if (v === "") throw new Error(name + " needs a value");
      return v.toLowerCase();
    };
    if (name === "--channel") flags.channel = value();
    else if (name === "--chat-channel") flags.chatChannel = value();
    else if (name === "--no-chat") flags.noChat = true;
    else if (name === "--no-restore") flags.noRestore = true;
    else if (name === "--wait") {
      const wait = waitFlag(argv, i, inline);
      if (wait.used) i++;
      flags.wait = wait.seconds;
    } else if (name === "--expect-commit") {
      const sha = value();
      if (!/^[0-9a-f]{7,40}$/.test(sha)) throw new Error(`--expect-commit wants 7 to 40 hex characters, got "${sha}"`);
      flags.expectCommit = sha;
    } else
      throw new Error(
        "unknown flag " + name + " (use --channel, --chat-channel, --no-chat, --no-restore, --wait, --expect-commit)",
      );
  }
  if (flags.expectCommit !== undefined && flags.wait === undefined)
    throw new Error("--expect-commit is only used with --wait");
  for (const c of [flags.channel, flags.chatChannel])
    if (c && !/^[a-z0-9_]{1,25}$/.test(c)) throw new Error("not a channel name: " + c);
  return flags;
}

/** The --wait value: the inline text or the next argument when it is digits, else 120 seconds. */
export function waitFlag(argv: string[], i: number, inline: string | undefined): { seconds: number; used: boolean } {
  const next = argv[i + 1] ?? "";
  if (inline !== undefined) return { seconds: secondsFlag("--wait", inline, 1, 600), used: false };
  if (/^\d+$/.test(next)) return { seconds: secondsFlag("--wait", next, 1, 600), used: true };
  return { seconds: 120, used: false };
}

/** A whole number of seconds from `min` to `max`, read from a flag's text (also used by scripts/lib/prod-check.ts). */
export function secondsFlag(name: string, text: string, min: number, max: number): number {
  const n = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!(n >= min && n <= max)) throw new Error(`${name} wants whole seconds from ${min} to ${max}, got "${text}"`);
  return n;
}

/** How long to wait after an edge rate-limit answer (HTML 403/429, docs/CONTRACTS.md §2), or 0 for any other answer. */
export function edgeWaitMs(status: number, contentType: string | null, retryAfter: string | null): number {
  return (edgeLimited(status, contentType, retryAfter)?.retryAfter ?? 0) * 1000;
}

/** The leaderboard and character list as text to compare before and after a restore: everything but when a player was last seen. */
export function comparableLists(board: unknown, catalog: unknown): { board: string; catalog: string } {
  if (!Array.isArray(board) || !Array.isArray(catalog))
    throw new Error("the leaderboard or character list is not a list");
  const text = (list: unknown[]) =>
    JSON.stringify(list, (key, value: unknown) => (key === "lastSeen" ? undefined : value));
  return { board: text(board), catalog: text(catalog) };
}

/** One report line: outcome, name, time and detail. */
export const formatResult = (r: CheckResult): string =>
  `${r.outcome.padEnd(4)}  ${r.name}  (${r.ms} ms)${r.detail ? "  " + r.detail : ""}`;

/** The closing line, and whether any check failed (exit code 1). */
export function summarize(results: CheckResult[]): { line: string; failed: boolean } {
  const n = (o: Outcome) => results.filter((r) => r.outcome === o).length;
  return { line: `${n("PASS")} passed, ${n("FAIL")} failed, ${n("SKIP")} skipped`, failed: n("FAIL") > 0 };
}

// JSON answers are typed by the caller, which names the fields it reads
export async function jsonOf<T>(r: Response): Promise<T> {
  const text = await r.text();
  try {
    return JSON.parse(text) as T; // the route's JSON answer; T names the fields read
  } catch {
    throw new Error(`${r.status} not JSON: ${text.slice(0, 120)}`);
  }
}
