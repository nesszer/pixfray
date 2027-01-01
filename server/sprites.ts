// Viewer sprites: any signed-in viewer turns an image into a pixel sprite on /play/ (src/spritify.ts does the
// pixelating in the browser, and the optional AI redraw runs on Workers AI here). A sprite waits for a moderator on
// /admin/; once approved it joins the channel catalog (ids "v-...", with `owner`), only its uploader can wear it, and
// it goes on their saved fighter. A viewer has at most one approved sprite and one waiting.
//
// Viewer, signed in (route "sprite"):
//   GET    /api/sprite/:channel          -> {live, pending, rejected, limits, ai:{available, left}}
//   GET    /api/sprite/:channel/pending  -> the viewer's own waiting PNG
//   POST   /api/sprite/:channel          {label, image:"<base64 PNG>", ai?:bool} -> 201 {ok, pending}
//   POST   /api/sprite/:channel/redraw   {image:"<base64 PNG or JPEG, under 512 px a side>"} -> {ok, image:"<base64>", left}
//   DELETE /api/sprite/:channel/pending  withdraw the waiting sprite; /live removes the approved one
// Moderators (route "sprites", canManage):
//   GET    /api/sprites/:channel         -> {pending:[Row], live:[Row], limits}
//   GET    /api/sprites/:channel/:id     -> that sprite's PNG, waiting or approved
//   POST   /api/sprites/:channel/:id     {action:"approve"|"reject"|"remove"} -> {ok, id, status}
// Test site only (DEV_TOOLS_TOKEN, server/worker.ts devtoolsRoute): seedDevSprite and removeDevSprites give a devtools
// bot (testbot_a to testbot_d) an approved sprite through the same checks and approval, for visual tests.
// Approved PNGs are public at /api/assets/:channel/:id (server/uploads.ts forwards v- ids to the room).
import { readPng, slugId } from "./uploads.ts";
import { keptRows, queryTag, writeTransaction } from "./room-kept.ts";
import { accountAiLimit, siteAiLimit } from "./ratelimit.ts";
import { aiFailedLimit, aiLeft, refundAi, takeAi, usage } from "./sprite-ai.ts";
import { bodyOr, fromBase64, json, png, postJson, refuse as fail } from "./http.ts";
import {
  isObject,
  parseRedraw,
  parseRoomSpriteAi,
  parseRoomSpriteReview,
  parseRoomSpriteSubmit,
  parseSpriteReview,
  parseSpriteSubmit,
} from "./parse.ts";
import type { PngSize } from "./uploads.ts";
import type { OrRefusal, PetsContext } from "./pets.ts";
import type { Env } from "./env.ts";
import type { JsonObject, SpriteAction, SpriteSubmit } from "./parse.ts";

/** A refused image or sprite: the HTTP status and the reason the page shows. */
export type SpriteRefusal = {
  status: number;
  reason: "invalid_label" | "invalid_image" | "image_too_large" | "not_png" | "image_dimensions";
  error: string;
};
/** A checked sprite submission (validateSprite). */
export type SpriteUpload = {
  label: string;
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
  ai: boolean;
  walk?: Uint8Array<ArrayBuffer>;
};
/** A checked redraw input (validateRedrawImage). */
export type RedrawImage = { bytes: Uint8Array<ArrayBuffer>; type: "image/jpeg" | "image/png" };
/** The Worker's request context for /api/sprite and /api/sprites (server/worker.ts). */
export type SpritesContext = Omit<PetsContext, "user"> & {
  user: { id: string; login: string; displayName?: string } | null | undefined;
};
/** A viewer_sprites row as SELECT ${ROW} reads it. */
type SpriteDbRow = {
  id: string;
  userId: string;
  username: string;
  displayName: string;
  label: string;
  status: string;
  bytes: number;
  width: number;
  height: number;
  ai: number;
  createdAt: number;
  reviewedBy: string;
  reviewedAt: number;
  hasWalk: number;
  walkOk: number;
};
/** A sprite as the room answers it (and passes to hooks.approved): ai, hasWalk and walkOk as booleans. */
export type SpriteRow = Omit<SpriteDbRow, "ai" | "hasWalk" | "walkOk"> & {
  ai: boolean;
  hasWalk: boolean;
  walkOk: boolean;
};
/** channel.ts callbacks: approved puts the sprite on the fighter, removed takes it off. */
export type SpriteHooks = {
  /** true when the sprite is now on the uploader's saved fighter (a viewer with no saved fighter has none). */
  approved?: (row: SpriteRow, previousLiveId: string) => boolean;
  removed?: (id: string, userId: string) => void;
};
/** A live viewer_sprites row as spriteCatalog selects it. */
type CatalogRow = {
  id: string;
  user_id: string;
  display_name: string;
  label: string;
  width: number;
  height: number;
  walkOk: number;
};

