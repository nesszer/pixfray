// The daily backup as a Cloudflare Workflow (cloudflare.config.ts BACKUP_FLOW). The cron starts one instance a day
// (startBackupFlow); each channel's backup is its own step, retried on its own, so one slow or failing room neither
// stops the others nor makes the whole run start over. A Workflow step on Workers Free gets 10 ms of CPU: each step
// only asks a room to write its own row (the room does the gzip), and the list and prune steps are one call each.
// Without the binding (a local server) the cron runs backupChannels in server/backups.ts instead.

import { WorkflowEntrypoint } from "cloudflare:workers";
import type { WorkflowEvent, WorkflowStep, WorkflowStepConfig } from "cloudflare:workers";
import { backupDay, backupOne, backupTargets, pruneBackups } from "./backups.ts";
import { logWorkerError } from "./developer.ts";
import { INTERNAL_HEADER } from "./internal-key.ts";
import type { BackupResult, BackupTarget } from "./backups.ts";
import type { Env } from "./env.ts";

/** What the cron passes to an instance: the scheduled time, which names the backup day. */
export type BackupParams = { at: number };

// A room that fails is tried 3 more times, 30 s, 60 s and 120 s later.
export const BACKUP_RETRY: WorkflowStepConfig = { retries: { limit: 3, delay: "30 seconds", backoff: "exponential" } };

export class BackupWorkflow extends WorkflowEntrypoint<Env, BackupParams> {
  async run(event: Readonly<WorkflowEvent<BackupParams>>, step: WorkflowStep): Promise<BackupResult[]> {
    const env = this.env,
      { at } = event.payload;
    if (!env.BACKUPS || !env.INTERNAL_SECRET) return [];
    const rooms = (channel: string, path: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      headers.set(INTERNAL_HEADER, env.INTERNAL_SECRET);
      headers.set("X-Mini-Channel", channel);
      return env.ROOMS.get(env.ROOMS.idFromName(channel)).fetch("https://room" + path, { ...init, headers });
    };
    // A step that fails for good is logged, then the instance errors: the log is what shows why the day has no backup.
    // A log step that fails itself neither hides that failure nor stops the run.
    const logStep = async (name: string, e: unknown, context: Record<string, unknown>): Promise<void> => {
      try {
        await step.do(name, async () => logWorkerError(env, e, context));
      } catch (error) {
        console.error("backup workflow could not log", name, e, error);
      }
    };
    const failedStep = async (name: string, e: unknown): Promise<never> => {
      await logStep("log " + name, e, { step: name });
      throw e;
    };
    // Steps run again only when they haven't finished, so the list is read once and the order stays the same.
    const targets = await step
      .do("list channels", async (): Promise<BackupTarget[]> => backupTargets(env))
      .catch((e: unknown) => failedStep("list channels", e));
    const results: BackupResult[] = [];
    for (const target of targets) {
      try {
        // A failed backup throws, so the step is retried; after the last try it is reported and the run goes on.
        const done = await step.do("backup " + target[0], BACKUP_RETRY, async () => {
          const r = await backupOne(target, at, rooms);
          if (!r.ok) throw new Error(r.reason);
          return { channel: r.channel, bytes: r.bytes ?? 0 };
        });
        results.push({ channel: done.channel, ok: true, bytes: done.bytes });
      } catch (e) {
        results.push({ channel: target[0], ok: false, reason: e instanceof Error ? e.message : String(e) });
      }
    }
    const failed = results.filter((r) => !r.ok);
    if (failed.length)
      await logStep("report", new Error(`Daily backup failed for ${failed.length} channel(s)`), { failed });
    await step
      // !: checked above
      .do("prune", BACKUP_RETRY, async () => pruneBackups(env.BACKUPS!, at))
      .catch((e: unknown) => failedStep("prune", e));
    return results;
  }
}

// Called by the daily cron when BACKUP_FLOW is bound. The instance id is the day, so a second start that day (a cron
// retry) finds it already there and does nothing. True when today's instance exists and is not errored or terminated;
// false when the Workflow couldn't be reached, or today's instance failed, and the cron then backs up channel by
// channel itself.
export async function startBackupFlow(flow: Workflow<BackupParams>, at: number): Promise<boolean> {
  const id = "backup-" + backupDay(at);
  try {
    await flow.create({ id, params: { at } });
    return true;
  } catch (e) {
    // anything can be thrown; an Error's message reads best
    const message = String((e as { message?: unknown } | null | undefined)?.message || e);
    if (!/already exists/i.test(message)) {
      console.warn("backup workflow did not start", id, message);
      return false;
    }
    return !(await sameDayInstanceFailed(flow, id));
  }
}

// An instance that already exists counts as today's backup unless it failed. When its status can't be read, it is
// assumed to be running, so the channels are not backed up a second time.
async function sameDayInstanceFailed(flow: Workflow<BackupParams>, id: string): Promise<boolean> {
  try {
    const { status } = await (await flow.get(id)).status();
    return status === "errored" || status === "terminated";
  } catch (e) {
    console.warn(
      "backup workflow status unreadable",
      id,
      // A thrown value is not always an Error, so its message is read only when it has one.
      String((e as { message?: unknown } | null | undefined)?.message || e),
    );
    return false;
  }
}
