// The practice duel on the fighter page: the DOM side of src/dashboard/practice.ts. Practice swaps the chat
// form for its own command line and back; it never reads or writes #chat-line, so the saved draft stays put.
import { $, CHANNEL, composeLook, whenImage } from "../ui.ts";
import { platformChatUrl } from "../platform-ui.ts";
import { state, pickable, render3d, setRival3d, duel3d } from "./state.ts";
import { chatPanel } from "../chat-panel.ts";
import { phoneQuery, tuckChat } from "./save.ts";
import { START_HP, duelAt, duelLines, type DuelFrame } from "../intro/duel.ts";
import {
  PRACTICE_COMMAND,
  PRACTICE_NAMES,
  isPracticeCommand,
  practiceClock,
  practiceRival,
  practiceStart,
  practiceStep,
  type PracticeState,
} from "./practice.ts";

const BOT = PRACTICE_NAMES.rin;
const WIN = PRACTICE_NAMES.winner;
const lines = duelLines(PRACTICE_NAMES);
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const now = () => performance.now() / 1000; // seconds, as practice.ts expects

const showcase = $("#showcase"); // the fight stage: it holds the 3D view and the practice stage
const tryBtn = $<HTMLButtonElement>("#try-duel");
const stage = $<HTMLDivElement>("#practice-stage");
const backBtn = $<HTMLButtonElement>("#practice-back");
const rollEl = $<HTMLParagraphElement>("#practice-roll");
const heroTitle = $<HTMLHeadingElement>("#hero-title");
const chatForm = $<HTMLFormElement>("#chat-form");
const log = $<HTMLDivElement>("#chat-log");
const panel = chatPanel(log, $<HTMLParagraphElement>("#chat-hint"));
const practiceForm = $<HTMLDivElement>("#practice-form");
const input = $<HTMLInputElement>("#practice-input");
const sendBtn = $<HTMLButtonElement>("#practice-send");
const copyBtn = $<HTMLButtonElement>("#practice-copy");
const againBtn = $<HTMLButtonElement>("#practice-again");
const nextBtn = $<HTMLButtonElement>("#next-duel");

type Side = { who: "kai" | "rin"; em: HTMLElement; span: HTMLElement; fill: HTMLElement; hp: number; hitText: string };
// The plate markup is fixed in index.html (same parts as the home page), so each part is there.
function sideOf(who: Side["who"]): Side {
  const plate = $<HTMLDivElement>("#practice-hp-" + who);
  return {
    who,
    em: $<HTMLElement>("em", plate),
    span: $<HTMLElement>("span", plate),
    fill: $<HTMLElement>("i", plate),
    hp: -1,
    hitText: "",
  };
}
const kaiSide = sideOf("kai");
const rinSide = sideOf("rin");
const sides: Side[] = [kaiSide, rinSide];

let practice: PracticeState = practiceStart;
let savedLog: Node[] = [];
let savedTitle: Node[] = [];
let savedScroll = 0;
let rollShown = "";
let frameId = 0;
let visit = 0; // counts practice visits; a picture that loads after its visit ended draws nothing

function paintSide(side: Side, hp: number, hit: DuelFrame["hit"]) {
  const here = hit !== null && hit.defender === side.who;
  const hitText = here ? hit.text : "";
  if (side.hp === hp && side.hitText === hitText) return; // written only when it changes
  side.hp = hp;
  side.hitText = hitText;
  side.span.textContent = hp + " / " + START_HP;
  side.fill.style.width = (hp / START_HP) * 100 + "%";
  side.fill.classList.toggle("low", hp < 35);
  side.em.hidden = !here;
  side.em.textContent = hitText;
  side.em.classList.toggle("crit", here && hit.crit);
}

function paintRoll(text: string) {
  if (text === rollShown) return;
  rollShown = text;
  rollEl.textContent = text;
}

function paint(at: number) {
  const t = practiceClock(practice, at);
  if (t === null) {
    sides.forEach((side) => paintSide(side, START_HP, null));
    paintRoll(practice.phase === "accept" ? "Waiting for " + BOT : "Type the command below.");
    return;
  }
  const frame = duelAt(t, lines);
  paintSide(kaiSide, frame.hpKai, frame.hit);
  paintSide(rinSide, frame.hpRin, frame.hit);
  paintRoll(frame.roll);
}

// Runs every due step: the accept turns into the duel, and the duel into the win, in one pass if the time has come.
function advance(at: number) {
  for (;;) {
    const next = practiceStep(practice, { kind: "tick", now: at });
    if (next === practice) return;
    practice = next;
    if (next.phase === "fighting") {
      duel3d(practiceClock(next, at)); // a late frame starts the 3D duel where the plates already are
      panel.add({ who: BOT, text: "!accept", tone: "bot" });
    }
    if (next.phase === "won") {
      panel.add({ who: "", text: WIN });
      practiceForm.classList.add("won");
      copyBtn.hidden = false;
      againBtn.hidden = false;
      log.scrollTop = log.scrollHeight; // the buttons just shrank the log, so the newest line is scrolled to again
    }
  }
}

