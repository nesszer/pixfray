// Daily backups (cron in cloudflare.config.ts): every room writes its export gzipped into the BACKUPS D1 database, one
// row per channel per day for BACKUP_DAYS, outliving the 30-day point-in-time restore. Each room writes its own row so
// the cron run makes one call per channel (Free plan limits). Owner routes: /api/dev/backups (docs/CONTRACTS.md).

import { CHANNELS } from "./auth.ts";
import { listRecords } from "./channels.ts";
import { formatChannelKey } from "./platforms.ts";
import { parseBackupExport } from "./parse.ts";
import type { Env } from "./env.ts";
import type { Parsed } from "./parse.ts";
import type { BackupExport } from "./model.ts";

/** One channel's outcome in a backup run. */
export type BackupResult =
  | { channel: string; ok: true; bytes: number | undefined }
  | { channel: string; ok: false; reason: string };
/** A stored day, newest first in listBackups. */
export type BackupRow = { day: string; at: number; bytes: number };
/** What a room answers to POST /dev/backup. */
type BackupReply = { bytes?: number; reason?: string; error?: string };

export const BACKUP_DAYS = 90;
const DAY_MS = 86400000;
const SCHEMA =
  "CREATE TABLE IF NOT EXISTS backups (channel TEXT NOT NULL, day TEXT NOT NULL, at INTEGER NOT NULL, bytes INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (channel, day))";
export const backupDay = (at: number): string => new Date(at).toISOString().slice(0, 10);

const through = (
  stream: ReadableStream<Uint8Array<ArrayBuffer>>,
  codec: CompressionStream | DecompressionStream,
): Response => new Response(stream.pipeThrough(codec));

/** Called by the channel room. Returns the stored (gzipped) size in bytes. */
export async function writeBackup(db: D1Database, channel: string, at: number, data: unknown): Promise<number> {
  const packed = await through(new Blob([JSON.stringify(data)]).stream(), new CompressionStream("gzip")).arrayBuffer();
  await db.batch([
    db.prepare(SCHEMA),
    db
      .prepare("INSERT OR REPLACE INTO backups (channel, day, at, bytes, data) VALUES (?, ?, ?, ?, ?)")
      .bind(channel, backupDay(at), at, packed.byteLength, packed),
  ]);
  return packed.byteLength;
}

/** A channel to back up and how it stands in the registry. */
export type BackupTarget = [channel: string, status: "builtin" | "paused" | "on"];
type RoomCall = (channel: string, path: string, init: RequestInit) => Promise<Response>;

// Every channel to back up: the built-in ones, then each registered channel (paused ones too).
export async function backupTargets(env: Env): Promise<BackupTarget[]> {
  const records = await listRecords(env, "channel:");
  const status = new Map<string, BackupTarget[1]>(CHANNELS.map((login) => [login, "builtin"]));
  for (const { value } of records) {
    const key = formatChannelKey(value?.platform ?? "twitch", value?.login || "");
    if (value?.login && !status.has(key)) status.set(key, value.pausedAt ? "paused" : "on");
  }
  return [...status];
}

// One room writes its backup (POST /dev/backup). Never throws: a room that fails comes back as { ok: false }.
export async function backupOne(
  [channel, status]: BackupTarget,
  at: number,
  roomFetch: RoomCall,
): Promise<BackupResult> {
  try {
    const r = await roomFetch(channel, "/dev/backup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ at, status }),
    });
    const body = await r.json<BackupReply>().catch((): BackupReply => ({}));
    return r.ok
      ? { channel, ok: true, bytes: body.bytes }
      : { channel, ok: false, reason: body.reason || body.error || "HTTP " + r.status };
  } catch (e) {
    return { channel, ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

/** Drops the rows older than BACKUP_DAYS before `at`. */
export async function pruneBackups(db: D1Database, at: number): Promise<void> {
  await db.batch([
    db.prepare(SCHEMA),
    db.prepare("DELETE FROM backups WHERE day < ?").bind(backupDay(at - BACKUP_DAYS * DAY_MS)),
  ]);
}

// Backs up every channel, or only `only`, one after another, then prunes. A room that fails is reported and the rest
// still run. The daily cron uses this only when the BACKUP_FLOW Workflow isn't bound (server/backup-workflow.ts does
// the same in steps); the owner's "back up now" always does. Callers check env.BACKUPS first.
export async function backupChannels(env: Env, at: number, roomFetch: RoomCall, only = ""): Promise<BackupResult[]> {
  const results: BackupResult[] = [];
  for (const target of await backupTargets(env))
    if (!only || target[0] === only) results.push(await backupOne(target, at, roomFetch));
  await pruneBackups(env.BACKUPS!, at); // !: worker.ts scheduled() and developer.ts backupsRun check env.BACKUPS first
  return results;
}

/** Newest first. */
export async function listBackups(db: D1Database, channel: string): Promise<BackupRow[]> {
  await db.prepare(SCHEMA).run();
  const { results } = await db
    .prepare("SELECT day, at, bytes FROM backups WHERE channel = ? ORDER BY day DESC")
    .bind(channel)
    .all<BackupRow>();
  return results;
}

/** The stored export for that day, refused as invalid_backup when it does not unpack to one (parseBackupExport), or null. */
export async function readBackup(db: D1Database, channel: string, day: string): Promise<Parsed<BackupExport> | null> {
  await db.prepare(SCHEMA).run();
  const row = await db
    .prepare("SELECT data FROM backups WHERE channel = ? AND day = ?")
    .bind(channel, day)
    .first<{ data: number[] }>();
  if (!row) return null;
  let text = "";
  try {
    // D1 returns a BLOB as an array of numbers.
    const bytes = new Uint8Array(row.data);
    text = await through(new Blob([bytes]).stream(), new DecompressionStream("gzip")).text();
  } catch {
    // not gzip: the empty text is refused below like any other unreadable backup
  }
  return parseBackupExport(text);
}
