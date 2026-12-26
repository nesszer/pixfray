const PRIVATE_PATH = /(?:\/|%2F)api(?:\/|%2F)eventsub(?:\/|%2F)[0-9a-f]{32}/gi;

/** Masks the private webhook address (eventsubPath in server/eventsub.ts) in text for an error report or a terminal. */
export const maskPrivatePath = (text: string): string => text.replace(PRIVATE_PATH, "/api/eventsub/<private>");
