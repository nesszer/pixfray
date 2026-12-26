import { chatStatus } from "./game.ts";
import site from "../site.config.js";
import { CHANNELS, hex, record, type TwitchUser } from "./auth.ts";
import { channelState, overview, listRecords, setPaused, LOGIN } from "./channels.ts";
import { rankHistory } from "./ranklog.ts";
import { buildInfo } from "./build.ts";
import { reportError } from "./error-report.ts";
import { readSteps, stepTotals, STEP_DAYS } from "./setup-steps.ts";
import { LOG_SOURCES, readCounts, trace } from "./tracker.ts";
import {
  ignoreAnswer,
  isObject,
  parseAnalytics,
  parseBackupsRun,
  parseCfDeployments,
  parseCfEnvelope,
  parseCfVersions,
  parseChannelsAction,
  parseCodePr,
  parseGhContent,
  parseGhMerge,
  parseGhPr,
  parseGhPull,
  parseGhPulls,
  parseGhRef,
  parseGhRuns,
  parseGhSaved,
  parseGhTree,
  parseRestore,
  parseRoomRestore,
  parseRoomRestored,
  parseSettings,
} from "./parse.ts";
import { BACKUP_DAYS, backupChannels, backupDay, listBackups, readBackup, writeBackup } from "./backups.ts";
import { forgetAfterRestore } from "./room-kept.ts";
import { fromBase64, json, postJson, toBase64 } from "./http.ts";
import { SEND_HEADER } from "./internal-key.ts";
import type { HttpError } from "./http.ts";
import type { Env } from "./env.ts";
import type { GameState } from "./model.ts";
import type { JsonObject, Parsed } from "./parse.ts";
// Live-fix space (/api/dev/*), owner only; worker.ts and channel.ts call only the exports (docs/CONTRACTS.md §8).
// GitHub and Cloudflare are optional and answer 501 *_not_configured without their settings (docs/LIVE_FIX.md).
// The Worker never holds a token that can deploy; deploys run in GitHub Actions.

/** The Worker's request context for /api/dev/* (server/worker.ts). */
type DevContext = {
  user: TwitchUser | null;
  owner: boolean;
  /** The test site's dev token: no Origin check; no production changes, code saves or test deploys. */
  dev: boolean;
  /** The owner's session signed in within the last 10 minutes (auth.ts isFresh); false for the dev token. */
  fresh: boolean;
  url: URL;
  path: string;
  roomFetch: (channel: string, path: string, init?: RequestInit) => Promise<Response>;
  chatAction: (channel: string, action: string, options: { takeover?: boolean }) => Promise<Response>;
  /** Throws an HttpError (status 400 or 413) unless the body is a JSON object. */
  bodyJson: (request: Request, limit: number) => Promise<JsonObject>;
  waitUntil?: (promise: Promise<unknown>) => void;
};
/** The context once handleDeveloper has checked the owner is signed in. */
type OwnerContext = DevContext & { user: TwitchUser };
/** What every route handler gets. body is the parsed POST body (routes that read it are POST only). */
type RouteArgs = {
  env: Env;
  c: OwnerContext;
  body: JsonObject;
  query: URLSearchParams;
  room: (path: string, init?: RequestInit) => Promise<Response>;
};
type Handler = (args: RouteArgs) => Response | Promise<Response>;
/**
 * A GitHub or Cloudflare REST answer: data is what the call's parser (server/parse.ts) answered. A refusal carries the
 * error status, or the ok status of an answer the parser refused, and GitHub's message when there is one.
 */
type ApiResult<T> = { ok: true; status: number; data: T } | { ok: false; status: number; message: unknown };
/** Reads an answer's JSON (undefined when it is not JSON, null for 204 No Content). */
type Reader<T> = (answer: unknown) => Parsed<T>;
type GithubConfig = ReturnType<typeof githubConfig>;
type Gh = <T>(path: string, read: Reader<T>, init?: RequestInit) => Promise<ApiResult<T>>;
type GithubArgs = RouteArgs & { g: GithubConfig; gh: Gh };
/** A step that either worked or already holds the error response. */
type Step<T> = ({ ok: true } & T) | { ok: false; response: Response };
/** The room side of ChannelRoom that the /dev/* routes use (server/channel.ts). */
type DevRoom = {
  ctx: DurableObjectState;
  env: Env;
  readState(channel: string): GameState;
  writeState(state: GameState): void;
  broadcast(state: GameState): void;
  looksReset: boolean;
  flushLooksSoon(): void;
};
const DAILY_REQUEST_LIMIT = 100000;
const SCRIPTS = site.workers;
const MAX_FILE_BYTES = 512 * 1024;
const BRANCH = /^(live-fix|hotfix)\/[a-z0-9][a-z0-9._-]{0,60}$/;
const SHA = /^[a-f0-9]{40}$/;
// Restore points from the PITR API, e.g. 0000007b-0000b26e-00001538-0c3e87bb37b3db5cc52eedb93cd3b96b.
const BOOKMARK = /^[0-9a-f]{1,32}(-[0-9a-f]{1,64}){1,7}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REPO = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
// Paths the web editor may never read or write: local secrets, generated output, CI definitions.
const DENIED_PATH =
  /(^|\/)(\.dev\.vars[^/]*|\.secrets[^/]*|\.env[^/]*|node_modules|\.git|\.wrangler|\.cloudflare|dist)(\/|$)|^\.github\/|\.dpapi$/i;
// Files that run, or decide what runs, in the release build that holds the deploy token, plus wrangler config as a
// precaution: readable, never saved here.
const BUILD_FILE =
  /^(package\.json|package-lock\.json|bun\.lock|bunfig\.toml|\.npmrc|site\.config\.(js|ts)|cloudflare\.config\.ts|vite\.config\.[cm]?[jt]s|postcss\.config\.[cm]?[jt]s|\.postcssrc(\.(json|ya?ml|[cm]?[jt]s))?|wrangler\.(jsonc?|toml)|tsconfig(\.[^/]+)?\.json|types\/|scripts\/|\.github\/)/i;
// Production changes need the owner signed in with Twitch; the test site's dev token can't make them.
const productionChange = (op: string, body: JsonObject | null): boolean =>
  op === "promote" || op === "hotfix" || (op === "rollback" && body?.target === "production");
// Code saves and test deploys need the owner's session too. The Worker holds GITHUB_TOKEN when it is set, so a leaked
// dev token must not be able to ship its own code to the test Worker.
const ownerSessionOnly = (op: string): boolean => op === "code/save" || op === "deploy";
// The test site's dev token may do only what the scripts that send it use; any other /api/dev, /api/admin or asset write
// gets 403 dev_token_not_allowed (docs/DEVTOOLS.md). Entries: "<method> <route> [<action, rollback target or channel>]".
const DEV_TOKEN_ALLOWED = new Set([
  "GET admin", // the owner's local status checks: reads the test site's admin view
  "POST admin removePlayer", // scripts/devtools.ts clean
  "POST admin giftDollars", // scripts/devtools.ts gift
  "POST dev/rollback test", // tests/dev-api.test.ts: rolls the test site back (production needs the owner's session)
  "POST assets", // tests/upload-workerd.ts: uploads characters in bulk, past the write limit
  "DELETE assets", // tests/upload-workerd.ts: frees a slot
  ...(site.restoreTestChannel ? ["POST dev/restore " + site.restoreTestChannel] : []), // tests/staging-check.ts: this login only
]);
export function devTokenAllowed(method: string, route: string, action: unknown = ""): boolean {
  const key = [
    method === "HEAD" ? "GET" : method,
    route,
    action == null ? "" : typeof action === "string" ? action : "?",
  ];
  return DEV_TOKEN_ALLOWED.has(key.filter(Boolean).join(" "));
}
export const devTokenRefused = (): Response =>
  fail(403, "The dev token can't do this; sign in as the owner", "dev_token_not_allowed");
