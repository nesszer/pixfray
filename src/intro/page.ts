// PixFray home page chrome without the 3D: shared helpers, the loader percentage and the sound toggle.
// It runs alone when WebGL2 is missing.
import { createSound } from "./sound.ts";

export const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T; // element type from the page HTML
export const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
export const small = matchMedia("(max-width: 760px)").matches;
export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const ease = (t: number) => t * t * (3 - 2 * t);
export const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
export const range = (x: number, a: number, b: number) => clamp01((x - a) / (b - a));
if (reduced) document.body.classList.add("no-motion");

export const loader = $("#loader"),
  pct = $("#loader-pct");

export function setProgress(f: number) {
  pct.textContent = Math.round(clamp01(f) * 100) + "%";
}

export function finishLoading(lifted: () => void) {
  setProgress(1);
  setTimeout(
    () => {
      lifted();
      loader.classList.add("is-done");
      document.body.classList.remove("is-loading");
    },
    reduced ? 0 : 350,
  );
}

export const sound = createSound();

export function setSound(on: boolean) {
  sound.setOn(on);
  const button = $("#sound");
  button.setAttribute("aria-pressed", String(on));
  $("#sound .sound-label").textContent = on ? "Sound on" : "Sound off";
  try {
    localStorage.setItem("pixfray-intro-sound", on ? "1" : "0");
  } catch {
    /* private mode */
  }
}

$("#sound").addEventListener("click", () => setSound(!sound.on));