export const SPRITE_ID = /^v-[a-z0-9-]{1,48}$/;
export const SPRITE_LIMITS = Object.freeze({
  maxSide: 128,
  maxBytes: 65_536,
  walkMaxBytes: 65_536,
  maxLabel: 24,
  maxPending: 40, // waiting sprites per channel
  maxLive: 300, // approved sprites per channel (each one is a catalog entry the overlay loads)
  submitsPerDay: 6, // per viewer per channel, UTC day
  aiPerDay: 3, // AI redraws per viewer per channel, UTC day
  aiChannelPerDay: 60, // AI redraws per channel, UTC day (about 1,900 of the 10,000 free daily neurons)
  aiMaxSide: 511,
  aiMaxBytes: 786_432,
});
export const WALK_FRAMES = 4,
  WALK_PAD = 64,
  WALK_SUFFIX = "_walk";
export const AI_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
export const AI_PROMPT =
  "Redraw the main subject of image 0 as a single full-body 16-bit pixel art game character sprite, " +
  "facing right, standing, chunky pixels, bold dark outline, limited color palette, centered, plain flat white background, " +
  "no text, no shadow, no scenery.";
/** A still-only sprite submission's body limit: the base64 of a 64 KB PNG plus the other fields. */
export const STILL_BODY_LIMIT = Math.ceil(SPRITE_LIMITS.maxBytes / 3) * 4 + 2_000;
/** A sprite submission's body limit: the base64 of a 64 KB PNG and a 64 KB walk PNG plus the other fields. */
const BODY_LIMIT = (Math.ceil(SPRITE_LIMITS.maxBytes / 3) + Math.ceil(SPRITE_LIMITS.walkMaxBytes / 3)) * 4 + 2_000;
/**
 * Test site only (POST /api/devtools/:channel/sprite): the devtools bot fighters that may own a seeded sprite, logins
 * testbot_a to testbot_d with ids testbot:a to testbot:d (scripts/devtools.ts). Twitch ids are numeric, so no real
 * viewer can match.
 */
export const DEV_SPRITE_BOT = /^testbot_([a-d])$/;
const DEV_SPRITE_BOT_ID = /^testbot:[a-d]$/;
const AI_BODY_LIMIT = Math.ceil(SPRITE_LIMITS.aiMaxBytes / 3) * 4 + 2_000;
const JPEG = [0xff, 0xd8, 0xff];
const LABEL_ERROR = `Name your sprite (1-${SPRITE_LIMITS.maxLabel} characters)`;

export const spriteDay = (now: number = Date.now()): string => new Date(now).toISOString().slice(0, 10);

function decodeB64(value: unknown, maxBytes: number): OrRefusal<{ bytes: Uint8Array<ArrayBuffer> }, SpriteRefusal> {
  const b64 = String(value || "").replace(/^data:[^,]*;base64,/, "");
  if (!b64) return { status: 400, reason: "invalid_image", error: "Choose an image" };
  const error = `The image is larger than ${Math.round(maxBytes / 1024)} KB`;
  if (b64.length > Math.ceil(maxBytes / 3) * 4) return { status: 413, reason: "image_too_large", error };
  try {
    const bytes = fromBase64(b64);
    if (bytes.byteLength > maxBytes) return { status: 413, reason: "image_too_large", error };
    return { bytes };
  } catch {
    return { status: 400, reason: "invalid_image", error: "The image is not valid base64" };
  }
}

/** True when the PNG carries APNG animation chunks (acTL, fcTL or fdAT). */
export function isAnimatedPng(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  while (at + 12 <= bytes.length) {
    const len = view.getUint32(at);
    // at + 12 <= bytes.length, so the four type bytes are inside bytes
    const name = String.fromCharCode(bytes[at + 4]!, bytes[at + 5]!, bytes[at + 6]!, bytes[at + 7]!);
    if (name === "acTL" || name === "fcTL" || name === "fdAT") return true;
    if (name === "IEND" || len > bytes.length - at - 12) return false;
    at += 12 + len;
  }
  return false;
}

// A sprite name without control characters or runs of spaces; "" when it is empty or too long.
export function cleanLabel(raw: string): string {
  const label = raw
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .replace(/\s+/g, " ");
  return label.length > SPRITE_LIMITS.maxLabel ? "" : label;
}

// Submit body (label and image already strings, parseSpriteSubmit) -> { label, bytes, width, height, ai } or
// { status, reason, error }.
export function validateSprite(
  body: Omit<SpriteSubmit, "ai"> & { ai?: boolean },
): OrRefusal<SpriteUpload, SpriteRefusal> {
  const label = cleanLabel(body.label);
  if (!label) return { status: 400, reason: "invalid_label", error: LABEL_ERROR };
  const image = decodeB64(body.image, SPRITE_LIMITS.maxBytes);
  if (image.reason) return image;
  let size: PngSize;
  try {
    size = readPng(image.bytes);
  } catch (error) {
    // readPng throws only UploadError (an Error)
    return { status: 415, reason: "not_png", error: (error as Error).message };
  }
  if (isAnimatedPng(image.bytes)) return { status: 415, reason: "not_png", error: "Animated PNGs are not allowed" };
  const { maxSide } = SPRITE_LIMITS;
  const error = `Sprites are at most ${maxSide}x${maxSide} pixels`;
  if (size.width > maxSide || size.height > maxSide) return { status: 400, reason: "image_dimensions", error };
  let walk: Uint8Array<ArrayBuffer> | undefined;
  if (body.walk !== undefined) {
    const decoded = decodeB64(body.walk, SPRITE_LIMITS.walkMaxBytes);
    if (decoded.reason) return decoded;
    let walkSize: PngSize;
    try {
      walkSize = readPng(decoded.bytes);
    } catch (e) {
      // readPng throws only UploadError (an Error)
      return { status: 415, reason: "not_png", error: (e as Error).message };
    }
    if (isAnimatedPng(decoded.bytes)) return { status: 415, reason: "not_png", error: "Animated PNGs are not allowed" };
    if (walkSize.width !== WALK_FRAMES * (size.width + WALK_PAD) || walkSize.height !== size.height)
      return { status: 400, reason: "image_dimensions", error: "The walk frames don't match the sprite" };
    walk = decoded.bytes;
  }
  return {
    label,
    bytes: image.bytes,
    width: size.width,
    height: size.height,
    ai: body.ai === true,
    ...(walk && { walk }),
  };
}

