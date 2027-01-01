// The Stream setup tab: the chat connection, the PixFray bot's health, the setup checklist
// and check-in test mode.
import { errorText, h, $, setStatus, timeAgo, on, busy, button, CHANNEL } from "../ui.ts";
import type { BotStatus, ChatStatus } from "../parse.ts";
import site from "../../site.config.js";
import { S, admin, access, mayBroadcast, broadcasterHere, post, load, selectTab, openTabSection } from "./state.ts";
import { currentSection, setSectionBadge, setSectionVisible } from "./sections.ts";
import { say } from "./setup-side.ts";
import { OVERLAY_SWITCHES, settingOn } from "../served/switches.ts";
import { channelDisplay, isKickChannel, platformChatUrl } from "../platform-ui.ts";

// The chat source as the admin read saw it.
const chatOf = (): ChatStatus => admin().chatStatus || {};
const isKick = isKickChannel(CHANNEL);
const kickReconnectHref = () => "/auth/kick/login?" + new URLSearchParams({ channel: CHANNEL, connect: "bot" });
const livePlatformChat = (c: ChatStatus) => Boolean(c.connected && (c.source === "twitch" || c.source === "kick"));

// ---------- chat connection ----------
const CHAT_STATUS: Record<string, string | undefined> = {
  enabled: "connected",
  webhook_callback_verification_pending: "waiting for Twitch to verify the webhook",
  pending: "waiting for Twitch to verify the webhook",
  disconnected: "not connected",
  authorization_revoked: "Twitch permission was revoked",
  user_removed: "the Twitch account was removed",
  notification_failures_exceeded: "Twitch stopped after repeated delivery failures",
  version_removed: "Twitch retired this subscription version",
  subscription_missing: "the subscription no longer exists on Twitch",
};
const statusText = (key: string | undefined) => {
  const text = CHAT_STATUS[key ?? ""] || key || "not connected";
  return isKick ? text.replaceAll("Twitch", "Kick") : text;
};
let verifying = false; // "Twitch is verifying" note shown after Connect chat; replaced once the webhook is verified
export function renderChat() {
  const a = admin(),
    c = chatOf();
  $("#chat-title").textContent = isKick ? "Kick chat connection" : "Twitch chat connection";
  if (verifying && c.connected) {
    verifying = false;
    setStatus($("#chat-status"), "Chat connected. Duels are live.", "ok");
  }
  // a missing status looks up "undefined", which isn't a key
  const parts = ["Status: " + statusText(c.status as string) + "."];
  if (c.lastNotificationAt) parts.push("Last chat message " + timeAgo(c.lastNotificationAt) + ".");
  if (c.lastRevocationReason) parts.push("Last revocation: " + statusText(c.lastRevocationReason) + ".");
  const bot = a.chatBot;
  // without the bot, other channels have no chat to connect
  const chatHidden = CHANNEL !== site.defaultChannel && !bot;
  $("#chat-box").hidden = chatHidden;
  // the section leaves the switcher with its box (src/admin/sections.ts)
  setSectionVisible("chat", "chat", !chatHidden);
  const botFailing = Boolean(a.botStatus && a.botStatus.failedAt > a.botStatus.sentAt);
  setSectionBadge(
    "chat",
    "chat",
    !c.connected ? "Off" : botFailing ? "Issue" : "On",
    !c.connected || botFailing ? "warning" : "positive",
  );
  if (bot) {
    if (isKick)
      parts.push(
        "PixFray reads your Kick chat through Kick webhooks and replies as a bot, never as your personal account.",
      );
    else
      parts.push(
        bot.login
          ? `The PixFray bot (${bot.login}) reads chat and answers commands. Type /mod ${bot.login} in your chat so it can answer more than one command a second.`
          : "Sign in the PixFray bot account at /auth/login?bot=1, then click Connect chat.",
      );
  }
  if (bot?.login && bot.debug)
    parts.push(
      `Debug: challenge @${bot.login} and it fights back, !fray spar makes it challenge you, and !fray e2e (you or a mod) plays every command once and posts which passed.`,
    );
  if (!c.connected) parts.push("Duels stay paused until chat is connected.");
  $("#chat-text").textContent = parts.join(" ");
  renderBotHealth(bot && c.source === "twitch" ? a.botStatus : null);
  $("#connect-chat").textContent = c.connected ? "Reconnect chat" : "Connect chat";
  $<HTMLButtonElement>("#disconnect-chat").disabled = !c.subscriptionId && !c.connected;
}
// The PixFray bot's health (server/channel.ts botStatus): what it last heard and sent, and the last reply Twitch dropped
// or the room held back. A drop newer than the last sent reply is a warning: the bot may be failing right now.
const HELD_TEXT: Record<string, string | undefined> = {
  reply_limit: "the cap of 18 replies per 30 seconds",
  cooldown: "a command cooldown",
  unknown_subscription: "a line from an old chat subscription",
};
function renderBotHealth(b: BotStatus | null | undefined) {
  const box = $("#bot-health");
  box.hidden = !b;
  if (!b) return;
  const failing = b.failedAt > b.sentAt;
  const parts = [
    b.heardAt
      ? `Bot: last command ${timeAgo(b.heardAt)} (${b.heard}), last reply sent ${timeAgo(b.sentAt)}. ${b.sent} sent, ${b.failed} dropped.`
      : "Bot: no commands heard yet.",
  ];
  const dropped = failing ? "The last reply was dropped" : "Last dropped reply";
  if (b.failedAt) parts.push(`${dropped} ${timeAgo(b.failedAt)}: ${b.failedText}.`);
  if (b.heldAt) parts.push(`Last held back ${timeAgo(b.heldAt)}: ${HELD_TEXT[b.heldReason] || b.heldReason}.`);
  parts.push("Type !fray debug in chat for the same check.");
  box.textContent = parts.join(" ");
  box.className = "small" + (failing ? " callout warning" : "");
}
async function chatAct(action: string, b: HTMLButtonElement, takeover = false, status = $("#chat-status")) {
  if (
    action === "disconnectChat" &&
    !confirm(
      "Disconnect " + (isKick ? "Kick" : "Twitch") + " chat? Duels pause and open duels are cancelled without scoring.",
    )
  )
    return;
  setStatus(
    status,
    action === "connectChat"
      ? "Asking " + (isKick ? "Kick" : "Twitch") + " for a chat subscription…"
      : "Disconnecting…",
  );
  const r = await busy(b, () => post(takeover ? { action, takeover: true } : { action }));
  // One Twitch app serves both sites, and Twitch allows one chat subscription per channel: offer to move it here.
  const move = `Chat is connected to ${r.data?.connectedElsewhere}. Only one site can receive chat at a time.`;
  if (
    r.status === 409 &&
    r.data?.connectedElsewhere &&
    !takeover &&
    mayBroadcast() &&
    confirm(move + " Move chat to this site? The other site pauses.")
  )
    return chatAct(action, b, true, status);
  if (!r.ok) {
    if (r.data?.reconnect && isKick) {
      setStatus(status, "That didn't work: " + errorText(r) + " ", "error");
      status.append(h("a", { href: kickReconnectHref() }, "Reconnect Kick"));
      return;
    }
    const fix = r.data?.reconnect
      ? access().owner
        ? " Use Reconnect Twitch under Stream setup, Chat connection."
        : " Ask " + site.owner.login + " to reconnect Twitch."
      : "";
    return setStatus(status, "That didn't work: " + errorText(r) + fix, "error");
  }
  verifying = action === "connectChat" && !r.data?.chatStatus?.connected;
  setStatus(
    status,
    action === "disconnectChat"
      ? "Chat disconnected. Duels are paused."
      : verifying
        ? "Subscription created. " +
          (isKick ? "Kick" : "Twitch") +
          " is checking the connection; this updates when it's done."
        : "Chat connected. Duels are live.",
    "ok",
  );
  await load();
}
on("#connect-chat", (b) => chatAct("connectChat", b));
on("#summary-connect", (b) => chatAct("connectChat", b, false, $("#summary-status")));
on("#disconnect-chat", (b) => chatAct("disconnectChat", b));

