import { parseChannelKey } from "../server/platforms.ts";

// The ?channel= value as a canonical channel key, or "" when it isn't one. Twitch chat takes the punctuation right after
// a link into it ("…/?channel=<login>, then" opens "?channel=<login>,"), so trailing characters a key can't hold are
// dropped. Twitch logins stay strict; prefixed keys such as kick:demo-ch are accepted too.
export function channelParam(raw: string | null | undefined): string {
  const m = /^([a-z0-9_:-]+)[^a-z0-9_:-]*$/.exec((raw || "").trim().toLowerCase());
  return m ? (parseChannelKey(m[1])?.key ?? "") : "";
}
