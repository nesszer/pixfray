// Kick OAuth 2.1 (PKCE S256) sign-in, sign-up and bot connection. State is sealed with AUTH_SECRET and bound to a
// short-lived cookie, exactly like Twitch's; Kick app credentials are separate from the Twitch configuration.
import { OAUTH_COOKIE, backTo, cookie, openState, sealState, startSession } from "./auth.ts";
import { channelState, isBroadcaster } from "./channels.ts";
import { authOrigin, safeNext } from "./hosts.ts";
import { b64url } from "./http.ts";
import {
  KICK_API_HOST,
  KICK_AUTH_HOST,
  keepKickToken,
  kickConfigured,
  kickEnabled,
  parseKickChannels,
  parseKickTokens,
  parseKickUsers,
} from "./kick.ts";
import { isObject } from "./parse.ts";
import { parseChannelKey, platformUserId } from "./platforms.ts";
import { renewalLimited, signInLimited } from "./ratelimit.ts";
import { holdKickSignUp, logSignUp } from "./sign-up.ts";
import { turnstileOn, verifyTurnstile } from "./turnstile.ts";
import type { OAuthPending, TwitchUser } from "./auth.ts";
import type { Env } from "./env.ts";
import type { KickChannel, KickTokens } from "./kick.ts";

export const KICK_VIEWER_SCOPES = ["user:read"];
export const KICK_BARE_ADMIN_SCOPES = ["user:read", "channel:read"];
export const KICK_STREAMER_SCOPES = ["user:read", "channel:read", "chat:write", "events:subscribe"];

const KICK_SLUG = /^[a-z0-9_-]{3,40}$/;
const fail = (error: string, status: number): Response => Response.json({ error }, { status });

/** Lowercase Kick handle without a leading @, cut to Kick's 40-character limit. */
export const normalizeKickHandle = (value: unknown): string =>
  String(value ?? "")
    .trim()
    .replace(/^@/, "")
    .toLowerCase()
    .slice(0, 40);

/** A random PKCE code verifier (32 random bytes, base64url, 43 characters). */
export function pkceVerifier(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}
/** S256 code challenge: base64url(SHA-256(ASCII verifier)). */
export async function pkceChallenge(verifier: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(hash));
}

async function requireKickChannel(raw: string | null, env: Env): Promise<{ channel: string } | { error: Response }> {
  const parsed = parseChannelKey(raw);
  if (!parsed) return { error: fail(raw ? "Invalid channel" : "Channel is required", 400) };
  if (parsed.platform !== "kick") return { error: fail("Use Twitch sign-in for Twitch channels", 400) };
  if (!(await channelState(env, parsed.key))) return { error: fail("PixFray is not enabled for this channel", 403) };
  return { channel: parsed.key };
}

