import { cleanBossSounds } from "./boss.ts";
import { DEFAULT_CONFIG } from "./model.ts";
import type { Config } from "./model.ts";

// unknown[] so includes() can test values nobody has checked yet.
export const ANNOUNCE: readonly unknown[] = ["off", "top", "bottom"];
export const ON_STREAM: [number, number] = [15, 100];

export function normalizeConfig(config: { [key: string]: unknown } | null | undefined): Config {
  // The defaults hold only plain values (abilities is handled separately), and every field below is copied or rebuilt, so no clone is needed.
  const merged: { [key: string]: unknown; abilities: { [name: string]: { [key: string]: unknown } } } = {
    ...DEFAULT_CONFIG,
    ...(config && typeof config === "object" ? config : {}),
    abilities: {
      ...DEFAULT_CONFIG.abilities,
      ...(config?.abilities && typeof config.abilities === "object" ? config.abilities : {}),
    },
  };
  for (const [key, value] of Object.entries(DEFAULT_CONFIG)) {
    if (key === "abilities") continue;
    if (typeof value === "boolean") merged[key] = Boolean(merged[key]);
    else if (key === "announce") merged[key] = ANNOUNCE.includes(merged[key]) ? merged[key] : value;
    else if (key === "maxOnStream")
      merged[key] = Number.isInteger(merged[key]) ? Math.max(ON_STREAM[0], Math.min(ON_STREAM[1], merged[key])) : value;
    else if (key === "overlaySize")
      merged[key] = Number.isInteger(merged[key]) ? Math.max(24, Math.min(96, merged[key])) : value;
    else if (!Number.isInteger(merged[key])) merged[key] = key === "bossSounds" ? cleanBossSounds(merged[key]) : value;
  }
  for (const [name, defaults] of Object.entries(DEFAULT_CONFIG.abilities)) {
    const candidate = merged.abilities[name] ?? {};
    merged.abilities[name] = {};
    for (const [key, value] of Object.entries(defaults)) {
      // set to {} just above
      merged.abilities[name]![key] = Number.isInteger(candidate[key]) ? candidate[key] : value;
    }
  }
  delete merged.relayLeaseMs;
  delete merged.lootDropWaitMin; // !drop waited this long after the last drop until 0.41
  delete merged.giveMaxPerStream; // !give's per-stream limit, removed 2026-12-05
  // every field was checked above, or reset to its default
  return merged as Config;
}