// Ops that change what runs need a recent Twitch sign-in, so a stolen long-lived session cookie can't ship code.
const FRESH_OPS = ["code/save", "deploy", "promote", "hotfix", "rollback"];
// A restore's write needs the same sign-in (checked where FRESH_OPS is read); reading that route (GET) stays open.
const fail = (status: number, error: string, reason: string, extra: JsonObject = {}): Response =>
  json({ error, reason, ...extra }, status);

// ---------- Worker side ----------
export async function handleDeveloper(request: Request, env: Env, c: DevContext): Promise<Response> {
  if (!c.user) return fail(401, "Sign in with Twitch", "sign_in_required");
  if (!c.owner) return fail(403, "Owner only", "owner_only");
  const method = request.method,
    op = c.path.slice("/api/dev/".length).replace(/\/+$/, ""),
    writes = !["GET", "HEAD"].includes(method);
  if (!c.dev && writes && request.headers.get("Origin") !== c.url.origin)
    return fail(403, "Same-origin request required", "cross_origin");
  const route = ROUTES[op];
  if (!route) return fail(404, "Unknown developer route", "unknown_route", { op });
  const handler = route[method === "HEAD" ? "GET" : method];
  if (!handler) return fail(405, "Use " + Object.keys(route).join(" or "), "method_not_allowed", { op });
  if (c.dev && ownerSessionOnly(op))
    return fail(
      403,
      "Saving code and test deploys need the owner signed in with Twitch, not the dev token",
      "owner_session_required",
    );
  if (!c.dev && (FRESH_OPS.includes(op) || (writes && op === "restore")) && !c.fresh)
    return fail(403, "Sign in again to do this (within the last 10 minutes).", "fresh_login_required");
  let body: JsonObject | null = null;
  // Caught here so a bad body gets its own reason rather than the generic upstream error.
  if (method === "POST")
    try {
      body = await c.bodyJson(request, op === "code/save" ? MAX_FILE_BYTES * 2 + 4096 : 8000);
    } catch (error) {
      const e = error as HttpError; // bodyJson throws an HttpError (status 400 or 413)
      const reason = e.status === 413 ? "body_too_large" : "invalid_body";
      return fail(e.status || 400, e.message || "Invalid request body", reason);
    }
  if (c.dev && productionChange(op, body)) {
    const error = "Production deploys need the owner signed in with Twitch, not the dev token";
    return fail(403, error, "owner_session_required");
  }
  const detail = op === "rollback" ? body?.target : op === "restore" ? body?.channel : body?.action;
  if (c.dev && !devTokenAllowed(method, "dev/" + op, detail)) return devTokenRefused();
  // ?channel= picks which channel's room to read (logs, diagnostics); Worker errors land in the default channel.
  const asked = c.url.searchParams.get("channel") || "",
    channel = asked && (await channelState(env, asked)) ? asked : site.defaultChannel;
  try {
    return await handler({
      env,
      c: c as OwnerContext, // c.user is checked at the top
      body: body as JsonObject, // null only for GET, HEAD and DELETE, whose handlers never read it
      query: c.url.searchParams,
      room: (path, init) => c.roomFetch(channel, path, init),
    });
  } catch (error) {
    c.waitUntil?.(logWorkerError(env, error, { path: c.path }));
    return fail(503, "Service unavailable; check owner diagnostics", "upstream_error");
  }
}

const ROUTES: { [op: string]: { [method: string]: Handler } } = {
  diagnostics: { GET: diagnostics },
  channels: {
    GET: async ({ env }) => json({ ...(await overview(env)), progressBatch: PROGRESS_MAX }),
    POST: channelsAction,
  },
  progress: { GET: progress },
  signups: { GET: async ({ env }) => json({ days: STEP_DAYS, ...(await stepTotals(env)) }) },
  export: { GET: exportData },
  restore: { GET: restoreInfo, POST: restore },
  logs: {
    GET: ({ room, query }) => {
      const out = new URLSearchParams(),
        source = query.get("source"),
        limit = Number(query.get("limit"));
      if (source && LOG_SOURCES.includes(source)) out.set("source", source);
      if (Number.isInteger(limit) && limit >= 1 && limit <= 100) out.set("limit", String(limit));
      return room("/dev/logs?" + out);
    },
    DELETE: ({ room }) => room("/dev/logs", { method: "DELETE" }),
  },
  backups: { GET: backupsRead, POST: backupsRun },
  stats: { GET: ({ room, query }) => room("/dev/stats?" + new URLSearchParams({ days: query.get("days") || "" })) },
  ranks: {
    GET: ({ room, query }) =>
      room("/dev/ranks?" + new URLSearchParams({ user: query.get("user") || "", limit: query.get("limit") || "" })),
  },
  settings: { GET: ({ room }) => room("/admin"), POST: settings },
  usage: { GET: async ({ env }) => json(await usage(env)) },
  versions: { GET: versions },
  "code/tree": { GET: withGithub(codeTree) },
  "code/file": { GET: withGithub(codeFile) },
  "code/save": { POST: withGithub(codeSave) },
  "code/pr": { POST: withGithub(codePr) },
  runs: { GET: withGithub(runs) },
  deploy: { POST: withGithub(deployTest) },
  promote: { POST: withGithub(promote) },
  hotfix: { POST: withGithub(hotfix) },
  rollback: { POST: withGithub(rollback) },
};

// GET /api/dev/progress?logins=a,b,c: setup progress for up to 40 channels that are on. The owner page reads it in
// batches because a Worker request may make at most 50 subrequests (Free plan): one AuthStore read plus one per login.
const PROGRESS_MAX = 40;
async function progress({ env, c, query }: RouteArgs): Promise<Response> {
  const raw = String(query.get("logins") || "")
      .split(",")
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean),
    logins = [...new Set(raw)];
  if (!logins.length)
    return fail(400, `logins is required: up to ${PROGRESS_MAX} comma-separated channel logins`, "logins_required");
  if (logins.length > PROGRESS_MAX)
    return fail(400, `At most ${PROGRESS_MAX} logins per request`, "too_many_logins", { max: PROGRESS_MAX });
  const on = new Set([
    ...CHANNELS,
    ...(await listRecords(env, "channel:")).filter((r) => !r.value.pausedAt).map((r) => r.value.login),
  ]);
  const invalid = logins.filter((login) => !LOGIN.test(login) || !on.has(login));
  if (invalid.length)
    return fail(400, `Not a channel that is on: ${invalid.slice(0, 5).join(", ")}`, "unknown_channel", { invalid });
  const reads = await Promise.all(
    logins.map((login) =>
      c
        .roomFetch(login, "/dev/progress")
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ),
  );
  return json({ progress: Object.fromEntries(logins.map((login, i) => [login, reads[i]]).filter(([, p]) => p)) });
}

