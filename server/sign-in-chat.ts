import { channelState } from "./channels.ts";
import type { ChatStatus } from "./game.ts";
import type { Env } from "./env.ts";

/** Sign-in joins the PixFray bot to chat (auth.ts asks, with no takeover). A paused channel is left alone, and a chat that
 * was deliberately disconnected stays so unless the person clicked "Add the PixFray bot" (asked). Returns whether chat is
 * joined; any failure is logged and sign-in goes on with bot=allowed. */
export async function joinChatOnSignIn(
  env: Env,
  channel: string,
  asked: boolean,
  chat: { status: (channel: string) => Promise<ChatStatus>; connect: (channel: string) => Promise<Response> },
): Promise<boolean> {
  try {
    if ((await channelState(env, channel)) === "paused") return false;
    const current = await chat.status(channel);
    if (current.connected) return true;
    if (!asked && current.status === "disconnected" && current.checkedAt > 0) return false;
    return (await chat.connect(channel)).ok;
  } catch (e) {
    // the thrown value is unknown; only its message is logged
    console.warn("sign-in chat join skipped", (e as Error | undefined)?.message);
    return false;
  }
}
