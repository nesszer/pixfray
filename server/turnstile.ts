// Cloudflare Turnstile before sign-up (optional). With both the public site key (site.config.js turnstile, bound as
// TURNSTILE_SITE_KEY) and the TURNSTILE_SECRET Worker secret, /start shows the check (src/start.ts) and sends its token
// with the sign-in link; /auth/login?signup=1 verifies it before Twitch is asked (server/auth.ts). With either missing,
// there is no check.
import type { Env } from "./env.ts";

export const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
// Turnstile tokens are at most 2048 characters.
const TOKEN_MAX = 2048;

export const turnstileOn = (env: Pick<Env, "TURNSTILE_SITE_KEY" | "TURNSTILE_SECRET">): boolean =>
  Boolean(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET);

// True when Cloudflare accepts the token. A missing or oversized token, an unreachable siteverify or any answer but
// success: true is refused: the check exists to stop scripted sign-ups, so it fails closed.
export async function verifyTurnstile(
  env: Pick<Env, "TURNSTILE_SECRET">,
  token: string | null,
  ip: string | null,
): Promise<boolean> {
  if (!env.TURNSTILE_SECRET || !token || token.length > TOKEN_MAX) return false;
  const form = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token });
  if (ip) form.set("remoteip", ip);
  try {
    const r = await fetch(SITEVERIFY, { method: "POST", body: form });
    // siteverify answers JSON; anything else reads as not verified
    const body = await r.json<{ success?: unknown }>().catch(() => ({ success: false }));
    return r.ok && body.success === true;
  } catch (error) {
    // A thrown value of any kind: ?. reads undefined when it has no message
    console.warn("turnstile siteverify failed", (error as Error | undefined)?.message);
    return false;
  }
}