// ---------- setup checklist ----------
// Steps: bot, overlay, !fray, moderators. One step is open at a time: the first required step not done, unless the person opened another.
// Finished steps fold to one line. Each step has a live state from /api/admin.
type SetupStep = { id: string; done: boolean | undefined; optional?: boolean; next?: string };
const CELEBRATE_MS = 20000;
let openId: string | null = null; // the step the person opened; null = the first unfinished one
const doneIds = new Set<string>(); // steps seen done at the last draw
let shownOpen: string | null = null; // the open step as last drawn
let celebrateId = ""; // the step that finished while it was open: it stays open with its success line for 20 s
let celebrateUntil = 0;
let celebrateText = "";
let overlayWas = false;
let frayWas = false;
let watching = false; // a step waits for something outside this page, so refetch every 3 s
let botJoined = false;
let refreshedAt = 0;
let refreshing = false;
const overlayDone = () => (admin().overlays || 0) > 0 || (admin().firstOverlayAt || 0) > 0;
const botOff = () => admin().config.botEnabled === false;
// The bot heard a command and Twitch took one of its answers: viewers can play. Not while the bot is off: its answer to
// !fray off counts as one too.
const frayDone = () => !botOff() && Boolean(admin().botStatus?.heardAt && admin().botStatus?.sentAt);
function setupSteps(): SetupStep[] {
  const a = admin(),
    twitch = livePlatformChat(chatOf());
  return [
    ...(a.chatBot ? [{ id: "check-bot", done: twitch, next: "add the PixFray bot to your chat" }] : []),
    { id: "check-overlay", done: overlayDone(), next: "open the overlay in OBS" },
    ...(a.chatBot ? [{ id: "check-fray", done: frayDone(), next: "type !fray in your chat" }] : []),
    { id: "check-mods", done: !!a.modsReady && !a.modsLapsed, optional: true },
  ];
}
const detail = (id: string, ...text: (string | Node)[]) => $("#" + id + " [data-detail]").replaceChildren(...text);
// The bot step: the broadcaster allows the bot on Twitch (connect=bot) and comes back connected; a mod or the site owner
// can connect it only once the broadcaster allowed it or made the bot a moderator.
function renderBotStep(done: boolean | undefined, folded: boolean) {
  const a = admin(),
    login = a.chatBot?.login || "",
    actions = $("#bot-actions");
  if (!login) {
    const ask = S.access?.owner ? "Sign it in, then come back and add it." : `Ask ${site.owner.login} to sign it in.`;
    detail("check-bot", "The PixFray bot account isn't signed in on this site yet. " + ask);
    return actions.replaceChildren(
      ...(S.access?.owner ? [h("a", { class: "btn", href: "/auth/login?bot=1" }, "Sign in the bot account")] : []),
    );
  }
  const heard = a.botStatus?.heardAt ? " It last answered a command " + timeAgo(a.botStatus.heardAt) + "." : "";
  if (done) {
    const off = botOff();
    if (isKick) {
      detail(
        "check-bot",
        off
          ? `The PixFray bot (${login}) is turned off: it ignores every command and posts nothing. Type !fray on in ` +
              "your chat, or turn on Bot answers commands under Rules, Chat bot."
          : "PixFray reads your Kick chat and answers duel commands as a bot.",
      );
      return actions.replaceChildren();
    }
    detail(
      "check-bot",
      off
        ? `The PixFray bot (${login}) is turned off: it ignores every command and posts nothing. Type !fray on in ` +
            "your chat, or turn on Bot answers commands under Rules, Chat bot."
        : folded
          ? botJoined
            ? "It joined when you signed in."
            : "It reads your chat and answers commands."
          : `The PixFray bot (${login}) reads your chat and answers the duel commands.${heard} Type /mod ${login} in ` +
            "your chat so it can answer more than one command a second.",
    );
    return actions.replaceChildren();
  }
  if (isKick) {
    const connect = button("Connect chat", (b) => chatAct("connectChat", b, false, $("#bot-status")), {
      class: "btn",
      "data-step-action": "",
    });
    if (broadcasterHere()) {
      detail(
        "check-bot",
        "The PixFray bot reads your Kick chat and answers !fight, !accept and the other commands. " +
          "Press Connect chat here, or reconnect Kick if Kick asks for permission again.",
      );
      actions.replaceChildren(
        h("a", { class: "btn", "data-step-action": "", href: kickReconnectHref() }, "Reconnect Kick"),
        connect,
      );
    } else {
      detail(
        "check-bot",
        `Ask ${CHANNEL} to open this page and connect Kick chat. Then Connect chat works for you too.`,
      );
      actions.replaceChildren(connect);
    }
    return;
  }
  if (broadcasterHere()) {
    detail(
      "check-bot",
      `The bot (${login}) reads your chat and answers !fight, !accept and the other commands. ` +
        `Twitch asks you to allow it, then press Connect chat here.`,
    );
    actions.replaceChildren(
      h(
        "a",
        {
          class: "btn",
          "data-step-action": "",
          href: "/auth/login?" + new URLSearchParams({ channel: CHANNEL, connect: "bot" }),
        },
        "Add the PixFray bot",
      ),
    );
  } else {
    detail(
      "check-bot",
      `Ask ${CHANNEL} to open this page and click Add the PixFray bot, or to type /mod ${login} in their chat. ` +
        `Then Connect chat works for you too.`,
    );
    actions.replaceChildren(
      button("Connect chat", (b) => chatAct("connectChat", b, false, $("#bot-status")), {
        class: "btn",
        "data-step-action": "",
      }),
    );
  }
}
// The !fray step: what to type, then what came of it. A reply Twitch dropped says why.
function renderFrayStep(done: boolean, celebrating: boolean, open: boolean) {
  const a = admin(),
    twitch = livePlatformChat(chatOf()),
    off = botOff(),
    failed = !done && !off && a.botStatus?.heardAt ? a.botStatus.failedText : "";
  // an open step says the rest in its live line, which folding hides
  const waiting = off ? "The bot is turned off." : failed ? "The bot's answer didn't go out." : "Not tried yet.";
  const text = done ? (celebrating ? "" : "The bot answered in your chat.") : open ? "" : waiting;
  detail("check-fray", text);
  $("#check-fray [data-detail]").hidden = !text;
  $("#fray-text").textContent = !twitch
    ? "Add the PixFray bot to your chat first (step 1)."
    : off
      ? "The bot is turned off. Type !fray on in your chat first, then !fray."
      : "The bot answers in your chat, so you know viewers can play.";
  $("#fray-setup").hidden = celebrating;
  $<HTMLAnchorElement>("#fray-open").href = platformChatUrl(CHANNEL);
  $("#fray-open").textContent = broadcasterHere() ? "Open my chat" : "Open " + channelDisplay(CHANNEL) + "'s chat";
  const live = $("#fray-live");
  if (celebrating) setStatus(live, celebrateText, "ok");
  else if (done || !twitch) setStatus(live, "");
  else if (failed) setStatus(live, "The bot heard you, but its answer didn't go out: " + failed, "error");
  else setStatus(live, "Waiting for !fray");
}
function duplicateText(n: number) {
  return (
    n +
    " overlays are connected, so you may have added PixFray " +
    (n === 2 ? "twice" : "more than once") +
    ". Delete the extra " +
    (n === 2 ? "one" : "ones") +
    " under Sources in OBS. If you stream from two PCs, this is fine."
  );
}
function celebrate(id: string, text: string) {
  celebrateId = id;
  celebrateText = text;
  celebrateUntil = Date.now() + CELEBRATE_MS;
  setTimeout(renderChecklist, CELEBRATE_MS + 50);
}
export function renderChecklist() {
  const a = admin(),
    twitch = livePlatformChat(chatOf()),
    focused = document.activeElement,
    refocusAction = !!focused?.hasAttribute("data-step-action"),
    refocusNext = !!focused?.closest("#setup-next");
  const steps = setupSteps(),
    required = steps.filter((s) => !s.optional),
    done = required.filter((s) => s.done).length,
    next = required.find((s) => !s.done),
    overlays = a.overlays || 0,
    overlayNow = overlayDone();
  // A step the person opened that finishes gives way to the next unfinished step.
  for (const s of steps) {
    if (s.done && !doneIds.has(s.id) && openId === s.id) openId = null;
    if (s.done) doneIds.add(s.id);
    else doneIds.delete(s.id);
  }
  // The overlay connected, or the bot answered !fray, while its step was open: say so for 20 s, then fold the step.
  const frayNow = frayDone();
  if (overlayNow && !overlayWas && shownOpen === "check-overlay") say("OBS is connected.");
  if (overlayNow && !overlayWas && shownOpen === "check-overlay")
    celebrate(
      "check-overlay",
      Date.now() - (a.firstOverlayAt || 0) < 60000 ? "It's working, look at OBS" : "OBS is connected.",
    );
  if (frayNow && !frayWas && shownOpen === "check-fray")
    celebrate("check-fray", "The bot answered. Viewers can play now.");
  overlayWas = overlayNow;
  frayWas = frayNow;
  const celebrated = celebrateUntil > Date.now() ? celebrateId : "",
    open = openId ?? (celebrated || (next?.id ?? null));
  shownOpen = open;
  watching = next?.id === "check-overlay" || next?.id === "check-fray" || !!celebrated;
  // the way out for the wrong Twitch account, until the overlay is in OBS
  $("#setup-account").hidden = !broadcasterHere() || overlayNow;
  $("#setup-account-name").textContent = channelDisplay(CHANNEL);
  $<HTMLAnchorElement>("#setup-account a").href = isKick ? "/start/?switch=1&platform=kick" : "/start/?switch=1";
  for (const li of document.querySelectorAll<HTMLLIElement>("#checklist > li"))
    li.hidden = !steps.some((s) => s.id === li.id);
  for (const s of steps) {
    // Mods is always one line. Every other step has Show / Hide, except while it is the default open step.
    const folded = open !== s.id,
      toggle = $<HTMLButtonElement | null>("#" + s.id + " .step-toggle");
    $("#" + s.id).classList.toggle("fold", folded);
    if (toggle) {
      toggle.hidden = openId === null && open === s.id;
      toggle.textContent = folded ? "Show" : "Hide";
      toggle.setAttribute("aria-expanded", String(!folded));
    }
    const duplicate = s.id === "check-overlay" && overlays > 1,
      expired = s.id === "check-mods" && !isKick && !!a.modsLapsed && !a.modsReady,
      [label, kind] = duplicate
        ? ["Check", "warning"]
        : expired
          ? ["Expired", "warning"]
          : s.done
            ? ["Done", "positive"]
            : s.optional
              ? ["Optional", ""]
              : ["To do", "warning"],
      badge = $("#" + s.id + " [data-badge]");
    badge.textContent = label;
    badge.className = "badge" + (kind ? " " + kind : "");
  }
  // A waiting overlay step that is open shows only its live line; a folded one that is not done says so.
  let overlayText =
    overlays > 1
      ? duplicateText(overlays)
      : !overlayNow
        ? open === "check-overlay"
          ? ""
          : "Not added yet."
        : overlays
          ? overlays + " overlay" + (overlays === 1 ? " is" : "s are") + " connected right now."
          : "OBS isn't open right now.";
  const shownSwitch = OVERLAY_SWITCHES.find((s) => s.key === "overlayShown") ?? OVERLAY_SWITCHES[0];
  if (overlays > 0 && !settingOn(a.config.overlayShown, shownSwitch)) overlayText += " Hidden on stream.";
  detail("check-overlay", overlayText);
  $("#check-overlay [data-detail]").hidden = !overlayText;
  if (a.chatBot) {
    renderBotStep(twitch, open !== "check-bot");
    renderFrayStep(frayNow, celebrated === "check-fray", open === "check-fray");
  }
  detail("check-mods", ...modsDetail());
  if (botJoined)
    setStatus(
      $("#bot-status"),
      twitch
        ? "The PixFray bot joined your chat."
        : (isKick ? "Kick" : "Twitch") + " is checking the connection; this updates when it's done.",
      twitch ? "ok" : "",
    );
  const live = $("#live"),
    overlayLit = celebrated === "check-overlay";
  if (overlayLit) setStatus(live, celebrateText, "ok");
  else setStatus(live, open === "check-overlay" && !overlayNow ? "Waiting for OBS" : "");
  $<HTMLElement>("#obs-drag").hidden = overlayLit;
  $<HTMLElement>("#obs-drop-note").hidden = overlayLit;
  $<HTMLElement>("#picks").hidden = !a.chatBot || overlayLit;
  const progress = `Stream setup: ${done} of ${required.length} steps done`;
  $("#check-title").textContent = done === required.length ? "Stream setup is done" : progress;
  // what the steps section still needs, in words, so the switcher shows it without opening (src/admin/sections.ts)
  const todo = required.length - done;
  setSectionBadge(
    "chat",
    "steps",
    todo > 0 ? todo + " to do" : overlays > 1 ? "Check" : a.modsLapsed && !a.modsReady ? "Mods" : "Done",
    todo > 0 || overlays > 1 || (!!a.modsLapsed && !a.modsReady) ? "warning" : "positive",
  );
  const pointer = $("#setup-next");
  // one primary button: the bot step's while it's the next step, otherwise Copy link where the drag tile can't show
  const stepAction = $<HTMLElement | null>("#bot-actions [data-step-action]"),
    botNext = !!stepAction && next?.id === "check-bot";
  stepAction?.classList.toggle("btn-primary", botNext);
  $("#copy").classList.toggle("btn-primary", !botNext && !matchMedia("(hover: hover) and (pointer: fine)").matches);
  pointer.hidden = !next;
  if (next)
    pointer.replaceChildren(
      progress + ". Next: ",
      h(
        "a",
        {
          href: "#chat",
          onclick: (e: Event) => {
            e.preventDefault();
            openSetupStep(next.id);
            const li = $("#" + next.id);
            li.scrollIntoView({ block: "center" });
            li.focus({ preventScroll: true });
          },
        },
        next.next,
      ),
      ".",
    );
  // a button that was replaced by this render keeps the keyboard focus
  if (focused instanceof HTMLElement && !focused.isConnected) {
    if (refocusAction) $<HTMLElement | null>("#checklist [data-step-action]")?.focus();
    else if (refocusNext) $<HTMLElement | null>("#setup-next a")?.focus();
  }
}
// The moderators step reads differently for the broadcaster (who can connect), the site owner looking at another channel, and a moderator.
function modsDetail() {
  if (isKick)
    return [
      "Kick moderators use chat commands (!fray off, !fray on, !resetpair, !charac, !drop). Only the broadcaster opens this page.",
    ];
  const a = admin(),
    lapsed = !!a.modsLapsed;
  if (a.modsReady && !lapsed) return ["Your Twitch moderators can sign in."];
  if (broadcasterHere())
    return [
      lapsed
        ? "Mod access expired, so your Twitch moderators can't sign in until you reconnect it. "
        : "Your Twitch moderators can't sign in yet. PixFray needs permission to read your moderator list. ",
      h(
        "a",
        { href: "/auth/login?" + new URLSearchParams({ channel: CHANNEL, connect: "mods" }) },
        lapsed ? "Reconnect mod access" : "Connect mod access",
      ),
    ];
  const verb = lapsed ? "reconnect" : "connect",
    fix = S.access?.owner
      ? `${CHANNEL} has to ${verb} it from their own Stream setup page.`
      : `Ask ${CHANNEL} to ${verb} it.`;
  return [`${lapsed ? "Mod access expired" : "Mod access isn't connected"}. ${fix}`];
}
on("#fray-copy", async () => {
  const status = $("#fray-copy-status");
  try {
    await navigator.clipboard.writeText("!fray");
    setStatus(status, "Copied. Paste it into your chat.", "ok");
  } catch {
    setStatus(status, "Couldn't copy. Type !fray in your chat.", "error");
  }
});
// Show / Hide on a finished step: the one open step changes, the rest fold.
$("#checklist").addEventListener("click", (e) => {
  const toggle = e.target instanceof Element ? e.target.closest(".step-toggle") : null,
    id = toggle?.closest("li")?.id;
  if (!id) return;
  if (shownOpen === id) {
    openId = null;
    celebrateUntil = 0;
  } else openId = id;
  renderChecklist();
});
// The overlay controls moved to the Control room tab, so the setup note walks the streamer there instead of
// following the hash.
$<HTMLElement>("#open-control-room").addEventListener("click", (e) => {
  e.preventDefault();
  selectTab($("#tab-live"), true);
});
// The admin page opens a step from its own links (bot=allowed) and draws the bot's join result (bot=joined).
// A step lives in the Setup steps section, so opening one goes to Stream setup → Setup steps first.
export function openSetupStep(id: string) {
  openId = id;
  openTabSection("chat", "steps");
  renderChecklist();
}
export function noteBotJoined() {
  botJoined = true;
  renderChecklist();
}
// Refetch while setup is on screen: every 3 s while the overlay or !fray step waits or just finished, else every 10 s. Never when hidden.
setInterval(() => {
  if (!S.admin || document.hidden || refreshing || $("#panel-chat").hidden) return;
  // only Setup steps and Chat connection show what a refetch brings (the bot's last reply isn't in live updates)
  const open = currentSection("chat");
  if (open && open !== "steps" && open !== "chat") return;
  if (Date.now() - refreshedAt < (watching && open !== "chat" ? 3000 : 10000)) return;
  refreshedAt = Date.now();
  refreshing = true;
  load().finally(() => (refreshing = false));
}, 1000);

