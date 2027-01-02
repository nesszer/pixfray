// Shop tiles are built only while their panel or section is shown. A rebuild that skips a hidden container leaves its
// key waiting; showing the panel or section draws the waiting ones then.
export type ShopKey = "hats" | "pets" | `item:${string}`;
const waiting = new Set<ShopKey>();

// True when the container is shown and should be drawn now; a hidden one waits for its reveal.
export function renderNow(key: ShopKey, shown: boolean): boolean {
  if (shown) waiting.delete(key);
  else waiting.add(key);
  return shown;
}

// Waiting keys that are shown now, removed from the set so the rebuild they trigger sees them as shown.
export function readyKeys(shown: (key: ShopKey) => boolean): ShopKey[] {
  const out: ShopKey[] = [];
  for (const key of waiting) {
    if (!shown(key)) continue;
    waiting.delete(key);
    out.push(key);
  }
  return out;
}
