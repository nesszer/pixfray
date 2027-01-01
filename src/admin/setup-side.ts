// The side column of the stream setup page: a sample stream picture and a test chat. Both run on this page only; nothing reaches a stream.
import { $, CHANNEL } from "../ui.ts";
import { chatPanel, type ChatPanel } from "../chat-panel.ts";
import { fitStage } from "../fit-stage.ts";
import { channelDisplay } from "../platform-ui.ts";
import {
  ACCEPT_MS,
  DUEL_TEXT,
  DUEL_TIMEOUT_MS,
  isDemoReady,
  isDuelDone,
  parseTestChat,
  sampleSrc,
} from "./chat-lines.ts";

const RESULT = "Bean beat Mochi. Viewers see fights like this.";
const TIMEOUT = "The picture didn't play. Reload the page to try again.";
const STALE = "The picture is still finishing the last duel. Reload the page to try again.";
const NOT_LOADED = "The picture hasn't loaded yet. Scroll to it, then send again.";
const RESIZED = "The picture changed size, so the duel stopped.";

let chat: ChatPanel | undefined; // set by initSetupSide; lines said before that are dropped

// A line from the bot in the test chat. The picks and the stream check say their lines through it too.
export function say(text: string) {
  chat?.bot(text);
}

export function initSetupSide() {
  const frame = $<HTMLIFrameElement>("#sample-frame");
  const stage = $<HTMLElement>("#sample-stage");
  const input = $<HTMLInputElement>("#test-input");
  const send = $<HTMLButtonElement>("#test-send");
  const form = $<HTMLFormElement>("#test-form");
  const hint = $<HTMLElement>("#test-hint");
  const tabChat = $<HTMLElement>("#tab-chat");
  const copy = $<HTMLButtonElement>("#copy");
  const title = $<HTMLElement>("#setup-title");
  const size = $<HTMLInputElement>("#size");
  const panel = chatPanel($<HTMLElement>("#test-log"), hint);
  chat = panel;

  let duelCount = 0; // counts duels; a timer or signal from an older duel is checked against this
  let playing = 0; // the duel on screen, 0 when none
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stale = false; // a duel timed out; the picture may still send its done signal for it, so no new duel starts
  let loadedSize = ""; // the size the picture was asked for; "" until it first loads
  let ready = false; // the picture at loadedSize said it listens for duels
  let visible = false; // on screen and inside the open Setup steps section: the only time the picture runs
  let intersecting = false; // on screen per the observer, before which section is open

  const postPaused = () => frame.contentWindow?.postMessage({ demoPaused: !visible }, location.origin);
  const loadPicture = () => {
    loadedSize = size.value;
    ready = false;
    delete frame.dataset.ready;
    stale = false; // a new document has no duel running
    frame.src = sampleSrc(CHANNEL, size.value);
  };
  // A hidden tab, a closed section or a place off screen all read as "not on screen", so the picture pauses there and
  // never loads while the mod is in another section.
  const panelChat = $<HTMLElement>("#panel-chat");
  const stepsPane = $<HTMLElement | null>('#panel-chat [data-section="steps"]');
  const syncShown = () => {
    visible = intersecting && !panelChat.hidden && !(stepsPane?.hidden ?? false);
    if (visible && !loadedSize) loadPicture();
    else if (loadedSize) postPaused();
  };
  new IntersectionObserver(
    ([entry]) => {
      if (!entry) return;
      intersecting = entry.isIntersecting;
      syncShown();
    },
    { rootMargin: "200px 0px" },
  ).observe(stage);
  const paneWatch = new MutationObserver(syncShown);
  paneWatch.observe(panelChat, { attributes: true, attributeFilter: ["hidden"] });
  if (stepsPane) paneWatch.observe(stepsPane, { attributes: true, attributeFilter: ["hidden"] });
  size.addEventListener("input", () => {
    if (!loadedSize || size.value === loadedSize) return;
    if (playing) endDuel(RESIZED);
    loadPicture();
  });
  const fit = () => fitStage(stage, frame);
  new ResizeObserver(fit).observe(stage);
  fit();

  const setSend = (label: string) => {
    send.textContent = label;
  };
  // Ends the duel on screen. A duel that already ended (or is an older one) does nothing.
  const finish = (id: number, message: string, label: string) => {
    if (playing !== id) return;
    playing = 0;
    clearTimeout(timer);
    say(message);
    setSend(label);
  };
  const endDuel = (message: string) => {
    clearTimeout(timer);
    playing = 0;
    say(message);
    setSend("Send");
  };
  const startDuel = () => {
    const id = ++duelCount;
    playing = id;
    panel.add({ who: "Bean", text: DUEL_TEXT, tone: "you" });
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      panel.add({ who: "Mochi", text: "!accept", tone: "kai" });
      finish(id, RESULT, "Send again");
      return;
    }
    timer = setTimeout(() => {
      if (playing !== id) return;
      panel.add({ who: "Mochi", text: "!accept", tone: "kai" });
      frame.contentWindow?.postMessage({ demoDuel: true }, location.origin);
      timer = setTimeout(() => {
        stale = true;
        finish(id, TIMEOUT, "Send");
      }, DUEL_TIMEOUT_MS);
    }, ACCEPT_MS);
  };

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const step = parseTestChat(input.value, playing !== 0);
    if (step.action === "duel") {
      if (!ready) {
        hint.textContent = NOT_LOADED;
        panel.flashHint();
      } else if (stale) say(STALE);
      else startDuel();
    } else if (step.action === "hint") {
      hint.textContent = step.text;
      panel.flashHint();
    } else say(step.text);
  });
  window.addEventListener("message", (e: MessageEvent) => {
    if (e.source !== frame.contentWindow || e.origin !== location.origin) return;
    // the URL check skips a message from the old picture while the new size loads
    if (isDemoReady(e.data) && frame.contentDocument?.URL === frame.src) {
      ready = true;
      frame.dataset.ready = "1"; // the browser tests wait for it
      postPaused();
    }
    if (!isDuelDone(e.data)) return;
    // The done signal of the timed-out duel clears the stale state; it never finishes a duel that started after it.
    if (stale) {
      stale = false;
      return;
    }
    if (playing) finish(playing, RESULT, "Send again");
  });

  // The h1 names the channel for the tab it sits on; the tabs flip aria-selected whichever code selects them.
  const setTitle = () => {
    const onChat = tabChat.getAttribute("aria-selected") === "true";
    title.textContent = (onChat ? "Stream setup for " : "Duel controls for ") + channelDisplay(CHANNEL);
  };
  new MutationObserver(setTitle).observe(tabChat, { attributes: true, attributeFilter: ["aria-selected"] });
  setTitle();

  // On touch, Copy link is the main action: gold, and first in the step (order in setup.css).
  const touch = matchMedia("(pointer: coarse)");
  const syncTouch = () => copy.classList.toggle("btn-primary", touch.matches);
  touch.addEventListener("change", syncTouch);
  syncTouch();

  say("Type a command. It plays in the picture above, not on your stream.");
}
