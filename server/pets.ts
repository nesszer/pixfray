// Pets: bought with PixFray dollars, up to 3 per fighter (the lead in `pet`, the followers in `morePets`), each adding
// a small stat boost by tier. Built-in ones are drawn in src/served/pets.ts (same ids); uploads are custom_pets
// ("p-..."). A legendary's boost goes to LEGENDARY_ROLL stats rolled per owner on purchase (owned_items.roll), with one
// free reroll. The pack a fighter brings is worked out in server/pet-pack.ts. Routes /api/pets: docs/CONTRACTS.md §2.
import { cleanStats, emptyStats, STATS } from "./upgrades.ts";
import { MAX_MORE_PETS, MAX_PET_SLOTS, joinMorePets, joinPetSpots, stripDeletedPetFromPack } from "./pet-ids.ts";
import { readPng, slugId } from "./uploads.ts";
import type { Stat, Stats } from "./upgrades.ts";
import type { Config } from "./model.ts";
import { bodyOr, fromBase64, json, png, postJson, refuse } from "./http.ts";
import { writeTransaction } from "./room-kept.ts";

type BuiltinPet = { id: string; label: string; tier: string; stat: Stat; stat2?: Stat };
/** validatePetUpload's refusal: the HTTP status and the reason the page shows. */
type UploadRefusal = {
  status: number;
  reason:
    | "invalid_label"
    | "invalid_tier"
    | "invalid_stat"
    | "invalid_image"
    | "image_too_large"
    | "not_png"
    | "image_dimensions";
  error: string;
};
type PetUpload = {
  label: string;
  tier: string;
  stat: string;
  stat2: string;
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
};
/** A result T or a refusal R: `if (x.reason)` narrows, since T's side types reason "" (falsy). */
export type OrRefusal<T, R extends { status: number; reason: string; error: string }> =
  | (T & { status?: undefined; reason?: ""; error?: undefined })
  | (R & { [K in Exclude<keyof T, keyof R>]?: undefined });
/** A custom_pets row as petCatalog selects it. */
type CustomPetRow = Omit<PetUpload, "bytes"> & { id: string };
/** The Worker's request context for /api/pets (server/worker.ts). */
export type PetsContext = {
  user: { id: string } | null | undefined;
  id: string;
  access(): Promise<{ canManage: boolean; reason?: string }>;
  roomFetch(path: string, init?: RequestInit): Promise<Response>;
  /** Throws (with status 400 or 413) unless the body is a JSON object. */
  bodyJson(request: Request, limit: number): Promise<{ [field: string]: unknown }>;
};

export const TIERS: readonly string[] = ["common", "uncommon", "rare", "epic", "legendary"];
const PRICE_KEYS = {
  common: "petPriceCommon",
  uncommon: "petPriceUncommon",
  rare: "petPriceRare",
  epic: "petPriceEpic",
  legendary: "petPriceLegendary",
} as const; // const: each value a literal, so PetPriceConfig names them
/** The config keys pet and hat prices come from (a missing one means not for sale). */
type PetPriceConfig = Partial<
  // petSlotPrice/petSlotPriceMore are here so petSlotPrice below reads them the way petPrice reads the tier keys
  Pick<Config, (typeof PRICE_KEYS)[keyof typeof PRICE_KEYS] | "hatPricePerWin" | "petSlotPrice" | "petSlotPriceMore">
>;
// Common to epic pets boost power, guard or luck; a legendary's rolled stats can be any of STATS.
const PET_STATS: readonly unknown[] = ["power", "guard", "luck"] satisfies readonly Stat[];
const isPetStat = (stat: unknown): stat is Stat => PET_STATS.includes(stat);
// A fighter brings the free slot plus the two bought ones; the ids and their stored list are in server/pet-ids.ts.
export { MAX_MORE_PETS, MAX_PET_SLOTS };
// Per stat, on top of the upgrade points (it may pass the channel's maxStatLevel): 3 pets x the +2 a rare gives one.
const MAX_BOOST = MAX_PET_SLOTS * 2;
const CUSTOM_PET_ID = /^p-[a-z0-9-]{1,40}$/;
const PET_LIMITS = Object.freeze({ maxPets: 24, maxBytes: 65_536, maxSide: 64, maxLabel: 24 });
const BODY_LIMIT = Math.ceil(PET_LIMITS.maxBytes / 3) * 4 + 4_000;

