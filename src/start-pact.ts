// The /start?confirm=1 pact: a short chat with the bot, three torches, and the hold-to-seal wax seal.
// Every piece of text goes in as textContent, because the channel name comes from Twitch.
const SVG_NS = "http://www.w3.org/2000/svg";
const SEAL_PATH = "M2 2h6v6H2zM12 2h6v6h-6zM7 7h6v6H7zM2 12h6v6H2zM12 12h6v6h-6z";
const WAX_EDGE_PATH =
  "M50 2C58 2 64 6 71 7C79 8 86 14 89 22C92 30 97 35 97 44C97 53 94 60 93 68C92 77 85 84 77 88C69 92 63 97 54 97C45 97 38 93 30 92C21 91 13 85 10 77C7 69 3 62 3 53C3 44 6 37 7 29C8 20 15 13 23 10C31 7 41 2 50 2Z";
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
  platform?: "twitch" | "kick";
  onClash: () => void;
  onTorch?: (lit: 0 | 1 | 2 | 3) => void;
  onSealFail?: () => void;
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

function svg(
  tag: "svg" | "path" | "g" | "circle" | "defs" | "radialGradient" | "stop",
  attrs: Record<string, string>,
): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

export function mountPact(opts: PactOptions): () => void {
  const { displayName, known, waiting, bot, calm, platform = "twitch" } = opts;
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let raf = 0;
  let pending: { span: HTMLElement; text: string } | null = null;
  let step = 0;
  let stamping = false;
  let cancelling = false;
  let next: HTMLButtonElement | null = null;
  let seal: HTMLButtonElement | null = null;
  let dropHold: (() => void) | null = null;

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
    "One rule: keep it clean. No hateful or stolen art, and " +
      (platform === "kick" ? "Kick" : "Twitch") +
      "'s rules still count.",
    waiting
      ? "All three torches are lit. Hold the seal to check on your channel."
      : known
        ? "All three torches are lit. Hold the seal to open Stream setup."
        : "All three torches are lit. Hold the seal to open your arena.",
  ];
  const nextLabels = ["Yes, that's my channel", "Got it", "Sounds good", "Deal"];

  const pact = el("div", "pact");
  const head = el("div", "pact-head");
  const channel = el("h1", "pact-channel", `${displayName}'s arena`);
  const torchesBox = el("ol", "pact-torches");
  torchesBox.setAttribute("aria-label", "Arena torches: 0 of 3 lit");
  const torches = TORCH_LABELS.map((label) => {
    const torch = el("li", "pact-torch");
    torch.dataset.lit = "false";
    const pip = el("span", "pact-pip");
    pip.setAttribute("aria-hidden", "true");
    const status = el("span", "sr-only", ", not lit");
    torch.append(pip, el("span", "", label), status);
    torchesBox.append(torch);
    return { torch, status };
  });
  head.append(channel, torchesBox);

  const log = el("div", "pact-log");
  log.setAttribute("role", "log");
  log.setAttribute("aria-live", "polite");
  const syncLogFade = () => log.classList.toggle("is-scrolled", log.scrollTop > 0);
  const scrollLog = () => {
    log.scrollTop = log.scrollHeight;
    syncLogFade();
  };
  log.addEventListener("scroll", syncLogFade, { signal });
  const foot = el("div", "pact-foot");
  pact.append(head, log, foot);
  opts.host.append(pact);

  const line = (label: string, tone: "bot" | "you", text: string) => {
    const p = el("p");
    p.append(el("b", "n-" + tone, label), " " + text);
    log.append(p);
    scrollLog();
    return p;
  };
  const finishPending = () => {
    if (!pending) return;
    clearTimeout(timer);
    const { span, text } = pending;
    pending = null;
    span.replaceWith(document.createTextNode(text));
    scrollLog();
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
    scrollLog();
    pending = { span: dots, text };
    timer = setTimeout(() => {
      if (pending?.span === dots) finishPending();
    }, 350);
  };
  log.addEventListener("click", finishPending, { signal });

  const other = el("button", "btn pact-other", "Use another account");
  other.type = "button";
  other.addEventListener(
    "click",
    () => {
      if (cancelling) return;
      cancelling = true;
      if (next) next.disabled = true;
      if (seal) seal.disabled = true;
      dropHold?.();
      const restore = () => {
        if (!pact.isConnected) return;
        cancelling = false;
        if (next) next.disabled = false;
        if (seal) seal.disabled = false;
      };
      void opts.onCancel(other).then(restore, restore);
    },
    { signal },
  );

  const blockRepeat = (e: KeyboardEvent) => {
    if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault();
  };
  const renderFoot = () => {
    if (step < 4) {
      next = el("button", "btn btn-primary", nextLabels[step] ?? "");
      next.type = "button";
      next.id = "pact-next";
      next.addEventListener("keydown", blockRepeat, { signal });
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
      const torch = torches[step - 1],
        lit = step === 1 ? 1 : step === 2 ? 2 : 3;
      if (torch) {
        torch.torch.dataset.lit = "true";
        torch.status.textContent = ", lit";
        torchesBox.setAttribute("aria-label", `Arena torches: ${lit} of 3 lit`);
        opts.onTorch?.(lit);
      }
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

  const renderSeal = () => {
    const row = el("div", "pact-seal-row");
    seal = el("button", "pact-seal");
    seal.type = "button";
    seal.id = "pact-seal";
    seal.setAttribute("aria-label", "Hold to seal: agree to the Terms and Privacy page");
    const wax = el("span", "pact-seal-wax");
    const blob = svg("svg", { class: "pact-seal-blob", viewBox: "0 0 100 100", "aria-hidden": "true" });
    const defs = svg("defs", {});
    const grad = svg("radialGradient", { id: "pact-wax-grad", cx: "36%", cy: "30%", r: "72%" });
    grad.append(
      svg("stop", { offset: "0%", class: "pact-wax-stop-hi" }),
      svg("stop", { offset: "58%", class: "pact-wax-stop-mid" }),
      svg("stop", { offset: "100%", class: "pact-wax-stop-deep" }),
    );
    defs.append(grad);
    const marks = svg("g", { transform: "translate(28 28) scale(2.2)" });
    marks.append(
      svg("path", { class: "pact-seal-mark-shadow", transform: "translate(0 0.7)", d: SEAL_PATH }),
      svg("path", { class: "pact-seal-mark", d: SEAL_PATH }),
    );
    blob.append(
      defs,
      svg("path", { class: "pact-wax-edge", d: WAX_EDGE_PATH }),
      svg("circle", { class: "pact-wax-dish", cx: "50", cy: "50", r: "31" }),
      svg("circle", { class: "pact-wax-rim-outer", cx: "50", cy: "50", r: "34" }),
      svg("circle", { class: "pact-wax-rim-inner", cx: "50", cy: "50", r: "32.2" }),
      marks,
    );
    wax.append(blob);
    const embers = el("span", "pact-embers");
    embers.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 8; i += 1) embers.append(el("i"));
    seal.append(wax, embers);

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
      button.classList.remove("is-holding");
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };
    const resetHold = () => {
      stopHold();
      setP(0);
    };
    dropHold = () => {
      resetHold();
      statusEl.textContent = "";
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
        opts.onSealFail?.();
      });
    };
    const startHold = (at: number) => {
      stopHold();
      button.classList.add("is-holding");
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

    button.addEventListener("keydown", blockRepeat, { signal });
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
    dropHold = null;
    pact.remove();
  };
}