// Backups. GET /api/dev/export?channel=<login> downloads one room's data; ?registry=1 downloads the channel list.
// Neither contains Twitch tokens.
function download(data: unknown, filename: string): Response {
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
async function exportData({ env, c, query }: RouteArgs): Promise<Response> {
  const now = new Date(),
    day = now.toISOString().slice(0, 10),
    head = exportHead(now.getTime());
  if (query.get("registry") === "1") {
    const channels = await listRecords(env, "channel:");
    return download(
      {
        ...head,
        kind: "registry",
        builtin: CHANNELS,
        channels: channels.map((r) => ({
          id: r.value.id,
          login: r.value.login,
          enabledAt: r.value.enabledAt,
          pausedAt: r.value.pausedAt || 0,
          pausedBy: r.value.pausedBy || "",
        })),
      },
      `mini-chat-channels-${day}.json`,
    );
  }
  const login = String(query.get("channel") || "").toLowerCase();
  if (!login) return fail(400, "Use ?channel=<login> or ?registry=1", "export_target_required");
  const state = await channelState(env, login);
  if (!state) return fail(404, `${login} is not set up`, "unknown_channel");
  const r = await c.roomFetch(login, "/dev/export");
  if (!r.ok) return fail(502, "The channel room could not be read", "room_unavailable", { status: r.status });
  return download(
    // the room's roomExport()
    { ...head, kind: "channel", channel: login, status: state, ...(await r.json<JsonObject>()) },
    `mini-chat-${login}-${day}.json`,
  );
}

const exportHead = (at: number) => ({ format: "mini-chat-export", version: 1, exportedAt: new Date(at).toISOString() });

// Daily backups (server/backups.ts). GET ?channel= lists the days kept; &day= downloads that day's export; &user= (login
// or id) reads one fighter from it. POST {channel?} backs up one channel or all of them now.
const DAY = /^\d{4}-\d{2}-\d{2}$/;
async function backupsRead({ env, query }: RouteArgs): Promise<Response> {
  if (!env.BACKUPS) return fail(501, "No BACKUPS database is bound (local dev)", "backups_unavailable");
  const login = String(query.get("channel") || "").toLowerCase(),
    day = query.get("day") || "",
    user = String(query.get("user") || "")
      .replace(/^@/, "")
      .slice(0, 64);
  if (!LOGIN.test(login)) return fail(400, "Use ?channel=<login>", "channel_required");
  if (!day) return json({ channel: login, keepDays: BACKUP_DAYS, backups: await listBackups(env.BACKUPS, login) });
  if (!DAY.test(day)) return fail(400, "Use &day=YYYY-MM-DD", "invalid_day");
  const stored = await readBackup(env.BACKUPS, login, day);
  if (!stored) return fail(404, `No backup of ${login} on ${day}`, "no_backup");
  // the handler's catch logs it and answers upstream_error, as it did when the stored JSON did not parse
  if (!stored.ok) throw new Error(`Backup of ${login} on ${day} is unreadable: ${stored.error}`);
  const data = stored.value;
  if (!user) return download(data, `mini-chat-${login}-${day}-backup.json`);
  const lower = user.toLowerCase(),
    profile = data.profiles.find((p) => p.userId === user || String(p.username).toLowerCase() === lower);
  if (!profile) return fail(404, `${user} is not in the ${day} backup`, "fighter_not_in_backup");
  const mine = (x: { userId: string }) => x.userId === profile.userId;
  return json({
    channel: login,
    day,
    exportedAt: data.exportedAt,
    profile,
    purchases: data.purchases.filter(mine),
    builds: data.builds.filter(mine),
  });
}
async function backupsRun({ env, c, body }: RouteArgs): Promise<Response> {
  if (!env.BACKUPS) return fail(501, "No BACKUPS database is bound (local dev)", "backups_unavailable");
  const input = parseBackupsRun(body);
  if (!input.ok) return fail(400, "channel must be a login", input.error);
  const login = input.value.channel.toLowerCase();
  if (login && !(await channelState(env, login))) return fail(404, `${login} is not set up`, "unknown_channel");
  const now = Date.now();
  return json({ day: backupDay(now), channels: await backupChannels(env, now, c.roomFetch, login) });
}

// Point-in-time restore. Cloudflare keeps 30 days of every change to a room's SQLite storage (fighters, ranks, dollars,
// settings, logs), so one channel can go back to any minute in that window. POST {channel, at} restores to `at`;
// POST {channel, undo: true} goes back to just before the last restore. The undo point lives in AuthStore, because the
// room's own storage is the thing being rolled back. GET ?channel= reads the last restore for the owner page.
/** The last restore of a channel, kept in AuthStore under restore:<login>. */
type RestoreRecord = { at: number; restoredAt: number; by: string; undo: string };
/** A room's refusal body. */
type RoomRefusal = { error?: string; reason?: string };
const DAY_MS = 86400000,
  RESTORE_WINDOW_MS = 30 * DAY_MS,
  RESTORE_MARGIN_MS = 60000;
async function restoreInfo({ env, query }: RouteArgs): Promise<Response> {
  const login = String(query.get("channel") || "").toLowerCase();
  if (!LOGIN.test(login)) return fail(400, "Use ?channel=<login>", "channel_required");
  const last = await record<RestoreRecord | null>(env, "restore:" + login);
  return json({
    channel: login,
    last: last ? { at: last.at, restoredAt: last.restoredAt, by: last.by } : null,
    windowDays: 30,
  });
}
async function restore({ env, c, body }: RouteArgs): Promise<Response> {
  const input = parseRestore(body);
  if (!input.ok) return fail(400, "Send {channel, at} or {channel, undo: true}", input.error);
  const login = input.value.channel.toLowerCase(),
    key = "restore:" + login,
    { undo, at } = input.value,
    now = Date.now();
  if (!LOGIN.test(login) || !(await channelState(env, login)))
    return fail(404, `${login || "That channel"} is not set up`, "unknown_channel");
  const last = undo ? await record<RestoreRecord | null>(env, key) : null;
  if (undo && !last?.undo) return fail(409, `There is no restore to undo on ${login}`, "nothing_to_undo");
  const inWindow =
    Number.isFinite(at) && at >= now - RESTORE_WINDOW_MS + RESTORE_MARGIN_MS && at <= now - RESTORE_MARGIN_MS;
  if (!undo && !inWindow) return fail(400, "Pick a time between 30 days ago and 1 minute ago", "invalid_restore_time");
  const post = (path: string, data: unknown) => c.roomFetch(login, path, postJson(data));
  // undo is only true here when last.undo is set (checked above)
  const r = await post("/dev/restore", undo ? { bookmark: last!.undo } : { at });
  if (!r.ok) {
    const e = await r.json<RoomRefusal>().catch((): RoomRefusal => ({}));
    const status = r.status === 501 ? 501 : 502;
    return fail(status, e.error || "The channel room could not be restored", e.reason || "room_unavailable");
  }
  const point = await r.json<{ undo: string; revision: number }>(); // the room's /dev/restore answer
  // The restore is now armed for the room's next start, so restart it right away: waiting would apply it at some
  // random later moment. ctx.abort() ends the room's session, so this call fails by design.
  await post("/dev/restart", {}).catch(() => null);
  let after: { players: number; profiles: number } | null = null;
  for (let i = 0; i < 3 && !after; i++)
    after = await post("/dev/restored", { revision: point.revision })
      // the room's /dev/restored answer
      .then((x) => (x.ok ? x.json<{ players: number; profiles: number }>() : null))
      .catch(() => null);
  const saved = undo ? null : { at, restoredAt: now, by: c.user.login, undo: point.undo };
  const undoSaved = await record(env, key, saved, now + RESTORE_WINDOW_MS).then(
    () => true,
    () => false,
  );
  if (!after) {
    const error = "Restored, but the room has not started again yet. Open the channel page in a minute to check.";
    return fail(502, error, "restart_pending", { undoSaved });
  }
  return json({
    ok: true,
    channel: login,
    at: undo ? null : at,
    undone: undo,
    undoSaved,
    players: after.players,
    profiles: after.profiles,
  });
}

// Owner Channels box: turn a channel off or on. Off from here sticks: the streamer can't turn it back on.
async function channelsAction({ env, body }: RouteArgs): Promise<Response> {
  const input = parseChannelsAction(body);
  if (!input.ok) return fail(400, "login must be a channel login", input.error);
  const { action, login } = input.value;
  if (action !== "pause" && action !== "resume") return fail(400, "Unknown action", "unknown_action");
  try {
    await setPaused(env, login, action === "pause", "owner");
  } catch (error) {
    const e = error as HttpError; // setPaused throws an HttpError with a status and reason; anything else is unexpected
    if (e.status && e.reason) return fail(e.status, e.message, e.reason);
    throw error;
  }
  return json({ ok: true, ...(await overview(env)) });
}

async function diagnostics({ env, room }: RouteArgs): Promise<Response> {
  const [r, use] = await Promise.all([room("/dev/diagnostics"), usage(env)]);
  const meta = env.CF_VERSION_METADATA,
    gh = githubConfig(env);
  return json({
    worker: {
      version: buildInfo(env).version, // package.json at build time, "unknown" when unset
      twitchConfigured: !!(env.TWITCH_CLIENT_ID && env.TWITCH_CLIENT_SECRET),
      productionEnabled: false,
      deployedVersion: meta?.id ? { id: meta.id, tag: meta.tag || "", timestamp: meta.timestamp || "" } : null,
    },
    room: r.ok ? await r.json() : { error: "Room unavailable", status: r.status },
    integrations: { github: { ...gh, repo: gh.configured ? gh.repo : "" }, cloudflare: cloudflarePublic(env) },
    usage: use,
  });
}

// Live settings editor: a thin passthrough to the room's versioned config (docs/CONTRACTS.md section 7),
// plus the chat source lifecycle (connectChat / disconnectChat, handled by the Worker's EventSub helpers).
async function settings({ body, c, room }: RouteArgs): Promise<Response> {
  const input = parseSettings(body);
  if (!input.ok) return fail(400, "takeover must be true or false", input.error);
  const { action, takeover } = input.value;
  if (action === "connectChat" || action === "disconnectChat") {
    try {
      return await c.chatAction(site.defaultChannel, action, { takeover });
    } catch (error) {
      // chatAction throws an HttpError (status, maybe reconnect or connectedElsewhere) for answers the page shows
      const e = error as HttpError;
      if (!e.status) throw error;
      return fail(e.status, e.message, "chat_error", {
        ...(e.reconnect ? { reconnect: e.reconnect } : {}),
        ...(e.connectedElsewhere ? { connectedElsewhere: e.connectedElsewhere } : {}),
      });
    }
  }
  if (action !== "config" && action !== "rollbackConfig")
    return fail(400, "action must be config, rollbackConfig, connectChat or disconnectChat", "invalid_action");
  const { payload } = input.value;
  if (!isObject(payload)) return fail(400, "payload object required", "invalid_payload");
  return room("/admin", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Mini-User-Id": c.user.id },
    body: JSON.stringify({ action, payload, actorId: c.user.id, actorName: c.user.displayName || c.user.login }),
  });
}

