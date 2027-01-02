// The overlay entry reads a channel key the way every other page does (src/channel-param.ts): a platform key such as
// kick:demo-ch stays whole instead of being stripped into a different Twitch login (src/served/text.ts channelKey).
import test from "node:test";
import assert from "node:assert/strict";
import { channelKey } from "../src/served/text.ts";
import { channelParam } from "../src/channel-param.ts";
import { createArenaClient } from "../src/served/arena-client.ts";

test("channelKey agrees with channelParam on Twitch logins, platform keys and junk", () => {
  for (const raw of [
    "nesszerra",
    "MioLafff",
    "miolafff,",
    "kick:demo-ch",
    "KICK:Demo-Ch",
    "kick:demo_ch,",
    "",
    null,
    "mio lafff",
    "kick:ab",
    "kick:bad slug",
    "../admin",
  ])
    assert.equal(channelKey(raw), channelParam(raw), String(raw));
  assert.equal(channelKey("kick:demo-ch"), "kick:demo-ch", "a Kick key keeps its colon and hyphen");
  assert.notEqual(channelKey("kick:demo-ch"), "kickdemoch", "never a different Twitch channel");
});

test("arena client: a platform key is used whole, not stripped into a Twitch login", () => {
  // as: the client reads only protocol and host
  globalThis.location = { protocol: "https:", host: "test.example" } as Location;
  const fetches: string[] = [];
  const sockets: string[] = [];
  function FakeSocket(this: { url: string; readyState: number; close(): void; send(): void }, url = "") {
    this.url = url;
    this.readyState = 0;
    this.close = () => {};
    this.send = () => {};
    sockets.push(url);
  }
  const client = createArenaClient({
    channel: "kick:demo-ch",
    fetchImpl: (url) => {
      fetches.push(String(url));
      return new Promise<Response>(() => {});
    },
    // as: a plain constructor function standing in for WebSocket, which the client only calls with new
    WebSocketImpl: FakeSocket as unknown as new (url: string) => WebSocket,
  });
  assert.deepEqual(fetches, ["/api/state/kick%3Ademo-ch"]);
  assert.deepEqual(sockets, ["wss://test.example/api/live/kick%3Ademo-ch?loot=delta"]);
  client.disconnect();
});
