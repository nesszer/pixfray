// Cloudflare Turnstile (server/turnstile.ts): the optional bot check above the sign-in button. Shared by the home page
// (src/start.ts) and the onboarding document (src/start-onboarding.ts). Each sign-in link carries the token as
// ?turnstile=; until the check passes, a sign-in link says so instead of leaving. A token is good for one sign-in and
// 5 minutes, so an expired one blocks the links again until Turnstile renews it.
import { h } from "./ui.ts";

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

const SIGN_IN_LINKS = 'a[href^="/auth/login?"], a[href^="/auth/kick/login?"]';
const synced = new WeakMap<HTMLElement, () => void>();

/** Re-applies the current Turnstile token to sign-in links added after the check was solved. */
export function syncTurnstileLinks(actionsEl: HTMLElement) {
  synced.get(actionsEl)?.();
}

/** Mounts the Turnstile check before `actionsEl`, returning a cleanup that removes the widget and its listeners. */
export function mountTurnstile(actionsEl: HTMLElement, sitekey: string, onHint?: () => void): () => void {
  let token = "",
    disposed = false;
  const controller = new AbortController(),
    box = h("div", { class: "signup-check" }),
    hint = h("p", { class: "hint", hidden: true });
  actionsEl.before(box, hint);
  const update = (next: string) => {
    token = next;
    for (const a of document.querySelectorAll<HTMLAnchorElement>(SIGN_IN_LINKS)) {
      const url = new URL(a.href);
      if (token) url.searchParams.set("turnstile", token);
      else url.searchParams.delete("turnstile");
      a.href = url.pathname + url.search;
    }
    if (token) hint.hidden = true;
  };
  synced.set(actionsEl, () => update(token));
  document.addEventListener(
    "click",
    (e) => {
      // a click lands on an element; closest() finds the sign-in link it is in, if any
      const a = (e.target as Element | null)?.closest?.(SIGN_IN_LINKS);
      if (!a || token) return;
      e.preventDefault();
      hint.textContent = document.querySelector('a[href^="/auth/kick/login?"]')
        ? "Finish the check above, then sign in."
        : "Finish the check above, then sign in with Twitch.";
      hint.hidden = false;
      onHint?.();
    },
    { signal: controller.signal },
  );
  const script = h("script", { src: "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" });
  script.addEventListener("load", () => {
    if (disposed) return;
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
    if (disposed) return;
    hint.textContent =
      "The check that you're not a bot didn't load. Reload the page, or allow challenges.cloudflare.com in your blocker.";
    hint.hidden = false;
  });
  document.head.append(script);
  return () => {
    disposed = true;
    synced.delete(actionsEl);
    controller.abort();
    box.remove();
    hint.remove();
    script.remove();
  };
}
