// /start: a fight to try with your own channel name, the Twitch sign-in that turns PixFray on for a streamer's channel,
// and the setup steps.
import { api, busy, button, errorText, h, $ } from "./ui.ts";
import { scrub, skyBackdrop } from "./scrub.ts";
import { startArena } from "./start-arena.ts";
import { typedChannel } from "./start-duel.ts";
import site from "../site.config.js";

const ENV = location.origin === site.origins.test ? "test" : "production";
// Sites with a PixFray chat bot (site.config.js bot) get the bot's wording in the copy below.
const BOT = Boolean(site.bot?.[ENV]);
// Sites with a Turnstile site key (site.config.js turnstile) show Cloudflare's bot check before sign-in.
const TURNSTILE_KEY = site.turnstile?.[ENV] || "";
const query = new URLSearchParams(location.search),
  error = query.get("error") || "";

// The example fight: whatever name is typed walks in and duels. The name stays on the page.
const section = $("#try"),
  calm = matchMedia("(prefers-reduced-motion: reduce)").matches,
  arena = startArena(calm, site.bot?.[ENV] || "bot");
let typed = "",
  plain = true; // the sign-in shows its ordinary invitation, not a question or a problem
$<HTMLFormElement>("#try-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const field = $<HTMLInputElement>("#try-channel");
  typed = field.value = typedChannel(field.value);
  if (plain) $("#signup-title").textContent = invitation();
  arena.start(typed || "yourchannel");
  // phones: put the keyboard away and bring the whole scene up
  field.blur();
  $("#try-live").scrollIntoView({ block: "nearest", behavior: calm ? "auto" : "smooth" });
});
const invitation = () => `Put this on ${typed || "your channel"}`;
// A question or a problem goes above the scene, right under the headline.
function ask(asking: boolean) {
  plain = !asking;
  section.classList.toggle("is-asking", asking);
  const card = $<HTMLElement>("#signup");
  // only when it isn't there yet: moving the card would reload the Turnstile check inside it
  if (!asking) {
    if (section.lastElementChild !== card) section.append(card);
  } else if ($(".try-head").nextElementSibling !== card) $(".try-head").after(card);
}

const PROBLEMS: Record<string, string | undefined> = {
  full: "PixFray is full right now. Try again in a few days.",
  denied: BOT
    ? "You cancelled the Twitch permissions. You can set up without them and allow them later from the Stream setup page. Until then only you can open your mod controls, and the bot stays out of your chat."
    : "You cancelled the Twitch permission. You can set up without it: only you can open your mod controls until you connect it from the Stream setup page.",
  failed: "Twitch sign-in didn't finish. Try again.",
  expired: "This sign-in ran out or was already used. Sign in again to continue.",
  review:
    "Your channel is waiting for the site owner's approval. PixFray turns on at once for Twitch accounts at least 30 days old that have streamed before (a saved past broadcast, or Affiliate or Partner). Sign in here again later to check.",
  taken:
    "This channel name was set up by a different Twitch account (an earlier owner of the name). Ask the site owner to move it to you.",
  turnstile_failed: "The check that you're not a bot didn't pass or ran out of time. Finish it again, then sign in.",
};

let checking = false; // the Turnstile check has started
function show(title: string, text: string, actions: HTMLElement[] = [], problem = "") {
  $("#signup-title").textContent = title;
  $("#signup-text").textContent = text;
  $("#signup-actions").replaceChildren(...actions);
  // the closing band repeats the card's main link as a plain button, so the page ends on the next step with one primary action
  $("#ready-actions").replaceChildren(
    ...actions.filter((n) => n.matches("a.btn-primary")).map((n) => n.cloneNode(true)),
  );
  $("#ready").hidden = !$("#ready-actions").children.length;
  const box = $("#signup-problem");
  box.textContent = problem;
  box.hidden = !problem;
  box.className = "callout small" + (problem ? " warning" : "");
}
function signIn(mods = true) {
  const href = "/auth/login?" + new URLSearchParams(mods ? { signup: "1" } : { signup: "1", mods: "0" }),
    label = mods ? "Sign in with Twitch" : BOT ? "Set up without these permissions" : "Set up without mod access";
  return h("a", { class: mods ? "btn btn-primary" : "btn", href }, label);
}

// Anyone can sign up: the Twitch account that signs in gets PixFray on its own channel, once they confirm its name here
// (?confirm=1). The server sends people back with ?error=<reason> when sign-up doesn't finish, and Stream setup's
// "Switch account" opens ?switch=1. ?confirm stays in the address until the question is answered, so a reload asks again.
const plainAddress = () => history.replaceState(null, "", location.pathname);
if (error || query.has("switch")) plainAddress();
if (query.has("confirm")) {
  void askChannel();
  // Back from setup can restore this page as it was left, with an answered question: ask the server again.
  addEventListener("pageshow", (e) => e.persisted && void askChannel());
} else if (query.has("switch")) switchAccount();
else signInCard(PROBLEMS[error]);

