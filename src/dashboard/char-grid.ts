// Pure rules for the fighter page's character grid: its groups, matches and which tiles show before "Show all".
import { CHARACTER_GROUPS } from "../character-groups.ts";
// The fields the grid reads from a catalog entry (CatalogEntry in thumb.ts adds the sprite fields).
export type CharEntry = { id: string; label?: string; custom?: boolean; owner?: string };

export const FIRST = 12;
export const groupsOf = (entry: CharEntry) =>
  entry.custom ? ["custom"] : CHARACTER_GROUPS.filter((g) => g.ids.includes(entry.id)).map((g) => g.id);
export const charGroups = (list: CharEntry[]) => [
  { id: "all", label: "All" },
  ...CHARACTER_GROUPS.filter((g) => list.some((e) => groupsOf(e).includes(g.id))),
  ...(list.some((e) => e.custom) ? [{ id: "custom", label: "Channel originals" }] : []),
];
export const matchesChar = (entry: CharEntry, q: string, group: string) => {
  const query = q.trim().toLowerCase(),
    name = (entry.label || entry.id).toLowerCase() + " " + entry.id;
  return (!query || name.includes(query)) && (group === "all" || groupsOf(entry).includes(group));
};
// Collapsed, unfiltered grid: the first 12 tiles plus the picked one, in catalog order.
export const firstTiles = (list: CharEntry[], picked: string | undefined, first = FIRST) => {
  const ids = new Set(list.slice(0, first).map((e) => e.id));
  const pickedEntry = picked ? list.find((e) => e.id === picked) : undefined;
  if (pickedEntry) ids.add(pickedEntry.id);
  return list.filter((e) => ids.has(e.id));
};
