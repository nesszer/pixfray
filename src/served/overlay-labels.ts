// Name tag placement for the overlay, kept pure (no DOM or canvas) so Node tests can drive it directly:
// two floor-tied rows, a sideways nudge up to half a fighter, a short-name retry, and a stable order so tags
// do not jump while fighters stand still.
import { clampLabelX } from "./crown.ts";
import { truncateText } from "./text.ts";

export type Box = { lo: number; hi: number; top: number; bottom: number };
export const overlaps = (a: Box, b: Box) => a.lo < b.hi && a.hi > b.lo && a.top < b.bottom && a.bottom > b.top;
const touches = (a: Box, b: Box) => a.lo <= b.hi && a.hi >= b.lo && a.top <= b.bottom && a.bottom >= b.top;

export const NAME_FONT = "bold 16px Tahoma, system-ui, sans-serif";
export const TITLE_FONT = "bold 13px Tahoma, system-ui, sans-serif";

export type LabelItem = {
  id: string;
  x: number;
  text: string;
  shortName: string;
  color: string;
  title: string;
  titleColor: string;
  duelist: boolean;
  lastSeen: number;
  tagOrder: number;
  tagLower: boolean;
};

export type PlacedLabel = {
  id: string;
  text: string;
  color: string;
  x: number;
  y: number;
  title: string;
  titleShown: boolean;
  titleColor: string;
  titleX: number;
  titleY: number;
};

export type PlaceInput = {
  items: LabelItem[];
  width: number;
  size: number;
  floorY: number;
  measure: (font: string, text: string) => number;
  nextTagOrder: number;
};

export type PlaceResult = {
  placed: PlacedLabel[];
  boxes: Box[];
  tagOrder: Record<string, number>;
  tagLower: Record<string, boolean>;
  nextTagOrder: number;
};

/** The VICTORY ribbon's box: cosmetics.ts draws it centred at y - 1.5*s with tails on both sides. */
export function winBannerBox(x: number, y: number, s: number): Box {
  return { lo: x - 1.12 * s, hi: x + 1.12 * s, top: y - 1.67 * s, bottom: y - 1.29 * s };
}

/** The health bar's top: a pet overhead lifts it, never above y = 22. */
export function healthTop(y: number, s: number, lift: number) {
  const rest = y - s - 20;
  return lift > 0 ? Math.max(Math.min(22, rest), rest - lift) : rest;
}

/** The lowest baseline a fighter's floating text or die may start at: above its bar, pet or hat. */
export function fighterClearY(y: number, s: number, overheadLift: number, hasHealth: boolean, hatTop: number | null) {
  if (hasHealth) return healthTop(y, s, overheadLift) - 20;
  const plain = y - s - 40;
  const lifted = y - s - 12 - overheadLift;
  const hat = hatTop === null ? Number.POSITIVE_INFINITY : hatTop - 6;
  return Math.min(plain, lifted, hat);
}

const rank = (it: LabelItem) => (it.duelist ? 0 : it.tagOrder > 0 ? 1 : 2);
const compareItems = (a: LabelItem, b: LabelItem) => {
  const ra = rank(a),
    rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 0) {
    const ao = a.tagOrder > 0 ? a.tagOrder : Number.POSITIVE_INFINITY,
      bo = b.tagOrder > 0 ? b.tagOrder : Number.POSITIVE_INFINITY;
    if (ao !== bo) return ao - bo;
    return b.lastSeen - a.lastSeen;
  }
  if (ra === 1) return a.tagOrder - b.tagOrder;
  return b.lastSeen - a.lastSeen;
};

const offsetsFor = (size: number) => {
  const limit = Math.round(size / 2),
    out = [0];
  for (let d = 2; d <= limit; d += 2) out.push(-d, d);
  if (limit >= 1 && limit % 2 === 1) out.push(-limit, limit);
  return out;
};

type Work = { item: LabelItem; name: string; nameW: number; title: string; titleW: number };
type PlacedRec = { placed: PlacedLabel; boxes: Box[]; titleBox: Box | null };
type PassOpts = { width: number; size: number; topY: number; lowY: number };

