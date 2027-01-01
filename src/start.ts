// /start: the streamer's page. Five scenes over a 3D arena that plays the visitor's own channel name, the Twitch sign-in
// that turns PixFray on for their channel, and the setup steps.
import { h, $ } from "./ui.ts";
import { api } from "./api.ts";
import { typedChannel } from "./start-duel.ts";
import { softwareGl } from "./start-pace.ts";
import { mountTurnstile, syncTurnstileLinks } from "./start-turnstile.ts";
import type { Scene } from "./start-scene.ts";
import site from "../site.config.js";

const ENV = location.origin === site.origins.test ? "test" : "production";
// Sites with a Turnstile site key (site.config.js turnstile) show Cloudflare's bot check before sign-in.
const TURNSTILE_KEY = site.turnstile?.[ENV] || "";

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
  const top = innerWidth <= 760 ? 80 : 72;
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
// The plain sign-in button, its copy in the last scene, and the optional bot check above it.
function showSignIn() {
  const link = h("a", { class: "btn btn-primary", href: "/auth/login?signup=1" }, "Sign in with Twitch");
  $("#signup-actions").replaceChildren(link);
  $("#ready-actions").replaceChildren(link.cloneNode(true));
  $("#ready").hidden = false;
  layout();
  startCheck();
}

// Drawn with the first sign-in link, so the page never waits on it.
let checking = false; // the Turnstile check has started
function startCheck() {
  if (!TURNSTILE_KEY || checking) return;
  checking = true;
  mountTurnstile($("#signup-actions"), TURNSTILE_KEY, () => {
    goTo(0);
    layout();
  });
}
showSignIn();
// Kick is added only when the server says it is on, so a site without Kick never waits on this or changes.
function addKickSignIn(session: { kickConfigured?: boolean }) {
  const actions = $("#signup-actions");
  if (session.kickConfigured === false) {
    actions.after(h("p", { class: "hint" }, "Kick sign-in isn't set up yet."));
    layout();
    return;
  }
  actions.append(h("a", { class: "btn", href: "/auth/kick/login?signup=1" }, "Sign in with Kick"));
  $("#ready-actions").append(h("a", { class: "btn", href: "/auth/kick/login?signup=1" }, "Sign in with Kick"));
  syncTurnstileLinks(actions);
  layout();
}
void api("/api/session").then(
  (r) => {
    if (r.ok && r.data?.kickEnabled === true) addKickSignIn(r.data);
  },
  () => {},
);
