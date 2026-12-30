// /start: the streamer's page. Five scenes over a 3D arena that plays the visitor's own channel name, the Twitch sign-in
// that turns PixFray on for their channel, and the setup steps.
import { api, busy, button, errorText, h, $ } from "./ui.ts";
import { typedChannel } from "./start-duel.ts";
import { softwareGl } from "./start-pace.ts";
import { mountPact } from "./start-pact.ts";
import type { Scene } from "./start-scene.ts";
import site from "../site.config.js";

const ENV = location.origin === site.origins.test ? "test" : "production";
// Sites with a PixFray chat bot (site.config.js bot) get the bot's wording in the copy below.
const BOT = Boolean(site.bot?.[ENV]);
// Sites with a Turnstile site key (site.config.js turnstile) show Cloudflare's bot check before sign-in.
const TURNSTILE_KEY = site.turnstile?.[ENV] || "";
const query = new URLSearchParams(location.search),
  error = query.get("error") || "";

// ---- the scenes. Live, they share one stage that stays put while the page scrolls by, and the scroll picks the scene.
// Without WebGL, on a machine too slow for it, or where the copy doesn't fit the window, they are sections over pictures.
const root = document.documentElement,
  ring = $("#ring"),
  stage = $("#ring-stage"),
  beats = [...document.querySelectorAll<HTMLElement>(".beat")],
  calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Whether a graphics card draws here. Asked before anything 3D is downloaded. */
function canDraw() {
  const gl = document.createElement("canvas").getContext("webgl2");
  if (!gl) return false;
  const names = gl.getExtension("WEBGL_debug_renderer_info"),
    renderer = String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension("WEBGL_lose_context")?.loseContext(); // gives its memory back at once
  return !softwareGl(renderer);
}
let arena: Scene | null = null,
  loading = false,
  broken = !canDraw(), // no arena on this page load any more
  name = "", // what stands over the streamer's fighter, once there is one
  asked = false; // the visitor pressed Start the fight before the arena was there
const live = () => root.classList.contains("is-live");
/** Where the scroll is, 0 at the first scene to 4 at the last. */
const progress = () => (-ring.getBoundingClientRect().top / Math.max(1, ring.offsetHeight - stage.offsetHeight)) * 4;
const current = () => {
  if (live()) return Math.min(4, Math.max(0, Math.round(progress())));
  const middle = beats.findIndex((b) => b.getBoundingClientRect().bottom > innerHeight / 2);
  return middle < 0 ? 4 : middle;
};
function goTo(beat: number, behavior: ScrollBehavior = "instant") {
  const top = live()
    ? ring.getBoundingClientRect().top + ((ring.offsetHeight - stage.offsetHeight) * beat) / 4
    : (beats[beat]?.getBoundingClientRect().top ?? 0);
  scrollBy({ top, behavior });
}
let on = 0, // the scene the visitor was last at, or -1 under the scenes
  length = 0; // how tall the scenes were then