const labelBox = (x: number, w: number, y: number): Box => ({
  lo: x - w / 2 - 4,
  hi: x + w / 2 + 4,
  top: y - 12,
  bottom: y + 3,
});
const padBox = (b: Box): Box => ({ lo: b.lo - 3, hi: b.hi + 3, top: b.top, bottom: b.bottom });

function runPass(work: Work[], opts: PassOpts) {
  const { width, size, topY, lowY } = opts;
  const offsets = offsetsFor(size);
  const placedNames: Box[] = [];
  const titles: { owner: string; box: Box }[] = [];
  const records: PlacedRec[] = [];
  const byId = new Map<string, PlacedRec>();
  const failed: string[] = [];
  const dropTitles = (nameBox: Box) => {
    for (let i = titles.length - 1; i >= 0; i--) {
      const t = titles[i];
      if (!t || !overlaps(nameBox, t.box)) continue;
      titles.splice(i, 1);
      const rec = byId.get(t.owner);
      if (!rec) continue;
      rec.placed.titleShown = false;
      rec.titleBox = null;
      rec.boxes = rec.boxes.filter((b) => b !== t.box);
    }
  };
  for (const w of work) {
    const item = w.item;
    const attempt = (rowY: number, withTitle: boolean, checkTitles: boolean) => {
      const titleW = withTitle && w.title ? w.titleW : 0;
      const span = Math.max(w.nameW, titleW);
      const baseX = clampLabelX(item.x, span, width);
      for (const off of offsets) {
        const x = clampLabelX(baseX + off, span, width);
        const nameBox = labelBox(x, w.nameW, rowY);
        const titleBox = titleW ? labelBox(x, titleW, lowY) : null;
        const topRow = rowY === topY;
        const checkName = topRow && item.tagLower ? padBox(nameBox) : nameBox;
        const checkTitle = titleBox && topRow && item.tagLower ? padBox(titleBox) : titleBox;
        if (placedNames.some((o) => overlaps(checkName, o))) continue;
        if (checkTitle && placedNames.some((o) => overlaps(checkTitle, o))) continue;
        if (checkTitles) {
          if (titles.some((t) => overlaps(checkName, t.box))) continue;
          if (checkTitle && titles.some((t) => overlaps(checkTitle, t.box))) continue;
        }
        return { x, nameBox, titleBox };
      }
      return null;
    };
    let res = attempt(topY, true, true);
    let rowY = topY;
    if (!res) {
      res = attempt(lowY, false, true);
      rowY = lowY;
    }
    if (!res) {
      res = attempt(topY, false, false);
      rowY = topY;
      if (res) dropTitles(res.nameBox);
    }
    if (!res) {
      res = attempt(lowY, false, false);
      rowY = lowY;
      if (res) dropTitles(res.nameBox);
    }
    if (!res) {
      failed.push(item.id);
      continue;
    }
    placedNames.push(res.nameBox);
    const boxes: Box[] = [res.nameBox];
    let titleShown = false;
    if (res.titleBox) {
      titleShown = true;
      boxes.push(res.titleBox);
      titles.push({ owner: item.id, box: res.titleBox });
    }
    const placed: PlacedLabel = {
      id: item.id,
      text: w.name,
      color: item.color,
      x: res.x,
      y: rowY,
      title: w.title,
      titleShown,
      titleColor: item.titleColor,
      titleX: res.x,
      titleY: lowY,
    };
    const rec: PlacedRec = { placed, boxes, titleBox: res.titleBox };
    records.push(rec);
    byId.set(item.id, rec);
  }
  return { records, failed };
}

/**
 * Places every fighter's name tag: duelists first, then tags in their first-drawn order, then newest chatters.
 * A tag nudges sideways, then drops to the title row; a name beats a title. If a tag still fails, the placement
 * runs once more with short names for the failed tags and the tags touching them; a name that still fails is skipped.
 */
