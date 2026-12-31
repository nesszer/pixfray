// Normalized chat events and the per-platform adapter registry (docs/CONTRACTS.md §1 and §8).
// A platform's webhook/chat code builds a NormalizedChatEvent; toRoomBotMessage turns it into the exact BotMessage
// shape ChannelRoom.eventsub() already reads, so the duel engine stays platform-agnostic.
import { PLATFORM_CAPS, PLATFORM_IDS, userIdPlatform, type PlatformCaps, type PlatformId } from "./platforms.ts";
import type { ChatEvent } from "./model.ts";
import type { BotMessage } from "./room-shared.ts";

export type NormalizedChatEvent = {
  platform: PlatformId;
  channelKey: string;
  subscriptionId: string;
  messageId: string;
  timestamp: number;
  broadcasterId: string;
  chatterId: string;
  username: string;
  displayName: string;
  color: string;
  text: string;
  isBroadcaster: boolean;
  isMod: boolean;
};

/** A platform's chat hooks. Phase 1 fills the capability flags and the event bridge; later phases add send/check. */
export type ChatAdapter = {
  platform: PlatformId;
  caps: PlatformCaps;
  /** Post one chat line for a channel, when the platform has chat output wired. */
  sendChat?: (channel: string, message: string) => Promise<{ sent: boolean; reason?: string }>;
  /** Check a channel's chat subscription, when the platform has a subscription to check. */
  checkSubscription?: (subscriptionId: string) => Promise<string | null>;
};

const adapters = new Map<PlatformId, ChatAdapter>();
for (const platform of PLATFORM_IDS) adapters.set(platform, { platform, caps: PLATFORM_CAPS[platform] });

/** The adapter for a platform; an unregistered platform falls back to Twitch's read-only entry. */
export function getChatAdapter(platform: PlatformId): ChatAdapter {
  return adapters.get(platform) ?? { platform: "twitch", caps: PLATFORM_CAPS.twitch };
}
/** Replaces a platform's adapter (tests and later phases). */
export function registerChatAdapter(adapter: ChatAdapter): void {
  adapters.set(adapter.platform, adapter);
}

/** Converts a normalized event into the BotMessage shape /eventsub and the room's chat code already read. */
export function toRoomBotMessage(ev: NormalizedChatEvent): BotMessage {
  const event: ChatEvent = {
    broadcaster_user_id: ev.broadcasterId,
    broadcaster_user_login: ev.channelKey,
    chatter_user_id: ev.chatterId,
    chatter_user_login: ev.username,
    chatter_user_name: ev.displayName,
    color: ev.color,
    message_id: ev.messageId,
    message: { text: ev.text },
    mod: ev.isMod || ev.isBroadcaster,
  };
  return {
    messageId: ev.messageId,
    messageType: "notification",
    subscription: { id: ev.subscriptionId, status: "enabled" },
    timestamp: ev.timestamp,
    event,
  };
}

/** True when a chat user id belongs to the given platform (a Twitch id is bare, others are prefixed). */
export const chatUserOnPlatform = (userId: string, platform: PlatformId): boolean =>
  userIdPlatform(userId) === platform;
