// The header that carries INTERNAL_SECRET from the Worker to the rooms and AuthStore.
// Workers Logs store request headers and only hide a value when the header's name has a word like "secret" in it, so
// "X-Mini-Internal" shows the secret there. The rename takes two releases, because during a gradual rollout a Worker can
// call a room on the other version (docs/LIVE_FIX.md "Hide the internal secret in the logs"):
// 1. every receiver takes both names, senders keep the old one (this release);
// 2. once that is at 100%, SEND_HEADER becomes INTERNAL_HEADER, and OLD_INTERNAL_HEADER goes a release later.
export const INTERNAL_HEADER = "X-Mini-Internal-Secret";
export const OLD_INTERNAL_HEADER = "X-Mini-Internal";
export const SEND_HEADER = OLD_INTERNAL_HEADER;

/** The secret a request carries, under either name, or null. */
export const sentSecret = (request: Request): string | null =>
  request.headers.get(INTERNAL_HEADER) ?? request.headers.get(OLD_INTERNAL_HEADER);
