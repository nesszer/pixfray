// /play/ "Your own sprite": a picture becomes a pixel sprite in the browser (src/spritify.ts), optionally redrawn by
// Workers AI first, and is sent to the mods (server/sprites.ts). Once approved it is in the viewer's character list.
import { api, errorText, h, $, setStatus, CHANNEL } from "./ui.ts";
import { decodeFile, decodeBase64, encode, paint, REDRAW_MAX, shrink } from "./spritify.ts";
import type { Img } from "./spritify.ts";
import type { SpriteDone, SpriteJob } from "./sprite-worker.ts";
import type { TapDone, TapJob } from "./tap-worker.ts";

const box = $<HTMLFieldSetElement>("#sprite-maker"),
  canvas = $<HTMLCanvasElement>("#sprite-canvas"),
  status = $("#sprite-status"),
  fileInput = $<HTMLInputElement>("#sprite-file"),
  nameInput = $<HTMLInputElement>("#sprite-name"),
  bgInput = $<HTMLInputElement>("#sprite-bg"),
  aiBtn = $<HTMLButtonElement>("#sprite-ai"),
  plainBtn = $<HTMLButtonElement>("#sprite-plain"),
  sendBtn = $<HTMLButtonElement>("#sprite-send"),
  pick = $("#sprite-pick"),
  sourceCanvas = $<HTMLCanvasElement>("#sprite-source"),
  tapBtn = $<HTMLButtonElement>("#sprite-tap"),
  untapBtn = $<HTMLButtonElement>("#sprite-untap");
// the tap picture's largest side in canvas pixels, and the tap mark's radius
const PICK_MAX = 256,
  MARK = 6;
/** GET /api/sprite/:channel (server/sprites.ts), the fields read here. */
type SpriteInfo = {
  live?: { url: string; label: string } | null;
  pending?: { label: string; createdAt: number } | null;
  rejected?: { label: string } | null;
  submitsLeft?: number;
  ai: { available: boolean; left: number };
};
const s: {
  source: Img | null;
  redrawn: Img | null;
  sprite: Img | null;
  info: SpriteInfo | null;
  busy: boolean;
  // the viewer's tap (0-1 across the picture), the model's answer to it, and whether that answer is still coming
  tap: { x: number; y: number } | null;
  prob: Float32Array | null;
  tapping: boolean;
  onChange: () => void;
} = {
  source: null,
  redrawn: null,
  sprite: null,
  info: null,
  busy: false,
  tap: null,
  prob: null,
  tapping: false,
  onChange: () => {},
};

const base = "/api/sprite/" + CHANNEL;
const name = (file: File) =>
  file.name
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 24);

function render() {
  paint(canvas, s.sprite);
  $("#sprite-size").textContent = s.sprite ? s.sprite.width + " x " + s.sprite.height + " px" : "";
  const ai = s.info?.ai || { available: false, left: 0 };
  aiBtn.hidden = !ai.available;
  aiBtn.textContent = s.redrawn ? "Redraw again" : "Redraw with AI";
  aiBtn.disabled = s.busy || !s.source || ai.left <= 0;
  aiBtn.title = ai.left <= 0 ? "No AI redraws left today" : ai.left + " AI redraws left today";
  plainBtn.hidden = !s.redrawn;
  plainBtn.disabled = s.busy;
  bgInput.disabled = s.busy || Boolean(s.redrawn); // the AI draws on plain white, which always goes
  const left = s.info?.submitsLeft ?? 0;
  sendBtn.disabled = s.busy || !s.sprite || !nameInput.value.trim() || left <= 0;
  $("#sprite-note").textContent = s.info
    ? "(" + left + " sends left today" + (ai.available ? ", " + ai.left + " AI redraws" : "") + ")"
    : "";
  // tapping picks the subject in the viewer's own picture, so it shows only while the background is being removed
  // from that picture (not the AI's redraw)
  pick.hidden = !s.source || Boolean(s.redrawn) || !bgInput.checked;
  sourceCanvas.setAttribute("aria-busy", String(s.tapping));
  untapBtn.hidden = !s.tap;
}

// The viewer's picture on the tap canvas, with the tap marked by a ring in the accent color.
function drawSource() {
  if (!s.source) return;
  const img = shrink(s.source, PICK_MAX),
    ctx = sourceCanvas.getContext("2d") as CanvasRenderingContext2D; // a canvas only drawn in 2D always has one
  sourceCanvas.width = img.width;
  sourceCanvas.height = img.height;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  if (!s.tap) return;
  const css = getComputedStyle(sourceCanvas),
    x = s.tap.x * img.width,
    y = s.tap.y * img.height;
  ctx.lineWidth = 4;
  ctx.strokeStyle = css.getPropertyValue("--bg").trim();
  ctx.beginPath();
  ctx.arc(x, y, MARK, 0, 2 * Math.PI);
  ctx.stroke();
  ctx.lineWidth = 2;
  ctx.strokeStyle = css.getPropertyValue("--accent").trim();
  ctx.stroke();
}

