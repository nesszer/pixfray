// The answer shape that the Cloudflare and GitHub REST calls share (server/cloudflare.ts, server/developer.ts).
import type { Parsed } from "./parse.ts";

/**
 * A GitHub or Cloudflare REST answer: data is what the call's parser (server/parse.ts) answered. A refusal carries the
 * error status, or the ok status of an answer the parser refused, and GitHub's message when there is one.
 */
export type ApiResult<T> = { ok: true; status: number; data: T } | { ok: false; status: number; message: unknown };
/** Reads an answer's JSON (undefined when it is not JSON, null for 204 No Content). */
export type Reader<T> = (answer: unknown) => Parsed<T>;
export const ok = <T>(status: number, data: T): ApiResult<T> => ({ ok: true, status, data });
export const refused = <T>(status: number, message: unknown): ApiResult<T> => ({ ok: false, status, message });