function signInCard(problem = "") {
  ask(Boolean(problem));
  show(
    problem ? "Sign in with the Twitch account you stream on" : invitation(),
    (problem ? "" : "PixFray is free. Sign in with the Twitch account you stream on. ") +
      "You confirm the channel, then PixFray turns on and the Stream setup page opens. Twitch asks you to allow reading your moderator list" +
      (BOT ? " and the PixFray bot in your chat." : "."),
    error === "denied" ? [signIn(), signIn(false)] : [signIn()],
    problem,
  );
  startCheck();
}
// The question between Twitch and setup: Twitch signs in whichever account the browser has open, so the name comes first.
async function askChannel(problem = "") {
  const card = $("#signup");
  ask(true);
  show("Checking your Twitch account", "One moment.");
  card.scrollIntoView({ block: "nearest" });
  const r = await api("/auth/confirm");
  if (!r.ok) {
    const again = button("Try again", () => askChannel(), { class: "btn btn-primary" });
    return show("Couldn't check your Twitch account", "Try again in a moment.", [again], errorText(r));
  }
  if (!r.data.user) {
    plainAddress();
    return signInCard(PROBLEMS.expired);
  }
  const { id, displayName } = r.data.user,
    known = Boolean(r.data.known),
    waiting = Boolean(r.data.waiting);
  arena.start(displayName, false); // the scene under the question shows the channel it asks about
  let tried = false; // a yes that failed may have turned the channel on first, so the page can't say nothing was set up
  // One answer at a time: both buttons wait while either is sent.
  const send = (params: Record<string, string>) =>
    busy(yes, () => busy(other, () => api("/auth/confirm?" + new URLSearchParams(params), { method: "POST" })));
  const yes = button(
    waiting ? "Yes, check again" : known ? "Yes, open Stream setup" : "Yes, set it up",
    async () => {
      const done = await send({ user: id });
      if (done.ok) {
        yes.disabled = other.disabled = true; // the page is leaving: a second yes would find the sign-up already used
        plainAddress();
        return location.assign(done.data.to);
      }
      if (done.status !== 409) tried = true;
      if (done.status === 409) return askChannel("Another account signed in since. Check the name.");
      show(title, text, [yes, other], errorText(done));
    },
    { class: "btn btn-primary" },
  );
  const other = button("Use another account", async () => {
    const gone = await send({ cancel: "1" });
    if (!gone.ok) return show(title, text, [yes, other], errorText(gone));
    plainAddress();
    switchAccount(gone.data.forgotten && !known && !tried ? displayName : "");
    $("#signup-actions a").focus({ preventScroll: true }); // the pressed button is gone
  });
  const title = waiting
      ? `Check on ${displayName}?`
      : known
        ? `Open Stream setup for ${displayName}?`
        : `Set up PixFray on ${displayName}?`,
    text = waiting
      ? "This channel is waiting for the site owner's approval. Is it the one you stream on?"
      : known
        ? "This channel is already on PixFray. Is it the one you stream on?"
        : BOT
          ? "PixFray turns on for this channel and its bot joins the chat. Is it the one you stream on?"
          : "PixFray turns on for this channel. Is it the one you stream on?";
  show(title, text, [yes, other], problem);
  card.scrollIntoView({ block: "nearest" });
  yes.focus({ preventScroll: true });
}
// Only Twitch can change which account it signs in, so the person switches there first.
function switchAccount(declined = "") {
  ask(true);
  show(
    "Switch your Twitch account",
    (declined ? `Nothing was set up on ${declined}. ` : "") +
      "On Twitch, log out, then log in to the account you stream on. Come back here and sign in.",
    [
      h("a", { class: "btn", href: "https://www.twitch.tv/", target: "_blank", rel: "noopener" }, "Open Twitch"),
      signIn(),
    ],
  );
  startCheck();
  $("#signup").scrollIntoView({ block: "nearest" });
}