// The message for a parseSpriteSubmit refusal, the same one validateSprite gives for that field.
function submitError(reason: string): string {
  if (reason === "invalid_label") return LABEL_ERROR;
  if (reason === "invalid_image") return "Choose an image";
  return "Send {label, image, ai?}";
}

// Redraw input -> { bytes, type } or { status, reason, error }. PNG or JPEG, each side under 512 px (the model's limit).
export function validateRedrawImage(value: unknown): OrRefusal<RedrawImage, SpriteRefusal> {
  const image = decodeB64(value, SPRITE_LIMITS.aiMaxBytes);
  if (image.reason) return image;
  const b = image.bytes,
    jpeg = JPEG.every((v, i) => b[i] === v);
  let size: PngSize | null = null;
  try {
    size = jpeg ? jpegSize(b) : readPng(b);
  } catch {}
  const error = jpeg ? "The JPEG couldn't be read" : "Send a PNG or JPEG image";
  if (!size) return { status: 415, reason: "invalid_image", error };
  if (size.width > SPRITE_LIMITS.aiMaxSide || size.height > SPRITE_LIMITS.aiMaxSide)
    return { status: 400, reason: "image_dimensions", error: `Send at most ${SPRITE_LIMITS.aiMaxSide} px a side` };
  return { bytes: b, type: jpeg ? "image/jpeg" : "image/png" };
}

// Width and height from the first SOFn marker, or null.
export function jpegSize(b: Uint8Array): PngSize | null {
  let at = 2;
  while (at + 9 < b.length) {
    if (b[at] !== 0xff) return null;
    // at + 9 < b.length (the loop condition), so b[at + 1] to b[at + 8] exist
    const marker = b[at + 1]!;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    // Inside b, as above
    const len = (b[at + 2]! << 8) | b[at + 3]!;
    if (len < 2) return null;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      // Inside b, as above
      return { height: (b[at + 5]! << 8) | b[at + 6]!, width: (b[at + 7]! << 8) | b[at + 8]! };
    at += 2 + len;
  }
  return null;
}

// Worker side. c = { user, id, access(), roomFetch(path, init?), bodyJson(request, limit), env }
// mine = true for /api/sprite (the viewer's own), false for /api/sprites (moderators).
export async function handleSprites(request: Request, env: Env, c: SpritesContext, mine: boolean): Promise<Response> {
  if (!c.user) return json({ error: "Sign in with Twitch first" }, 401);
  const post = (path: string, body: unknown): Promise<Response> => c.roomFetch(path, postJson(body));
  const who = { userId: c.user.id, username: c.user.login, displayName: c.user.displayName || c.user.login };
  if (mine) {
    const viewer = "userId=" + encodeURIComponent(c.user.id);
    if (request.method === "GET" && !c.id) {
      const r = await c.roomFetch("/sprites/mine?" + viewer);
      if (!r.ok) return r;
      // The room's /sprites/mine answer (handleRoomSprites below)
      const data = await r.json<{ [field: string]: unknown; aiLeft: number }>();
      return json({ ...data, ai: { available: Boolean(env.AI), left: env.AI ? data.aiLeft : 0 } });
    }
    if (request.method === "GET" && c.id === "pending") return c.roomFetch("/sprites/png/pending?" + viewer);
    if (request.method === "DELETE" && (c.id === "pending" || c.id === "live"))
      return c.roomFetch(`/sprites/mine?kind=${c.id}&${viewer}`, { method: "DELETE" });
    if (request.method === "POST" && !c.id) {
      const body = await bodyOr(c.bodyJson(request, BODY_LIMIT), [
        "image_too_large",
        "The sprite is larger than 64 KB",
      ]);
      if (body instanceof Response) return body;
      const input = parseSpriteSubmit(body);
      if (!input.ok) return fail(400, input.error, submitError(input.error));
      const checked = validateSprite(input.value);
      if (checked.reason) return fail(checked.status, checked.reason, checked.error);
      return post("/sprites", {
        ...who,
        label: checked.label,
        image: input.value.image,
        ai: checked.ai,
        ...(input.value.walk !== undefined && { walk: input.value.walk }),
      });
    }
    if (request.method === "POST" && c.id === "redraw") return redraw(request, env, c, post);
    return json({ error: "Method not allowed" }, 405);
  }
  const roles = await c.access();
  if (!roles.canManage) return json({ error: roles.reason || "Moderator role required" }, 403);
  if (request.method === "GET" && !c.id) return c.roomFetch("/sprites/list");
  const spriteId = c.id?.endsWith(WALK_SUFFIX) ? c.id.slice(0, -WALK_SUFFIX.length) : c.id || "";
  if (!SPRITE_ID.test(spriteId)) return fail(404, "not_found", "Sprite not found");
  if (request.method === "GET") return c.roomFetch("/sprites/png/" + c.id);
  if (request.method === "POST") {
    const body = await bodyOr(c.bodyJson(request, 1000), null, "invalid_request");
    if (body instanceof Response) return body;
    const review = parseSpriteReview(body);
    if (!review.ok) return fail(400, review.error, "action must be approve, reject or remove");
    return post("/sprites/review", {
      id: c.id,
      action: review.value.action,
      actorId: c.user.id,
      actorName: c.user.displayName || c.user.login,
      ...(review.value.walk !== undefined && { walk: review.value.walk }),
    });
  }
  return json({ error: "Method not allowed" }, 405);
}

