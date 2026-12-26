// Custom character uploader, served as /upload.js and mounted by the mod page (docs/CONTRACTS.md section 8). The
// stricter of the given limits and LIMITS applies; missing items or usage load from GET /api/assets/:channel.
// Frames (or one PNG, scaled to fit) are packed into one atlas in the browser, previewed, then posted to
// POST /api/assets/:channel, where the server checks every limit again.
import {
  LIMITS,
  ANIMATION_SLOTS,
  pngInfo,
  checkFrames,
  planAtlas,
  fitSingle,
  drawAtlas,
  uploadBody,
  formatBytes,
} from "./atlas.ts";
import type { AtlasPlan, Slot } from "./atlas.ts";
import { edgeLimited } from "./parse.ts";

type AttrValue = string | number | boolean | null | undefined | EventListener;
type Child = Node | string | number | false | null | undefined;
/** A PNG read from a file: an ImageBitmap, or a canvas when one PNG was scaled down to fit. */
type Picked = { name: string; w: number; h: number; image: ImageBitmap | HTMLCanvasElement };
type Usage = { count: number; limit?: number; bytes?: number };
type Item = { id: string; label?: string; bytes?: number };
type UploadContext = {
  channel?: string | undefined;
  usage?: Usage | null;
  limits?: { [key: string]: unknown } | null;
  items?: Item[] | null;
  refresh?: () => unknown;
};
type LimitKey = "maxFrames" | "frameSize" | "maxAtlasBytes" | "maxCharacters";
type UploadState = {
  mode: string;
  single: Picked | null;
  slots: Record<Slot, Picked[]>;
  readProblems: string[];
  plan: AtlasPlan | null;
  atlas: HTMLCanvasElement | null;
  blob: Blob | null;
  previewSlot: Slot;
  busy: boolean;
};

const SLOT_LABELS = { idle: "Idle", walk: "Walk", attack: "Attack", ko: "Knockout" };
const SLOT_HINTS = {
  idle: "Standing still.",
  walk: "Played while moving. Falls back to idle.",
  attack: "Played on strike and heavy. Without it the overlay flashes and shakes.",
  ko: "Played when knocked out. Without it the overlay fades the character.",
};

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: { [name: string]: AttrValue } = {},
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v as string; // as: callers pass the class as a string
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat())
    if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const naturalSort = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
const createCanvas = (w: number, h: number) => Object.assign(document.createElement("canvas"), { width: w, height: h });
const toBlob = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((ok, fail) =>
    canvas.toBlob((b) => (b ? ok(b) : fail(new Error("Could not encode the atlas as PNG"))), "image/png"),
  );
const toBase64 = (blob: Blob) =>
  new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => fail(r.error);
    r.readAsDataURL(blob);
  });

async function api(path: string, { method = "GET", body }: { method?: string; body?: unknown } = {}) {
  try {
    // as: an undefined body sends none; RequestInit under exactOptionalPropertyTypes only allows leaving it out
    const res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    } as RequestInit);
    const data = await res.json().catch(() => null);
    const edge = edgeLimited(res.status, res.headers.get("Content-Type"), res.headers.get("Retry-After"), data);
    if (edge) return { ok: false, status: 429, data: edge };
    return { ok: res.ok, status: res.status, data };
  } catch (error: any) {
    // any: whatever fetch threw; ?. reads its message when it has one
    return { ok: false, status: 0, data: { error: `Network error: ${error?.message || error}` } };
  }
}
const errorText = (r: Awaited<ReturnType<typeof api>>) =>
  (r.data && (r.data.error || r.data.reason)) || `HTTP ${r.status}`;

// Reads PNG files into {name, w, h, image}. Rejects anything whose bytes are not a PNG, whatever its extension.
async function readPngFiles(files: FileList | File[]) {
  const out: Picked[] = [],
    problems: string[] = [];
  for (const file of [...files].sort(naturalSort)) {
    const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
    const info = pngInfo(head);
    if (!info || (file.type && file.type !== "image/png")) {
      problems.push(`${file.name} is not a PNG file.`);
      continue;
    }
    try {
      out.push({ name: file.name, w: info.width, h: info.height, image: await createImageBitmap(file) });
    } catch {
      problems.push(`${file.name} couldn't be decoded as an image.`);
    }
  }
  return { frames: out, problems };
}

