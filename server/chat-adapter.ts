// Normalized chat events and the per-platform adapter registry (docs/CONTRACTS.md §1 and §8).
// A platform's webhook/chat code builds a NormalizedChatEvent; toRoomBotMessage turns it into the exact BotMessage
// shape ChannelRoom.eventsub() already reads, so the duel engine stays platform-agnostic.
import {
  PLATFORM_CAPS,
  PLATFORM_IDS,
  channelPlatform,
  channelSlug,
  userIdPlatform,
  type PlatformCaps,
  type PlatformId,
} from "./platforms.ts";
import {
  checkChatSubscription,
  connectChat as connectTwitchChat,
  disconnectChat as disconnectTwitchChat,
  liveStream as liveTwitchStream,
  sendChatMessage,
  twitchUserId,
} from "./eventsub.ts";
import { accountCreatedAt } from "./accounts.ts";
import type { ChatLine, ChatSubscriptionSummary, ConnectChatOptions } from "./eventsub.ts";
import type { Env } from "./env.ts";
import type { ChatEvent, SendResult } from "./model.ts";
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

/** The result of an hourly subscription reconciliation. */
export type SubscriptionCheck = { status: string; subscriptionId?: string; createdAt?: number };

/** A platform's chat hooks. Missing operations (or a false capability) degrade cleanly instead of calling Twitch. */
export type ChatAdapter = {
  platform: PlatformId;
  caps: PlatformCaps;
  /** Post one chat line for a channel, when the platform has chat output wired. */
  sendChat?: (env: Env, line: ChatLine & { channel: string }) => Promise<SendResult>;
  /** Check a channel's chat subscription, when the platform has a subscription to check. */
  checkSubscription?: (env: Env, channel: string, subscriptionId: string) => Promise<string | null>;
  /** Reconcile a channel's chat subscription (repair or report a new id), when the platform can do more than check. */
  reconcileSubscription?: (env: Env, channel: string, subscriptionId: string) => Promise<SubscriptionCheck | null>;
  /** Ask whether a channel is live. */
  liveStream?: (env: Env, channel: string) => Promise<{ id: string; startedAt: number } | null>;
  /** When an account was created (ms), 0 when unknown. */
  accountCreatedAt?: (env: Env, userId: string) => Promise<number>;
  /** Connect a channel's chat subscription. */
  connectChat?: (env: Env, opts: ConnectChatOptions & { channel: string }) => Promise<ChatSubscriptionSummary>;
  /** Disconnect a channel's chat subscription. */
  disconnectChat?: (env: Env, opts: { channel: string; subscriptionId?: string | null; url: URL }) => Promise<void>;
  /** Resolve a channel slug to its platform broadcaster id (the bot-account connect path). */
  channelUserId?: (env: Env, channel: string) => Promise<string>;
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

// The default Twitch adapter wraps the existing EventSub/Helix functions unchanged.
registerChatAdapter({
  platform: "twitch",
  caps: PLATFORM_CAPS.twitch,
  sendChat: (env, line) => sendChatMessage(env, line),
  checkSubscription: (env, _channel, subscriptionId) => checkChatSubscription(env, subscriptionId),
  liveStream: (env, channel) => liveTwitchStream(env, channelSlug(channel)),
  accountCreatedAt: (env, userId) => accountCreatedAt(env, userId),
  connectChat: (env, opts) => connectTwitchChat(env, opts),
  disconnectChat: (env, opts) => disconnectTwitchChat(env, opts),
  channelUserId: (env, channel) => twitchUserId(env, channelSlug(channel)),
});

/** The platform adapter's account-age lookup; 0 when the platform has no account-age capability. */
export function lookupAccountAge(env: Env, userId: string): Promise<number> {
  const platform = userIdPlatform(userId);
  if (!platform) return Promise.resolve(0);
  const adapter = getChatAdapter(platform);
  return adapter.caps.accountAge && adapter.accountCreatedAt
    ? adapter.accountCreatedAt(env, userId)
    : Promise.resolve(0);
}

/** Whether a platform has a chat subscription to check, and how long until the room should check it. */
export function subscriptionCheckDue(
  channel: string,
  chat: { subscriptionId?: string; checkedAt?: number; connected?: boolean } | undefined,
  checkMs: number,
  pendingMs: number,
): number | null {
  const adapter = getChatAdapter(channelPlatform(channel) ?? "twitch");
  if (!adapter.caps.webhookPush || !(adapter.reconcileSubscription || adapter.checkSubscription)) return null;
  const id = chat?.subscriptionId || "";
  if (!id || id.startsWith("local-")) return null;
  return (Number(chat?.checkedAt) || 0) + (chat?.connected ? checkMs : pendingMs);
}

/** Ask a channel's platform adapter for its chat subscription status; null when it has no check. */
export async function checkChannelSubscription(
  env: Env,
  channel: string,
  subscriptionId: string,
): Promise<string | null> {
  const adapter = getChatAdapter(channelPlatform(channel) ?? "twitch");
  return adapter.checkSubscription ? adapter.checkSubscription(env, channel, subscriptionId) : null;
}

/** Reconcile a channel's subscription: the platform's richer hook when present, else its status check. */
export async function reconcileChannelSubscription(
  env: Env,
  channel: string,
  subscriptionId: string,
): Promise<SubscriptionCheck | null> {
  const adapter = getChatAdapter(channelPlatform(channel) ?? "twitch");
  if (adapter.reconcileSubscription) return adapter.reconcileSubscription(env, channel, subscriptionId);
  if (!adapter.checkSubscription) return null;
  const status = await adapter.checkSubscription(env, channel, subscriptionId);
  return status === null ? null : { status };
}

/** Send one chat line through the channel's platform adapter; null when chat output is not wired for it. */
export function sendChatTo(
  env: Env,
  channel: string,
  broadcasterId: string,
  line: Omit<ChatLine, "broadcasterId">,
): Promise<SendResult> | null {
  const adapter = getChatAdapter(channelPlatform(channel) ?? userIdPlatform(broadcasterId) ?? "twitch");
  return adapter.caps.chatOut && adapter.sendChat ? adapter.sendChat(env, { channel, broadcasterId, ...line }) : null;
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