// ---------- check-in test mode: !daily answers while offline for 15 minutes, saving nothing ----------
const testOn = () => {
  const t = admin().checkinTest;
  return t && t.until > Date.now() ? t : null;
};
// The Help & power badge: PixFray turned off, or !daily test mode left running — the two things a mod may need to undo.
export function syncHelpBadge() {
  const paused = admin().channelState === "paused";
  setSectionBadge("chat", "help", paused ? "Off" : testOn() ? "Test on" : "", paused ? "warning" : "");
}
let testEnds: ReturnType<typeof setTimeout> | undefined;
export function renderCheckinTest() {
  $("#checkin-test").hidden = !admin().checkinTestAllowed;
  syncHelpBadge();
  const t = testOn(),
    until = t && new Date(t.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  // The card flips back by itself when test mode runs out, without asking the server.
  clearTimeout(testEnds);
  if (t) testEnds = setTimeout(renderCheckinTest, t.until - Date.now() + 500);
  $("#checkin-test-title").textContent = t ? "!daily test mode is on" : "Test !daily while offline";
  $("#checkin-test-text").replaceChildren(
    t ? `Until ${until}${t.by ? ` (turned on by ${t.by})` : ""}, ` : "For 15 minutes, ",
    h("code", {}, "!daily"),
    t
      ? " answers while the stream is offline with a reply that starts [Test, not saved]. Nothing is saved: no points, no streak. While the stream is live, check-ins count as usual."
      : " answers while the stream is offline and shows what a viewer would get. Nothing is saved: no points, no streak.",
  );
  $("#checkin-test-toggle").textContent = t ? "Turn test mode off" : "Turn on test mode for 15 minutes";
}
on("#checkin-test-toggle", async (b) => {
  const value = !testOn(),
    status = $("#checkin-test-status");
  const r = await busy(b, () => post({ action: "checkinTest", value }));
  if (!r.ok) return setStatus(status, "Couldn't change it: " + errorText(r) + ".", "error");
  admin().checkinTest = r.data.checkinTest;
  renderCheckinTest();
  setStatus(status, value ? "Test mode is on. Type !daily in chat to try it." : "Test mode is off.", "ok");
});
