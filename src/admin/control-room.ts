// The Control room tab: the streamer's own overlay as a live picture, built from the preview link so it reads as a
// viewer and is never counted as an OBS overlay. The iframe is mounted only while this tab is on screen and the
// browser window is visible, then removed from the DOM so it holds no connection while the mod page sits on another
// tab or the window is hidden. It stays silent: the preview link inside a frame is muted (src/served/overlay-stage.ts).
import { $, h, CHANNEL } from "../ui.ts";
import { overlayLinks } from "../obs-link.ts";
import { fitStage } from "../fit-stage.ts";
import { OVERLAY_SWITCHES, settingOn } from "../served/switches.ts";
import { S, admin, OPEN } from "./state.ts";
import { openSetupStep } from "./stream.ts";

// The browser source's width in OBS (docs/STREAMER_SETUP.md): laid out at it, the picture holds the same fighters as the stream.
const OBS_WIDTH = 1920;
let frame: HTMLIFrameElement | null = null;

// The picture only belongs on screen while the app is past the gate, this tab is the open one and the window shows.
const visible = () => !$("#app").hidden && !$("#panel-live").hidden && !document.hidden;

const frameSrc = () =>
  overlayLinks(location.origin, CHANNEL, String(S.admin?.config.overlaySize ?? 60), "PixFray overlay").preview;

// Keeps the frame the size of the stage, which lays fighters out in the pixels it is given.
const fitFrame = () => {
  if (!frame) return;
  const stage = $<HTMLElement>("#cr-stage");
  if (stage.clientWidth > 0 && stage.clientHeight > 0) fitStage(stage, frame, OBS_WIDTH);
};

// The preview reloads when a mod changes the fighter size, so compare against the mounted source and only
// repoint it on a real change; otherwise every snapshot would reconnect the picture.
const pointAt = (next: HTMLIFrameElement, src: string) => {
  if (next.getAttribute("src") !== src) next.src = src;
};

const mount = () => {
  if (!visible()) return unmount();
  const src = frameSrc();
  if (frame) {
    pointAt(frame, src);
    return fitFrame();
  }
  const next = document.createElement("iframe");
  next.id = "cr-frame";
  next.tabIndex = -1; // the frame must never take keyboard focus away from the mod page's controls
  next.setAttribute("tabindex", "-1");
  next.title = "Live stream overlay for " + CHANNEL;
  next.src = src;
  $<HTMLElement>("#cr-frame-slot").replaceChildren(next);
  frame = next;
  fitFrame();
};

// Dropping the frame closes the WebSocket and IRC connection the preview holds; it comes back when shown again.
const unmount = () => {
  if (!frame) return;
  frame.remove();
  frame = null;
};

const sync = () => (visible() ? mount() : unmount());

// Sets up the frame's lifecycle. Called once from src/admin.ts after the access gate passes.
export function initControlRoom() {
  new MutationObserver(sync).observe($<HTMLElement>("#app"), { attributes: true, attributeFilter: ["hidden"] });
  new MutationObserver(sync).observe($<HTMLElement>("#panel-live"), { attributes: true, attributeFilter: ["hidden"] });
  new ResizeObserver(fitFrame).observe($<HTMLElement>("#cr-stage"));
  document.addEventListener("visibilitychange", sync);
  window.addEventListener("pagehide", unmount);
  sync();
}

// The OBS connection under the picture: how many overlays the channel has open right now.
function renderObs(overlays: number) {
  const badge =
    overlays === 1
      ? h("span", { class: "badge positive" }, "OBS connected")
      : h("span", { class: "badge warning" }, overlays > 1 ? `${overlays} overlays in OBS` : "Not open in OBS");
  const nodes: Node[] = [badge];
  if (overlays !== 1)
    nodes.push(
      h(
        "a",
        {
          href: "#chat",
          id: "cr-obs-setup-link",
          onclick: (e: Event) => {
            e.preventDefault();
            openSetupStep("check-overlay"); // opens Stream setup at its Setup steps section
            const step = $("#check-overlay");
            step.scrollIntoView({ block: "center" });
            step.focus({ preventScroll: true });
          },
        },
        overlays > 1 ? "Check OBS setup" : "Open OBS setup",
      ),
    );
  // Redrawn on every snapshot, so a keyboard user focused here is not left at the top of the page.
  const refocus = document.activeElement?.id === "cr-obs-setup-link";
  $<HTMLElement>("#cr-obs-status").replaceChildren(...nodes);
  if (refocus) $<HTMLElement | null>("#cr-obs-setup-link")?.focus();
}

// Redrawn with the rest of the page on every snapshot, so a change made by another mod shows here too.
export function renderControlRoom() {
  const a = admin(),
    shownSwitch = OVERLAY_SWITCHES.find((s) => s.key === "overlayShown") ?? OVERLAY_SWITCHES[0],
    overlayShown = settingOn(a.config.overlayShown, shownSwitch);
  $<HTMLElement>("#cr-hidden-cover").hidden = overlayShown;
  const openDuel = a.duels.some((d) => OPEN.has(d.status));
  $<HTMLElement>("#cr-empty-note").hidden = !overlayShown || a.players.length > 0 || openDuel;
  renderObs(a.overlays || 0);
  sync();
}
