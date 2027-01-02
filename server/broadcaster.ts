import { answer, keepBroadcaster, seal, unseal } from "./auth.ts";
import type { StoredSeal } from "./auth.ts";
import type { Env } from "./env.ts";
import { parseTwitchTokens, parseTwitchValidation } from "./parse.ts";
import type { TwitchTokens } from "./parse.ts";
import { storeReads } from "./request-auth.ts";
import type { Reads } from "./request-auth.ts";

/** The broadcaster token as it is sealed in broadcaster:<login>: Twitch's token answer plus the account and check. */
type BroadcasterToken = TwitchTokens & { userId: string; validatedAt: number; scopes?: string[] };

/** A channel's stored broadcaster token (broadcaster:<login>), from openBroadcaster. */
export type Broadcaster = {
  userId: string;
  /** The scopes Twitch granted: from the hourly validation, else the token answer. */
  scopes: () => string[];
  /** Checks the token with Twitch at most hourly (renewing it when expired); `checked` says whether it ran now. */
  validate: () => Promise<{ scopes: string[]; checked: boolean }>;
  /** A Helix call as the broadcaster; a 401 renews the token once and retries. */
  helix: (path: string, init?: RequestInit) => Promise<Response>;
};
// The stored broadcaster token for a channel, read from the store itself (never a request's cache), or null.
async function readStoredToken(env: Env, read: Reads, channel: string): Promise<BroadcasterToken | null> {
  const sealed = await read<StoredSeal | null>("broadcaster:" + channel);
  return sealed ? unseal<BroadcasterToken>(env, sealed) : null;
}
// One validation or renewal at a time per channel: concurrent checks share the same Twitch call and stored token.
const renewing = new Map<string, Promise<BroadcasterToken>>();
const validating = new Map<
  string,
  Promise<{ token: BroadcasterToken; result: { scopes: string[]; checked: boolean } }>
>();

// The broadcaster token a sign-in stored for this channel, or null. Renewals and validations are saved back.
export async function openBroadcaster(
  env: Env,
  channel: string,
  read: Reads = storeReads(env),
): Promise<Broadcaster | null> {
  const encrypted = await read<StoredSeal | null>("broadcaster:" + channel);
  if (!encrypted) return null;
  let token = await unseal<BroadcasterToken>(env, encrypted);
  const keep = async () => keepBroadcaster(env, channel, await seal(env, token));
  const renewOnce = async (): Promise<BroadcasterToken> => {
    let r: Response;
    try {
      r = await fetch("https://id.twitch.tv/oauth2/token", {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: token.refresh_token,
          client_id: env.TWITCH_CLIENT_ID,
          client_secret: env.TWITCH_CLIENT_SECRET,
        }),
      });
    } catch {
      throw new Error("Twitch authorization unavailable"); // no answer: the stored token stays as it is
    }
    const renewed = await answer(r, parseTwitchTokens);
    if (renewed) {
      token = { ...token, ...renewed, validatedAt: 0 };
      await keep(); // before any use: Twitch may have retired the old refresh token already
      return token;
    }
    if (r.ok) throw new Error("Broadcaster must reconnect Twitch");
    if (r.status !== 400 && r.status !== 401) throw new Error("Twitch authorization unavailable");
    // A definite refusal. A renewal that ran at the same time may already have saved a new token for this login.
    const reread = storeReads(env);
    const stored = () => readStoredToken(env, reread, channel);
    let now = await stored();
    if (now?.refresh_token === token.refresh_token) {
      await new Promise((done) => setTimeout(done, 300));
      now = await stored();
    }
    if (!now || now.userId !== token.userId || now.refresh_token === token.refresh_token)
      throw new Error("Broadcaster must reconnect Twitch");
    token = now; // already saved by the other renewal, so nothing is written here
    return token;
  };
  const renew = (): Promise<BroadcasterToken> => {
    const running = renewing.get(channel);
    if (running) return running.then((fresh) => (token = fresh));
    const started = renewOnce().finally(() => {
      if (renewing.get(channel) === started) renewing.delete(channel);
    });
    renewing.set(channel, started);
    return started.then((fresh) => (token = fresh));
  };
  // Twitch's token answer lists its scopes as `scope`; a validation stores them as `scopes`.
  const scopes = (): string[] =>
    token.scopes || (Array.isArray(token.scope) ? token.scope.filter((x) => typeof x === "string") : []);
  const validateOnce = async (): Promise<{
    token: BroadcasterToken;
    result: { scopes: string[]; checked: boolean };
  }> => {
    if (Date.now() - token.validatedAt <= 3600000) return { token, result: { scopes: scopes(), checked: false } };
    const check = () =>
      fetch("https://id.twitch.tv/oauth2/validate", { headers: { Authorization: "OAuth " + token.access_token } });
    let r = await check();
    if (r.status === 401) {
      await renew();
      r = await check();
    }
    const v = await answer(r, parseTwitchValidation);
    if (!v) throw new Error("Twitch authorization unavailable");
    if (v.user_id !== token.userId || v.client_id !== env.TWITCH_CLIENT_ID)
      throw new Error("Broadcaster authorization is invalid");
    token = { ...token, scopes: v.scopes || [], validatedAt: Date.now() };
    await keep();
    return { token, result: { scopes: scopes(), checked: true } };
  };
  const validate = () => {
    const running = validating.get(channel);
    if (running) return running.then(({ token: fresh, result }) => ((token = fresh), result));
    const started = validateOnce().finally(() => {
      if (validating.get(channel) === started) validating.delete(channel);
    });
    validating.set(channel, started);
    return started.then(({ token: fresh, result }) => ((token = fresh), result));
  };
  return {
    userId: token.userId,
    scopes,
    validate,
    async helix(path, init = {}) {
      const call = () =>
        fetch("https://api.twitch.tv/helix" + path, {
          ...init,
          headers: {
            "Client-Id": env.TWITCH_CLIENT_ID,
            Authorization: "Bearer " + token.access_token,
            ...(init.body ? { "Content-Type": "application/json" } : {}),
          },
        });
      let r = await call();
      if (r.status === 401) {
        await renew();
        r = await call();
      }
      return r;
    },
  };
}
