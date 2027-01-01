// Sign-up from /start: Twitch says which account signed in, the person confirms the channel, then it turns on.
import {
  POINTS_SCOPE,
  backTo,
  consume,
  cookie,
  cookieValue,
  digest,
  keepToken,
  randomToken,
  record,
  seal,
  startSession,
  unseal,
} from "./auth.ts";
import { isBroadcaster, reviewReasons, signUp } from "./channels.ts";
import { json } from "./http.ts";
import { keepKickToken } from "./kick.ts";
import { parseHelixPage } from "./parse.ts";
import { formatChannelKey } from "./platforms.ts";
import { countStep } from "./setup-steps.ts";
import { TERMS_VERSION, needsTerms, readTerms, saveTermsAgreement } from "./terms.ts";
import type { HelixUser, Sealed, TwitchUser } from "./auth.ts";
import type { ChannelRecord, HelixPage } from "./channels.ts";
import type { Env } from "./env.ts";
import type { KickTokens } from "./kick.ts";
import type { TwitchTokens } from "./parse.ts";
import type { PlatformId } from "./platforms.ts";

// A sign-up that Twitch has answered and the person hasn't confirmed yet: this browser's token for it. The sign-up itself
// waits sealed in AuthStore (confirm:<sha256 of the token>) for CONFIRM_S; nothing is turned on until they say yes.
export const CONFIRM_COOKIE = "__Host-pixfray_confirm";
const CONFIRM_S = 600;
/** `at` is when Twitch answered: the question closes CONFIRM_S later, and the session it makes is as fresh as that. */
type KickHeld = { nativeId: string; slug: string; activeSubscribers: number | null; channelChecked: boolean };
type HeldSignUp = {
  tokens: TwitchTokens | KickTokens;
  identity: HelixUser;
  scopes: string[];
  mods: boolean;
  verify: boolean;
  at: number;
  platform?: PlatformId;
  kick?: KickHeld;
};
const closesAt = (held: HeldSignUp): number => held.at + CONFIRM_S * 1000;
/** What a sign-up line says happened; docs/LIVE_FIX.md "Follow a sign-up" says what each one means. */
type SignUpStep =
  | "sent_to_twitch"
  | "refused"
  | "asked"
  | "shown"
  | "not_waiting"
  | "other_account"
  | "cancelled"
  | "yes_failed"
  | "terms_required"
  | "terms_outdated"
  | "done";
/**
 * One line in Workers Logs per sign-up step ({log:"signup"}, read by scripts/logs.ts --source signup), so a sign-up that
 * stops can be placed. `channel` is the login Twitch gave; never pass a token, an account id, an address or error text.
 */
export function logSignUp(step: SignUpStep, context: Record<string, string | boolean> = {}): void {
  console.log(JSON.stringify({ log: "signup", message: step, ...context }));
}
/** Keeps a sign-up Twitch answered, sealed, and sends the person to /start to confirm the channel. */
export async function holdSignUp(env: Env, answered: Omit<HeldSignUp, "at">): Promise<Response> {
  const token = randomToken(),
    held: HeldSignUp = { ...answered, at: Date.now() };
  await record(env, "confirm:" + (await digest(token)), await seal(env, held), closesAt(held));
  logSignUp("asked", { channel: answered.identity.login.toLowerCase() });
  const response = backTo("/start/?confirm=1");
  response.headers.append("Set-Cookie", cookie(CONFIRM_COOKIE, token, CONFIRM_S));
  return response;
}
/** Why a Kick sign-up waits for the owner: only a channel with active subscribers is admitted automatically. */
export function kickReviewReasons(kick: Pick<KickHeld, "channelChecked" | "activeSubscribers">): string[] {
  if (!kick.channelChecked) return ["kick_unchecked"];
  return (kick.activeSubscribers ?? 0) > 0 ? [] : ["kick_no_subscribers"];
}
/** Keeps a Kick sign-up sealed and sends the person to /start to confirm the channel. */
export async function holdKickSignUp(
  env: Env,
  answered: {
    tokens: KickTokens;
    user: TwitchUser;
    nativeId: string;
    slug: string;
    scopes: string[];
    activeSubscribers: number | null;
    channelChecked: boolean;
    verify: boolean;
  },
): Promise<Response> {
  const token = randomToken(),
    held: HeldSignUp = {
      tokens: answered.tokens,
      identity: {
        id: answered.user.id,
        login: answered.user.login,
        display_name: answered.user.displayName,
      },
      scopes: answered.scopes,
      mods: false,
      verify: answered.verify,
      at: Date.now(),
      platform: "kick",
      kick: {
        nativeId: answered.nativeId,
        slug: answered.slug,
        activeSubscribers: answered.activeSubscribers,
        channelChecked: answered.channelChecked,
      },
    };
  await record(env, "confirm:" + (await digest(token)), await seal(env, held), closesAt(held));
  logSignUp("asked", { channel: answered.user.login.toLowerCase() });
  const response = backTo("/start/?confirm=1");
  response.headers.append("Set-Cookie", cookie(CONFIRM_COOKIE, token, CONFIRM_S));
  return response;
}
/** Channel Points connected while the question waited: that token is newer and can do more, so the sign-up's never replaces it. */
async function pointsSince(env: Env, channel: string, userId: string, at: number): Promise<boolean> {
  const sealed = await record<Sealed | null>(env, "broadcaster:" + channel);
  if (!sealed) return false;
  const kept = await unseal<{ userId: string; validatedAt: number; scopes?: string[] }>(env, sealed).catch(() => null);
  return Boolean(kept?.userId === userId && kept.validatedAt > at && kept.scopes?.includes(POINTS_SCOPE));
}
/**
 * /auth/confirm: GET names the account waiting in this browser; POST ?user=<id> finishes its sign-up and signs it in;
 * POST ?cancel=1 forgets it. The Worker has checked that a POST comes from our own page, so a yes is also the click that
 * lets the bot join. A yes or a cancel first takes the record out of AuthStore in one step, so of two presses (two tabs,
 * a cancel during a yes) only one acts.
 */