// AI redraw: take one from the room's daily quota, then one for the account across channels, then one from the site's
// (both AuthStore, fail closed), run the model. A refusal or a failed model call gives only the room's take back:
// the account's and the site's restart together at 00:00 UTC, and a failed call may still be billed. The room goes first
// so a viewer already at their own limit can't use up the account's or the site's.
// The third failure in a UTC day answers ai_failed_limit, and the room then refuses that viewer's takes until the next day, before the site counter and the model.
async function redraw(
  request: Request,
  env: Env,
  c: SpritesContext,
  post: (path: string, body: unknown) => Promise<Response>,
): Promise<Response> {
  if (!env.AI) return fail(503, "ai_unavailable", "AI redraw isn't available on this site");
  const body = await bodyOr(c.bodyJson(request, AI_BODY_LIMIT), [
    "image_too_large",
    "The image is too large to redraw",
  ]);
  if (body instanceof Response) return body;
  const input = parseRedraw(body);
  if (!input.ok) return fail(400, input.error, "Choose an image");
  const image = validateRedrawImage(input.value.image);
  if (image.reason) return fail(image.status, image.reason, image.error);
  // handleSprites returns before calling redraw when nobody is signed in
  const userId = c.user!.id;
  const quota = await post("/sprites/ai", { userId, op: "take" });
  // The room's /sprites/ai answer: {ok, left} or a refusal; a room error that isn't JSON is a failed redraw
  const q = await quota.json<{ left?: number }>().catch(() => null);
  if (q === null)
    return fail(502, "ai_failed", "The AI redraw didn't work this time. Try again, or use the pixel version.");
  if (!quota.ok) return json(q, quota.status);
  const roomBack = () =>
    post("/sprites/ai", { userId, op: "refund" }).then(
      (r) => {
        if (!r.ok) console.warn("sprite AI quota refund refused", r.status);
      },
      (e: unknown) => console.warn("sprite AI quota refund failed", e instanceof Error ? e.message : e),
    );
  const account = await accountAiLimit(env, userId);
  if (account) {
    await roomBack();
    return account;
  }
  const site = await siteAiLimit(env);
  if (site) {
    await roomBack();
    return site;
  }
  try {
    const form = new FormData();
    form.append("input_image_0", new Blob([image.bytes], { type: image.type }));
    form.append("prompt", AI_PROMPT);
    form.append("width", "512");
    form.append("height", "512");
    const encoded = new Response(form);
    const out = await env.AI.run(AI_MODEL, {
      // A Response made from FormData always has a body and a multipart Content-Type
      multipart: { body: encoded.body as ReadableStream, contentType: encoded.headers.get("content-type") as string },
    });
    const result = typeof out?.image === "string" ? out.image : "";
    if (!result) throw new Error("no image in the model's answer");
    return json({ ok: true, image: result, left: q.left });
  } catch (error) {
    // Anything may be thrown: ?. covers null and undefined, and other values read undefined
    console.warn("sprite redraw failed", (error as Error | null | undefined)?.message || error);
    // Signed in, as above. An older room answers without `blocked`, and a room that can't be reached counts nothing.
    const { blocked } = await post("/sprites/ai", { userId, op: "refund", failed: true })
      .then((r) => r.json<{ blocked?: boolean }>())
      .catch((): { blocked?: boolean } => ({}));
    if (blocked) return aiFailedLimit();
    return fail(502, "ai_failed", "The AI redraw didn't work this time. Try again, or use the pixel version.");
  }
}