// ---------- Cloudflare (read-only) ----------
function cloudflarePublic(env: Env) {
  const missing = [
    !env.CF_API_TOKEN && "CF_API_TOKEN",
    !(env.CF_ACCOUNT_ID && /^[a-f0-9]{32}$/.test(env.CF_ACCOUNT_ID)) && "CF_ACCOUNT_ID",
  ].filter(Boolean);
  return { configured: !missing.length, missing, versionMetadata: !!env.CF_VERSION_METADATA };
}
// ok when the status is ok, the envelope reports no failure and read() takes the answer; any other answer is a
// refusal with its status, which the callers report as their Cloudflare error.
async function cf<T>(env: Env, path: string, read: Reader<T>, init: RequestInit = {}): Promise<ApiResult<T>> {
  const r = await fetch("https://api.cloudflare.com/client/v4" + path, {
    ...init,
    headers: { Authorization: "Bearer " + env.CF_API_TOKEN, "Content-Type": "application/json" },
  });
  const answer = await r.json<unknown>().catch(() => undefined),
    envelope = parseCfEnvelope(answer);
  if (!r.ok || !envelope.ok || envelope.value.success === false || envelope.value.errors?.length)
    return refused(r.status, undefined);
  const data = read(answer);
  return data.ok ? ok(r.status, data.value) : refused(r.status, undefined);
}
const ok = <T>(status: number, data: T): ApiResult<T> => ({ ok: true, status, data });
const refused = <T>(status: number, message: unknown): ApiResult<T> => ({ ok: false, status, message });

// Today's Worker requests (UTC day, account-wide, which is how the Free limit counts) from the GraphQL Analytics API.
export async function usage(env: Env, now = Date.now()) {
  const day = new Date(now),
    since = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()));
  const base = {
    limit: DAILY_REQUEST_LIMIT,
    since: since.toISOString(),
    resetsAt: new Date(since.getTime() + 86400000).toISOString(),
  };
  if (!cloudflarePublic(env).configured)
    return {
      ...base,
      configured: false,
      reason: "cloudflare_not_configured",
      error: "Set CF_API_TOKEN and CF_ACCOUNT_ID to read request usage",
    };
  const query =
    "query($a:String!,$s:Time!,$u:Time!){viewer{accounts(filter:{accountTag:$a}){workersInvocationsAdaptive(limit:100,filter:{datetime_geq:$s,datetime_leq:$u}){sum{requests errors subrequests} dimensions{scriptName}}}}}";
  try {
    const r = await cf(env, "/graphql", parseAnalytics, {
      method: "POST",
      body: JSON.stringify({
        query,
        variables: { a: env.CF_ACCOUNT_ID, s: since.toISOString(), u: new Date(now).toISOString() },
      }),
    });
    if (!r.ok) return { ...base, configured: true, error: "Analytics query failed", status: r.status };
    const scripts: { [script: string]: { requests: number; errors: number; subrequests: number } } = {};
    for (const row of r.data) {
      const s = (scripts[row.dimensions?.scriptName || "unknown"] ||= { requests: 0, errors: 0, subrequests: 0 });
      s.requests += row.sum?.requests || 0;
      s.errors += row.sum?.errors || 0;
      s.subrequests += row.sum?.subrequests || 0;
    }
    const requests = Object.values(scripts).reduce((n, s) => n + s.requests, 0);
    return {
      ...base,
      configured: true,
      requests,
      percent: Math.round((requests / DAILY_REQUEST_LIMIT) * 1000) / 10,
      scripts,
    };
  } catch {
    return { ...base, configured: true, error: "Analytics unavailable" };
  }
}

