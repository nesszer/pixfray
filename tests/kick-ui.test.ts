// Platform-aware page helpers (src/platform-ui.ts) and the overlay links for a Kick channel key.
import assert from "node:assert/strict";
import { test } from "node:test";
import { overlayLinks } from "../src/obs-link.ts";
import {
  channelDisplay,
  isKickChannel,
  isWrongPlatform,
  platformChatUrl,
  platformLabel,
  platformLoginHref,
  wrongPlatformMessage,
} from "../src/platform-ui.ts";

test("platform ui: channel keys, labels and display names", () => {
  assert.equal(isKickChannel("kick:demo_ch"), true);
  assert.equal(isKickChannel("kick:demo-ch"), true);
  assert.equal(isKickChannel("nesszerra"), false);
  assert.equal(isKickChannel("kick:ab"), false);
  assert.equal(platformLabel("kick"), "Kick");
  assert.equal(platformLabel("twitch"), "Twitch");
  assert.equal(channelDisplay("kick:demo_ch"), "demo_ch");
  assert.equal(channelDisplay("nesszerra"), "nesszerra");
});

test("platform ui: sign-in links and chat URLs", () => {
  const kick = platformLoginHref("kick:demo_ch", "/?channel=kick%3Ademo_ch", true);
  const kickUrl = new URL(kick, "https://pixfray.test");
  assert.equal(kickUrl.pathname, "/auth/kick/login");
  assert.equal(kickUrl.searchParams.get("channel"), "kick:demo_ch");
  assert.equal(kickUrl.searchParams.get("next"), "/?channel=kick%3Ademo_ch");
  const twitch = platformLoginHref("nesszerra", "/", true);
  const twitchUrl = new URL(twitch, "https://pixfray.test");
  assert.equal(twitchUrl.pathname, "/auth/login");
  assert.equal(twitchUrl.searchParams.get("channel"), "nesszerra");
  assert.equal(twitchUrl.searchParams.get("next"), "/");
  const bare = new URL(platformLoginHref("nesszerra", "/play/", false), "https://pixfray.test");
  assert.equal(bare.searchParams.get("channel"), null);
  assert.equal(platformChatUrl("kick:demo-ch"), "https://kick.com/demo-ch");
  assert.equal(platformChatUrl("nesszerra"), "https://www.twitch.tv/popout/nesszerra/chat");
});

test("platform ui: wrong-platform sessions name both platforms", () => {
  const twitchUser = { id: "1001", login: "viewer_one", displayName: "Viewer_One" };
  const kickUser = { id: "kick:99", login: "kick_viewer", displayName: "Kick_Viewer", platform: "kick" };
  assert.equal(isWrongPlatform(null, "kick:demo_ch"), false);
  assert.equal(isWrongPlatform(twitchUser, "nesszerra"), false);
  assert.equal(isWrongPlatform(twitchUser, "kick:demo_ch"), true);
  assert.equal(isWrongPlatform(kickUser, "kick:demo_ch"), false);
  assert.equal(isWrongPlatform(kickUser, "nesszerra"), true);
  assert.equal(
    wrongPlatformMessage(twitchUser, "kick:demo_ch"),
    "You're signed in with Twitch as Viewer_One. This is a Kick channel — sign in with Kick to save your fighter here.",
  );
  assert.equal(
    wrongPlatformMessage(kickUser, "nesszerra"),
    "You're signed in with Kick as Kick_Viewer. This is a Twitch channel — sign in with Twitch to save your fighter here.",
  );
});

test("overlay links keep a Kick channel key encoded in the short link", () => {
  const { overlay, preview } = overlayLinks("https://pixfray.xyz", "kick:demo-ch", "60", "PixFray overlay");
  assert.equal(overlay, "https://pixfray.xyz/o/kick%3Ademo-ch");
  assert.equal(preview, "https://pixfray.xyz/overlay.html?channel=kick%3Ademo-ch&arena=1&preview=1");
});