const LEGENDARY_ROLL = 4;
// Built-in pets: the stat (and second stat for epic) the tier boost goes to. A legendary's stat is unused (rolled).
export const PETS: BuiltinPet[] = [
  { id: "mouse", label: "Mouse", tier: "common", stat: "power" },
  { id: "chick", label: "Chick", tier: "common", stat: "luck" },
  { id: "slime", label: "Slime", tier: "common", stat: "guard" },
  { id: "frog", label: "Frog", tier: "uncommon", stat: "power" },
  { id: "cat", label: "Cat", tier: "uncommon", stat: "luck" },
  { id: "pup", label: "Pup", tier: "uncommon", stat: "guard" },
  { id: "fox", label: "Fox", tier: "rare", stat: "power" },
  { id: "bunny", label: "Bunny", tier: "rare", stat: "luck" },
  { id: "turtle", label: "Turtle", tier: "rare", stat: "guard" },
  { id: "wolf", label: "Wolf", tier: "epic", stat: "power", stat2: "luck" },
  { id: "owl", label: "Owl", tier: "epic", stat: "luck", stat2: "guard" },
  { id: "bear", label: "Bear", tier: "epic", stat: "guard", stat2: "power" },
  { id: "dragon", label: "Dragon", tier: "legendary", stat: "power" },
  { id: "phoenix", label: "Phoenix", tier: "legendary", stat: "luck" },
  { id: "snail", label: "Snail", tier: "common", stat: "guard" },
  { id: "bee", label: "Bee", tier: "common", stat: "power" },
  { id: "crab", label: "Crab", tier: "common", stat: "luck" },
  { id: "raccoon", label: "Raccoon", tier: "uncommon", stat: "luck" },
  { id: "hedgehog", label: "Hedgehog", tier: "uncommon", stat: "guard" },
  { id: "penguin", label: "Penguin", tier: "uncommon", stat: "power" },
  { id: "koala", label: "Koala", tier: "rare", stat: "luck" },
  { id: "panda", label: "Panda", tier: "rare", stat: "guard" },
  { id: "octopus", label: "Octopus", tier: "rare", stat: "power" },
  { id: "elephant", label: "Elephant", tier: "epic", stat: "guard", stat2: "power" },
  { id: "scorpion", label: "Scorpion", tier: "epic", stat: "power", stat2: "luck" },
  { id: "walrus", label: "Walrus", tier: "epic", stat: "guard", stat2: "luck" },
  { id: "unicorn", label: "Unicorn", tier: "legendary", stat: "power" },
  { id: "griffin", label: "Griffin", tier: "legendary", stat: "luck" },
];
const BUILTIN = new Map(PETS.map((p) => [p.id, p]));

// common/uncommon +1 to one stat, rare +2, epic +2 and +1 to a second, legendary +1 to each rolled stat. Uncommon
// matches common on purpose: boosts stay small so a pet never decides a duel on its own.
export function tierBoost(tier: string, stat: string | undefined, stat2?: string, roll: readonly Stat[] = []): Stats {
  const out = emptyStats();
  if (tier === "legendary") {
    for (const key of roll) out[key] = 1;
    return out;
  }
  if (!isPetStat(stat)) return out;
  out[stat] = tier === "rare" || tier === "epic" ? 2 : TIERS.includes(tier) ? 1 : 0;
  if (tier === "epic" && isPetStat(stat2) && stat2 !== stat) out[stat2] = 1;
  return out;
}

export const cleanBoost = (input?: unknown): Stats => cleanStats(input, MAX_BOOST);