function frame() {
  advance(now());
  paint(now());
  frameId = practice.phase === "accept" || practice.phase === "fighting" ? requestAnimationFrame(frame) : 0;
}

function enter() {
  if (practice.phase !== "idle") return;
  practice = practiceStep(practice, { kind: "enter" });
  savedScroll = scrollY;
  if (phoneQuery.matches) scrollTo(0, 0);
  savedLog = [...log.childNodes];
  savedTitle = [...heroTitle.childNodes];
  heroTitle.textContent = "Try one duel here.";
  log.replaceChildren();
  panel.add({ who: BOT, text: "Challenge me.", tone: "bot" });
  chatForm.hidden = true;
  practiceForm.hidden = false;
  tryBtn.hidden = true;
  copyBtn.hidden = true;
  againBtn.hidden = true;
  input.value = PRACTICE_COMMAND;
  const rival = practiceRival(pickable().filter((entry) => entry.id !== state.d.avatar));
  const look = composeLook(rival);
  setRival3d(look); // built before the command, so the fight does not stall on it
  // a sprite the picker has not loaded yet (it loads lazily) would leave the rival off the stage, so draw it once it arrives
  const mine = ++visit;
  if (rival && !look) whenImage(rival.url, () => mine === visit && setRival3d(composeLook(rival)));
  showcase.hidden = false;
  showcase.classList.add("practicing");
  stage.hidden = false;
  tuckChat();
  paint(now());
  input.focus();
}

function leave() {
  practice = practiceStep(practice, { kind: "leave" });
  visit++;
  cancelAnimationFrame(frameId);
  frameId = 0;
  duel3d(null);
  setRival3d(null);
  log.replaceChildren(...savedLog);
  savedLog = [];
  heroTitle.replaceChildren(...savedTitle);
  savedTitle = [];
  chatForm.hidden = false;
  practiceForm.hidden = true;
  tryBtn.hidden = false;
  stage.hidden = true;
  copyBtn.hidden = true;
  againBtn.hidden = true;
  practiceForm.classList.remove("won");
  showcase.classList.remove("practicing");
  render3d(state.d); // the picked look comes back after any hover or late picture during practice
  tuckChat();
  showcase.hidden = !showcase.classList.contains("has-3d");
  rollShown = "";
  scrollTo(0, savedScroll); // last: the tabs come back first, so the page is tall enough to hold the old position
  tryBtn.focus({ preventScroll: true });
}

// Fight again: the same rival and log stay; the practice clock starts over from the idle state.
function fightAgain() {
  practice = practiceStep(practice, { kind: "leave" });
  practice = practiceStep(practice, { kind: "enter" });
  practiceForm.classList.remove("won");
  copyBtn.hidden = true;
  againBtn.hidden = true;
  input.value = PRACTICE_COMMAND;
  duel3d(null);
  log.replaceChildren();
  panel.add({ who: BOT, text: "Challenge me.", tone: "bot" });
  paint(now());
  input.focus();
}

function send(text: string) {
  if (practice.phase === "accept" || practice.phase === "fighting") return; // one duel at a time
  if (!isPracticeCommand(text)) {
    panel.add({ who: "", text: "Type " + PRACTICE_COMMAND + ", then Send.", tone: "bot" });
    return;
  }
  panel.add({ who: "You", text, tone: "you" });
  // Reduced motion: the clock starts far back, so the duel is over on the next frame.
  const at = reducedMotion ? now() - 60 : now();
  practice = practiceStep(practice, { kind: "send", text, now: at });
  if (practice.phase === "accept") {
    // On a phone the stage can be scrolled above the viewport while the chat is in use; Send brings it back.
    showcase.scrollIntoView({ block: "nearest" });
    frameId = requestAnimationFrame(frame);
  }
}

function copyCommand() {
  // The chat window opens from the same click, so browsers allow it.
  void navigator.clipboard.writeText("!fight @").then(
    () => panel.add({ who: "", text: "PixFray: Copied. Add a name in chat and press Send." }),
    () => panel.add({ who: "", text: "PixFray: Couldn't copy. Type !fight @name in chat." }),
  );
  window.open(platformChatUrl(CHANNEL), "_blank", "noopener");
}

tryBtn.addEventListener("click", enter);
nextBtn.addEventListener("click", enter);
backBtn.addEventListener("click", leave);
sendBtn.addEventListener("click", () => send(input.value));
input.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  send(input.value);
});
copyBtn.addEventListener("click", copyCommand);
againBtn.addEventListener("click", fightAgain);
