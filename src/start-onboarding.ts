// /start/ with ?confirm=, ?error= or ?switch=: the streamer's sign-up flow on its own page (start/onboarding/index.html).
// It shares the 3D arena (src/start-scene.ts), the pact (src/start-pact.ts) and Turnstile (src/start-turnstile.ts) with the home page.
import { api, busy, button, errorText, h, $ } from "./ui.ts";
import { mountPact } from "./start-pact.ts";
import { mountTurnstile } from "./start-turnstile.ts";
import { softwareGl } from "./start-pace.ts";
import type { LightLevel } from "./start-onboarding-3d.ts";
import type { Scene } from "./start-scene.ts";
import site from "../site.config.js";

const ENV = location.origin === site.origins.test ? "test" : "production";
// Sites with a PixFray chat bot (site.config.js bot) get the bot's wording in the copy below.
const BOT = Boolean(site.bot?.[ENV]);
// Sites with a Turnstile site key (site.config.js turnstile) show Cloudflare's bot check before sign-in.
const TURNSTILE_KEY = site.turnstile?.[ENV] || "";
const query = new URLSearchParams(location.search),
  error = query.get("error") || "",
  queryPlatform = query.get("platform") === "kick" ? "kick" : "twitch";
let platform: "twitch" | "kick" = queryPlatform;
if (platform === "kick") document.title = "PixFray: Set up your Kick channel";

const root = document.documentElement,
  calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
root.classList.add("is-onboarding", "is-asking");

let arena: Scene | null = null,
  name = "",
  currentLight: LightLevel = 0,
  broken = !canDraw(); // no arena on this page load any more

function setLight(level: LightLevel) {
  currentLight = level;
  root.dataset.light = String(level);
  arena?.setLight(level);
}

const layout = () => {
  root.classList.toggle("has-arena", Boolean(arena));
  // before the arena is there too: it measures its canvas while it is built, and a hidden one has no size
  root.classList.toggle("is-live", !broken);
};

/** Whether a graphics card draws here. Asked before anything 3D is downloaded. */
function canDraw() {
  const gl = document.createElement("canvas").getContext("webgl2");
  if (!gl) return false;
  const names = gl.getExtension("WEBGL_debug_renderer_info"),
    renderer = String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension("WEBGL_lose_context")?.loseContext(); // gives its memory back at once
  return !softwareGl(renderer);
}

async function loadScene() {
  const lost = () => {
    arena = null;
    broken = true;
    root.dataset.scene = "still";
    layout();
  };
  if (broken) return lost();
  layout();
  try {
    const { startScene } = await import("./start-scene.ts");
    arena = await startScene({
      canvas: $<HTMLCanvasElement>("#ring-scene"),
      tags: $("#ring-tags"),
      mode: "onboarding",
      initialLight: currentLight,
      panelRect: () => $("#signup")?.getBoundingClientRect() ?? null,
      progress: () => 0,
      copyEnd: () => 0,
      copyLeft: () => Infinity,
      calm,
      onFail: lost,
    });
    root.dataset.scene = "live";
    arena.setLight(currentLight);
    if (name) arena.call(name);
    layout();
  } catch {
    lost();
  }
}

// A question or a problem takes the place of the sign-in card.
let cleanupPact: (() => void) | null = null;
function clearPact() {
  cleanupPact?.();
  cleanupPact = null;
  root.classList.remove("is-pact");
  $("#signup-actions").hidden = false;
}

