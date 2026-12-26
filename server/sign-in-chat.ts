import { record } from "./auth.ts";
import type { ChannelRecord } from "./channels.ts";
import type { ChatStatus } from "./game.ts";
import type { Env } from "./env.ts";

/** How long sign-in waits for the bot to join; a slower join finishes after the response. */
export const JOIN_WAIT_MS = 5000;

type Chat = {
  status: (channel: string) => Promise<Response>;
  connect: (channel: string) => Promise<Response>;
  disconnect: (channel: string) => Promise<Response>;
  waitUntil?: (p: Promise<unknown>) => void;
};

/** Sign-in joins the PixFray bot to chat (auth.ts asks, with no takeover). A paused channel is left alone, and a chat that
 * was deliberately disconnected stays so unless the person clicked "Add the PixFray bot" (asked). Returns whether chat is
 * joined; any failure is logged, and after a failure or JOIN_WAIT_MS sign-in goes on with bot=allowed. */
export async function joinChatOnSignIn(
  env: Env,
  channel: string,
  asked: boolean,
  chat: Chat,
  waitMs: number = JOIN_WAIT_MS,
): Promise<boolean> {
  const joining = join(env, channel, asked, chat).catch((e) => {
    // the thrown value is unknown; only its message is logged
    console.warn("sign-in chat join skipped", (e as Error | undefined)?.message);
    return false;
  });
  let timer: ReturnType<typeof setTimeout> | null = null;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      chat.waitUntil?.(joining);
      resolve(false);
    }, waitMs);
  });
  const joined = await Promise.race([joining, late]);
  clearTimeout(timer);
  return joined;
}
async function join(env: Env, channel: string, asked: boolean, chat: Chat): Promise<boolean> {
  // the record itself, not channelState: its per-isolate copy can miss a pause for up to a minute (built-ins have no record)
  const rec = await record<ChannelRecord | null>(env, "channel:" + channel);
  if (rec?.pausedAt) return false;
  const res = await chat.status(channel);
  if (!res.ok) throw new Error("chat status " + res.status); // unknown: the chat may be off on purpose
  const current = await res.json<ChatStatus>();
  if (current.connected) return true;
  if (!asked && current.status === "disconnected" && current.checkedAt > 0) return false;
  if (!(await chat.connect(channel)).ok) return false;
  return stillOn(env, channel, rec, chat);
}
// The owner may pause or remove the channel while the connect waits: read the record again, and if it is now paused or gone,
// disconnect chat the way the admin button does and report not joined. An unreadable re-check keeps the connection.
async function stillOn(env: Env, channel: string, before: ChannelRecord | null, chat: Chat): Promise<boolean> {
  let after: ChannelRecord | null;
  try {
    after = await record<ChannelRecord | null>(env, "channel:" + channel);
  } catch (e) {
    console.warn("sign-in chat recheck skipped", e instanceof Error ? e.message : undefined);
    return true;
  }
  const gone = before !== null && after === null;
  if (!after?.pausedAt && !gone) return true;
  await chat.disconnect(channel);
  return false;
}
