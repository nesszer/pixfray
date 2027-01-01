// Mod controls ("/admin/"): broadcaster and moderators only (GET /api/access/:channel -> canManage).
// Uses GET/POST /api/admin/:channel (docs/CONTRACTS.md section 2) and the read-only live socket for updates.
// Each tab lives in src/admin/; this entry checks access, then loads and draws them in page order.
import {
  api,
  h,
  $,
  setStatus,
  renderWho,
  signOut,
  signOutEverywhere,
  CHANNEL,
  withChannel,
  loginHref,
  applyChannel,
} from "./ui.ts";
import { skyBackdrop } from "./scrub.ts";
import site from "../site.config.js";
import { parseAccess, parseAnswer, parseSession } from "./parse.ts";
import { channelDisplay, isKickChannel, isWrongPlatform, platformLabel, wrongPlatformMessage } from "./platform-ui.ts";
import { S, BARE, RENDER, gate, load, loadLeaderboard, connectLive, openTabSection } from "./admin/state.ts";
import { renderSummary, renderDuels, renderPlayers, renderRanks, renderCrownOut } from "./admin/arena.ts";
import { renderConfig, renderHistory } from "./admin/rules.ts";
import { renderUsage, loadCustom, loadPets, loadSprites, mountUploads } from "./admin/characters.ts";
import { renderChat, renderChecklist, renderCheckinTest, noteBotJoined, openSetupStep } from "./admin/stream.ts";
import { renderBotCommands, renderPoints, renderPower } from "./admin/channel.ts";
import { renderPicks } from "./admin/picks.ts";
import { initControlRoom, renderControlRoom } from "./admin/control-room.ts";
import { initSetupSide } from "./admin/setup-side.ts";
import { initTermsNotice, renderTermsNotice } from "./admin/terms.ts";
import { isSectionVisible, refreshAllScrollFades } from "./admin/sections.ts";
import "./admin/setup.css";
import "./admin/control-room.css";
import "./admin/sections.css";

RENDER.all = [
  renderTermsNotice,
  renderSummary,
  renderControlRoom,
  renderDuels,
  renderPlayers,
  renderRanks,
  renderCrownOut,
  renderConfig,
  renderHistory,
  renderUsage,
  renderChat,
  renderChecklist,
  renderPicks,
  renderCheckinTest,
  renderBotCommands,
  renderPoints,
  renderPower,
];
RENDER.ranks = [renderRanks, renderHistory];

skyBackdrop();
applyChannel();
const title = (h1: string | null, subtitle: string) => {
  if (h1) $(".page-header h1").textContent = h1;
  $(".page-header .subtitle").textContent = subtitle;
};
if (CHANNEL !== site.defaultChannel)
  title(
    null,
    isKickChannel(CHANNEL)
      ? "For the " +
          channelDisplay(CHANNEL) +
          " broadcaster. Kick moderators use chat commands. Changes reach every OBS overlay right away."
      : "For the " + CHANNEL + " broadcaster. Changes reach every OBS overlay right away.",
  );
if (BARE)
  title("PixFray mod controls", "For streamers and their moderators. Changes reach every OBS overlay right away.");
const startLink = (primary?: boolean) =>
  h("a", { class: primary ? "btn btn-primary" : "btn", href: "/start/" }, "Set up PixFray for your channel");
const signIn = () =>
  h(
    "a",
    { class: "btn btn-primary", href: loginHref(), "data-login": "" },
    isKickChannel(CHANNEL) ? "Sign in with Kick" : "Sign in with Twitch",
  );
const retry = (text: string) =>
  gate(text, [
    h("button", { class: "btn btn-primary", type: "button", onclick: () => location.reload() }, "Try again"),
  ]);

