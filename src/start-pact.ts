// The /start?confirm=1 pact: a short chat with the bot, three torches, and the hold-to-seal wax seal.
// Every piece of text goes in as textContent, because the channel name comes from Twitch.
const SVG_NS = "http://www.w3.org/2000/svg";
const FLAME_OUTER = "M17 1c3 9 13 14 13 27a13 13 0 0 1-26 0C4 20 10 18 11 10c4 3 5 6 5 9 2-5 2-11 1-18z";
const FLAME_INNER = "M17 20c2 6 7 8 7 14a7 7 0 0 1-14 0c0-5 5-7 7-14z";
const SEAL_PATH = "M2 2h6v6H2zM12 2h6v6h-6zM7 7h6v6H7zM2 12h6v6H2zM12 12h6v6h-6z";
const TORCH_LABELS = ["Chat", "Control", "Clean"];
const HOLD_MS = 700;
const BOT_LABEL = "PixFray:";

export interface PactOptions {
  host: HTMLElement;
  displayName: string;
  known: boolean;
  waiting: boolean;
  bot: boolean;
  calm: boolean;
  onClash: () => void;
  onSeal: () => Promise<"ok" | "reload" | { error: string }>;
  onCancel: (btn: HTMLButtonElement) => Promise<void>;
  onLayout: () => void;
}

