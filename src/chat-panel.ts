// One chat panel, as on the home page: lines, and the "type a message first" hint. The pages own what a line means.
// Text only ever goes in as textContent, because viewers type it.
const HINT_MS = 2600;

export interface ChatLine {
  who: string; // the name before the colon; "" for a plain line
  text: string;
  tone?: "you" | "kai" | "rin" | "bot"; // the name's color (.n-* in dashboard.css)
}
export interface ChatPanel {
  add: (line: ChatLine) => HTMLParagraphElement;
  clear: () => void;
  flashHint: () => void;
  hideHint: () => void;
}

export function chatPanel(log: HTMLElement, hint: HTMLElement): ChatPanel {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hideHint = () => {
    clearTimeout(timer);
    hint.hidden = true;
  };
  return {
    add({ who, text, tone = "bot" }) {
      const p = document.createElement("p");
      if (who) {
        const b = document.createElement("b");
        b.className = "n-" + tone;
        b.textContent = who + ":";
        p.append(b, " " + text);
      } else {
        p.className = "x-sys";
        p.textContent = text;
      }
      log.append(p);
      log.scrollTop = log.scrollHeight;
      return p;
    },
    clear: () => log.replaceChildren(),
    flashHint() {
      hint.hidden = false;
      clearTimeout(timer);
      timer = setTimeout(hideHint, HINT_MS);
    },
    hideHint,
  };
}