function mark() {
  const beat = current();
  on = scrollY > ring.offsetTop + ring.offsetHeight ? -1 : beat;
  length = ring.offsetHeight;
  beats.forEach((b, i) => b.classList.toggle("on", i === beat));
}
/** On phones the copy stands above the fighters: where it ends on the stage. Beside them, nothing is in their way. */
const copyEnd = () => {
  const copy = innerWidth <= 760 && beats[Math.max(0, on)];
  return copy ? copy.offsetTop + copy.offsetHeight : 0;
};
/** Where the copy on the right starts on the stage, so no name tag runs into it. */
const copyLeft = () => {
  const copy = innerWidth > 760 && beats[Math.max(0, on)];
  return copy && copy.classList.contains("is-right")
    ? copy.offsetLeft + parseFloat(getComputedStyle(copy).paddingLeft)
    : Infinity;
};
/** Every scene's copy fits the window under the header, so nothing is cut off on a stage that can't scroll. */
function fits() {
  const top = innerWidth <= 760 ? (root.classList.contains("is-pact") ? 56 : 80) : 72;
  return beats.every((b, i) => {
    const above = i === 4 ? 96 : top;
    // beside the fighters the copy stands in the middle, so it needs the header's room on both sides
    return b.offsetHeight + above + (innerWidth > 760 && i < 4 ? above : 16) <= stage.clientHeight;
  });
}
function layout() {
  const beat = on, // read before the page changes: a turned phone has already moved everything
    tall = length,
    below = $("main").getBoundingClientRect().top;
  root.classList.toggle("is-live", !broken);
  if (!broken && !fits()) root.classList.remove("is-live");
  root.dataset.scene = !live() ? "still" : arena ? "live" : "loading";
  if (ring.offsetHeight !== tall) {
    // the page got longer or shorter: keep what the visitor was looking at in view
    if (beat > 0) goTo(beat);
    else if (beat < 0) scrollBy({ top: $("main").getBoundingClientRect().top - below, behavior: "instant" });
  }
  mark();
  if (live()) void load();
}
async function load() {
  if (arena || loading) return;
  loading = true;
  const lost = () => {
    arena = null;
    broken = true;
    layout();
  };
  try {
    const { startScene } = await import("./start-scene.ts");
    const parts = {
      canvas: $<HTMLCanvasElement>("#ring-scene"),
      tags: $("#ring-tags"),
      progress,
      copyEnd,
      copyLeft,
      calm,
      onFail: lost,
    };
    arena = await startScene(parts);
    if (asked) arena.duel(name);
    else if (name) arena.call(name);
    layout();
  } catch {
    lost();
  }
}
addEventListener("scroll", mark, { passive: true });
addEventListener("resize", layout);
// The scenes off screen are only see-through, so a keyboard or a screen reader can still reach them: bring them in then.
stage.addEventListener("focusin", (e) => {
  const beat = beats.findIndex((b) => b.contains(e.target as Node)); // a focus event's target is a node
  if (live() && beat >= 0 && beat !== current()) goTo(beat);
});
for (const b of document.querySelectorAll("[data-again]")) b.addEventListener("click", () => arena?.again());
$<HTMLFormElement>("#try-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const field = $<HTMLInputElement>("#try-channel"),
    typed = (field.value = typedChannel(field.value));
  if (!typed) return field.focus();
  name = typed;
  asked = true;
  arena?.duel(name);
  field.blur(); // phones: put the keyboard away, it covers the fight
});
// A question or a problem takes the place of the copy and the name box in the first scene.
let cleanupPact: (() => void) | null = null;
function clearPact() {
  cleanupPact?.();
  cleanupPact = null;
  root.classList.remove("is-pact");
  $("#signup-actions").hidden = false;
}
function ask(asking: boolean) {
  if (!asking) clearPact();
  root.classList.toggle("is-asking", asking);
  for (const id of ["#signup-title", "#signup-text"]) $(id).hidden = !asking;
  if (asking) goTo(0);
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
  clearPact();
  $("#signup-title").textContent = title;
  $("#signup-text").textContent = text;
  $("#signup-actions").replaceChildren(...actions);
  // the last scene repeats the main link; it is empty while a question is open
  $("#ready-actions").replaceChildren(
    ...actions.filter((n) => n.matches("a.btn-primary")).map((n) => n.cloneNode(true)),
  );
  $("#ready").hidden = !$("#ready-actions").children.length;
  const box = $("#signup-problem");
  box.textContent = problem;
  box.hidden = !problem;
  box.className = "callout small" + (problem ? " warning" : "");
  layout(); // the copy got longer or shorter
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
    "Sign in with the Twitch account you stream on",
    "You confirm the channel, then PixFray turns on and the Stream setup page opens. Twitch asks you to allow reading your moderator list" +
      (BOT ? " and the PixFray bot in your chat." : "."),
    error === "denied" ? [signIn(), signIn(false)] : [signIn()],
    problem,
  );
  startCheck();
}
// The question between Twitch and setup: Twitch signs in whichever account the browser has open, so the name comes first.
async function askChannel(problem = "") {
  clearPact();
  ask(true);
  show("Checking your Twitch account", "One moment.");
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
    waiting = Boolean(r.data.waiting),
    termsNeeded = r.data.termsNeeded !== false,
    termsVersion = typeof r.data.termsVersion === "string" ? r.data.termsVersion : "";
  name = displayName; // the arena behind the question shows the channel it asks about
  asked = false;
  arena?.call(name);
  let tried = false; // a yes that failed may have turned the channel on first, so the page can't say nothing was set up
  const problemBox = $("#signup-problem");
  const showProblem = (message: string) => {
    problemBox.textContent = message;
    problemBox.hidden = !message;
    problemBox.className = "callout small" + (message ? " warning" : "");
  };
  if (termsNeeded) {
    root.classList.add("is-pact");
    $("#signup-title").hidden = true;
    $("#signup-text").hidden = true;
    $("#signup-actions").replaceChildren();
    $("#ready").hidden = true;
    showProblem(problem);
    cleanupPact = mountPact({
      host: $("#signup"),
      displayName,
      known,
      waiting,
      bot: BOT,
      calm,
      onClash: () => arena?.clash(displayName),
      onSeal: async () => {
        const done = await api("/auth/confirm?" + new URLSearchParams({ user: id, terms: termsVersion }), {
          method: "POST",
        });
        if (done.ok) {
          plainAddress();
          location.assign(done.data.to);
          return "ok";
        }
        if (done.status === 409) {
          void askChannel("Another account signed in since. Check the name.");
          return "reload";
        }
        if (done.status === 400 && (done.data?.reason === "terms_outdated" || done.data?.reason === "terms_required")) {
          void askChannel(errorText(done));
          return "reload";
        }
        tried = true;
        showProblem(errorText(done));
        layout();
        return { error: errorText(done) };
      },
      onCancel: async (btn) => {
        const gone = await busy(btn, () =>
          api("/auth/confirm?" + new URLSearchParams({ cancel: "1" }), { method: "POST" }),
        );
        if (!gone.ok) {
          showProblem(errorText(gone));
          layout();
          return;
        }
        clearPact();
        plainAddress();
        switchAccount(gone.data.forgotten && !known && !tried ? displayName : "");
        $("#signup-actions a").focus({ preventScroll: true }); // the pressed button is gone
      },
      onLayout: layout,
    });
    layout();
    return;
  }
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
      if (done.status === 400 && (done.data?.reason === "terms_outdated" || done.data?.reason === "terms_required"))
        return askChannel(errorText(done));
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
    goTo(0);
    layout();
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