async function versions({ env }: RouteArgs): Promise<Response> {
  const conf = cloudflarePublic(env);
  if (!conf.configured) {
    const error = "Cloudflare API is not configured: set CF_API_TOKEN and CF_ACCOUNT_ID";
    return fail(501, error, "cloudflare_not_configured", { missing: conf.missing });
  }
  const out: { [target: string]: unknown } = {};
  for (const [target, script] of Object.entries(SCRIPTS)) {
    const base = `/accounts/${env.CF_ACCOUNT_ID}/workers/scripts/${script}`;
    const [d, v] = await Promise.all([
      cf(env, base + "/deployments", parseCfDeployments),
      cf(env, base + "/versions", parseCfVersions),
    ]);
    out[target] = {
      script,
      deployments: d.ok
        ? d.data.slice(0, 5).map((x) => ({
            id: x.id,
            createdOn: x.created_on,
            source: x.source,
            message: x.annotations?.["workers/message"] || "",
            versions: (x.versions || []).map((y) => ({ versionId: y.version_id, percentage: y.percentage })),
          }))
        : [],
      versions: v.ok
        ? v.data.slice(0, 10).map((x) => ({
            id: x.id,
            number: x.number,
            createdOn: x.metadata?.created_on,
            tag: x.annotations?.["workers/tag"] || "",
            message: x.annotations?.["workers/message"] || "",
          }))
        : [],
      error: d.ok && v.ok ? undefined : "Cloudflare API error " + (d.ok ? v.status : d.status),
    };
  }
  return json(out);
}

// ---------- GitHub ----------
function githubConfig(env: Env) {
  const repo = String(env.GITHUB_REPO || ""),
    base = String(env.GITHUB_BASE_BRANCH || "main"),
    workflow = String(env.GITHUB_WORKFLOW || "deploy.yml");
  const missing = [!env.GITHUB_TOKEN && "GITHUB_TOKEN", !REPO.test(repo) && "GITHUB_REPO"].filter(Boolean);
  return { configured: !missing.length, missing, repo, base, workflow };
}