// Why the access check said no (server/auth.ts access), in words for the person at the gate.
const GATE_REASONS: Record<string, string | undefined> = {
  "Sign in with Twitch": "You're not signed in.",
  "Current Twitch moderator role required": "Your Twitch account isn't a moderator of " + CHANNEL + ".",
  "Broadcaster must connect moderator authorization":
    CHANNEL +
    " hasn't connected mod access yet, so moderators can't sign in until they do it on their Stream setup page.",
};
// Back from a Twitch permission: "Connect mod access" (?mods=) or "Allow channel point rewards" (?points=). The note
// is written into a Stream setup section, so the page opens that section too.
const RETURNS: Record<string, { status: string; section: string; texts: Record<string, string | undefined> }> = {
  mods: {
    status: "#check-status",
    section: "steps",
    texts: {
      connected: "Mod access is connected. Your Twitch moderators can sign in to this page now.",
      denied: "The Twitch permission was cancelled, so mod access isn't connected.",
      wrong_account: "Mod access has to be connected while signed in to Twitch as " + CHANNEL + ".",
    },
  },
  points: {
    status: "#points-status",
    section: "rewards",
    texts: {
      connected: "Channel point rewards are allowed. Add a reward below.",
      denied: "The Twitch permission was cancelled, so PixFray can't make channel point rewards.",
    },
  },
};
const dropParam = (name: string) => {
  const url = new URL(location.href);
  url.searchParams.delete(name);
  history.replaceState(null, "", url.pathname + url.search + url.hash);
};

