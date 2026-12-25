// The home page's chat panel: a viewer types !fight @rin, the example duel plays out as the timeline in duel.ts,
// and the HP plates, hit number and roll plate follow it. It owns the clock. main.ts reads duelSeconds() each frame to
// move the 3D fighters, so this file works alone when WebGL2 is missing. Typed text only ever goes in as textContent.
import { DUEL_END, START_HP, duelAt, readCommand, type DuelFrame } from "./duel.ts";
import { $, reduced } from "./page.ts";

const ACCEPT_S = 0.7; // rin's !accept lands this long after Send
const HINT_MS = 2600;
const STARTING_LINES: readonly [string, string][] = [
  ["rin", "anyone want to fight?"],
  ["kai", "me"],
];

const form = $<HTMLFormElement>("#chat-form");
const input = $<HTMLInputElement>("#line");
const send = $<HTMLButtonElement>("#send");
const log = $("#log");
const BOT = log.dataset.bot ?? ""; // the bot's name in chat, from the page
const hint = $("#chat-hint");
const roll = $("#roll");
const plates = { kai: $("#hp-kai"), rin: $("#hp-rin") };
const still = $<HTMLImageElement>("#still");
const picture = $("#picture");

let sentAt: number | null = null; // performance.now() of the last Send; null when no duel is up
let accepted = false;
let finished = false;
let rollShown = "";
let frameId = 0;
let hintTimer = 0;

// Seconds into the duel (0 is rin's !accept). Negative between Send and accept, held at DUEL_END after the end.
export function duelSeconds(): number | null {
  if (sentAt === null) return null;
  return Math.min(DUEL_END, (performance.now() - sentAt) / 1000 - ACCEPT_S);
}

function addLine(who: string, text: string, plain = false): void {
  const p = document.createElement("p");
  if (plain) {
    p.className = "x-sys";
    p.textContent = text;
  } else {
    const b = document.createElement("b");
    b.className = who === "kai" ? "n-kai" : who === "rin" ? "n-rin" : "n-bot";
    b.textContent = who + ":";
    p.append(b, " " + text);
  }
  log.append(p);
  log.scrollTop = log.scrollHeight;
}

function resetLog(): void {
  log.textContent = "";
  for (const [who, text] of STARTING_LINES) addLine(who, text);
}

function paintPlate(who: "kai" | "rin", hp: number, hit: DuelFrame["hit"]): void {
  const plate = plates[who];
  plate.querySelector("span")!.textContent = hp + " / " + START_HP; // the plate's HP text, from the page's own markup
  const fill = plate.querySelector<HTMLElement>("i")!; // same
  fill.style.width = (hp / START_HP) * 100 + "%";
  fill.classList.toggle("low", hp < 35);
  const em = plate.querySelector<HTMLElement>("em")!; // in the plate's own markup, like the two above
  const hitHere = hit !== null && hit.defender === who;
  em.hidden = !hitHere;
  em.textContent = hitHere ? hit.text : "";
  em.classList.toggle("crit", hitHere && hit.crit);
}

function paint(t: number): void {
  const live = t >= 0;
  picture.dataset.live = live ? "1" : "0";
  const frame = duelAt(Math.max(0, t));
  const shown = live ? frame.roll : "kai challenges rin";
  if (shown !== rollShown) {
    rollShown = shown;
    roll.textContent = shown; // written only when the line changes, so a screen reader announces each once
  }
  paintPlate("kai", frame.hpKai, frame.hit);
  paintPlate("rin", frame.hpRin, frame.hit);
}

function finish(): void {
  finished = true;
  stopLoop();
  addLine(BOT, duelAt(DUEL_END).roll);
  addLine("", "That is all your viewers type.", true);
  input.value = "!fight @rin";
  send.textContent = "Send again";
  still.src = "/assets/home/duel-end.webp";
}

function tick(): void {
  const t = duelSeconds();
  if (t === null) return;
  if (!accepted && t >= 0) {
    accepted = true;
    addLine("rin", "!accept");
  }
  paint(t);
  if (t >= DUEL_END) {
    if (!finished) finish();
    return;
  }
  frameId = requestAnimationFrame(tick);
}

function stopLoop(): void {
  if (frameId) cancelAnimationFrame(frameId);
  frameId = 0;
}

function fight(): void {
  stopLoop();
  resetLog();
  addLine("kai", "!fight @rin");
  input.value = "";
  send.textContent = "Send";
  picture.dataset.state = "duel";
  still.src = "/assets/home/idle.webp";
  sentAt = performance.now();
  accepted = false;
  finished = false;
  rollShown = "";
  if (reduced) sentAt -= (DUEL_END + ACCEPT_S) * 1000; // no motion: the whole duel is shown at once
  tick();
  if (!finished) frameId = requestAnimationFrame(tick);
}

function resetScene(): void {
  stopLoop();
  sentAt = null;
  accepted = false;
  finished = false;
  picture.dataset.state = "idle";
  still.src = "/assets/home/idle.webp";
  paint(-1);
  roll.textContent = "Waiting for !fight";
  rollShown = "Waiting for !fight";
  send.textContent = "Send";
}

function flashHint(): void {
  hint.hidden = false;
  clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => (hint.hidden = true), HINT_MS);
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const active = sentAt !== null && !finished;
  const line = input.value;
  const kind = readCommand(line);
  if (kind === "empty") {
    if (!active) {
      flashHint();
      return;
    }
    hint.hidden = true;
    fight(); // Send with the box empty resends the command during a duel, as in the mockup
    return;
  }
  hint.hidden = true;
  if (kind === "fight") {
    fight();
    return;
  }
  resetScene();
  resetLog();
  addLine("kai", line.trim());
  addLine(BOT, "Type !fight @rin to start.");
});

export function seek(t: number | null): void {
  if (t === null) {
    resetScene();
    return;
  }
  stopLoop();
  resetLog();
  addLine("kai", "!fight @rin");
  picture.dataset.state = "duel";
  sentAt = performance.now() - (t + ACCEPT_S) * 1000;
  accepted = false;
  finished = false;
  rollShown = "";
  tick();
  if (!finished) frameId = requestAnimationFrame(tick);
}