export type PactResult = "ok" | "reload" | { error: string };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function svg(tag: "svg" | "path", attrs: Record<string, string>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

export function mountPact(opts: PactOptions): () => void {
  const { displayName, known, waiting, bot, calm } = opts;
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let raf = 0;
  let pending: { span: HTMLElement; text: string } | null = null;
  let step = 0;
  let stamping = false;

  const script: string[] = [
    waiting
      ? `${displayName} is waiting for approval. Is this the channel you stream on?`
      : known
        ? `${displayName} is already on PixFray. Is this the channel you stream on?`
        : `Ready to open ${displayName}'s arena. Is this the channel you stream on?`,
    bot
      ? "I'll join your chat and answer commands. I don't keep messages, except what people send with !feedback."
      : "PixFray reads commands in your chat and doesn't keep messages, except what people send with !feedback.",
    "You stay in charge. Pause duels or turn PixFray off at any time.",
    "One rule: keep it clean. No hateful or stolen art, and Twitch's rules still count.",
    waiting
      ? "All three torches are lit. Hold the seal to check on your channel."
      : known
        ? "All three torches are lit. Hold the seal to open Stream setup."
        : "All three torches are lit. Hold the seal to open your arena.",
  ];
  const nextLabels = ["Yes, that's my channel", "Got it", "Sounds good", "Deal"];

  const pact = el("div", "pact");
  const head = el("div", "pact-head");
  const channel = el("div", "pact-channel", `${displayName}'s arena`);
  const torchesBox = el("div", "pact-torches");
  const torches: HTMLElement[] = TORCH_LABELS.map((label) => {
    const torch = el("div", "pact-torch");
    torch.dataset.lit = "false";
    const flame = svg("svg", { viewBox: "0 0 34 46", "aria-hidden": "true" });
    flame.append(svg("path", { d: FLAME_OUTER }), svg("path", { d: FLAME_INNER }));
    torch.append(flame, el("span", "", label));
    torchesBox.append(torch);
    return torch;
  });
  head.append(channel, torchesBox);

  const log = el("div", "pact-log");
  log.setAttribute("role", "log");
  log.setAttribute("aria-live", "polite");
  const foot = el("div", "pact-foot");
  pact.append(head, log, foot);
  opts.host.append(pact);

  const line = (label: string, tone: "bot" | "you", text: string) => {
    const p = el("p");
    p.append(el("b", "n-" + tone, label), " " + text);
    log.append(p);
    log.scrollTop = log.scrollHeight;
    return p;
  };
  const finishPending = () => {
    if (!pending) return;
    clearTimeout(timer);
    const { span, text } = pending;
    pending = null;
    span.replaceWith(document.createTextNode(text));
    log.scrollTop = log.scrollHeight;
  };
  const sayBot = (text: string) => {
    finishPending();
    if (calm) {
      line(BOT_LABEL, "bot", text);
      return;
    }
    const p = el("p");
    const dots = el("span", "pact-dots", "...");
    dots.setAttribute("aria-hidden", "true");
    p.append(el("b", "n-bot", BOT_LABEL), " ", dots);
    log.append(p);
    log.scrollTop = log.scrollHeight;
    pending = { span: dots, text };
    timer = setTimeout(() => {
      if (pending?.span === dots) finishPending();
    }, 350);
  };
  log.addEventListener("click", finishPending, { signal });

  const other = el("button", "btn", "Use another account");
  other.type = "button";
  other.addEventListener("click", () => void opts.onCancel(other), { signal });

  let next: HTMLButtonElement | null = null;
  const renderFoot = () => {
    if (step < 4) {
      next = el("button", "btn btn-primary", nextLabels[step] ?? "");
      next.type = "button";
      next.id = "pact-next";
      next.addEventListener(
        "click",
        () => {
          finishPending();
          advance();
        },
        { signal },
      );
      foot.replaceChildren(next, other);
    } else {
      next = null;
      renderSeal();
    }
  };

  const advance = () => {
    if (step > 3) return;
    line(displayName + ":", "you", nextLabels[step] ?? "");
    if (step >= 1) {
      const torch = torches[step - 1];
      if (torch) torch.dataset.lit = "true";
    }
    step += 1;
    sayBot(script[step] ?? "");
    renderFoot();
    if (step === 4) {
      pact.querySelector<HTMLButtonElement>("#pact-seal")?.focus({ preventScroll: true });
    } else {
      next?.focus({ preventScroll: true });
    }
  };

  const setP = (value: number) => seal?.style.setProperty("--p", String(value));

  let seal: HTMLButtonElement | null = null;
  const renderSeal = () => {
    const row = el("div", "pact-seal-row");
    seal = el("button", "pact-seal");
    seal.type = "button";
    seal.id = "pact-seal";
    seal.setAttribute("aria-label", "Hold to seal: agree to the Terms and Privacy page");
    const disc = el("span");
    const mark = svg("svg", { viewBox: "0 0 20 20", "aria-hidden": "true" });
    mark.append(svg("path", { d: SEAL_PATH }));
    disc.append(mark);
    seal.append(disc);

    const copy = el("div", "pact-seal-copy");
    const title = el("p", "pact-seal-title", "Hold to seal");
    title.id = "pact-seal-title";
    const legal = el("p", "pact-legal");
    legal.append(
      "Sealing means you agree to the ",
      el("a", "", "Terms"),
      " and have read the ",
      el("a", "", "Privacy page"),
      ".",
    );
    const links = legal.querySelectorAll("a");
    const termsLink = links[0];
    const privacyLink = links[1];
    if (termsLink && privacyLink) {
      termsLink.href = "/terms/";
      termsLink.target = "_blank";
      termsLink.rel = "noopener";
      privacyLink.href = "/privacy/";
      privacyLink.target = "_blank";
      privacyLink.rel = "noopener";
    }
    const status = el("p", "pact-seal-status");
    status.id = "pact-seal-status";
    status.setAttribute("role", "status");
    copy.append(title, legal, status);
    row.append(seal, copy);
    foot.replaceChildren(row, other);
    opts.onLayout();

    const statusEl = status;
    const titleEl = title;
    const button = seal;

    const stopHold = () => {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };
    const resetHold = () => {
      stopHold();
      setP(0);
    };
    const stamp = () => {
      if (stamping || button.disabled) return;
      stamping = true;
      stopHold();
      setP(100);
      button.classList.add("is-stamped");
      titleEl.textContent = "Sealing…";
      statusEl.textContent = "";
      button.disabled = true;
      other.disabled = true;
      opts.onClash();
      void opts.onSeal().then((result) => {
        if (result === "ok" || result === "reload") return;
        stamping = false;
        button.disabled = false;
        other.disabled = false;
        button.classList.remove("is-stamped");
        setP(0);
        titleEl.textContent = "Hold to seal again";
      });
    };
    const startHold = (at: number) => {
      stopHold();
      setP(0);
      const tick = (now: number) => {
        const p = Math.min(100, ((now - at) / HOLD_MS) * 100);
        setP(p);
        if (p >= 100) {
          raf = 0;
          stamp();
          return;
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    };

    button.addEventListener(
      "pointerdown",
      (e) => {
        if (e.button !== 0 || button.disabled) return;
        e.preventDefault();
        button.focus({ preventScroll: true });
        statusEl.textContent = "";
        startHold(performance.now());
      },
      { signal },
    );
    const release = () => {
      if (!raf) return;
      resetHold();
      if (!button.disabled) {
        statusEl.textContent = "Keep holding the seal to agree.";
        opts.onLayout();
      }
    };
    window.addEventListener("pointerup", release, { signal });
    window.addEventListener("pointercancel", release, { signal });
    window.addEventListener("blur", release, { signal });
    button.addEventListener(
      "pointerleave",
      (e) => {
        if (e.pointerType === "mouse") release();
      },
      { signal },
    );
    button.addEventListener("contextmenu", (e) => e.preventDefault(), { signal });
    button.addEventListener(
      "click",
      (e) => {
        if (e.detail !== 0) return; // mouse and touch clicks need the hold; keyboard and screen readers stamp at once
        stamp();
      },
      { signal },
    );
  };

  sayBot(script[0] ?? "");
  renderFoot();

  return () => {
    controller.abort();
    clearTimeout(timer);
    if (raf) cancelAnimationFrame(raf);
    pending = null;
    pact.remove();
  };
}
