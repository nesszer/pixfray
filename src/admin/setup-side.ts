// The side column of the stream setup page: a sample stream picture and a test chat. Both run on this page only; nothing reaches a stream.
import { $, CHANNEL } from "../ui.ts";
import { chatPanel, type ChatPanel } from "../chat-panel.ts";
import { fitStage } from "../fit-stage.ts";
import { ACCEPT_MS, DUEL_TEXT, DUEL_TIMEOUT_MS, isDuelDone, parseTestChat, sampleSrc } from "./chat-lines.ts";

const RESULT = "PixFray: Bean beat Mochi. Viewers see fights like this.";
const TIMEOUT = "PixFray: The picture didn't play. Reload the page to try again.";

let chat: ChatPanel | undefined; // set by initSetupSide; lines said before that are dropped

// A plain line in the test chat. The picks and the stream check say their lines through it too.
export function say(text: string) {
  chat?.add({ who: "", text });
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

  let duelBusy = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let loadedSize = ""; // the size the picture last loaded at; "" until it first loads
  let visible = false;

  const postPaused = () => frame.contentWindow?.postMessage({ demoPaused: !visible }, location.origin);
  const loadPicture = () => {
    loadedSize = size.value;
    frame.src = sampleSrc(CHANNEL, size.value);
  };
  frame.addEventListener("load", () => {
    if (loadedSize) postPaused();
  });
  // Hidden tabs and places off screen both read as not intersecting, so the picture pauses there.
  new IntersectionObserver(
    ([entry]) => {
      if (!entry) return;
      visible = entry.isIntersecting;
      if (visible && !loadedSize) loadPicture();
      else if (loadedSize) postPaused();
    },
    { rootMargin: "200px 0px" },
  ).observe(stage);
  size.addEventListener("input", () => {
    if (loadedSize && size.value !== loadedSize) loadPicture();
  });
  const fit = () => fitStage(stage, frame);
  new ResizeObserver(fit).observe(stage);
  fit();

  const finish = (message: string, label: string) => {
    duelBusy = false;
    clearTimeout(timeout);
    say(message);
    send.textContent = label;
  };
  const startDuel = () => {
    duelBusy = true;
    panel.add({ who: "Bean", text: DUEL_TEXT, tone: "you" });
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      panel.add({ who: "Mochi", text: "!accept", tone: "kai" });
      finish(RESULT, "Send again");
      return;
    }
    setTimeout(() => {
      panel.add({ who: "Mochi", text: "!accept", tone: "kai" });
      frame.contentWindow?.postMessage({ demoDuel: true }, location.origin);
      timeout = setTimeout(() => finish(TIMEOUT, "Send"), DUEL_TIMEOUT_MS);
    }, ACCEPT_MS);
  };

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const step = parseTestChat(input.value, duelBusy);
    if (step.action === "duel") startDuel();
    else if (step.action === "hint") {
      hint.textContent = step.text;
      panel.flashHint();
    } else say(step.text);
  });
  window.addEventListener("message", (e: MessageEvent) => {
    if (!duelBusy || e.source !== frame.contentWindow || e.origin !== location.origin || !isDuelDone(e.data)) return;
    finish(RESULT, "Send again");
  });

  // The h1 names the channel for the tab it sits on; the tabs flip aria-selected whichever code selects them.
  const setTitle = () => {
    const onChat = tabChat.getAttribute("aria-selected") === "true";
    title.textContent = (onChat ? "Stream setup for " : "Duel controls for ") + CHANNEL;
  };
  new MutationObserver(setTitle).observe(tabChat, { attributes: true, attributeFilter: ["aria-selected"] });
  setTitle();

  // On touch, Copy link is the main action: gold, and first in the step (order in setup.css).
  const touch = matchMedia("(pointer: coarse)");
  const syncTouch = () => copy.classList.toggle("btn-primary", touch.matches);
  touch.addEventListener("change", syncTouch);
  syncTouch();

  say("PixFray: Type a command. It plays in the picture above, not on your stream.");
}