export async function mountUpload(root: Element, ctx: UploadContext = {}) {
  if (!document.querySelector("link[data-upload-css]")) {
    const href = new URL("./upload.css", import.meta.url).href;
    document.head.append(h("link", { rel: "stylesheet", href, "data-upload-css": true }));
  }
  const channel = ctx.channel;
  if (!channel) return null;
  const limits: Record<LimitKey, number> & Omit<typeof LIMITS, LimitKey> = { ...LIMITS };
  for (const k of ["maxFrames", "frameSize", "maxAtlasBytes", "maxCharacters"] satisfies LimitKey[])
    if (Number.isFinite(ctx.limits?.[k])) limits[k] = Math.min(limits[k], ctx.limits[k]);
  let usage = ctx.usage || null,
    items = Array.isArray(ctx.items) ? ctx.items : null;
  const state: UploadState = {
    mode: "frames",
    single: null,
    slots: { idle: [], walk: [], attack: [], ko: [] },
    readProblems: [],
    plan: null,
    atlas: null,
    blob: null,
    previewSlot: "walk",
    busy: false,
  };
  let raf = 0,
    destroyed = false,
    packRun = 0,
    packError = "";

  // ---- layout ----
  const nameInput = h("input", {
    id: "up-name",
    type: "text",
    maxlength: limits.maxLabel,
    required: true,
    autocomplete: "off",
    placeholder: "For example: Night Knight",
  });
  const fpsInput = h("input", {
    id: "up-fps",
    type: "number",
    min: 1,
    max: 30,
    step: 1,
    value: 8,
    inputmode: "numeric",
  });
  const modeSingle = h("input", { type: "radio", name: "up-mode", value: "single", id: "up-mode-single" });
  const modeFrames = h("input", {
    type: "radio",
    name: "up-mode",
    value: "frames",
    id: "up-mode-frames",
    checked: true,
  });
  const singleInput = h("input", { id: "up-single", type: "file", accept: "image/png" });
  const slotInputs = Object.fromEntries(
    ANIMATION_SLOTS.map((s) => [
      s,
      h("input", { id: `up-slot-${s}`, type: "file", accept: "image/png", multiple: true }),
    ]),
  );
  const slotCounts = Object.fromEntries(
    ANIMATION_SLOTS.map((s) => [s, h("span", { class: "upload-count small muted" })]),
  );
  const singleBox = h(
    "div",
    { class: "upload-field", hidden: true },
    h("label", { for: "up-single" }, "PNG image"),
    singleInput,
    h(
      "p",
      { class: "hint small muted" },
      `Larger images are scaled down to fit ${limits.frameSize} x ${limits.frameSize} px. The overlay moves the character and uses effects for attacks and knockouts.`,
    ),
  );
  const framesBox = h(
    "div",
    { class: "upload-slots" },
    ANIMATION_SLOTS.map((s) =>
      h(
        "div",
        { class: "upload-field" },
        h("label", { for: `up-slot-${s}` }, `${SLOT_LABELS[s]} frames`),
        slotInputs[s],
        slotCounts[s],
        h("p", { class: "hint small muted" }, SLOT_HINTS[s]),
      ),
    ),
  );
  const problemsBox = h("div", { class: "upload-problems", role: "alert" });
  const previewCanvas = h("canvas", {
    class: "upload-preview",
    width: 192,
    height: 192,
    role: "img",
    "aria-label": "Animated preview of the character",
  });
  const previewButtons = h("div", { class: "toolbar upload-anim", role: "group", "aria-label": "Preview animation" });
  const sheetBox = h("div", { class: "upload-sheet" });
  const stage = h(
    "div",
    { class: "upload-stage empty" },
    previewCanvas,
    h("p", { class: "upload-placeholder small muted", "aria-hidden": "true" }, "Your character plays here"),
  );
  const atlasInfo = h("p", { class: "small muted", id: "up-atlas-info" }, "Choose PNG files to see a preview.");
  const saveButton = h("button", { class: "btn", type: "button", disabled: true }, "Save character");
  const status = h("p", { class: "status", role: "status" });
  const usageLine = h("p", { class: "small muted upload-usage" });
  const deleteSelect = h("select", { id: "up-delete" });
  const deleteButton = h("button", { class: "btn btn-danger", type: "button" }, "Delete character");
  const deleteStatus = h("p", { class: "status", role: "status" });
  const deleteBox = h(
    "div",
    { class: "upload-delete" },
    h("label", { for: "up-delete" }, "Remove a custom character"),
    h("div", { class: "toolbar" }, deleteSelect, deleteButton),
    deleteStatus,
  );

  root.replaceChildren(
    h(
      "div",
      { class: "upload" },
      h("h3", {}, "Add a custom character"),
      usageLine,
      h(
        "div",
        { class: "upload-grid" },
        h(
          "form",
          { class: "controls form-stack upload-form", onsubmit: (e) => e.preventDefault() },
          h("div", { class: "upload-field" }, h("label", { for: "up-name" }, "Character name"), nameInput),
          h(
            "fieldset",
            { class: "upload-mode" },
            h("legend", {}, "Artwork"),
            h("label", { for: "up-mode-frames" }, modeFrames, " PNG frames per animation"),
            h("label", { for: "up-mode-single" }, modeSingle, " One PNG"),
          ),
          singleBox,
          framesBox,
          h("div", { class: "upload-field upload-fps" }, h("label", { for: "up-fps" }, "Frames per second"), fpsInput),
          h(
            "p",
            { class: "hint small muted" },
            `Limits: PNG only, ${limits.maxFrames} frames in total, ${limits.frameSize} x ${limits.frameSize} px per frame, ` +
              `${formatBytes(limits.maxAtlasBytes)} per atlas, ${limits.maxCharacters} characters per channel.`,
          ),
        ),
        h(
          "div",
          { class: "upload-side" },
          stage,
          previewButtons,
          atlasInfo,
          sheetBox,
          problemsBox,
          h("div", { class: "toolbar" }, saveButton),
          status,
        ),
      ),
      deleteBox,
    ),
  );

  // ---- state -> view ----
  // The usage line, the delete list and the problems, after the stored characters changed
  function renderItems() {
    usageLine.textContent = usage
      ? `${usage.count} of ${usage.limit || limits.maxCharacters} custom character slots used, ${formatBytes(usage.bytes || 0)} stored.`
      : "Checking free slots…";
    const list = items || [];
    deleteSelect.replaceChildren(
      ...(list.length
        ? list.map((x) => h("option", { value: x.id }, `${x.label || x.id} (${formatBytes(x.bytes || 0)})`))
        : [h("option", { value: "" }, "No custom characters")]),
    );
    deleteSelect.disabled = deleteButton.disabled = !list.length;
    deleteBox.hidden = !list.length; // nothing to remove yet
    renderProblems();
  }
  function groups(): Partial<Record<Slot, Picked[]>> {
    return state.mode !== "single" ? state.slots : state.single ? { idle: [state.single] } : {};
  }
  function problems() {
    const out = [...state.readProblems];
    if (packError) out.push(packError);
    const g = groups();
    if (state.mode === "single" && !state.single) out.push("Choose a PNG image.");
    if (state.mode === "frames") out.push(...checkFrames(g, limits));
    if (state.blob && state.blob.size > limits.maxAtlasBytes)
      out.push(
        `The packed atlas is ${formatBytes(state.blob.size)}; the limit is ${formatBytes(limits.maxAtlasBytes)}. Use fewer or smaller frames.`,
      );
    if (usage && usage.count >= (usage.limit || limits.maxCharacters))
      out.push(`All ${limits.maxCharacters} custom character slots are used. Delete one first.`);
    const fps = Number(fpsInput.value);
    if (!Number.isInteger(fps) || fps < 1 || fps > 30)
      out.push("Frames per second must be a whole number from 1 to 30.");
    return [...new Set(out)];
  }
  function renderProblems() {
    const list = problems();
    // Nothing chosen yet: the empty-form messages wait until the first file, and Save stays off meanwhile
    const g = groups(),
      started = state.readProblems.length > 0 || ANIMATION_SLOTS.some((s) => (g[s] || []).length);
    const shown = started
      ? list
      : list.filter((p) => p !== "Add at least one PNG frame." && p !== "Choose a PNG image.");
    problemsBox.replaceChildren();
    if (shown.length) problemsBox.append(h("ul", { class: "small" }, ...shown.map((p) => h("li", {}, p))));
    problemsBox.className = `upload-problems${shown.length ? " callout negative" : ""}`;
    saveButton.disabled = state.busy || !!list.length || !state.blob || !nameInput.value.trim();
  }
  function renderPreviewButtons() {
    const anims = state.plan?.animations || {};
    previewButtons.replaceChildren(
      ...ANIMATION_SLOTS.map((s) =>
        h(
          "button",
          {
            type: "button",
            class: "btn btn-small",
            "aria-pressed": String(state.previewSlot === s),
            onclick: () => {
              state.previewSlot = s;
              renderPreviewButtons();
            },
          },
          SLOT_LABELS[s] + (anims[s] || state.mode === "single" ? "" : " (effect)"),
        ),
      ),
    );
  }

  // Repack whenever inputs change.
  async function repack() {
    const run = ++packRun;
    packError = "";
    state.plan = state.atlas = state.blob = null;
    sheetBox.replaceChildren();
    const g = groups();
    const hasFrames = ANIMATION_SLOTS.some((s) => (g[s] || []).length);
    stage.classList.toggle("empty", !hasFrames);
    previewButtons.hidden = !hasFrames;
    if (!hasFrames || (state.mode === "frames" && checkFrames(g, limits).length)) {
      atlasInfo.textContent = hasFrames
        ? "Fix the problems below to see the packed atlas."
        : "Choose PNG files to see a preview.";
      renderPreviewButtons();
      renderProblems();
      return;
    }
    const plan = planAtlas(g);
    const images = Object.fromEntries(Object.entries(g).map(([s, list]) => [s, list.map((f) => f.image)]));
    const atlas = drawAtlas(plan, images, createCanvas);
    let blob: Blob;
    try {
      blob = await toBlob(atlas);
    } catch {
      // only the newest pack may report; an older failure must not show over it
      if (run === packRun) {
        packError = "Could not pack the pictures. Try fewer or smaller frames.";
        renderProblems();
      }
      return;
    }
    if (run !== packRun) return;
    Object.assign(state, { plan, atlas, blob });
    const count = plan.placements.length;
    atlasInfo.textContent = `Atlas ${plan.width} x ${plan.height} px, ${count} frame${count === 1 ? "" : "s"} of ${plan.cell.w} x ${plan.cell.h} px, ${formatBytes(blob.size)}.`;
    atlas.className = "upload-atlas";
    atlas.setAttribute("role", "img");
    atlas.setAttribute("aria-label", `Packed atlas, ${count} frames`);
    sheetBox.replaceChildren(atlas);
    renderPreviewButtons();
    renderProblems();
  }

  // Preview loop. Missing animations show the effect the overlay uses instead.
  function tick(now: number) {
    if (destroyed) return;
    if (!root.isConnected) return destroy();
    raf = requestAnimationFrame(tick);
    // a canvas element always has a 2D context
    const c = previewCanvas.getContext("2d")!,
      W = previewCanvas.width,
      H = previewCanvas.height;
    c.clearRect(0, 0, W, H);
    c.fillStyle = "rgba(127,127,127,0.25)";
    c.fillRect(0, H - 12, W, 1);
    const plan = state.plan;
    if (!plan || !state.atlas) return;
    const fps = Math.min(30, Math.max(1, Number(fpsInput.value) || 8));
    const slot = state.previewSlot,
      own = plan.animations[slot];
    const list = own || (slot === "walk" ? plan.frames : plan.animations.idle || plan.frames);
    // planAtlas fills animations and frames only with non-empty lists, so the index is in range
    const frame = list[Math.floor((now / 1000) * fps) % list.length]!;
    const scale = Math.min((H - 24) / frame.h, (W - 24) / frame.w, 3);
    const dw = Math.round(frame.w * scale),
      dh = Math.round(frame.h * scale);
    let x = (W - dw) / 2,
      y = H - 12 - dh,
      alpha = 1,
      flash = 0;
    const t = (now % 1200) / 1200;
    if (!own && slot === "walk") {
      x += Math.sin(t * Math.PI * 2) * 24;
      y -= Math.abs(Math.sin(t * Math.PI * 4)) * 6;
    }
    if (!own && slot === "idle" && state.mode === "single") y -= Math.abs(Math.sin(t * Math.PI * 2)) * 3;
    if (!own && slot === "attack") {
      x += t < 0.3 ? Math.sin(t * 60) * 6 : 0;
      flash = t < 0.3 ? 1 - t / 0.3 : 0;
    }
    if (!own && slot === "ko") alpha = Math.max(0.15, 1 - t);
    c.imageSmoothingEnabled = false;
    c.globalAlpha = alpha;
    c.drawImage(state.atlas, frame.x, frame.y, frame.w, frame.h, Math.round(x), Math.round(y), dw, dh);
    if (flash) {
      c.globalCompositeOperation = "source-atop";
      c.globalAlpha = flash * 0.8;
      c.fillStyle = "#ffffff";
      c.fillRect(0, 0, W, H);
      c.globalCompositeOperation = "source-over";
    }
    c.globalAlpha = 1;
  }

  // ---- events ----
  function setMode(mode: string) {
    state.mode = mode;
    singleBox.hidden = mode !== "single";
    framesBox.hidden = mode !== "frames";
    state.readProblems = [];
    repack();
  }
  modeSingle.addEventListener("change", () => modeSingle.checked && setMode("single"));
  modeFrames.addEventListener("change", () => modeFrames.checked && setMode("frames"));
  // Reading files takes time, and an older pick can finish after a newer one: only the newest pick of an input counts.
  let singlePick = 0;
  singleInput.addEventListener("change", async () => {
    const pick = ++singlePick;
    const { frames, problems: bad } = await readPngFiles(singleInput.files || []);
    if (pick !== singlePick) return;
    state.readProblems = bad;
    state.single = null;
    if (frames[0]) {
      const f = frames[0],
        fit = fitSingle(f.w, f.h, limits.frameSize);
      let image: ImageBitmap | HTMLCanvasElement = f.image;
      if (fit.scale < 1) {
        const c = createCanvas(fit.w, fit.h);
        const g = c.getContext("2d")!; // a new canvas element always has a 2D context
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = "high";
        g.drawImage(f.image, 0, 0, fit.w, fit.h);
        image = c;
      }
      state.single = { name: f.name, w: fit.w, h: fit.h, image };
      if (fit.scale < 1) setStatus(status, `${f.name} was scaled from ${f.w} x ${f.h} to ${fit.w} x ${fit.h} px.`, "");
    }
    repack();
  });
  // slotInputs and slotCounts hold an entry for every slot (built from ANIMATION_SLOTS above)
  for (const s of ANIMATION_SLOTS) {
    let slotPick = 0;
    slotInputs[s]!.addEventListener("change", async () => {
      const pick = ++slotPick;
      const { frames, problems: bad } = await readPngFiles(slotInputs[s]!.files || []);
      if (pick !== slotPick) return;
      state.slots[s] = frames;
      state.readProblems = state.readProblems
        .filter((p) => !p.startsWith(`[${s}] `))
        .concat(bad.map((p) => `[${s}] ${p}`));
      slotCounts[s]!.textContent = frames.length
        ? `${frames.length} file${frames.length === 1 ? "" : "s"}: ${frames.map((f) => f.name).join(", ")}`
        : "";
      repack();
    });
  }
  nameInput.addEventListener("input", renderProblems);
  fpsInput.addEventListener("input", renderProblems);

  saveButton.addEventListener("click", async () => {
    if (saveButton.disabled || !state.blob) return;
    state.busy = true;
    renderProblems();
    setStatus(status, "Saving…", "");
    try {
      // plan is set with blob in repack, and blob was checked above
      const body = uploadBody(state.plan!, {
        label: nameInput.value,
        fps: Number(fpsInput.value),
        mode: state.mode,
        atlas: await toBase64(state.blob),
      });
      const r = await api(`/api/assets/${encodeURIComponent(channel)}`, { method: "POST", body });
      if (!r.ok) {
        setStatus(status, `Not saved: ${errorText(r)}`, "error");
        return;
      }
      usage = r.data.usage || usage;
      items = [...(items || []), r.data.item];
      setStatus(status, `Saved "${r.data.item.label}". Viewers can pick it on the dashboard now.`, "ok");
      renderItems();
      await ctx.refresh?.();
    } catch (error: any) {
      // any: whatever was thrown; ?. reads its message when it has one
      setStatus(status, `Not saved: ${error?.message || error}`, "error");
    } finally {
      state.busy = false;
      renderProblems();
    }
  });

  deleteButton.addEventListener("click", async () => {
    const id = deleteSelect.value,
      item = (items || []).find((x) => x.id === id);
    if (!id || !confirm(`Delete "${item?.label || id}"? Viewers using it fall back to a default character.`)) return;
    deleteButton.disabled = true;
    const r = await api(`/api/assets/${encodeURIComponent(channel)}/${encodeURIComponent(id)}`, { method: "DELETE" });
    deleteButton.disabled = false;
    if (!r.ok) {
      setStatus(deleteStatus, `Not deleted: ${errorText(r)}`, "error");
      return;
    }
    usage = r.data.usage || usage;
    items = (items || []).filter((x) => x.id !== id);
    setStatus(deleteStatus, `Deleted "${item?.label || id}".`, "ok");
    renderItems();
    await ctx.refresh?.();
  });

  function destroy() {
    destroyed = true;
    cancelAnimationFrame(raf);
  }

  renderItems();
  renderPreviewButtons();
  raf = requestAnimationFrame(tick);
  if (!items || !usage) {
    const r = await api(`/api/assets/${encodeURIComponent(channel)}`);
    if (r.ok) {
      items = r.data.items || [];
      usage = r.data.usage || usage;
      renderItems();
    } else usageLine.textContent = `Couldn't load custom characters: ${errorText(r)}`;
  }
  return {
    destroy: () => {
      destroy();
      root.replaceChildren();
    },
  };
}

function setStatus(node: HTMLElement, message: string, kind: string) {
  node.textContent = message || "";
  node.className = `status${kind ? ` ${kind}` : ""}`;
}
