// The bot account as a command target: refused with one reply on every chat path (Twitch chat and the local bridge).
import { getProfileByUsername, normalizeUsername } from "./room-shared.ts";
import type { ChannelRoom } from "./channel.ts";
import type { Config } from "./model.ts";
import type { PlatformId } from "./platforms.ts";

const BOT_TARGET_ACTIONS: { [action: string]: string } = {
  give: "The bot doesn't take dollars. Give them to a rival!",
};
/** The refusal line when a command targets the bot account, or "" when it may proceed. */
export function botTargetRefusal(
  room: ChannelRoom,
  target: string,
  action: string,
  config: Config,
  platform: PlatformId,
  botId: string,
  debug: boolean,
): string {
  if (debug || !BOT_TARGET_ACTIONS[action] || !target) return "";
  const saved = getProfileByUsername(room, target, config, platform)?.userId;
  if (
    (botId !== "" && saved === botId) ||
    normalizeUsername(target, platform) === normalizeUsername(room.env?.BOT_LOGIN, platform)
  )
    return BOT_TARGET_ACTIONS[action]!; // the action is in BOT_TARGET_ACTIONS, so its line is a string
  return "";
}