async function init() {
  // a slow or rate-limited check shouldn't leave the gate blank: offer sign-in while it finishes
  const slow = setTimeout(
    () =>
      gate(
        "Still checking your access. If you aren't signed in yet, sign in with " +
          platformLabel(isKickChannel(CHANNEL) ? "kick" : "twitch") +
          ".",
        [signIn()],
      ),
    1500,
  );
  const session = parseAnswer(await api("/api/session"), parseSession, "the session");
  clearTimeout(slow);
  S.session = session.ok ? session.data : null;
  renderWho($("#who"), S.session, signOut, signOutEverywhere);
  if (!S.session) return retry("We can't check sign-in right now. Try again in a minute.");
  if (!S.session.user) {
    if (isKickChannel(CHANNEL)) {
      if (S.session.kickConfigured === false)
        return gate("Kick sign-in isn't set up on this server yet, so mod controls are unavailable.");
      $("#who").replaceChildren(); // one sign-in button: the gate's
      return gate(
        "Sign in with the " +
          channelDisplay(CHANNEL) +
          " Kick account to open mod controls. Kick moderators use chat commands.",
        [signIn()],
      );
    }
    if (S.session.configured === false)
      return gate("Twitch sign-in isn't set up on this server yet, so mod controls are unavailable.");
    $("#who").replaceChildren(); // one sign-in button: the gate's
    const owner = site.owner.login;
    // a word joiner keeps "?channel=" on one line on phones
    if (BARE)
      return gate(
        "Sign in with Twitch to open mod controls. Streamers land on their own channel. Moderators: open the mod link your streamer shares; it ends in ?\u2060channel= and their name.",
        [
          signIn(),
          ...(S.session.kickEnabled && S.session.kickConfigured
            ? [h("a", { class: "btn", href: "/auth/kick/login?next=%2Fadmin%2F" }, "Sign in with Kick")]
            : []),
          startLink(),
        ],
      );
    return gate(
      CHANNEL === site.defaultChannel
        ? `Sign in with the ${owner} account or a ${owner} moderator account to open mod controls.`
        : "Sign in with the " + CHANNEL + " Twitch account to open mod controls.",
      [signIn()],
    );
  }
  // A signed-in streamer never sees the bare page: the Worker sends them to their own channel's controls (worker.ts ownAdmin).
  const login = S.session.user.login;
  const access = parseAnswer(await api("/api/access/" + CHANNEL), parseAccess, "the access check");
  S.access = access.ok ? access.data : null;
  if (!S.access?.canManage && BARE)
    return gate(
      `PixFray isn't on for ${login} yet. Set it up on /start. Moderators: open the mod link your streamer shares.`,
      [startLink(true), h("a", { class: "btn", href: "/play/" }, "Pick a channel")],
    );
  if (access.data?.off === "not_enabled")
    return gate(
      "PixFray isn't set up on " + CHANNEL + " yet. The " + CHANNEL + " account can turn it on in about 10 minutes.",
      [
        h("a", { class: "btn btn-primary", href: "/start/" }, "Set up PixFray"),
        h("a", { class: "btn", href: "/play/" }, "Pick a channel"),
      ],
    );
  if (!S.access?.canManage && isWrongPlatform(S.session.user, CHANNEL))
    return gate(wrongPlatformMessage(S.session.user, CHANNEL), [signIn()]);
  if (!S.access?.canManage && isKickChannel(CHANNEL)) {
    const back = h("a", { class: "btn", href: withChannel("/") }, "Back to your fighter");
    return gate(
      "Only the " +
        channelDisplay(CHANNEL) +
        " Kick account can open mod controls. Kick moderators use chat commands (!fray off, !fray on, !resetpair, !charac, !drop).",
      [back],
    );
  }
  if (!S.access?.canManage) {
    const why = !access.ok
      ? platformLabel(isKickChannel(CHANNEL) ? "kick" : "twitch") +
        " couldn't confirm moderators right now. Try again in a minute."
      : // a missing reason looks up "undefined", which isn't a key
        GATE_REASONS[S.access?.reason as string] || "";
    const only =
      CHANNEL === site.defaultChannel
        ? "Only " + site.owner.login + " and current channel moderators can use mod controls"
        : "Only the " + CHANNEL + " account can use mod controls for " + CHANNEL;
    const back = h("a", { class: "btn", href: withChannel("/") }, "Back to your fighter");
    return gate(only + (why ? ". " + why : "."), [back]);
  }
  if (BARE)
    title(
      "Duel controls for " + CHANNEL,
      "For the broadcaster and moderators. Changes reach every OBS overlay right away.",
    );
  $("#gate").hidden = true;
  $("#app").hidden = false;
  if (isKickChannel(CHANNEL)) {
    for (const id of ["gift-user", "pair-a", "pair-b", "crown-out-user"]) {
      const label = $("label[for=" + id + "]");
      if (label) label.textContent = "Viewer (Kick name)";
      const input = $<HTMLInputElement>("#" + id);
      if (input) input.maxLength = 40;
    }
    for (const p of document.querySelectorAll("details.sec-more p"))
      if (p.textContent?.includes("Twitch latency"))
        p.textContent = p.textContent.replace("Twitch latency", "Kick latency");
    const foot = $(".site-foot p");
    if (foot?.textContent) foot.textContent = foot.textContent.replaceAll("Twitch", "Kick");
  }
  refreshAllScrollFades(); // the chip rows were measured while the page hid behind the gate
  initSetupSide();
  initControlRoom();
  initTermsNotice();
  $("#dev-link").hidden = $("#dev-section").hidden = !S.access.owner;
  $("#owner-chat").hidden = !S.access.owner || CHANNEL !== site.defaultChannel;
  const [loaded] = await Promise.all([load(), loadLeaderboard(), loadCustom(), loadPets(), loadSprites()]);
  // every control reads S.admin, so without the arena the gate stays up (load already gated a 401 or 403)
  if (!S.admin)
    return loaded === false ? retry("Couldn't load the arena right now. Try again in a minute.") : undefined;
  if (S.admin.channelState !== "paused") connectLive();
  const params = new URLSearchParams(location.search);
  for (const [name, { status, section, texts }] of Object.entries(RETURNS)) {
    const value = params.get(name),
      // without the parameter this looks up "null", which isn't a key
      text = texts[value as string];
    if (!text) continue;
    setStatus($(status), text, value === "connected" ? "ok" : "error");
    openTabSection("chat", section);
    dropParam(name);
  }
  // The server connected the bot to chat: the bot step says so.
  if (params.get("bot") === "joined") {
    dropParam("bot");
    openTabSection("chat", "steps");
    noteBotJoined();
  }
  // Back from "Add the PixFray bot" (/auth/login?connect=bot) or sign-up with channel:bot. Connect chat and the bot
  // step sit in two sections, so this lands on the one the mod can use and puts them on it.
  if (params.get("bot") === "allowed") {
    dropParam("bot");
    const c = S.admin.chatStatus || {};
    if (S.admin.chatBot?.login && !(c.connected && c.source === "twitch")) {
      const allowed = "The PixFray bot is allowed for this channel. Press Connect chat to connect it.";
      setStatus($("#bot-status"), allowed, "ok");
      setStatus($("#chat-status"), allowed, "ok");
      openSetupStep("check-bot");
      if (isSectionVisible("chat", "chat")) {
        openTabSection("chat", "chat");
        const connect = $<HTMLButtonElement>("#connect-chat");
        connect.scrollIntoView({ block: "center" });
        connect.focus();
      } else {
        const step = $("#check-bot");
        step.scrollIntoView({ block: "center" });
        step.focus({ preventScroll: true });
      }
    }
  }
  mountUploads();
}
init();