// Schema: called from ChannelRoom's constructor. status: "pending" | "live" | "rejected" (a rejected row keeps no image).
export function ensureSpriteSchema(sql: SqlStorage): void {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS viewer_sprites (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, username TEXT NOT NULL, display_name TEXT NOT NULL, label TEXT NOT NULL, status TEXT NOT NULL, png BLOB NOT NULL, bytes INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, ai INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, reviewed_by TEXT NOT NULL DEFAULT '', reviewed_at INTEGER NOT NULL DEFAULT 0)",
  );
  sql.exec("CREATE INDEX IF NOT EXISTS viewer_sprites_user ON viewer_sprites(user_id, status)");
  sql.exec(
    "CREATE TABLE IF NOT EXISTS sprite_usage (user_id TEXT NOT NULL, day TEXT NOT NULL, submits INTEGER NOT NULL DEFAULT 0, ai INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, day))",
  );
  // The channel's AI count for a day (server/sprite-ai.ts aiLeft).
  sql.exec("CREATE INDEX IF NOT EXISTS sprite_usage_day ON sprite_usage(day)");
}

/** Columns added to the sprite tables since they were first made (ChannelRoom's constructor adds the missing ones). */
export const SPRITE_COLUMNS: [table: string, columns: string[]][] = [
  ["viewer_sprites", ["walk BLOB", "walk_ok INTEGER NOT NULL DEFAULT 0", "seen INTEGER NOT NULL DEFAULT 0"]],
  ["sprite_usage", ["ai_failed INTEGER NOT NULL DEFAULT 0"]],
];

// Approved sprites as catalog entries (server/uploads.ts shape, mode "single": the overlay bobs and squashes them).
export function spriteCatalog(ctx: DurableObjectState, channel: string) {
  return keptRows(
    ctx,
    "sprites",
    queryTag(SPRITE_CATALOG_SQL),
    () => ctx.storage.sql.exec<CatalogRow>(SPRITE_CATALOG_SQL).toArray(),
    {
      now: Date.now(),
    },
  ).map(catalogEntry(channel));
}
const SPRITE_CATALOG_SQL =
  "SELECT id, user_id, display_name, label, width, height, walk_ok AS walkOk FROM viewer_sprites WHERE status = 'live' ORDER BY reviewed_at, id";
const catalogEntry = (channel: string) => (r: CatalogRow) => {
  const url = `/api/assets/${channel}/${r.id}`;
  return {
    id: r.id,
    label: r.label,
    url,
    frames: [{ x: 0, y: 0, w: r.width, h: r.height }],
    fps: 8,
    anchor: { x: 0.5, y: 1 },
    mode: "single",
    combatFallback: "effects",
    animations: {},
    license: "Uploaded by " + r.display_name,
    source: "viewer",
    custom: true,
    owner: r.user_id,
    ...(r.walkOk && {
      walk: {
        url: url + WALK_SUFFIX,
        frames: Array.from({ length: WALK_FRAMES }, (_, i) => ({
          x: i * (r.width + WALK_PAD),
          y: 0,
          w: r.width + WALK_PAD,
          h: r.height,
        })),
      },
    }),
  };
};

const PNG_OF = "SELECT png FROM viewer_sprites WHERE ";
const ROW =
  "id, user_id AS userId, username, display_name AS displayName, label, status, bytes, width, height, ai, created_at AS createdAt, reviewed_by AS reviewedBy, reviewed_at AS reviewedAt, walk IS NOT NULL AS hasWalk, walk_ok AS walkOk";
const shape = (r: SpriteDbRow): SpriteRow =>
  r && { ...r, ai: Boolean(r.ai), hasWalk: Boolean(r.hasWalk), walkOk: Boolean(r.walkOk) };
/** The first row of a query, or undefined. */
const first = <T extends Record<string, SqlStorageValue>>(sql: SqlStorage, query: string, ...args: SqlStorageValue[]) =>
  sql.exec<T>(query, ...args).toArray()[0];
/** The n of a COUNT(*), COALESCE(SUM) or known-row query, which always comes back as one row. */
const count = (sql: SqlStorage, query: string, ...args: SqlStorageValue[]): number =>
  // The callers' queries always return one row
  first<{ n: number }>(sql, query, ...args)!.n;

export type SpriteReview = {
  id: string;
  action: SpriteAction;
  actor: string;
  label?: string;
  walk?: boolean;
  seenOnly?: boolean;
};
export type ReviewOutcome =
  | { ok: true; status: "live" | "rejected" | "removed"; row: SpriteRow; worn: boolean }
  | { ok: false; status: 400 | 404 | 409; reason: string; error: string };

