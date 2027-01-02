// The chat boss's sound styles by id, the first one the default: config bossSounds (server/boss.ts) and what each one
// plays (src/served/boss-sound-styles.ts, which the browser loads alone, so it keeps its own copy of these ids).
export const BOSS_SOUND_IDS = ["classic", "deep", "arcade", "soft", "off"] as const;
export type BossSoundStyle = (typeof BOSS_SOUND_IDS)[number];
export const isBossSoundStyle = (v: unknown): v is BossSoundStyle => BOSS_SOUND_IDS.some((id) => id === v);