// A legendary roll: LEGENDARY_ROLL different stats in STATS order. A reroll never gives back the same set.
export function rollLegendary(random: () => number = Math.random, not: readonly Stat[] = []): Stat[] {
  for (;;) {
    const pool: Stat[] = [...STATS],
      picked = new Set<Stat>();
    // pool keeps STATS.length - picked.size entries, so the index is always inside it
    while (picked.size < LEGENDARY_ROLL) picked.add(pool.splice(Math.floor(random() * pool.length), 1)[0]!);
    const roll = STATS.filter((s) => picked.has(s));
    if (roll.join() !== not.join()) return roll;
  }
}
// owned_items.roll ("crit,dodge,luck,vitality") -> the stats, or [] when it isn't a whole roll.
export function parseRoll(text: unknown): Stat[] {
  const words = String(text || "").split(",");
  const roll = STATS.filter((s) => words.includes(s));
  return roll.length === LEGENDARY_ROLL && words.length === LEGENDARY_ROLL ? roll : [];
}

// The pet a profile row points at: a built-in id, or a custom one with "tier:stat:stat2" read from custom_pets, with
// the owner's roll for a legendary. null when there's no pet or it no longer exists.
export function petOf(id: string, custom: unknown = "", roll: unknown = "") {
  if (!id) return null;
  const pet = BUILTIN.get(id);
  if (pet) return { id, tier: pet.tier, boost: tierBoost(pet.tier, pet.stat, pet.stat2, parseRoll(roll)) };
  if (!CUSTOM_PET_ID.test(id) || !custom) return null;
  const [tier = "", stat, stat2] = String(custom).split(":");
  return TIERS.includes(tier) ? { id, tier, boost: tierBoost(tier, stat, stat2, parseRoll(roll)) } : null;
}

const petPrice = (tier: string, config: PetPriceConfig | null | undefined): number | null =>
  // An unknown tier reads PRICE_KEYS as undefined, and config[undefined] as undefined, so ?? gives null
  config?.[PRICE_KEYS[tier as keyof typeof PRICE_KEYS]] ?? null;
// The next pet slot's price: the 1st is free, the 2nd costs petSlotPrice, the 3rd petSlotPriceMore. null = all 3 are owned.
export const petSlotPrice = (slots: number, config: PetPriceConfig | null | undefined): number | null =>
  slots >= MAX_PET_SLOTS ? null : slots <= 1 ? (config?.petSlotPrice ?? null) : (config?.petSlotPriceMore ?? null);
// Hats can be bought before the wins unlock them: wins needed x hatPricePerWin. null = not for sale (0 turns it off).
export const hatPrice = (
  hat: { wins: number } | null | undefined,
  config: Pick<Config, "hatPricePerWin">,
): number | null => (hat && hat.wins > 0 && config?.hatPricePerWin > 0 ? hat.wins * config.hatPricePerWin : null);

