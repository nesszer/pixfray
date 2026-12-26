// A room at its socket cap closes its oldest viewer with code 1013 ("room full"). Retrying at the normal backoff just
// evicts another viewer, so a room-full close waits longer. Shared by the overlay client and the admin page.
export const ROOM_FULL_CODE = 1013;
// A socket open this long ends a room-full streak: the room has room again.
export const ROOM_FULL_RESET_MS = 60_000;
const ROOM_FULL_BASE_MS = 30_000;
const ROOM_FULL_MAX_BASE_MS = 150_000;

/** The wait before a retry after `roomFullCount` room-full closes in a row (0 for the first), with jitter up to the base. */
export function roomFullWaitMs(roomFullCount: number, random = Math.random()): number {
  const base = Math.min(ROOM_FULL_MAX_BASE_MS, ROOM_FULL_BASE_MS * 2 ** roomFullCount);
  return base + Math.floor(random * base);
}