export function placeLabels(input: PlaceInput): PlaceResult {
  const { items, width, size, floorY, measure, nextTagOrder } = input;
  const topY = Math.round(floorY) + 18,
    lowY = Math.round(floorY) + 33;
  const sorted = [...items].sort(compareItems);
  const byItem = new Map(items.map((item) => [item.id, item]));
  const workFor = (shortened: Set<string>): Work[] =>
    sorted.map((item) => {
      const name = shortened.has(item.id) ? truncateText(item.shortName, 12, "…") : item.text;
      return {
        item,
        name,
        nameW: measure(NAME_FONT, name),
        title: item.title,
        titleW: item.title ? measure(TITLE_FONT, item.title) : 0,
      };
    });
  const opts: PassOpts = { width, size, topY, lowY };
  let work = workFor(new Set());
  let pass = runPass(work, opts);
  if (pass.failed.length) {
    const shortSet = new Set<string>(pass.failed);
    const normal: Box[] = [];
    for (const id of pass.failed) {
      const item = byItem.get(id);
      if (!item) continue;
      const w = measure(NAME_FONT, item.text);
      const x = clampLabelX(item.x, w, width);
      normal.push(labelBox(x, w, topY), labelBox(x, w, lowY));
    }
    for (const rec of pass.records) {
      if (shortSet.has(rec.placed.id)) continue;
      if (rec.boxes.some((b) => normal.some((n) => touches(b, n)))) shortSet.add(rec.placed.id);
    }
    work = workFor(shortSet);
    pass = runPass(work, opts);
  }
  const tagOrder: Record<string, number> = {};
  const tagLower: Record<string, boolean> = {};
  for (const item of items) {
    tagOrder[item.id] = 0;
    tagLower[item.id] = false;
  }
  let next = nextTagOrder;
  const placed: PlacedLabel[] = [];
  for (const rec of pass.records) {
    const pl = rec.placed;
    placed.push(pl);
    const item = byItem.get(pl.id);
    tagOrder[pl.id] = item && item.tagOrder > 0 ? item.tagOrder : next++;
    tagLower[pl.id] = Math.abs(pl.y - lowY) < 0.5;
  }
  return { placed, boxes: pass.records.flatMap((r) => r.boxes), tagOrder, tagLower, nextTagOrder: next };
}

/** Finds a free spot for a floating label (box halfW around x, y-22..y+4) avoiding every obstacle box. */
export function findFloatSlot(
  anchor: { x: number; y: number },
  halfW: number,
  obstacles: readonly Box[],
  stageW: number,
  stageH: number,
  gap = 2,
): { x: number; y: number } | null {
  const span = halfW * 2;
  const xs: number[] = [clampLabelX(anchor.x, span, stageW)];
  for (const o of obstacles) {
    xs.push(clampLabelX(o.hi + halfW + gap, span, stageW));
    xs.push(clampLabelX(o.lo - halfW - gap, span, stageW));
  }
  const ys: number[] = [anchor.y];
  for (const o of obstacles) {
    ys.push(o.bottom + 22 + gap);
    ys.push(o.top - 4 - gap);
  }
  const seen = new Set<string>();
  const candidates: { x: number; y: number; cost: number; dx: number }[] = [];
  for (const x of xs)
    for (const y of ys) {
      if (y < 28 || y + 4 > stageH) continue;
      const key = x + "," + y;
      if (seen.has(key)) continue;
      seen.add(key);
      const dx = Math.abs(x - anchor.x);
      const dy = Math.abs(y - anchor.y);
      candidates.push({ x, y, cost: 1.5 * dx + dy, dx });
    }
  candidates.sort((a, b) => a.cost - b.cost || a.dx - b.dx || a.y - b.y || a.x - b.x);
  for (const c of candidates) {
    const box: Box = { lo: c.x - halfW, hi: c.x + halfW, top: c.y - 22, bottom: c.y + 4 };
    if (obstacles.some((o) => touches(box, o))) continue;
    return { x: c.x, y: c.y };
  }
  return null;
}
