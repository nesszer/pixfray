// Server errors go to Sentry, the error tracker (sentry.io). Not sentry mode: that is server/sentry.ts, the chat record.
// developer.ts calls reportError wherever it logs an unexpected error, so nothing here runs on a healthy request.
// Only the scrubbed message, the stack and the tags below leave: no headers, query, body, viewer id or log context.
import { Scope, createStackParser, createTransport } from "@sentry/core";
import { ServerRuntimeClient, nodeStackLineParser } from "@sentry/core/server";
import site from "../site.config.js";
import { buildInfo } from "./build.ts";
import type { Env } from "./env.ts";
import { maskPrivatePath } from "./private-path.ts";

type ReportEnv = Pick<Env, "ERROR_REPORT_DSN" | "PUBLIC_ORIGIN" | "BUILD_VERSION" | "BUILD_COMMIT">;
export type ReportTags = { source: "room" | "worker"; path?: unknown; method?: unknown };

/** The same error on the same path is sent once in this long, per isolate. */
export const REPEAT_MS = 10 * 60_000;
/** Most reports one isolate sends in an hour, so a failing loop can't use up the Sentry quota or the Worker's subrequests. */
export const HOURLY_CAP = 20;
const HOUR_MS = 3_600_000;
const SEND_TIMEOUT_MS = 5000;

// The SDK prints a DSN it can't parse to the console, and this one is a secret, so only this shape reaches it.
const DSN_SHAPE = /^https?:\/\/\w+@[\w.-]+(:\d+)?\/([\w.-]+\/)*\d+$/;

const parseStack = createStackParser(nodeStackLineParser());

/** The last hour's reports, oldest first. */
let recent: { key: string; at: number }[] = [];
export function forgetReports(): void {
  recent = [];
}

/** Drops the private webhook address and what can name a viewer: the text JSON.parse quotes from its input, and Twitch ids. */
export const scrub = (text: string): string =>
  maskPrivatePath(text)
    .replace(/"[^]*"(\.{3})? is not valid JSON/, "<input> is not valid JSON")
    .replace(/\d{5,}/g, "<id>");

function due(key: string, now: number): boolean {
  recent = recent.filter((r) => now - r.at < HOUR_MS);
  if (recent.length >= HOURLY_CAP || recent.some((r) => r.key === key && now - r.at < REPEAT_MS)) return false;
  recent.push({ key, at: now });
  return true;
}

/** Sends one error to Sentry, if ERROR_REPORT_DSN is set. Resolves when it is sent or given up on. Never throws. */
export async function reportError(env: ReportEnv | undefined, error: unknown, tags: ReportTags): Promise<void> {
  try {
    if (!env?.ERROR_REPORT_DSN) return;
    // anything can be thrown; Sentry groups by stack, so a thrown non-Error becomes one
    const thrown = error instanceof Error ? error : new Error(String(error));
    const path = scrub(typeof tags.path === "string" ? tags.path : "");
    if (!due([tags.source, path, scrub(thrown.message)].join(" "), Date.now())) return;
    if (!DSN_SHAPE.test(env.ERROR_REPORT_DSN)) return console.error("ERROR_REPORT_DSN is not a Sentry DSN");
    const { version, commit } = buildInfo(env);
    const client = new ServerRuntimeClient({
      dsn: env.ERROR_REPORT_DSN,
      environment: env.PUBLIC_ORIGIN === site.origins.production ? "production" : "staging",
      release: "pixfray@" + version,
      platform: "javascript",
      integrations: [],
      // The stack repeats the message, and a message line can read as a frame, so the message goes and only real "at"
      // lines stay, under an empty first line: Sentry skips the first line as the message.
      stackParser: (stack, ...rest) => {
        const lines = stack.replace(thrown.message, () => "").split("\n");
        return parseStack(["", ...lines.filter((line) => /^\s+at /.test(line))].join("\n"), ...rest);
      },
      transport: (options) =>
        createTransport(options, async ({ body }) => {
          // as: an envelope with no attachment is text, and fetch takes the byte form too
          const sent = { method: "POST", body: body as BodyInit, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) };
          const r = await fetch(options.url, sent);
          await r.body?.cancel();
          return { statusCode: r.status };
        }),
      beforeSend: (event) => {
        for (const e of event.exception?.values ?? []) if (e.value) e.value = scrub(e.value);
        event.sdk = { ...event.sdk, settings: { infer_ip: "never" } }; // else Sentry stores the sender's IP address
        return event;
      },
    });
    const scope = new Scope();
    scope.setTags({ source: tags.source, commit, ...(path ? { path } : {}) });
    if (typeof tags.method === "string") scope.setTag("method", tags.method);
    client.captureException(thrown, {}, scope);
    await client.flush(SEND_TIMEOUT_MS);
  } catch {}
}