function withGithub(fn: (args: GithubArgs) => Promise<Response>): Handler {
  return (ctx) => {
    const g = githubConfig(ctx.env);
    if (!g.configured) {
      const error = "GitHub is not configured: set the GITHUB_TOKEN secret and GITHUB_REPO (see docs/LIVE_FIX.md)";
      return fail(501, error, "github_not_configured", { missing: g.missing });
    }
    return fn({ ...ctx, g, gh: (path, read, init) => gh(ctx.env, g, path, read, init) });
  };
}
// An error status is a refusal with GitHub's message; an ok answer that read() refuses is one with the message
// "unreadable answer", so the route answers its GitHub error (ghError) for both.
async function gh<T>(
  env: Env,
  g: GithubConfig,
  path: string,
  read: Reader<T>,
  init: RequestInit = {},
): Promise<ApiResult<T>> {
  const r = await fetch("https://api.github.com/repos/" + g.repo + path, {
    ...init,
    headers: {
      Authorization: "Bearer " + env.GITHUB_TOKEN,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": site.workers.production,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  const answer = r.status === 204 ? null : await r.json<unknown>().catch(() => undefined);
  if (!r.ok) return refused<T>(r.status, isObject(answer) ? answer.message : undefined);
  const data = read(answer);
  return data.ok ? ok(r.status, data.value) : refused(r.status, "unreadable answer");
}
function ghError(r: { status: number; message?: unknown }, what: string): Response {
  const status = [404, 409, 422].includes(r.status) ? (r.status === 422 ? 409 : r.status) : 502;
  return fail(
    status,
    // GitHub error bodies are { message }; clean() reads anything through String()
    `${what}: GitHub ${r.status} ${clean(r.message || "", 200)}`.trim(),
    "github_error",
    { githubStatus: r.status },
  );
}
const enc = (path: string) => path.split("/").map(encodeURIComponent).join("/");

export function validPath(path: unknown): path is string {
  if (typeof path !== "string" || path.length < 1 || path.length > 200 || !/^[A-Za-z0-9._\-/]+$/.test(path))
    return false;
  if (path.split("/").some((s) => !s || s === "." || s === "..")) return false;
  return !DENIED_PATH.test(path);
}
const validRef = (ref: string, base: string) => ref === base || BRANCH.test(ref);

async function codeTree({ g, gh, query }: GithubArgs): Promise<Response> {
  const ref = query.get("ref") || g.base;
  if (!validRef(ref, g.base)) return fail(400, "ref must be the base branch, live-fix/* or hotfix/*", "invalid_ref");
  const r = await gh(`/git/trees/${enc(ref)}?recursive=1`, parseGhTree);
  if (!r.ok) return ghError(r, "Read tree");
  const files = (r.data.tree || [])
    .filter((x) => x.type === "blob" && validPath(x.path))
    .slice(0, 2000)
    .map((x) => ({ path: x.path, size: x.size }));
  return json({ ref, files, truncated: !!r.data.truncated });
}

// Reads from `branch` when it exists, otherwise from the base branch, so a new edit starts from main.
async function codeFile({ g, gh, query }: GithubArgs): Promise<Response> {
  const path = query.get("path"),
    branch = query.get("branch") || "";
  if (!validPath(path)) return fail(400, "Invalid or protected path", "invalid_path");
  if (branch && !validRef(branch, g.base)) return fail(400, "branch must be live-fix/* or hotfix/*", "invalid_branch");
  const read = (ref: string) => gh(`/contents/${enc(path)}?ref=${encodeURIComponent(ref)}`, parseGhContent);
  let ref = branch || g.base,
    r = await read(ref);
  if (r.status === 404 && branch && branch !== g.base && !(await gh("/git/ref/heads/" + enc(branch), ignoreAnswer)).ok)
    r = await read((ref = g.base));
  if (!r.ok) return ghError(r, "Read file");
  if (!r.data) return fail(400, "Path is not a file", "not_a_file"); // a directory, symlink or submodule
  if (r.data.size > MAX_FILE_BYTES || r.data.encoding !== "base64")
    return fail(413, "File is too large for the web editor (512 KB max)", "file_too_large");
  let content;
  try {
    const bytes = fromBase64(String(r.data.content).replace(/\s+/g, ""));
    content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return fail(415, "Binary files cannot be edited here", "binary_file");
  }
  return json({ path, ref, sha: r.data.sha, size: r.data.size, content });
}

async function ensureBranch(g: GithubConfig, gh: Gh, branch: string): Promise<Step<{ created: boolean }>> {
  const existing = await gh("/git/ref/heads/" + enc(branch), ignoreAnswer);
  if (existing.ok) return { ok: true, created: false };
  if (existing.status !== 404) return { ok: false, response: ghError(existing, "Read branch") };
  const base = await gh("/git/ref/heads/" + enc(g.base), parseGhRef);
  if (!base.ok) return { ok: false, response: ghError(base, "Read base branch") };
  const made = await gh("/git/refs", ignoreAnswer, {
    method: "POST",
    body: JSON.stringify({ ref: "refs/heads/" + branch, sha: base.data.sha }),
  });
  return made.ok ? { ok: true, created: true } : { ok: false, response: ghError(made, "Create branch") };
}

async function codeSave({ g, gh, body }: GithubArgs): Promise<Response> {
  const { path, content, branch, sha } = body;
  if (!validPath(path)) return fail(400, "Invalid or protected path", "invalid_path");
  if (BUILD_FILE.test(path)) {
    const error =
      "Build and deploy files (package.json, scripts/, configs, .github/) are changed in the repository, not here";
    return fail(403, error, "build_file");
  }
  if (typeof content !== "string") return fail(400, "content must be a string", "invalid_content");
  const bytes = new TextEncoder().encode(content);
  if (bytes.length > MAX_FILE_BYTES)
    return fail(413, "File is too large for the web editor (512 KB max)", "file_too_large");
  if (typeof branch !== "string" || !BRANCH.test(branch)) {
    const error =
      "branch must look like live-fix/<name> or hotfix/<name>; the base branch only changes through promote";
    return fail(400, error, "invalid_branch");
  }
  if (sha !== undefined && (typeof sha !== "string" || !SHA.test(sha)))
    return fail(400, "sha must be a 40-character blob sha", "invalid_sha");
  const message = clean(
    typeof body.message === "string" && body.message.trim() ? body.message : `Live fix: ${path}`,
    200,
  );
  const b = await ensureBranch(g, gh, branch);
  if (!b.ok) return b.response;
  const r = await gh("/contents/" + enc(path), parseGhSaved, {
    method: "PUT",
    body: JSON.stringify({ message, content: toBase64(bytes), branch, ...(sha ? { sha } : {}) }),
  });
  const conflict = r.status === 409 || r.status === 422;
  if (!r.ok) return ghError(r, conflict ? "Save conflict (reload the file from this branch)" : "Save file");
  return json({
    ok: true,
    path,
    branch,
    branchCreated: b.created,
    sha: r.data.content?.sha,
    commit: r.data.commit?.sha,
  });
}

type PrStep = Step<{ pr: { number: number; url: string; existing: boolean } }>;
async function openPr(g: GithubConfig, gh: Gh, branch: string, title: string, text: string): Promise<PrStep> {
  const owner = g.repo.split("/")[0];
  const found = await gh("/pulls?state=open&head=" + encodeURIComponent(owner + ":" + branch), parseGhPulls);
  const open = found.ok ? found.data[0] : undefined; // an unreadable list goes on to open one, as an empty one does
  if (open) return { ok: true, pr: { number: open.number, url: open.html_url, existing: true } };
  const r = await gh("/pulls", parseGhPr, {
    method: "POST",
    body: JSON.stringify({ title, head: branch, base: g.base, body: text }),
  });
  return r.ok
    ? { ok: true, pr: { number: r.data.number, url: r.data.html_url, existing: false } }
    : { ok: false, response: ghError(r, "Open pull request") };
}

async function codePr({ g, gh, body }: GithubArgs): Promise<Response> {
  const input = parseCodePr(body);
  if (!input.ok) return fail(400, "title and body must be text", input.error);
  const { branch, title, text } = input.value;
  if (typeof branch !== "string" || !BRANCH.test(branch))
    return fail(400, "branch must be live-fix/* or hotfix/*", "invalid_branch");
  const prTitle = clean(title || "Live fix: " + branch, 120),
    prText = clean(text || "Opened from the mini-chat live-fix space.", 2000);
  const p = await openPr(g, gh, branch, prTitle, prText);
  return p.ok ? json({ ok: true, ...p.pr }) : p.response;
}

async function runs({ g, gh }: GithubArgs): Promise<Response> {
  const r = await gh("/actions/workflows/" + enc(g.workflow) + "/runs?per_page=10", parseGhRuns);
  if (!r.ok) return ghError(r, "List workflow runs");
  return json(
    r.data.map((x) => ({
      id: x.id,
      title: x.display_title,
      status: x.status,
      conclusion: x.conclusion,
      branch: x.head_branch,
      sha: x.head_sha,
      createdAt: x.created_at,
      url: x.html_url,
    })),
  );
}

// Every deploy, promote, hotfix and rollback is one workflow_dispatch of .github/workflows/deploy.yml.
type Dispatched = Step<{ dispatched: { [field: string]: unknown } }>;
async function dispatch(
  g: GithubConfig,
  gh: Gh,
  ref: string,
  inputs: { [input: string]: unknown },
): Promise<Dispatched> {
  const requestId = "r" + hex(crypto.getRandomValues(new Uint8Array(5)));
  const all = {
    operation: "deploy",
    target: "test",
    sha: "",
    percentage: "100",
    version_id: "",
    hotfix: "false",
    reason: "",
    ...inputs,
    request_id: requestId,
  };
  const r = await gh("/actions/workflows/" + enc(g.workflow) + "/dispatches", ignoreAnswer, {
    method: "POST",
    body: JSON.stringify({ ref, inputs: all }),
  });
  return r.ok
    ? { ok: true, dispatched: { requestId, ref, ...all } }
    : { ok: false, response: ghError(r, "Start workflow") };
}
function common(body: JsonObject): Step<{ sha: unknown; reason: string }> {
  if (body.sha !== undefined && body.sha !== "" && (typeof body.sha !== "string" || !SHA.test(body.sha)))
    return { ok: false, response: fail(400, "sha must be a 40-character commit sha", "invalid_sha") };
  if (body.reason !== undefined && typeof body.reason !== "string")
    return { ok: false, response: fail(400, "reason must be a string", "invalid_reason") };
  return { ok: true, sha: body.sha || "", reason: clean(body.reason || "", 100) };
}

async function deployTest({ g, gh, body }: GithubArgs): Promise<Response> {
  if (body.target !== undefined && body.target !== "test")
    return fail(400, "deploy only targets test; use promote or hotfix for production", "invalid_target");
  const ref = body.ref || g.base;
  if (typeof ref !== "string" || !validRef(ref, g.base))
    return fail(400, "ref must be the base branch, live-fix/* or hotfix/*", "invalid_ref");
  const x = common(body);
  if (!x.ok) return x.response;
  const d = await dispatch(g, gh, ref, { target: "test", sha: x.sha, reason: x.reason || "test deploy of " + ref });
  return d.ok ? json({ ok: true, ...d.dispatched }, 202) : d.response;
}

const percentOf = (v: unknown) => (v === undefined ? 100 : Number.isInteger(v) && v >= 1 && v <= 100 ? v : null);

// Promote: optionally squash-merge the live-fix PR, then deploy the base branch to production.
async function promote({ g, gh, body }: GithubArgs): Promise<Response> {
  const percentage = percentOf(body.percentage);
  if (percentage === null) return fail(400, "percentage must be an integer from 1 to 100", "invalid_percentage");
  if (body.number !== undefined && (!Number.isInteger(body.number) || body.number < 1))
    return fail(400, "number must be a pull request number", "invalid_number");
  const x = common(body);
  if (!x.ok) return x.response;
  let merged: { number: unknown; sha: unknown; alreadyMerged: boolean } | null = null,
    sha = x.sha;
  if (body.number) {
    const pr = await gh("/pulls/" + body.number, parseGhPull);
    if (!pr.ok) return ghError(pr, "Read pull request");
    // A fork's branch can carry a live-fix/* name too; only this repository's branches ship.
    // Compare numeric ids, so a renamed or transferred repository still matches. A missing repo is refused.
    const headRepo = pr.data.head.repo?.id;
    if (headRepo === undefined || headRepo !== pr.data.base?.repo?.id) {
      const error = "Only pull requests whose head branch is in this repository can be promoted";
      return fail(400, error, "invalid_pull_request");
    }
    if (pr.data.base?.ref !== g.base || !BRANCH.test(pr.data.head?.ref || "")) {
      const error = "Only live-fix/* or hotfix/* pull requests into the base branch can be promoted";
      return fail(400, error, "invalid_pull_request");
    }
    if (pr.data.merged) merged = { number: body.number, sha: pr.data.merge_commit_sha, alreadyMerged: true };
    else {
      if (pr.data.state !== "open") return fail(409, "Pull request is closed", "pull_request_closed");
      const m = await gh("/pulls/" + body.number + "/merge", parseGhMerge, {
        method: "PUT",
        body: JSON.stringify({ merge_method: "squash", sha: pr.data.head.sha }),
      });
      // an ok status with an unreadable answer may still have merged on GitHub
      const unsure = m.status < 300 ? " (it may have merged; check GitHub)" : "";
      if (!m.ok) return ghError(m, `Merge pull request${unsure}`);
      merged = { number: body.number, sha: m.data.sha, alreadyMerged: false };
    }
    sha = merged.sha;
  }
  const d = await dispatch(g, gh, g.base, {
    target: "production",
    sha,
    percentage: String(percentage),
    reason: x.reason || (merged ? "promote #" + merged.number : "promote " + g.base),
  });
  return d.ok ? json({ ok: true, merged, ...d.dispatched }, 202) : d.response;
}

// Hotfix: deploy a hotfix/* branch straight to production (unit tests still run), and open a PR so
// the base branch picks the change up before the next promote.
async function hotfix({ g, gh, body }: GithubArgs): Promise<Response> {
  if (typeof body.branch !== "string" || !body.branch.startsWith("hotfix/") || !BRANCH.test(body.branch))
    return fail(400, "branch must look like hotfix/<name>", "invalid_branch");
  const x = common(body);
  if (!x.ok) return x.response;
  const d = await dispatch(g, gh, body.branch, {
    target: "production",
    sha: x.sha,
    hotfix: "true",
    reason: x.reason || "hotfix " + body.branch,
  });
  if (!d.ok) return d.response;
  const text = "Deployed to production as a hotfix from the live-fix space. Merge so the base branch keeps it.";
  const p = await openPr(g, gh, body.branch, "Hotfix: " + body.branch, text);
  const pr = p.ok ? { pr: p.pr } : { pr: null, prError: "Pull request not opened; open it manually" };
  return json({ ok: true, ...d.dispatched, ...pr }, 202);
}

async function rollback({ g, gh, body }: GithubArgs): Promise<Response> {
  // Object.hasOwn turns any value into a key, so only a string target is looked up
  if (typeof body.target !== "string" || !Object.hasOwn(SCRIPTS, body.target))
    return fail(400, "target must be test or production", "invalid_target");
  const { versionId = "" } = body;
  if (versionId !== "" && (typeof versionId !== "string" || !UUID.test(versionId)))
    return fail(400, "versionId must be a Worker version UUID", "invalid_version");
  const x = common(body);
  if (!x.ok) return x.response;
  const d = await dispatch(g, gh, g.base, {
    operation: "rollback",
    target: body.target,
    version_id: versionId,
    reason: x.reason || "rollback " + body.target,
  });
  return d.ok ? json({ ok: true, ...d.dispatched }, 202) : d.response;
}

function clean(value: unknown, max: number): string {
  return String(value)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, max);
}
// ---------- Durable Object side (ChannelRoom) ----------
// Reached only with the internal secret (ChannelRoom.authorized), so these routes trust the caller.
/** An error_log row. */
type LogRow = { id: number; at: number; source: string; message: string; context: string };
/** What the Worker posts to /dev/backup. */
type BackupBody = { at?: unknown; status?: unknown };
/** What the Worker posts to /dev/log. */
type LogBody = { source?: unknown; message?: unknown; context?: unknown };

export async function handleRoomDeveloper(
  room: DevRoom,
  request: Request,
  { path, channel, url }: { path: string; channel: string; url: URL },
): Promise<Response> {
  const sql = room.ctx.storage.sql,
    method = request.method,
    q = url.searchParams;
  if (path === "/dev/diagnostics" && method === "GET") {
    const state = room.readState(channel);
    const counts = Object.fromEntries(
      sql
        .exec<{ source: string; n: number }>("SELECT source, COUNT(*) AS n FROM error_log GROUP BY source")
        .toArray()
        .map((r): [string, number] => [r.source, r.n]),
    );
    // Chat command lines and warnings share the log but aren't errors; the health summary counts room and Worker errors only.
    const last =
      sql
        .exec<Omit<LogRow, "id" | "context">>(
          "SELECT at, source, message FROM error_log WHERE source IN ('room', 'worker') ORDER BY id DESC LIMIT 1",
        )
        .toArray()[0] || null;
    return json({
      channel,
      revision: state.revision,
      chat: {
        connected: Boolean(state.chat?.connected),
        lastSeen: Number(state.chat?.lastSeen) || 0,
        status: String(state.chat?.status || "disconnected"),
      },
      chatStatus: chatStatus(state),
      paused: !state.chat?.connected || !state.config?.enabled,
      configVersion: state.configVersion,
      players: state.players.length,
      openDuels: state.duels.filter((d) => d.status === "pending" || d.status === "active").length,
      sockets: { live: room.ctx.getWebSockets("live").length },
      errors: (counts.room || 0) + (counts.worker || 0),
      errorsBySource: counts,
      lastError: last,
    });
  }
  if (path === "/dev/logs" && method === "GET") {
    const source = q.get("source"),
      limit = Math.min(100, Math.max(1, Number(q.get("limit")) || 100));
    // includes() is false for a missing source (null)
    const rows = LOG_SOURCES.includes(source as string)
      ? sql
          .exec<LogRow>(
            "SELECT id, at, source, message, context FROM error_log WHERE source = ? ORDER BY id DESC LIMIT ?",
            source,
            limit,
          )
          .toArray()
      : sql
          .exec<LogRow>("SELECT id, at, source, message, context FROM error_log ORDER BY id DESC LIMIT ?", limit)
          .toArray();
    return json(rows.map((r) => ({ ...r, context: safeParse(r.context) })));
  }
  // A fighter's rank history, newest first: ?user=<login or id>&limit=1..500 (default 100).
  if (path === "/dev/ranks" && method === "GET") {
    const user = (q.get("user") || "").replace(/^@/, "").slice(0, 64),
      limit = Math.min(500, Math.max(1, Number(q.get("limit")) || 100));
    if (!user) return json({ error: "Name a fighter with ?user=", reason: "invalid_user" }, 400);
    return json(rankHistory(sql, user, limit));
  }
  if (path === "/dev/logs" && method === "DELETE") {
    sql.exec("DELETE FROM error_log");
    return json({ ok: true });
  }
  if (path === "/dev/log" && method === "POST") {
    // Any JSON: trace stringifies and clips every field
    const body = await request.json<LogBody | null>().catch((): LogBody => ({}));
    // The Worker logs errors here, and as "warn" the profile saves it refuses before they reach the room.
    const context = body?.context;
    trace(
      room,
      body?.source === "warn" ? "warn" : "worker",
      String(body?.message || "unknown"),
      // a JSON object from the Worker's own logWorkerError; anything else is kept as one value
      context && typeof context === "object" && !Array.isArray(context)
        ? (context as JsonObject)
        : { value: context ?? null },
    );
    return json({ ok: true });
  }
  // Per-day counters, newest first: ?days=1..14 (default 7). Flushes today's first, so the numbers are current.
  if (path === "/dev/stats" && method === "GET") {
    const days = Math.min(14, Math.max(1, Number(q.get("days")) || 7));
    return json({ channel, days: readCounts(room, days) });
  }
  // Setup progress for the owner's Channels table: read only.
  if (path === "/dev/progress" && method === "GET") {
    const state = room.readState(channel),
      chat = chatStatus(state);
    return json({
      overlays: room.ctx.getWebSockets("overlay").length,
      source: chat.connected ? chat.source : "",
      lastChatAt: Number(chat.lastNotificationAt) || 0,
      players: state.players.length,
      ...readSteps(room),
    });
  }
  if (path === "/dev/export" && method === "GET") return json(roomExport(room, channel));
  // Daily backup (server/backups.ts): this room's export, written by the room itself so the cron run stays small.
  if (path === "/dev/backup" && method === "POST") {
    if (!room.env.BACKUPS) return json({ error: "No BACKUPS database is bound", reason: "backups_unavailable" }, 501);
    // Any JSON: both fields are checked below
    const { at, status } = await request.json<BackupBody>().catch((): BackupBody => ({}));
    // includes() is false for anything but those strings
    if (!Number.isInteger(at) || !["builtin", "on", "paused"].includes(status as string))
      return json({ error: "Send {at, status}", reason: "invalid_backup" }, 400);
    const data = { ...exportHead(at), kind: "channel", channel, status, ...roomExport(room, channel) };
    return json({ ok: true, bytes: await writeBackup(room.env.BACKUPS, channel, at, data) });
  }
  // Point-in-time restore, called by the Worker's restore() in this order: restore arms the restore point and returns
  // the undo point; restart ends this session so the next one loads the restored storage; restored moves the revision
  // past the pre-restore one, because open overlays drop a snapshot older than the last revision they saw.
  if (path === "/dev/restore" && method === "POST") {
    // Any JSON, checked by parseRoomRestore: unreadable JSON is refused the same way
    const body = parseRoomRestore(await request.json<unknown>().catch(() => undefined)),
      storage = room.ctx.storage;
    if (!body.ok) return json({ error: "Send {bookmark} or {at}", reason: body.error }, 400);
    const unavailable = () =>
      json({ error: "Restore works on Cloudflare only, not in local dev", reason: "restore_unavailable" }, 501);
    if (typeof storage.getBookmarkForTime !== "function" || typeof storage.onNextSessionRestoreBookmark !== "function")
      return unavailable();
    let bookmark: string;
    try {
      bookmark = body.value.bookmark || (await storage.getBookmarkForTime(body.value.at));
    } catch {
      return unavailable();
    }
    if (!BOOKMARK.test(bookmark)) return json({ error: "Invalid restore point", reason: "invalid_bookmark" }, 400);
    const revision = room.readState(channel).revision,
      undo = await storage.onNextSessionRestoreBookmark(bookmark);
    return json({ ok: true, undo, revision });
  }
  if (path === "/dev/restart" && method === "POST") {
    room.ctx.abort("Restoring channel data");
    return json({ ok: true });
  }
  if (path === "/dev/restored" && method === "POST") {
    // Any JSON, checked by parseRoomRestored: unreadable JSON is refused the same way
    const body = parseRoomRestored(await request.json<unknown>().catch(() => undefined));
    if (!body.ok) return json({ error: "Send {revision}", reason: body.error }, 400);
    const state = room.readState(channel);
    state.revision = Math.max(Number(state.revision) || 0, body.value.revision || 0) + 1;
    room.writeState(state);
    forgetAfterRestore(room);
    logRoomEvent(room, "warn", "Channel data restored to an earlier time", { revision: state.revision });
    room.broadcast(state);
    return json({
      ok: true,
      revision: state.revision,
      players: state.players.length,
      profiles: Number(sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM profiles").toArray()[0]?.n) || 0,
    });
  }
  return json({ error: "Not found" }, 404);
}

// Called from ChannelRoom's constructor.
export function ensureDeveloperSchema(sql: SqlStorage): void {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS error_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, source TEXT NOT NULL, message TEXT NOT NULL, context TEXT NOT NULL)",
  );
}

// Called by ChannelRoom when one of its handlers throws. Must never throw.
// Also sent to Sentry (server/error-report.ts).
export function logRoomError(
  room: { ctx: DurableObjectState; env?: Env },
  error: unknown,
  context: JsonObject = {},
): void {
  try {
    const { path, method } = context;
    room.ctx.waitUntil(reportError(room.env, error, { source: "room", path, method }));
  } catch {}
  try {
    // anything can be thrown; an Error's message reads best
    const thrown = error as { message?: unknown; stack?: unknown } | null | undefined;
    trace(room, "room", String(thrown?.message || error), {
      ...context,
      stack: String(thrown?.stack || "").slice(0, 600),
    });
  } catch {}
}

// One line per chat command (source 'command') or a broken invariant (source 'warn'), so a wrong reply
// can be traced without a crash. Also printed to Workers Logs (server/tracker.ts). Must never throw.
export const logRoomEvent = trace;

// Called by the Worker's top-level catch (through ctx.waitUntil). Also sent to Sentry. Must never throw.
export async function logWorkerError(env: Env, error: unknown, context: JsonObject = {}): Promise<void> {
  // anything can be thrown; an Error's message reads best
  const thrown = (error as { message?: unknown } | null | undefined)?.message;
  try {
    console.error(JSON.stringify({ log: "worker", message: String(thrown || error), ...context }));
  } catch {}
  const { path, source } = context;
  const reported = reportError(env, error, { source: "worker", path: path ?? source });
  try {
    if (!env.INTERNAL_SECRET || !env.ROOMS) return;
    await env.ROOMS.get(env.ROOMS.idFromName(site.defaultChannel)).fetch("https://room/dev/log", {
      method: "POST",
      headers: {
        [SEND_HEADER]: env.INTERNAL_SECRET,
        "X-Mini-Channel": site.defaultChannel,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ message: thrown || String(error), context }),
    });
  } catch {
  } finally {
    await reported;
  }
}

