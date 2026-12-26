// The bare mod page (/admin/ without ?channel=) for a signed-in streamer: their own channel's controls. Decided here,
// so the page doesn't load once to find out and then jump. Anyone else gets the page's sign-in or set-up message.
import { access, session } from "./auth.ts";
import { channelState, isOn } from "./channels.ts";
import type { Env } from "./env.ts";
import { requestReads } from "./request-auth.ts";

export async function ownAdmin(request: Request, env: Env, url: URL): Promise<string | null> {
  if (!env.AUTH_SECRET || !env.INTERNAL_SECRET) return null;
  try {
    const read = await requestReads(request, env, ""); // "": the signed-in account's own channel
    const user = (await session(request, env, read))?.user;
    if (!user?.login) return null;
    const st = await channelState(env, user.login, read);
    if (!isOn(st) && st !== "paused") return null;
    if (!(await access(env, user, user.login, read)).canManage) return null;
    const to = new URL(url);
    to.searchParams.set("channel", user.login);
    return to.href;
  } catch {
    return null;
  }
}