export async function handleKickAuth(
  request: Request,
  env: Env,
  waitUntil?: (p: Promise<unknown>) => void,
  joinChat?: (channel: string, asked: boolean) => Promise<boolean>,
): Promise<Response> {
  if (!kickEnabled(env)) return Response.json({ error: "Not found" }, { status: 404 });
  if (!kickConfigured(env))
    return Response.json(
      { error: "Kick sign-in is not set up yet. Add KICK_CLIENT_ID and KICK_CLIENT_SECRET to the Worker." },
      { status: 503 },
    );
  const url = new URL(request.url),
    path = url.pathname,
    callback = authOrigin(env, url) + "/auth/kick/callback";
  if (path === "/auth/kick/login") {
    const verifier = pkceVerifier();
    let pending: OAuthPending, scope: string;
    if (url.searchParams.get("signup") === "1") {
      if (
        turnstileOn(env) &&
        !(await verifyTurnstile(env, url.searchParams.get("turnstile"), request.headers.get("CF-Connecting-IP")))
      ) {
        logSignUp("refused", { reason: "turnstile_failed" });
        return backTo("/start/?error=turnstile_failed&platform=kick");
      }
      pending = { platform: "kick", signup: true, verify: true, verifier, next: "/admin/" };
      scope = KICK_STREAMER_SCOPES.join(" ");
    } else if (url.searchParams.get("connect") === "bot") {
      const checked = await requireKickChannel(url.searchParams.get("channel"), env);
      if ("error" in checked) return checked.error;
      const clicked = request.headers.get("Sec-Fetch-Site") === "same-origin" ? { clicked: true } : {};
      pending = {
        platform: "kick",
        channel: checked.channel,
        connectBot: true,
        ...clicked,
        verifier,
        next: "/admin/",
      };
      scope = KICK_STREAMER_SCOPES.join(" ");
    } else {
      const asked = safeNext(url.searchParams.get("next") || "/"),
        askedUrl = new URL(asked, "https://next.invalid"),
        rawChannel = url.searchParams.get("channel"),
        admin = askedUrl.pathname === "/admin/";
      if (admin) {
        const channelRaw = rawChannel || askedUrl.searchParams.get("channel");
        let channel: string | undefined;
        if (channelRaw) {
          const checked = await requireKickChannel(channelRaw, env);
          if ("error" in checked) return checked.error;
          channel = checked.channel;
        }
        pending = {
          platform: "kick",
          ...(channel ? { channel } : {}),
          verifier,
          next: asked,
          kickAdmin: true,
        };
        scope = KICK_BARE_ADMIN_SCOPES.join(" ");
      } else {
        const checked = await requireKickChannel(rawChannel, env);
        if ("error" in checked) return checked.error;
        pending = { platform: "kick", channel: checked.channel, verifier, next: asked };
        scope = KICK_VIEWER_SCOPES.join(" ");
      }
    }
    const nonce = await sealState(env, pending),
      target = new URL(KICK_AUTH_HOST + "/oauth/authorize");
    target.searchParams.set("client_id", env.KICK_CLIENT_ID || "");
    target.searchParams.set("response_type", "code");
    // Kick's NextJS frontend rewrites the first 127.0.0.1 in the URL; spend it on a harmless parameter before redirect_uri.
    if (new URL(callback).hostname === "127.0.0.1") target.searchParams.set("redirect", "127.0.0.1");
    target.searchParams.set("redirect_uri", callback);
    target.searchParams.set("scope", scope);
    target.searchParams.set("code_challenge", await pkceChallenge(verifier));
    target.searchParams.set("code_challenge_method", "S256");
    target.searchParams.set("state", nonce);
    return new Response(null, {
      status: 302,
      headers: { Location: target.href, "Set-Cookie": cookie(OAUTH_COOKIE, nonce, 600) },
    });
  }
  if (path !== "/auth/kick/callback") return new Response("Not found", { status: 404 });
  const state = url.searchParams.get("state"),
    cookieState = request.headers.get("Cookie")?.match(new RegExp(`(?:^|;\\s*)${OAUTH_COOKIE}=([A-Za-z0-9_-]+)`))?.[1];
  if (!state || state !== cookieState) return fail("OAuth state mismatch. Restart sign-in.", 400);
  const pending = await openState(env, state);
  if (!pending || pending.platform !== "kick" || typeof pending.verifier !== "string")
    return fail("OAuth state mismatch. Restart sign-in.", 400);
  const code = url.searchParams.get("code");
  if (!code) {
    if (pending.signup) {
      const reason = url.searchParams.get("error") === "access_denied" ? "denied" : "failed";
      logSignUp("refused", { reason });
      return backTo("/start/?error=" + reason + "&platform=kick");
    }
    if (pending.connectBot)
      return backTo("/admin/?channel=" + encodeURIComponent(pending.channel || "") + "&mods=denied#chat");
    return fail("Authorization expired or denied", 400);
  }
  let tokenRes: Response | null;
  try {
    tokenRes = await fetch(KICK_AUTH_HOST + "/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: env.KICK_CLIENT_ID || "",
        client_secret: env.KICK_CLIENT_SECRET || "",
        redirect_uri: callback,
        code_verifier: pending.verifier,
        code,
      }),
    });
  } catch {
    tokenRes = null;
  }
  if (!tokenRes?.ok) return fail("Kick token exchange failed", 502);
  const parsedTokens = parseKickTokens(await tokenRes.json<unknown>().catch(() => undefined));
  if (!parsedTokens.ok) return fail("Kick token exchange failed", 502);
  const tokens: KickTokens = parsedTokens.value,
    auth = { Authorization: "Bearer " + tokens.access_token },
    needChannels = Boolean(pending.signup || pending.connectBot || pending.kickAdmin || !pending.channel);
  const [usersRes, introspectRes, channelsRes] = await Promise.all([
    fetch(KICK_API_HOST + "/public/v1/users", { headers: auth }).catch((): null => null),
    fetch(KICK_AUTH_HOST + "/oauth/token/introspect", { method: "POST", headers: auth }).catch((): null => null),
    needChannels
      ? fetch(KICK_API_HOST + "/public/v1/channels", { headers: auth }).catch((): null => null)
      : Promise.resolve(null),
  ]);
  let grantedScope = tokens.scope;
  if (introspectRes?.ok) {
    const body = await introspectRes.json<unknown>().catch(() => undefined),
      data = isObject(body) && isObject(body.data) ? body.data : null;
    if (data) {
      if (data.active === false) return fail("Kick token is not active", 403);
      if (typeof data.client_id === "string" && data.client_id && data.client_id !== env.KICK_CLIENT_ID)
        return fail("Kick identity mismatch", 403);
      if (typeof data.scope === "string" && data.scope.trim()) grantedScope = data.scope;
    }
  }
  if (!usersRes?.ok) return fail("Kick identity validation failed", 502);
  const parsedUsers = parseKickUsers(await usersRes.json<unknown>().catch(() => undefined)),
    identity = parsedUsers.ok ? parsedUsers.value[0] : undefined;
  if (!identity) return fail("Kick identity validation failed", 502);
  const scopes = grantedScope.split(/\s+/).filter(Boolean);
  let channelRow: KickChannel | null = null,
    channelChecked = false;
  if (needChannels && channelsRes?.ok) {
    const parsedChannels = parseKickChannels(await channelsRes.json<unknown>().catch(() => undefined)),
      row = parsedChannels.ok ? parsedChannels.value[0] : undefined;
    if (row) {
      if (String(row.broadcaster_user_id) !== String(identity.user_id)) return fail("Kick identity mismatch", 403);
      channelRow = row;
      channelChecked = typeof row.active_subscribers_count === "number";
    }
  }
  const nativeId = String(identity.user_id),
    slug = channelRow?.slug ? channelRow.slug.toLowerCase() : "",
    login = slug || normalizeKickHandle(identity.name),
    user: TwitchUser = { id: platformUserId("kick", nativeId), login, displayName: identity.name, platform: "kick" },
    activeSubscribers = channelChecked ? (channelRow?.active_subscribers_count ?? null) : null;
  if (await signInLimited(env, user.id)) {
    const renews = Boolean(pending.connectBot);
    if (!renews || (await renewalLimited(env, user.id))) {
      if (!pending.signup) console.log(JSON.stringify({ log: "signin", message: "refused", reason: "sign_in_limit" }));
      return fail("You've signed in 50 times today, the most one account can. Try again after 00:00 UTC.", 429);
    }
  }
  if (pending.signup) {
    if (!channelRow || !channelRow.slug.trim()) {
      logSignUp("refused", { reason: "failed" });
      return backTo("/start/?error=failed&platform=kick");
    }
    if (!KICK_SLUG.test(login)) return fail("This Kick channel name is not supported", 400);
    return holdKickSignUp(env, {
      tokens,
      user,
      nativeId,
      slug: login,
      scopes,
      activeSubscribers,
      channelChecked,
      verify: Boolean(pending.verify),
    });
  }
  if (pending.connectBot) {
    const channel = pending.channel || "";
    if (!channel || !(await isBroadcaster(env, user, channel)))
      return backTo("/admin/?channel=" + encodeURIComponent(channel) + "&mods=wrong_account#chat");
    if (!scopes.includes("chat:write") || !scopes.includes("events:subscribe"))
      return backTo("/admin/?channel=" + encodeURIComponent(channel) + "&mods=denied#chat");
    const channelSlug = parseChannelKey(channel)?.slug || login;
    await keepKickToken(env, channel, tokens, {
      userId: user.id,
      nativeId,
      slug: channelSlug,
      scope: scopes.join(" "),
    });
    const joined = Boolean(await joinChat?.(channel, Boolean(pending.clicked)));
    const response = new Response(null, {
      status: 303,
      headers: {
        Location:
          "/admin/?channel=" +
          encodeURIComponent(channel) +
          "&signed_in=1&bot=" +
          (joined ? "joined" : "allowed") +
          "#chat",
      },
    });
    response.headers.append("Set-Cookie", await startSession(env, user, undefined, undefined, Boolean(pending.verify)));
    response.headers.append("Set-Cookie", cookie(OAUTH_COOKIE, "", 0));
    return response;
  }
  const to = new URL(safeNext(pending.next || "/"), url.origin);
  for (const k of ["signed_in", "mods", "bot", "points"]) to.searchParams.delete(k);
  if (pending.channel && ["/", "/admin/"].includes(to.pathname) && !to.searchParams.get("channel"))
    to.searchParams.set("channel", pending.channel);
  to.searchParams.set("signed_in", "1");
  const response = new Response(null, { status: 303, headers: { Location: to.pathname + to.search + to.hash } });
  response.headers.append("Set-Cookie", await startSession(env, user, undefined, undefined, Boolean(pending.verify)));
  response.headers.append("Set-Cookie", cookie(OAUTH_COOKIE, "", 0));
  return response;
}