// Finding the subject can take a second, so the sprite is built in a worker and the page stays responsive. A newer
// build replaces an older one still running: only the answer to the latest job is used.
const worker = new Worker(new URL("./sprite-worker.ts", import.meta.url), { type: "module" });
let job = 0;
worker.onmessage = ({ data }: MessageEvent<SpriteDone>) => {
  if (data.id !== job) return;
  s.busy = false;
  s.sprite = data.sprite;
  if (!s.sprite)
    setStatus(
      status,
      s.prob
        ? "Nothing was found where you tapped. Tap your subject again, or clear the tap."
        : "Nothing was left after removing the background. Untick Remove the background, or try another picture.",
      "warning",
    );
  render();
};
worker.onerror = () => {
  job++;
  s.busy = false;
  setStatus(status, "The sprite couldn't be made. Reload the page and try again.", "error");
  render();
};

function rebuild() {
  const from = s.redrawn || s.source,
    id = ++job;
  s.sprite = null;
  s.busy = Boolean(from);
  if (from) {
    const { width, height, data } = from,
      removeBg = Boolean(s.redrawn) || bgInput.checked,
      tap = !s.redrawn && removeBg && s.prob,
      msg: SpriteJob = { kind: "sprite", id, img: { width, height, data }, removeBg, ...(tap && { tap }) };
    worker.postMessage(msg);
  }
  render();
}

// Tap-to-select: the viewer taps their subject and a segmentation model (src/tap-worker.ts) cuts it out in place of
// the automatic cutout. The worker, and with it the model and its runtime (about 9 MB over the network), loads only at
// the first tap. A newer tap replaces an older one still running: only the answer to the latest is used.
let tapWorker: Worker | null = null,
  tapJob = 0,
  tapLoaded = false,
  tapTimer: ReturnType<typeof setTimeout> = 0; // a number in the browser, so 0 means none
const TAP_TIMEOUT_MS = 30000;
function clearTapTimer() {
  if (tapTimer) clearTimeout(tapTimer);
  tapTimer = 0;
}
function tapTool() {
  if (tapWorker) return tapWorker;
  const w = new Worker(new URL("./tap-worker.ts", import.meta.url), { type: "module" });
  tapLoaded = false;
  w.onmessage = ({ data }: MessageEvent<TapDone>) => {
    if (data.prob) {
      tapLoaded = true;
      clearTapTimer();
    }
    if (data.id !== tapJob) return;
    clearTapTimer();
    if (!data.prob) return tapFailed();
    s.prob = data.prob;
    s.tapping = false;
    setStatus(status, "Cut out what you tapped. Tap again to pick something else.", "ok");
    rebuild();
  };
  w.onerror = (e) => {
    e.preventDefault();
    tapFailed();
  };
  return (tapWorker = w);
}
// The tap tool couldn't load or run: back to the automatic cutout, and the next tap starts a fresh worker.
function tapFailed() {
  clearTapTimer();
  tapWorker?.terminate();
  tapWorker = null;
  tapLoaded = false;
  clearTap();
  setStatus(status, "The tap tool could not load. Your picture uses the automatic cutout.", "warning");
  rebuild();
}
function clearTap() {
  clearTapTimer();
  tapJob++;
  s.tap = s.prob = null;
  s.tapping = false;
  drawSource();
}
function tapAt(x: number, y: number) {
  if (!s.source || s.redrawn) return;
  const first = !tapLoaded,
    id = ++tapJob;
  job++; // a sprite still being built from the earlier cut is not shown
  s.tap = { x, y };
  s.prob = null;
  s.tapping = s.busy = true;
  drawSource();
  render();
  setStatus(
    status,
    first ? "Loading the tap tool. The first tap downloads about 9 MB…" : "Cutting out what you tapped…",
  );
  const { width, height, data } = s.source,
    msg: TapJob = { id, img: { width, height, data }, x, y };
  const w = tapTool();
  if (!tapLoaded) {
    // the first answer proves the runtime and model loaded; a hang gives up with the same fallback as a failure.
    // Counted from the first tap, so tapping again doesn't start the wait over.
    tapTimer ||= setTimeout(tapFailed, TAP_TIMEOUT_MS);
  }
  w.postMessage(msg);
}
sourceCanvas.addEventListener("click", (e) => {
  const r = sourceCanvas.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  tapAt(clamp((e.clientX - r.left) / r.width), clamp((e.clientY - r.top) / r.height));
});
// the keyboard path: the middle of the picture, where most subjects are
tapBtn.addEventListener("click", () => tapAt(0.5, 0.5));
untapBtn.addEventListener("click", () => {
  clearTap();
  setStatus(status, "");
  rebuild();
});