export async function confirmSignUp(
  request: Request,
  env: Env,
  url: URL,
  waitUntil?: (p: Promise<unknown>) => void,
  joinChat?: (channel: string, asked: boolean) => Promise<boolean>,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "POST") return new Response("Use POST", { status: 405 });
  const token = cookieValue(request, CONFIRM_COOKIE),
    recordKey = token ? "confirm:" + (await digest(token)) : "",
    sealed = recordKey ? await record<Sealed | null>(env, recordKey) : null;
  const reply = (body: unknown, ...cookies: string[]) => {
    const response = Response.json(body, { headers: { "Cache-Control": "no-store" } });
    for (const c of cookies) response.headers.append("Set-Cookie", c);
    return response;
  };
  // No answer clears the cookie: another tab may have put a newer sign-up's token in it since. The record is what counts,
  // and the cookie runs out by itself after CONFIRM_S.
  const gone = () => reply({ to: "/start/?error=expired" });
  const cancel = request.method === "POST" && url.searchParams.get("cancel") === "1";
  // cookie: false when the browser didn't bring this sign-up's cookie back, true when its record ran out or was answered
  const notWaiting = () =>
    logSignUp("not_waiting", { on: request.method === "GET" ? "page" : cancel ? "cancel" : "yes", cookie: !!token });
  if (cancel) {
    const forgotten = Boolean(sealed && (await consume(env, recordKey)));
    if (forgotten) logSignUp("cancelled");
    else notWaiting();
    // forgotten: false when a yes got there first or the time ran out, so the page never claims nothing was set up
    return reply({ forgotten });
  }
  if (!sealed) {
    notWaiting();
    return request.method === "GET" ? reply({ user: null }) : gone();
  }
  const held = await unseal<HeldSignUp>(env, sealed),
    { tokens, identity, scopes, mods } = held,
    platform = held.platform ?? "twitch";
  const user: TwitchUser = {
      id: identity.id,
      login: identity.login,
      displayName: identity.display_name,
      ...(platform === "twitch" ? {} : { platform }),
    },
    account = { id: user.id, login: user.login, displayName: user.displayName },
    login = user.login.toLowerCase(),
    channelKey = formatChannelKey(platform, login);
  if (request.method === "GET") {
    const [known, existingTerms] = await Promise.all([isBroadcaster(env, user, channelKey), readTerms(env, user.id)]),
      // waiting: held for the site owner's approval, so a yes only checks on it
      waiting = known && Boolean((await record<ChannelRecord | null>(env, "channel:" + channelKey))?.review);
    logSignUp("shown", { channel: login, known, waiting });
    return reply({
      user: account,
      known,
      waiting,
      termsNeeded: needsTerms(existingTerms),
      termsVersion: TERMS_VERSION,
      platform,
      channel: channelKey,
    });
  }
  // Another tab signed in as someone else since the question was drawn: a yes counts only for the name it showed.
  if (url.searchParams.get("user") !== user.id) {
    logSignUp("other_account", { channel: login });
    return Response.json({ error: "Another account signed in. Check the name again" }, { status: 409 });
  }
  const existingTerms = await readTerms(env, user.id),
    needed = needsTerms(existingTerms),
    agreed = url.searchParams.get("terms");
  if (needed && !agreed) {
    logSignUp("terms_required", { channel: login });
    return json(
      {
        error: "Reload the page to review and agree to the Terms and Privacy page before setting up PixFray.",
        reason: "terms_required",
        termsVersion: TERMS_VERSION,
      },
      400,
    );
  }
  if (needed && agreed !== TERMS_VERSION) {
    logSignUp("terms_outdated", { channel: login });
    return json(
      {
        error: "The Terms have been updated. Reload the page to review the current version and agree again.",
        reason: "terms_outdated",
        termsVersion: TERMS_VERSION,
      },
      400,
    );
  }
  if (!(await consume(env, recordKey))) {
    notWaiting();
    return gone();
  }
  try {
    if (needed) await saveTermsAgreement(env, user, TERMS_VERSION, "signup");
    if (platform === "kick") {
      if (!held.kick) throw new Error("Kick sign-up is incomplete");
      const kick = held.kick;
      let fresh = false,
        channel: string;
      try {
        channel = await signUp(env, user, () => {
          fresh = true;
          return Promise.resolve(kickReviewReasons(kick));
        });
        if (fresh) countStep(env, "signin", waitUntil);
      } catch (e: any /* any: signUp's fail() Error carries .reason; anything else is rethrown */) {
        if (!e.reason) throw e;
        if (fresh && e.reason === "review") countStep(env, "signin", waitUntil);
        logSignUp("refused", { channel: login, reason: String(e.reason) });
        return reply({ to: "/start/?error=" + encodeURIComponent(e.reason) + "&platform=kick" });
      }
      await keepKickToken(env, channel, tokens as KickTokens /* as: platform kick stores KickTokens */, {
        userId: user.id,
        nativeId: kick.nativeId,
        slug: kick.slug,
        scope: scopes.join(" "),
      });
      const joined = Boolean(await joinChat?.(channel, false));
      const to = new URLSearchParams({ channel, signed_in: "1", bot: joined ? "joined" : "allowed" });
      const signedIn = await startSession(env, user, held.at, undefined, held.verify);
      logSignUp("done", { channel, new: fresh, bot: joined ? "joined" : "allowed" });
      return reply({ to: "/admin/?" + to + "#chat" }, signedIn);
    }
    const helix = async (p: string): Promise<HelixPage> => {
      const r = await fetch("https://api.twitch.tv/helix" + p, {
        headers: { "Client-Id": env.TWITCH_CLIENT_ID, Authorization: "Bearer " + tokens.access_token },
      });
      if (!r.ok) throw new Error("helix " + r.status);
      const page = parseHelixPage(await r.json<unknown>().catch(() => undefined));
      if (!page.ok) throw new Error("helix " + page.error); // reviewReasons reads a throw as 'unchecked'
      return page.value;
    };
    // signUp checks only an account with no channel yet; counted once its channel is saved, so each streamer counts once
    let fresh = false,
      channel: string;
    try {
      channel = await signUp(env, user, () => {
        fresh = true;
        return reviewReasons(identity, helix);
      });
      if (fresh) countStep(env, "signin", waitUntil);
    } catch (e: any /* any: signUp's fail() Error carries .reason; anything else is rethrown */) {
      if (!e.reason) throw e;
      if (fresh && e.reason === "review") countStep(env, "signin", waitUntil); // saved, waiting for approval
      logSignUp("refused", { channel: login, reason: String(e.reason) });
      return reply({ to: "/start/?error=" + encodeURIComponent(e.reason) });
    }
    if (mods && scopes.includes("moderation:read") && !(await pointsSince(env, channel, user.id, held.at)))
      await keepToken(env, channel, tokens as TwitchTokens /* as: platform twitch stores TwitchTokens */, user.id);
    // sign-in-chat.ts decides whether the bot joins: never on a paused channel or a chat disconnected on purpose
    const botScope = env.CHAT_BOT === "1" && scopes.includes("channel:bot"),
      joined = botScope && (await isBroadcaster(env, user, channel)) && (await joinChat?.(channel, false));
    const to = new URLSearchParams({ channel, signed_in: "1" });
    // bot=joined: the server joined the PixFray bot to chat just now; bot=allowed: the admin page connects it when it opens
    if (botScope) to.set("bot", joined ? "joined" : "allowed");
    const signedIn = await startSession(env, user, held.at, undefined, held.verify);
    // new: this yes turned the channel on; false when it was on PixFray already
    logSignUp("done", { channel, new: fresh, bot: joined ? "joined" : botScope ? "allowed" : "not_asked" });
    return reply({ to: "/admin/?" + to + "#chat" }, signedIn);
  } catch (e) {
    logSignUp("yes_failed", { channel: login }); // the error itself is the Worker's own `worker` line
    // our failure, not an answer: the sign-up waits again until its first deadline, so the button works once more
    if (closesAt(held) > Date.now()) await record(env, recordKey, sealed, closesAt(held)).catch(() => {});
    throw e;
  }
}
