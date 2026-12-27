// Twitch's Ratelimit-Reset header holds the epoch second when a limit lifts. Null when it is missing or not whole digits.
export const resetWaitMs = (header: string | null): number | null => {
  const value = header?.trim() ?? "";
  return /^\d+$/.test(value) ? Number(value) * 1000 - Date.now() : null;
};