// Schema: called from ChannelRoom's constructor (before any profile query, which reads custom_pets).
export function ensurePetSchema(sql: SqlStorage): string[] {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS custom_pets (id TEXT PRIMARY KEY, label TEXT NOT NULL, tier TEXT NOT NULL, stat TEXT NOT NULL, stat2 TEXT NOT NULL DEFAULT '', png BLOB NOT NULL, bytes INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL)",
  );
  // What each fighter bought: kind "pet" or "hat". Kept on a rank reset; deleted with the profile.
  sql.exec(
    "CREATE TABLE IF NOT EXISTS owned_items (user_id TEXT NOT NULL, kind TEXT NOT NULL, item_id TEXT NOT NULL, price INTEGER NOT NULL, bought_at INTEGER NOT NULL, PRIMARY KEY (user_id, kind, item_id))",
  );
  // A legendary pet's rolled stats and whether its free reroll is used. Legendaries bought before roll here.
  const columns = sql
    .exec<{ name: string }>("PRAGMA table_info(owned_items)")
    .toArray()
    .map((c) => c.name);
  if (!columns.includes("roll")) sql.exec("ALTER TABLE owned_items ADD COLUMN roll TEXT NOT NULL DEFAULT ''");
  if (!columns.includes("rerolled")) sql.exec("ALTER TABLE owned_items ADD COLUMN rerolled INTEGER NOT NULL DEFAULT 0");
  // Partial index for the roll lookup below: only pets not yet rolled. Without it each room start reads every owned item.
  // Best effort, as in ensureRankLogSchema: if the build is refused, the lookup returns the same rows, only slower.
  try {
    sql.exec(
      "CREATE INDEX IF NOT EXISTS owned_items_unrolled ON owned_items(item_id) WHERE kind = 'pet' AND roll = ''",
    );
  } catch (e) {
    console.error(JSON.stringify({ log: "room", message: "unrolled pet index not built", error: String(e) }));
  }
  // Partial index for deleting an uploaded pet: the delete filters (kind, item_id), which the PK (user_id, kind, item_id)
  // can't serve. The trailing payload columns keep the planner on owned_items_unrolled for the unrolled read above; a
  // narrower index on item_id alone was picked for that read too. Best effort like the unrolled index: without it the
  // delete still removes the same rows, only slower.
  try {
    sql.exec(
      "CREATE INDEX IF NOT EXISTS owned_items_pet_item ON owned_items(item_id, price, bought_at) WHERE kind = 'pet'",
    );
  } catch (e) {
    console.error(JSON.stringify({ log: "room", message: "pet item index not built", error: String(e) }));
  }
  // Built-in and custom legendaries are one IN list, so the index serves both. Which pets get rolled is unchanged.
  const legendary = PETS.filter((p) => p.tier === "legendary").map((p) => p.id);
  const rolled = sql
    .exec<{ user_id: string; item_id: string }>(
      `SELECT user_id, item_id FROM owned_items WHERE kind = 'pet' AND roll = '' AND item_id IN (SELECT id FROM custom_pets WHERE tier = 'legendary' UNION ALL VALUES ${legendary.map(() => "(?)").join(", ")})`,
      ...legendary,
    )
    .toArray();
  for (const r of rolled)
    sql.exec(
      "UPDATE owned_items SET roll = ? WHERE user_id = ? AND kind = 'pet' AND item_id = ?",
      rollLegendary().join(","),
      r.user_id,
      r.item_id,
    );
  return rolled.map((r) => r.user_id);
}

// The channel's pet catalog (GET /api/pets/:channel): built-ins first, then uploads in upload order.
export function petCatalog(sql: SqlStorage, channel: string, config: PetPriceConfig | null | undefined) {
  const entry = (p: BuiltinPet | CustomPetRow, custom: boolean) => ({
    id: p.id,
    label: p.label,
    tier: p.tier,
    boost: tierBoost(p.tier, p.stat, p.stat2),
    price: petPrice(p.tier, config),
    custom,
  });
  const custom = sql
    .exec<CustomPetRow>("SELECT id, label, tier, stat, stat2, width, height FROM custom_pets ORDER BY created_at, id")
    .toArray()
    .map((r) => ({ ...entry(r, true), url: `/api/pets/${channel}/${r.id}`, width: r.width, height: r.height }));
  return [...PETS.map((p) => entry(p, false)), ...custom];
}

