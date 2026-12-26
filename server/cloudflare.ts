// Cloudflare reads for the live-fix space (/api/dev/*): the account's Worker request usage and its settings. Read-only.
import type { Env } from "./env.ts";
import { ok, refused } from "./api-result.ts";
import type { ApiResult, Reader } from "./api-result.ts";
import { parseAnalytics, parseCfEnvelope } from "./parse.ts";

const DAILY_REQUEST_LIMIT = 100000;

export function cloudflarePublic(env: Env) {
  const missing = [
    !env.CF_API_TOKEN && "CF_API_TOKEN",
    !(env.CF_ACCOUNT_ID && /^[a-f0-9]{32}$/.test(env.CF_ACCOUNT_ID)) && "CF_ACCOUNT_ID",
  ].filter(Boolean);
  return { configured: !missing.length, missing, versionMetadata: !!env.CF_VERSION_METADATA };
}
// ok when the status is ok, the envelope reports no failure and read() takes the answer; any other answer is a
// refusal with its status, which the callers report as their Cloudflare error.
export async function cf<T>(env: Env, path: string, read: Reader<T>, init: RequestInit = {}): Promise<ApiResult<T>> {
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