const TWITCH_PROBLEMS: Record<string, string | undefined> = {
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
const KICK_PROBLEMS: Record<string, string | undefined> = {
  full: TWITCH_PROBLEMS.full,
  denied: BOT
    ? "You cancelled the Kick permissions. You can set up without them and allow them later from the Stream setup page. Until then only you can open your mod controls, and the bot stays out of your chat."
    : "You cancelled the Kick permission. You can set up without it: only you can open your mod controls until you connect it from the Stream setup page.",
  failed: "Kick sign-in didn't finish. Try again.",
  expired: TWITCH_PROBLEMS.expired,
  review:
    "Your Kick channel is waiting for the site owner's approval. New Kick channels without active subscribers are reviewed first. Sign in here again later to check.",
  taken:
    "This channel name was set up by a different Kick account (an earlier owner of the name). Ask the site owner to move it to you.",
  turnstile_failed: TWITCH_PROBLEMS.turnstile_failed,
  kick_not_configured: "Kick sign-in isn't set up on this server yet.",
};
const problems = () => (platform === "kick" ? KICK_PROBLEMS : TWITCH_PROBLEMS);

let checking = false; // the Turnstile check has started
function show(title: string, text: string, actions: HTMLElement[] = [], problem = "") {
  clearPact();
  const heading = $("#signup-title"),
    copy = $("#signup-text");
  heading.textContent = title;
  copy.textContent = text;
  heading.hidden = false;
  copy.hidden = false;
  $("#signup-actions").replaceChildren(...actions);
  const box = $("#signup-problem");
  box.textContent = problem;
  box.hidden = !problem;
  box.className = "callout small" + (problem ? " warning" : "");
  layout();
}
function signIn(mods = true) {
  const kick = platform === "kick",
    href =
      (kick ? "/auth/kick/login?" : "/auth/login?") +
      new URLSearchParams(mods ? { signup: "1" } : { signup: "1", mods: "0" }),
    label = mods
      ? kick
        ? "Sign in with Kick"
        : "Sign in with Twitch"
      : BOT
        ? "Set up without these permissions"
        : "Set up without mod access";
  return h("a", { class: mods ? "btn btn-primary" : "btn", href }, label);
}

// Anyone can sign up: the Twitch account that signs in gets PixFray on its own channel, once they confirm its name here
// (?confirm=1). The server sends people back with ?error=<reason> when sign-up doesn't finish, and Stream setup's
// "Switch account" opens ?switch=1. ?confirm stays in the address until the question is answered, so a reload asks again.
const plainAddress = () => history.replaceState(null, "", location.pathname);

if (query.has("confirm")) {
  setLight(0);
  void askChannel();
  // Back from setup can restore this page as it was left, with an answered question: ask the server again.
  addEventListener("pageshow", (e) => e.persisted && void askChannel());
} else if (query.has("switch")) {
  plainAddress();
  switchAccount();
} else {
  if (error) plainAddress();
  setLight(2);
  signInCard(problems()[error]);
}
void loadScene();

function signInCard(problem = "") {
  const kick = platform === "kick";
  show(
    kick ? "Sign in with the Kick account you stream on" : "Sign in with the Twitch account you stream on",
    kick
      ? "You confirm the channel, then PixFray turns on and the Stream setup page opens. Kick asks you to allow reading your channel" +
          (BOT ? " and the PixFray bot in your chat." : ".")
      : "You confirm the channel, then PixFray turns on and the Stream setup page opens. Twitch asks you to allow reading your moderator list" +
          (BOT ? " and the PixFray bot in your chat." : "."),
    error === "denied" ? [signIn(), signIn(false)] : [signIn()],
    problem,
  );
  startCheck();
}

// The question between Twitch and setup: Twitch signs in whichever account the browser has open, so the name comes first.
async function askChannel(problem = "") {
  setLight(0);
  clearPact();
  const label = () => (platform === "kick" ? "Kick" : "Twitch");
  show("Checking your " + label() + " account", "One moment.");
  const r = await api("/auth/confirm");
  if (r.data?.platform === "kick") {
    platform = "kick";
    document.title = "PixFray: Set up your Kick channel";
  } else if (r.ok) platform = "twitch";
  if (!r.ok) {
    setLight(2);
    const again = button("Try again", () => askChannel(), { class: "btn btn-primary" });
    return show("Couldn't check your " + label() + " account", "Try again in a moment.", [again], errorText(r));
  }
  if (!r.data.user) {
    setLight(2);
    plainAddress();
    return signInCard(problems().expired);
  }
  const { id, displayName } = r.data.user,
    known = Boolean(r.data.known),
    waiting = Boolean(r.data.waiting),
    termsNeeded = r.data.termsNeeded !== false,
    termsVersion = typeof r.data.termsVersion === "string" ? r.data.termsVersion : "";
  name = displayName; // the arena behind the question shows the channel it asks about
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
    showProblem(problem);
    cleanupPact = mountPact({
      host: $("#signup"),
      displayName,
      known,
      waiting,
      bot: BOT,
      calm,
      platform,
      onTorch: (n) => setLight(n),
      onClash: () => {
        setLight(4);
        arena?.clash(displayName);
      },
      onSealFail: () => setLight(3),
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
  setLight(3);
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
  setLight(2);
  const kick = platform === "kick";
  show(
    kick ? "Switch your Kick account" : "Switch your Twitch account",
    (declined ? `Nothing was set up on ${declined}. ` : "") +
      (kick
        ? "On Kick, log out, then log in to the account you stream on. Come back here and sign in."
        : "On Twitch, log out, then log in to the account you stream on. Come back here and sign in."),
    [
      h(
        "a",
        {
          class: "btn",
          href: kick ? "https://kick.com/" : "https://www.twitch.tv/",
          target: "_blank",
          rel: "noopener",
        },
        kick ? "Open Kick" : "Open Twitch",
      ),
      signIn(),
    ],
  );
  startCheck();
}

// Drawn with the first sign-in link, so the page never waits on it.
function startCheck() {
  if (!TURNSTILE_KEY || checking) return;
  checking = true;
  mountTurnstile($("#signup-actions"), TURNSTILE_KEY, layout);
}
