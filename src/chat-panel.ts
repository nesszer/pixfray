// One chat panel, as on the home page: lines, and the "type a message first" hint. The pages own what a line means.
// Text only ever goes in as textContent, because viewers type it.
const HINT_MS = 2600;
// The log keeps only the newest lines: older ones are dropped so a long-open panel stays small and cheap to lay out.
const MAX_LINES = 200;

export interface ChatLine {
  who: string; // the name before the colon; "" for a plain line
  text: string;
  tone?: "you" | "kai" | "rin" | "bot"; // the name's color (.n-* in dashboard.css)
}
export interface ChatPanel {
  add: (line: ChatLine) => HTMLParagraphElement;
  bot: (text: string) => HTMLParagraphElement; // a line from the bot, named by the log's data-bot
  clear: () => void;
  flashHint: () => void;
  hideHint: () => void;
}

export function chatPanel(log: HTMLElement, hint: HTMLElement): ChatPanel {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let scrollFrame: number | undefined;
  const hideHint = () => {
    clearTimeout(timer);
    hint.hidden = true;
  };
  // One scroll to the bottom per frame at most: reading scrollHeight forces a layout of the whole log, so doing it
  // per line made a burst of adds O(n^2). Hidden pages and detached logs skip it; clear cancels a pending one.
  const scrollToBottom = () => {
    if (scrollFrame !== undefined) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = undefined;
      if (document.hidden || !log.isConnected) return;
      log.scrollTop = log.scrollHeight;
    });
  };
  const add = ({ who, text, tone = "bot" }: ChatLine) => {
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
    while (log.childElementCount > MAX_LINES) log.firstElementChild?.remove();
    scrollToBottom();
    return p;
  };
  return {
    add,
    bot: (text) => add({ who: log.dataset.bot ?? "", text }),
    clear: () => {
      if (scrollFrame !== undefined) {
        cancelAnimationFrame(scrollFrame);
        scrollFrame = undefined;
      }
      log.replaceChildren();
    },
    flashHint() {
      hint.hidden = false;
      clearTimeout(timer);
      timer = setTimeout(hideHint, HINT_MS);
    },
    hideHint,
  };
}