// One review, from the mod page or from chat (!charac). approve may rename the sprite (label, cleaned like a
// submission); hooks put it on the uploader's fighter or take it off. seenOnly (chat, which names a login, not a picture)
// refuses a picture no mod has opened, so one swapped in after the look can't be approved.
export function reviewSprite(
  room: { ctx: DurableObjectState },
  hooks: SpriteHooks,
  { id, action, actor, label, walk, seenOnly }: SpriteReview,
  now: number,
): ReviewOutcome {
  const sql = room.ctx.storage.sql,
    by = actor.slice(0, 48);
  const row = SPRITE_ID.test(id) && first<SpriteDbRow>(sql, `SELECT ${ROW} FROM viewer_sprites WHERE id = ?`, id);
  if (!row || row.status === "rejected")
    return { ok: false, status: 404, reason: "not_found", error: "That sprite is gone; reload the list" };
  if (row.status !== (action === "remove" ? "live" : "pending"))
    return {
      ok: false,
      status: 409,
      reason: "wrong_status",
      error: "That sprite was already reviewed; reload the list",
    };
  if (action === "approve" && row.hasWalk && walk === undefined)
    return {
      ok: false,
      status: 409,
      reason: "walk_unseen",
      error: "This sprite has walk frames. Reload the mod page and check them before approving.",
    };
  if (action === "approve" && seenOnly && !count(sql, "SELECT seen AS n FROM viewer_sprites WHERE id = ?", id))
    return { ok: false, status: 409, reason: "unseen", error: "Open this sprite on the mod page before approving it." };
  const name = label === undefined ? row.label : cleanLabel(label);
  if (!name) return { ok: false, status: 400, reason: "invalid_label", error: LABEL_ERROR };
  if (action === "approve") {
    const keepWalk = row.hasWalk && walk === true ? 1 : 0;
    const result = writeTransaction(room.ctx, () => {
      const othersLive = "SELECT COUNT(*) AS n FROM viewer_sprites WHERE status = 'live' AND user_id <> ?";
      if (count(sql, othersLive, row.userId) >= SPRITE_LIMITS.maxLive) return null;
      const query = "SELECT id FROM viewer_sprites WHERE user_id = ? AND status = 'live'";
      const previous = first<{ id: string }>(sql, query, row.userId)?.id || "";
      if (previous) sql.exec("DELETE FROM viewer_sprites WHERE id = ?", previous);
      const approve =
        "UPDATE viewer_sprites SET status = 'live', label = ?, reviewed_by = ?, reviewed_at = ?, walk_ok = ?, walk = CASE WHEN ? THEN walk ELSE NULL END WHERE id = ?";
      sql.exec(approve, name, by, now, keepWalk, keepWalk, id);
      return { previous };
    });
    if (!result) {
      const error = `This channel has ${SPRITE_LIMITS.maxLive} approved sprites; remove one first`;
      return { ok: false, status: 409, reason: "live_limit", error };
    }
    const live = shape({
      ...row,
      label: name,
      status: "live",
      reviewedBy: by,
      reviewedAt: now,
      hasWalk: keepWalk,
      walkOk: keepWalk,
    });
    // Outside the transaction: the hook saves the profile, which runs its own.
    const worn = hooks.approved?.(live, result.previous) ?? false;
    return { ok: true, status: "live", row: live, worn };
  }
  if (action === "reject") {
    const reject =
      "UPDATE viewer_sprites SET status = 'rejected', png = X'', bytes = 0, walk = NULL, walk_ok = 0, reviewed_by = ?, reviewed_at = ? WHERE id = ?";
    sql.exec(reject, by, now, id);
    return { ok: true, status: "rejected", row: shape(row), worn: false };
  }
  sql.exec("DELETE FROM viewer_sprites WHERE id = ?", id);
  hooks.removed?.(id, row.userId);
  return { ok: true, status: "removed", row: shape(row), worn: false };
}

type SpriteOwner = { userId: string; username: string; displayName: string };
// A checked sprite as a waiting row (the viewer's send, and the test site's seed before it approves it).
function insertPending(sql: SqlStorage, id: string, who: SpriteOwner, sprite: SpriteUpload, now: number): void {
  sql.exec(
    "INSERT INTO viewer_sprites (id, user_id, username, display_name, label, status, png, bytes, width, height, ai, created_at, walk) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)",
    id,
    who.userId,
    who.username,
    who.displayName,
    sprite.label,
    sprite.bytes,
    sprite.bytes.byteLength,
    sprite.width,
    sprite.height,
    sprite.ai ? 1 : 0,
    now,
    sprite.walk ?? null,
  );
}

// Test site only (the room's POST /dev-sprite, DEV_TOOLS_TOKEN): a devtools bot's sprite, checked by validateSprite as
// a viewer's send is, stored as a waiting row and approved by reviewSprite as a mod's approval is, so it lands live, in
// the catalog with the bot as owner, and on the bot's saved fighter. It replaces the bot's waiting sprite; the daily
// send limit and the waiting-list cap don't apply (it never waits), the 300 approved per channel does.
export function seedDevSprite(
  room: { ctx: DurableObjectState },
  hooks: SpriteHooks,
  { body, channel, now }: { body: JsonObject; channel: string; now: number },
): Response {
  const input = parseRoomSpriteSubmit(body);
  if (!input.ok) return fail(400, input.error, submitError(input.error));
  const { userId, username } = input.value;
  if (!DEV_SPRITE_BOT_ID.test(userId) || DEV_SPRITE_BOT.exec(username)?.[1] !== userId.slice(8))
    return fail(400, "not_a_bot", "Only the devtools bots testbot_a to testbot_d may own a seeded sprite");
  const sprite = validateSprite({ label: input.value.label, image: input.value.image });
  if (sprite.reason) return fail(sprite.status, sprite.reason, sprite.error);
  const sql = room.ctx.storage.sql,
    id = slugId("v-", sprite.label, "sprite");
  writeTransaction(room.ctx, () => {
    sql.exec("DELETE FROM viewer_sprites WHERE user_id = ? AND status IN ('pending', 'rejected')", userId);
    insertPending(sql, id, { userId, username, displayName: username }, sprite, now);
  });
  const out = reviewSprite(room, hooks, { id, action: "approve", actor: "devtools" }, now);
  if (!out.ok) {
    sql.exec("DELETE FROM viewer_sprites WHERE id = ?", id);
    return fail(out.status, out.reason, out.error);
  }
  return json({ ok: true, id, status: out.status, worn: out.worn, url: `/api/assets/${channel}/${id}` }, 201);
}