// Turnstile (server/turnstile.ts): the widget sits above the sign-in button, and each sign-in link carries its token
// as ?turnstile=. Until the check passes, a sign-in link says so instead of leaving; a token is good for one sign-in
// and 5 minutes, so an expired one blocks the links again until Turnstile renews it.
type Turnstile = {
  render: (
    el: HTMLElement,
    options: {
      sitekey: string;
      theme: "dark";
      action: string;
      callback: (token: string) => void;
      "expired-callback": () => void;
      "error-callback": () => void;
    },
  ) => string;
};
// Drawn with the first sign-in link, so the question above never waits on it.
function startCheck() {
  if (!TURNSTILE_KEY || checking) return;
  checking = true;
  botCheck(TURNSTILE_KEY);
}
function botCheck(sitekey: string) {
  let token = "";
  const box = h("div", { class: "signup-check" }),
    hint = h("p", { class: "hint", hidden: true });
  $("#signup-actions").before(box, hint);
  const update = (next: string) => {
    token = next;
    for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href^="/auth/login?"]')) {
      const url = new URL(a.href);
      if (token) url.searchParams.set("turnstile", token);
      else url.searchParams.delete("turnstile");
      a.href = url.pathname + url.search;
    }
    if (token) hint.hidden = true;
  };
  document.addEventListener("click", (e) => {
    // a click lands on an element; closest() finds the sign-in link it is in, if any
    const a = (e.target as Element | null)?.closest?.('a[href^="/auth/login?"]');
    if (!a || token) return;
    e.preventDefault();
    hint.textContent = "Finish the check above, then sign in with Twitch.";
    hint.hidden = false;
    $("#signup").scrollIntoView({ block: "center" });
  });
  const script = h("script", { src: "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" });
  script.addEventListener("load", () => {
    // api.js defines window.turnstile when it loads
    const api = (window as Window & { turnstile?: Turnstile }).turnstile;
    api?.render(box, {
      sitekey,
      theme: "dark",
      action: "signup",
      callback: update,
      "expired-callback": () => update(""),
      "error-callback": () => update(""),
    });
  });
  script.addEventListener("error", () => {
    hint.textContent =
      "The check that you're not a bot didn't load. Reload the page, or allow challenges.cloudflare.com in your blocker.";
    hint.hidden = false;
  });
  document.head.append(script);
}

// The setup steps scroll past a scene that shows each one: the overlay framed as an OBS source, a bot reply in chat,
// !fight and !accept starting a duel, then the ranking pillars. The middle of the window picks the step.
const steps = [...document.querySelectorAll(".story .step-grid > li")],
  cap = $("#story-cap");
const CAPS = [
  "The overlay is one browser source, drawn over your game.",
  BOT
    ? "The PixFray bot answers duel commands in your chat."
    : "With the Duel module off, PixFray's bot is the only one that answers.",
  "!fight and !accept start the duel on stream.",
  "Every win climbs the ranks your mods look after.",
];
const KEYS = [2, 7, 12, 17].map((f) => f / 19); // 20 frames, 5 per step; each step settles on its middle frame
let active = -1;
const narrow = matchMedia("(max-width: 960px)");
function storyAt() {
  // phones pin the scene as a strip along the top, so the step that counts is the one mid-way down the rest of the screen
  const top = narrow.matches ? Math.max(0, $(".story-stage").getBoundingClientRect().bottom) : 0;
  const mid = (top + innerHeight) * 0.5,
    c = steps.map((li) => {
      const r = li.getBoundingClientRect();
      return r.top + r.height / 2;
    });
  // c[...]!: in range: start/index.html has the 4 steps, n is the last index and i < n
  const n = c.length - 1,
    gap = (c[n]! - c[0]!) / n;
  let s = mid < c[0]! ? (mid - c[0]!) / gap : mid >= c[n]! ? n + (mid - c[n]!) / gap : 0; // c[...]!: as above
  for (let i = 0; i < n; i++)
    // c[...]!: as above
    if (mid >= c[i]! && mid < c[i + 1]!) {
      s = i + (mid - c[i]!) / (c[i + 1]! - c[i]!); // c[...]!: as above
      break;
    }
  s = Math.max(-1, Math.min(n + 1, s));
  const k = Math.max(0, Math.min(n, Math.round(s)));
  if (k !== active) {
    active = k;
    steps.forEach((li, i) => li.classList.toggle("is-active", i === k));
    cap.textContent = CAPS[k]!; // in range: k is clamped to the 4 steps, one caption each
  }
  // each step's scene drifts through its own 5 frames; the cut to the next scene is a short dissolve half-way between steps
  const i = Math.floor(s),
    t = s - i,
    f = 5 * i + 2;
  const frame =
    s < 0
      ? 2 + 2 * s
      : s >= n
        ? 5 * n + 2 + 2 * (s - n)
        : t < 0.4
          ? f + 5 * t
          : t < 0.6
            ? f + 2 + (t - 0.4) / 0.2
            : f + 3 + 5 * (t - 0.6);
  return Math.max(0, Math.min(19, frame)) / 19;
}
skyBackdrop();
document.documentElement.classList.add("has-story");
scrub($<HTMLCanvasElement>("#story-scene"), {
  frames: Array.from({ length: 20 }, (_, i) => "/assets/scene/seq/start-" + String(i).padStart(2, "0") + ".webp"),
  progress: storyAt,
  keys: KEYS,
});