// Any request body: ?. and String() read missing fields as ""
function validatePetUpload(body: { [field: string]: unknown } | null | undefined): OrRefusal<PetUpload, UploadRefusal> {
  const label = String(body?.label || "")
    .trim()
    .replace(/\s+/g, " ");
  if (!label || label.length > PET_LIMITS.maxLabel)
    return { status: 400, reason: "invalid_label", error: `Name the pet (1-${PET_LIMITS.maxLabel} characters)` };
  const tier = String(body?.tier || "");
  if (!TIERS.includes(tier)) return { status: 400, reason: "invalid_tier", error: "Pick a tier" };
  const stat = tier === "legendary" ? "" : String(body?.stat || "");
  if (tier !== "legendary" && !isPetStat(stat))
    return { status: 400, reason: "invalid_stat", error: "Pick the stat it boosts" };
  const stat2 = tier === "epic" ? String(body?.stat2 || "") : "";
  if (tier === "epic" && (!isPetStat(stat2) || stat2 === stat))
    return { status: 400, reason: "invalid_stat", error: "Epic pets boost two different stats" };
  const b64 = String(body?.image || "").replace(/^data:[^,]*;base64,/, "");
  if (!b64) return { status: 400, reason: "invalid_image", error: "Choose a PNG image" };
  if (b64.length > Math.ceil(PET_LIMITS.maxBytes / 3) * 4)
    return { status: 413, reason: "image_too_large", error: "The image is larger than 64 KB" };
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = fromBase64(b64);
  } catch {
    return { status: 400, reason: "invalid_image", error: "The image is not valid base64" };
  }
  let size: { width: number; height: number };
  try {
    size = readPng(bytes);
  } catch (error) {
    // readPng throws only UploadError (an Error)
    return { status: 415, reason: "not_png", error: (error as Error).message };
  }
  const side = PET_LIMITS.maxSide;
  if (size.width > side || size.height > side)
    return { status: 400, reason: "image_dimensions", error: `Pets are at most ${side}x${side} pixels` };
  return { label, tier, stat, stat2, bytes, width: size.width, height: size.height };
}

// Worker side of /api/pets.
export async function handlePets(request: Request, c: PetsContext): Promise<Response> {
  if (request.method === "GET") return c.roomFetch(c.id ? "/pets/" + c.id : "/pets");
  const roles = await c.access();
  if (!roles.canManage) return json({ error: roles.reason || "Moderator role required" }, c.user ? 403 : 401);
  if (request.method === "POST" && !c.id) {
    const body = await bodyOr(c.bodyJson(request, BODY_LIMIT), ["image_too_large", "The image is larger than 64 KB"]);
    if (body instanceof Response) return body;
    const checked = validatePetUpload(body);
    if (checked.reason) return refuse(checked.status, checked.reason, checked.error);
    // canManage (checked above) is only true for a signed-in user
    return c.roomFetch("/pets", postJson({ ...body, createdBy: c.user!.id }));
  }
  if (request.method === "DELETE" && c.id) {
    if (!CUSTOM_PET_ID.test(c.id)) return refuse(404, "not_found", "Custom pet not found");
    return c.roomFetch("/pets/" + c.id, { method: "DELETE" });
  }
  return json({ error: "Method not allowed" }, 405);
}

type RoomPetsOptions = {
  path: string;
  channel: string;
  config: PetPriceConfig;
  onDelete?: (id: string, wore: boolean) => void;
};
/** A room: its storage, and ChannelRoom's transaction when it has one (kept rows and the state cache stay right). */
type PetsRoom = { ctx: DurableObjectState; transaction?: <T>(fn: () => T) => T };
// The profiles or builds JSON a pet id can sit in, as text; an id is [a-z0-9-] so no LIKE wildcard needs escaping.
const inJson = (id: string) => `%"${id}"%`;
// A builds.data row, or null when it isn't a JSON object (this code only ever writes one).
const isRecord = (value: unknown): value is { [field: string]: unknown } =>
  typeof value === "object" && value !== null && !Array.isArray(value);