// Test site only (the room's DELETE /dev-sprite?userId=testbot:x): every sprite a devtools bot owns. An approved one is
// removed as a mod's remove is (fighters wearing it go back to the default character); a waiting or rejected one is
// dropped. Answers the ids removed, [] when the bot had none.
export function removeDevSprites(room: { ctx: DurableObjectState }, hooks: SpriteHooks, userId: string): Response {
  if (!DEV_SPRITE_BOT_ID.test(userId))
    return fail(400, "not_a_bot", "Only the devtools bots testbot_a to testbot_d own seeded sprites");
  const sql = room.ctx.storage.sql,
    removed: string[] = [];
  const rows = sql.exec<{ id: string; status: string }>(
    "SELECT id, status FROM viewer_sprites WHERE user_id = ? ORDER BY created_at, id",
    userId,
  );
  for (const row of rows.toArray()) {
    if (row.status === "live")
      reviewSprite(room, hooks, { id: row.id, action: "remove", actor: "devtools" }, Date.now());
    else sql.exec("DELETE FROM viewer_sprites WHERE id = ?", row.id);
    removed.push(row.id);
  }
  return json({ ok: true, userId, removed });
}

// Durable Object side: everything under /sprites. hooks.approved(row, previousLiveId) puts the sprite on the fighter;
// hooks.removed(id, userId) takes a removed sprite off it (channel.ts).
export async function handleRoomSprites(
  room: { ctx: DurableObjectState },
  request: Request,
  { path, url, channel, hooks = {} }: { path: string; url: URL; channel: string; hooks?: SpriteHooks },
): Promise<Response> {
  const sql = room.ctx.storage.sql,
    now = Date.now(),
    day = spriteDay(now);
  const read = async () => {
    try {
      // Any JSON: each route checks it with its parse.ts parser
      return await request.json<unknown>();
    } catch {
      return null;
    }
  };
  if (path === "/sprites/mine" && request.method === "GET") {
    const userId = url.searchParams.get("userId") || "";
    const rows = sql
      .exec<SpriteDbRow>(
        `SELECT ${ROW} FROM viewer_sprites WHERE user_id = ? ORDER BY created_at DESC, rowid DESC`,
        userId,
      )
      .toArray()
      .map(shape);
    const live = rows.find((r) => r.status === "live") || null,
      pending = rows.find((r) => r.status === "pending") || null;
    const rejected = !pending && rows[0]?.status === "rejected" ? rows[0] : null;
    return json({
      live: live && { ...live, url: `/api/assets/${channel}/${live.id}` },
      pending,
      rejected,
      limits: SPRITE_LIMITS,
      submitsLeft: Math.max(0, SPRITE_LIMITS.submitsPerDay - usage(sql, userId, day).submits),
      aiLeft: aiLeft(sql, userId, day),
    });
  }
  if (path === "/sprites/mine" && request.method === "DELETE") {
    const userId = url.searchParams.get("userId") || "",
      kind = url.searchParams.get("kind");
    const status = kind === "live" ? "live" : "pending";
    const query = "SELECT id FROM viewer_sprites WHERE user_id = ? AND status = ?";
    const row = first<{ id: string }>(sql, query, userId, status);
    if (!row)
      return fail(404, "not_found", kind === "live" ? "You have no approved sprite" : "You have no sprite waiting");
    sql.exec("DELETE FROM viewer_sprites WHERE id = ?", row.id);
    if (kind === "live") hooks.removed?.(row.id, userId);
    return json({ ok: true, id: row.id });
  }
  if (path === "/sprites" && request.method === "POST") {
    const body = await read();
    if (!isObject(body)) return fail(400, "invalid_upload", "Invalid JSON");
    const input = parseRoomSpriteSubmit(body);
    if (!input.ok) return fail(400, input.error, submitError(input.error));
    const sprite = validateSprite(input.value);
    if (sprite.reason) return fail(sprite.status, sprite.reason, sprite.error);
    const userId = input.value.userId.slice(0, 64),
      username = input.value.username.slice(0, 25),
      displayName = (input.value.displayName || username).slice(0, 48);
    if (!userId || !username) return fail(400, "invalid_upload", "Missing viewer");
    const id = slugId("v-", sprite.label, "sprite");
    const result = writeTransaction(room.ctx, () => {
      const { submitsPerDay } = SPRITE_LIMITS;
      if (usage(sql, userId, day).submits >= submitsPerDay)
        return fail(429, "daily_limit", `You can send ${submitsPerDay} sprites a day. Try again tomorrow.`);
      // A refused send returns from this transaction, which still commits any write made before it, so the queue
      // check comes first. The viewer's own waiting sprite doesn't count: this send replaces it.
      const waiting = "SELECT COUNT(*) AS n FROM viewer_sprites WHERE status = 'pending' AND user_id != ?";
      if (count(sql, waiting, userId) >= SPRITE_LIMITS.maxPending)
        return fail(409, "queue_full", "The mods have a full review list right now. Try again later.");
      // A new sprite replaces the viewer's waiting one and clears an old rejection.
      sql.exec("DELETE FROM viewer_sprites WHERE user_id = ? AND status IN ('pending', 'rejected')", userId);
      insertPending(sql, id, { userId, username, displayName }, sprite, now);
      const bump =
        "INSERT INTO sprite_usage (user_id, day, submits) VALUES (?, ?, 1) ON CONFLICT(user_id, day) DO UPDATE SET submits = submits + 1";
      sql.exec(bump, userId, day);
      return null;
    });
    if (result) return result;
    // The row was inserted just above (the transaction returned null only after the INSERT)
    const pending = shape(first<SpriteDbRow>(sql, `SELECT ${ROW} FROM viewer_sprites WHERE id = ?`, id)!);
    return json({ ok: true, pending }, 201);
  }
  if (path === "/sprites/ai" && request.method === "POST") {
    const body = parseRoomSpriteAi(await read());
    if (!body.ok) return fail(400, body.error, "Send {userId, op}");
    const { userId, op, failed } = body.value;
    if (!userId) return fail(400, "invalid_request", "Missing viewer");
    if (op === "refund") return refundAi(sql, userId, day, failed === true);
    return writeTransaction(room.ctx, () => takeAi(sql, userId, day));
  }
  if (path === "/sprites/list" && request.method === "GET") {
    const rows = sql
      .exec<SpriteDbRow>(
        `SELECT ${ROW} FROM viewer_sprites WHERE status IN ('pending', 'live') ORDER BY created_at, rowid`,
      )
      .toArray()
      .map(shape);
    return json({
      pending: rows.filter((r) => r.status === "pending"),
      live: rows.filter((r) => r.status === "live").sort((a, b) => b.reviewedAt - a.reviewedAt),
      limits: SPRITE_LIMITS,
    });
  }
  if (path.startsWith("/sprites/png/") && request.method === "GET") {
    const key = path.slice(13),
      userId = url.searchParams.get("userId");
    if (key === "pending") {
      const row = first<{ png: ArrayBuffer }>(sql, PNG_OF + "user_id = ? AND status = 'pending'", userId || "");
      return row ? png(row.png, "private, no-store") : json({ error: "Not found" }, 404);
    }
    if (key.endsWith(WALK_SUFFIX)) {
      const id = key.slice(0, -WALK_SUFFIX.length);
      const row =
        SPRITE_ID.test(id) &&
        first<{ walk: ArrayBuffer }>(
          sql,
          "SELECT walk FROM viewer_sprites WHERE id = ? AND status IN ('pending', 'live') AND walk IS NOT NULL",
          id,
        );
      return row ? png(row.walk, "private, no-store") : json({ error: "Not found" }, 404);
    }
    const row =
      SPRITE_ID.test(key) && first<{ png: ArrayBuffer }>(sql, PNG_OF + "id = ? AND status IN ('pending', 'live')", key);
    // Only the mod routes ask by id, so this is a mod opening the picture (!charac approve needs it).
    if (row) sql.exec("UPDATE viewer_sprites SET seen = 1 WHERE id = ? AND seen = 0", key);
    return row ? png(row.png, "private, no-store") : json({ error: "Not found" }, 404);
  }
  if (path === "/sprites/review" && request.method === "POST") {
    const body = parseRoomSpriteReview(await read());
    if (!body.ok) return fail(400, body.error, "Send {id, action}");
    const { id, action } = body.value,
      actor = body.value.actorName || body.value.actorId || "mod";
    const out = reviewSprite(
      room,
      hooks,
      { id, action, actor, ...(body.value.walk !== undefined && { walk: body.value.walk }) },
      now,
    );
    if (!out.ok) return fail(out.status, out.reason, out.error);
    return json({ ok: true, id, status: out.status });
  }
  // An approved sprite's PNG (public, through /api/assets/:channel/:id). The id changes with every approval. A mod
  // can remove a live sprite, so browsers keep it for 60 s only (like the edge cache) rather than a day: a removed
  // picture must not keep showing on overlays for hours.
  if (path.startsWith("/asset/v-") && request.method === "GET") {
    const id = path.slice(7);
    if (id.endsWith(WALK_SUFFIX)) {
      const base = id.slice(0, -WALK_SUFFIX.length);
      const row =
        SPRITE_ID.test(base) &&
        first<{ walk: ArrayBuffer }>(
          sql,
          "SELECT walk FROM viewer_sprites WHERE id = ? AND status = 'live' AND walk_ok = 1 AND walk IS NOT NULL",
          base,
        );
      return row ? png(row.walk, "public, max-age=60") : json({ error: "Not found" }, 404);
    }
    const row = SPRITE_ID.test(id) && first<{ png: ArrayBuffer }>(sql, PNG_OF + "id = ? AND status = 'live'", id);
    return row ? png(row.png, "public, max-age=60") : json({ error: "Not found" }, 404);
  }
  return json({ error: "Method not allowed" }, 405);
}
