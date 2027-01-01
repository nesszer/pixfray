// Platform-aware wording and links shared by the pages; server/platforms.ts owns the keys and rules.
import {
  channelPlatform,
  channelSlug,
  parseChannelKey,
  platformLoginPattern,
  userPlatform,
} from "../server/platforms.ts";
import type { PlatformId } from "../server/platforms.ts";

/** The part of /api/session the top-bar sign-in area reads. */
export type WhoSession = {
  user?: { login: string; displayName?: string } | null;
  configured?: boolean;
  kickConfigured?: boolean;
};

/** Whether a channel key belongs to Kick ("kick:<slug>"). */
export const isKickChannel = (channel: string): boolean =>
  channelPlatform(channel) === "kick" && platformLoginPattern("kick").test(channelSlug(channel));

/** The platform's name in prose and on buttons. */
export const platformLabel = (platform: PlatformId): string => (platform === "kick" ? "Kick" : "Twitch");

/** What the top-bar sign-in area shows when signed out on a channel: its button label, or why it can't sign in. */
export function signInWho(
  channel: string,
  session: WhoSession | null | undefined,
): { off: boolean; label: string; text: string } {
  const kick = isKickChannel(channel),
    name = platformLabel(kick ? "kick" : "twitch");
  const off = Boolean(session && (kick ? session.kickConfigured === false : session.configured === false));
  return { off, label: "Sign in with " + name, text: name + " sign-in isn't set up on this server yet" };
}

/** A channel's login/slug for prose: "demo_ch" instead of the raw "kick:demo_ch" key. */
export const channelDisplay = (channel: string): string => channelSlug(channel) || channel;

/** Replaces the page template's channel name with the current channel's display name. */
export const channelText = (text: string, template: string, channel: string): string =>
  text.replaceAll(template, channelDisplay(channel));

/** The platform sign-in link that comes back to `next`, naming the channel when one was picked. */
export function platformLoginHref(channel: string, next: string, picked: boolean): string {
  const kick = parseChannelKey(channel)?.platform === "kick";
  const params = new URLSearchParams({ ...(picked ? { channel } : {}), next });
  return (kick ? "/auth/kick/login?" : "/auth/login?") + params;
}

/** The platform's own chat window for a channel. */
export function platformChatUrl(channel: string): string {
  if (!isKickChannel(channel)) return "https://www.twitch.tv/popout/" + channel + "/chat";
  return "https://kick.com/" + encodeURIComponent(channelSlug(channel));
}

/** Whether the signed-in account belongs to a different platform than the channel. */
export function isWrongPlatform(user: { id: string; platform?: string } | null | undefined, channel: string): boolean {
  if (!user) return false;
  // as: the session sends platform as a string; userPlatform reads a known value or falls back to Twitch
  const platform = userPlatform(user as { id: string; platform?: PlatformId });
  return platform !== (channelPlatform(channel) ?? "twitch");
}

/** A plain sentence naming both platforms when the account can't save on this channel. */
export function wrongPlatformMessage(
  user: { id: string; login: string; displayName?: string; platform?: string },
  channel: string,
): string {
  // as: the session sends platform as a string; userPlatform reads a known value or falls back to Twitch
  const from = platformLabel(userPlatform(user as { id: string; platform?: PlatformId }));
  const to = platformLabel(channelPlatform(channel) ?? "twitch");
  const name = user.displayName || user.login;
  return `You're signed in with ${from} as ${name}. This is a ${to} channel — sign in with ${to} to save your fighter here.`;
}