async function refresh() {
  const r = await api(base);
  if (!r.ok) {
    box.hidden = true;
    return;
  }
  s.info = r.data;
  box.hidden = false;
  const cur = $("#sprite-current"),
    { live, pending, rejected }: Partial<SpriteInfo> = s.info || {};
  const rows: HTMLElement[] = [];
  if (live) {
    const ask = "Remove " + live.label + "? You go back to the default character if you wear it.";
    rows.push(
      h("img", { class: "sprite-thumb", src: live.url, alt: live.label }),
      h(
        "p",
        { class: "small" },
        h("strong", {}, live.label),
        " is approved and in your character list (Channel originals).",
      ),
      h("button", { class: "btn btn-small btn-danger", type: "button", onclick: () => drop("live", ask) }, "Remove"),
    );
  }
  if (pending)
    rows.push(
      h("img", { class: "sprite-thumb", src: base + "/pending?t=" + pending.createdAt, alt: pending.label }),
      h("p", { class: "small" }, h("strong", {}, pending.label), " is waiting for a mod. Sending another replaces it."),
      h("button", { class: "btn btn-small", type: "button", onclick: () => drop("pending") }, "Withdraw"),
    );
  if (rejected)
    rows.push(
      h("p", { class: "small" }, "A mod turned down ", h("strong", {}, rejected.label), ". You can send another."),
    );
  cur.replaceChildren(...rows);
  cur.hidden = !rows.length;
  render();
}

async function drop(kind: string, ask?: string) {
  if (ask && !confirm(ask)) return;
  const r = await api(base + "/" + kind, { method: "DELETE" });
  setStatus(status, r.ok ? (kind === "live" ? "Sprite removed." : "Withdrawn.") : errorText(r), r.ok ? "ok" : "error");
  await refresh();
  if (kind === "live") s.onChange();
}

fileInput.addEventListener("change", async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  s.busy = true;
  render();
  setStatus(status, "Reading the picture…");
  try {
    s.source = await decodeFile(file);
    s.redrawn = null;
    if (!nameInput.value.trim()) nameInput.value = name(file);
    setStatus(status, "");
  } catch (error) {
    s.source = null;
    setStatus(status, (error as Error).message, "error"); // decodeFile throws only Errors
  }
  s.busy = false;
  clearTap(); // a new picture starts with the automatic cutout
  rebuild();
});
bgInput.addEventListener("change", () => {
  if (!bgInput.checked) clearTap();
  rebuild();
});
nameInput.addEventListener("input", render);
plainBtn.addEventListener("click", () => {
  s.redrawn = null;
  setStatus(status, "");
  rebuild();
});

aiBtn.addEventListener("click", async () => {
  if (!s.source) return;
  s.busy = true;
  render();
  setStatus(status, "Redrawing with AI. This takes about 10 seconds…");
  const image = await encode(shrink(s.source, REDRAW_MAX), "image/jpeg");
  const r = await api(base + "/redraw", { method: "POST", body: { image } });
  if (r.ok) {
    try {
      s.redrawn = await decodeBase64(r.data.image);
      clearTap(); // the redraw is cut out automatically; going back to the picture starts untapped
      s.info!.ai.left = r.data.left; // the AI button is enabled only after refresh() stored the info
      setStatus(status, "Redrawn. Send it, redraw again, or use your picture.", "ok");
    } catch {
      setStatus(status, "The AI's picture couldn't be opened. Try again.", "error");
    }
  } else {
    // s.info!: the AI button is enabled only after refresh() stored the info
    if (["ai_daily_limit", "ai_channel_limit", "ai_site_limit"].includes(r.data?.reason)) s.info!.ai.left = 0;
    setStatus(status, errorText(r), "error");
  }
  s.busy = false;
  rebuild();
});

sendBtn.addEventListener("click", async () => {
  if (!s.sprite) return;
  s.busy = true;
  render();
  const r = await api(base, {
    method: "POST",
    body: { label: nameInput.value.trim(), image: await encode(s.sprite), ai: Boolean(s.redrawn) },
  });
  s.busy = false;
  if (!r.ok) {
    setStatus(status, errorText(r), "error");
    render();
    return;
  }
  setStatus(status, "Sent. A mod will check it; it shows in your character list once approved.", "ok");
  s.source = s.redrawn = s.sprite = null;
  clearTap();
  fileInput.value = "";
  nameInput.value = "";
  await refresh();
});

// Shown to signed-in viewers on a channel that's on. onChange runs when the approved sprite goes away, so the page
// can reload the character list.
export function initSpriteMaker({ onChange }: { onChange?: () => void } = {}) {
  s.onChange = onChange || s.onChange;
  return refresh();
}