function parseBuild(data: string): { [field: string]: unknown } | null {
  try {
    const value: unknown = JSON.parse(data);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

// Durable Object side: /pets and /pets/<id>. onDelete(id, wore) clears the pet from fighters and tells the room whether anyone wore it.
export async function handleRoomPets(
  room: PetsRoom,
  request: Request,
  { path, channel, config, onDelete }: RoomPetsOptions,
): Promise<Response> {
  const sql = room.ctx.storage.sql;
  const id = path.startsWith("/pets/") ? path.slice(6) : "";
  if (!id && request.method === "GET")
    return json({ pets: petCatalog(sql, channel, config), hatPricePerWin: config.hatPricePerWin, limits: PET_LIMITS });
  if (!id && request.method === "POST") {
    // Any JSON (never undefined): validatePetUpload refuses anything but an object and checks every field it reads
    const body = await request.json<{ [field: string]: unknown }>().catch(() => undefined);
    if (body === undefined) return refuse(400, "invalid_upload", "Invalid JSON");
    const pet = validatePetUpload(body);
    if (pet.reason) return refuse(pet.status, pet.reason, pet.error);
    const newId = slugId("p-", pet.label, "pet"),
      createdBy = String(body.createdBy || "unknown").slice(0, 64);
    const inserted = writeTransaction(room.ctx, () => {
      // COUNT(*) always returns one row
      if (sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM custom_pets").toArray()[0]!.n >= PET_LIMITS.maxPets)
        return false;
      sql.exec(
        "INSERT INTO custom_pets (id, label, tier, stat, stat2, png, bytes, width, height, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        newId,
        pet.label,
        pet.tier,
        pet.stat,
        pet.stat2,
        pet.bytes,
        pet.bytes.byteLength,
        pet.width,
        pet.height,
        createdBy,
        Date.now(),
      );
      return true;
    });
    const full = `This channel already has ${PET_LIMITS.maxPets} custom pets; delete one first`;
    if (!inserted) return refuse(409, "pet_limit_reached", full);
    return json({ ok: true, item: petCatalog(sql, channel, config).find((p) => p.id === newId) }, 201);
  }
  if (id && request.method === "GET") {
    const row =
      CUSTOM_PET_ID.test(id) &&
      sql.exec<{ png: ArrayBuffer }>("SELECT png FROM custom_pets WHERE id = ?", id).toArray()[0];
    return row ? png(row.png, "public, max-age=300") : json({ error: "Not found" }, 404);
  }
  if (id && request.method === "DELETE") {
    if (!CUSTOM_PET_ID.test(id) || !sql.exec("SELECT 1 FROM custom_pets WHERE id = ?", id).toArray().length)
      return refuse(404, "not_found", "Custom pet not found");
    // ChannelRoom.transaction (kept rows off, state cache dropped on a throw) when the caller is one; a bare ctx still
    // gets a storage transaction.
    const inTransaction = <T>(fn: () => T): T =>
      room.transaction ? room.transaction(fn) : writeTransaction(room.ctx, fn);
    inTransaction(() => {
      sql.exec("DELETE FROM custom_pets WHERE id = ?", id);
      sql.exec("DELETE FROM owned_items WHERE kind = 'pet' AND item_id = ?", id);
      // Whoever brought it, in any slot: the pack closes its gap, so a follower leads when the lead was deleted.
      const wearing = sql
        .exec<{ user_id: string; pet: string; more_pets: string; pet_spots: string }>(
          "SELECT user_id, pet, more_pets, pet_spots FROM profiles WHERE pet = ? OR ',' || more_pets || ',' LIKE ?",
          id,
          `%,${id},%`,
        )
        .toArray();
      for (const row of wearing) {
        const pack = stripDeletedPetFromPack(row.pet, row.more_pets, id, row.pet_spots);
        sql.exec(
          "UPDATE profiles SET pet = ?, more_pets = ?, pet_spots = ? WHERE user_id = ?",
          pack.pet,
          joinMorePets(pack.morePets),
          joinPetSpots(pack.petSpots, pack.petSpots.length),
          row.user_id,
        );
      }
      // Saved builds hold the same pack as JSON; a row that didn't bring the pet keeps its text untouched.
      for (const row of sql
        .exec<{ user_id: string; slot: number; data: string }>(
          "SELECT user_id, slot, data FROM builds WHERE data LIKE ?",
          inJson(id),
        )
        .toArray()) {
        const build = parseBuild(row.data);
        if (!build) continue;
        const pack = stripDeletedPetFromPack(build.pet, build.morePets, id, build.petSpots);
        if (!pack.changed) continue;
        sql.exec(
          "UPDATE builds SET data = ? WHERE user_id = ? AND slot = ?",
          JSON.stringify({ ...build, pet: pack.pet, morePets: pack.morePets, petSpots: pack.petSpots }),
          row.user_id,
          row.slot,
        );
      }
      onDelete?.(id, wearing.length > 0);
    });
    return json({ ok: true, id });
  }
  return json({ error: "Method not allowed" }, 405);
}