// Backup of this room (read only). Custom characters and pets: metadata, not the images.
function roomExport(room: DevRoom, channel: string) {
  const sql = room.ctx.storage.sql;
  const state = room.readState(channel);
  const rows = (query: string) => sql.exec(query).toArray();
  const profiles = rows(`SELECT user_id AS userId, username, display_name AS displayName, avatar, color,
    default_ability AS defaultAbility, elo, wins, losses, last_seen AS lastSeen, power, guard, luck, crit, dodge,
    counter, vitality, hat, last_opponent AS lastOpponentId, bonus_points AS bonus, checkins, streak,
    loss_streak AS lossStreak, dollars,
    style_dollars AS styleDollars, pet, recolor, pet_color AS petColor, accessory, trail, win_effect AS winEffect,
    taunt, title, build FROM profiles ORDER BY elo DESC, wins DESC, username COLLATE NOCASE ASC`);
  const purchases = rows(`SELECT user_id AS userId, kind, item_id AS itemId, price, bought_at AS boughtAt
    FROM owned_items ORDER BY bought_at, user_id`);
  const builds = rows("SELECT user_id AS userId, slot, data FROM builds ORDER BY user_id, slot").map((x) => ({
    ...x,
    data: safeParse(String(x.data)) || {},
  }));
  const pets = rows(`SELECT id, label, tier, stat, stat2, bytes, width, height, created_by AS createdBy,
    created_at AS createdAt FROM custom_pets ORDER BY created_at, rowid`);
  const history = rows(`SELECT version, config, actor_id AS actorId, actor_name AS actorName, at, note
    FROM config_history ORDER BY version DESC`).map((h) => ({ ...h, config: safeParse(String(h.config)) || {} }));
  const characters = rows(`SELECT id, meta, bytes, created_by AS createdBy, created_at AS createdAt
    FROM custom_characters ORDER BY created_at, rowid`).map((x) => ({ ...x, meta: safeParse(String(x.meta)) || {} }));
  const counted = {
    profiles,
    configVersions: history,
    customCharacters: characters,
    purchases,
    builds,
    customPets: pets,
  };
  return {
    counts: Object.fromEntries(Object.entries(counted).map(([k, list]) => [k, list.length])),
    profiles,
    purchases,
    builds,
    customPets: pets,
    config: state.config,
    configVersion: state.configVersion,
    configHistory: history,
    customCharacters: characters,
  };
}

// null when the value is not JSON
function safeParse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
