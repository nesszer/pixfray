// A signed EventSub delivery as Twitch sends it to /api/eventsub: the headers and the HMAC over id, timestamp and body.
import { eventsubSecret, signEventsub } from "../server/eventsub.ts";
import type { Env } from "../server/env.ts";
import { ORIGIN } from "./worker-fakes.ts";

export async function signedDelivery(
  env: Env,
  id: string,
  timestamp: string,
  type: string,
  subType: string,
  raw: string,
) {
  return new Request(ORIGIN + "/api/eventsub", {
    method: "POST",
    headers: {
      "Twitch-Eventsub-Message-Id": id,
      "Twitch-Eventsub-Message-Timestamp": timestamp,
      "Twitch-Eventsub-Message-Signature": await signEventsub(await eventsubSecret(env), id, timestamp, raw),
      "Twitch-Eventsub-Message-Type": type,
      "Twitch-Eventsub-Subscription-Type": subType,
    },
    body: raw,
  });
}
