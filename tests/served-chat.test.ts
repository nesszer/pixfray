// Served chat transport (chat.ts), tested from outside through connectChat.
// Run with: node --import ./tests/register.ts --test tests/served-chat.test.ts
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Loose } from "./fakes.ts";

// Loaded by URL so the test does not depend on the working directory.
const chat: Loose = await import(new URL("../src/served/chat.ts", import.meta.url).href);

// A WebSocket the test drives by hand. It records each socket it opens and the text sent on it; close() fires onclose.
function installFakeSocket(t: TestContext) {
  const sockets: Loose[] = [];
  class FakeWebSocket {
    url: string;
    sent: string[] = [];
    onopen: Loose = undefined;
    onmessage: Loose = undefined;
    onclose: Loose = undefined;
    onerror: Loose = undefined;
    constructor(url: string) {
      this.url = url;
      sockets.push(this);
    }
    send(text: string) {
      this.sent.push(text);
    }
    close() {
      this.onclose?.({});
    }
  }
  // The fake takes the global WebSocket slot; the global is typed Loose here because the fake is not a real WebSocket.
  const g: Loose = globalThis;
  const original = g.WebSocket;
  g.WebSocket = FakeWebSocket;
  t.after(() => {
    g.WebSocket = original;
  });
  return sockets;
}

// The server sends each IRC line in one frame; this wraps a line the way onmessage receives it.
const frame = (line: string) => ({ data: line + "\r\n" });

function handlers() {
  const messages: Loose[] = [];
  const moderation: Loose[] = [];
  const statuses: Loose[] = [];
  return {
    messages,
    moderation,
    statuses,
    options: {
      onMessage: (m: Loose) => messages.push(m),
      onModeration: (e: Loose) => moderation.push(e),
      onStatus: (s: Loose) => statuses.push(s),
    },
  };
}

const PRIVMSG =
  "@id=m1;user-id=7;display-name=Ann;color=#FF0000;tmi-sent-ts=1700000000000 :ann!ann@ann.tmi.twitch.tv PRIVMSG #room :hello";

test("a chat line becomes one message object", (t) => {
  const sockets = installFakeSocket(t);
  const h = handlers();
  const link = chat.connectChat("room", h.options);
  t.after(() => link.disconnect());
  sockets[0].onopen();
  sockets[0].onmessage(frame(PRIVMSG));
  assert.deepEqual(h.messages, [
    {
      id: "m1",
      userId: "7",
      username: "ann",
      displayName: "Ann",
      color: "#FF0000",
      text: "hello",
    },
  ]);
});

test("a repeated message id is not delivered twice", (t) => {
  const sockets = installFakeSocket(t);
  const h = handlers();
  const link = chat.connectChat("room", h.options);
  t.after(() => link.disconnect());
  sockets[0].onopen();
  sockets[0].onmessage(frame(PRIVMSG));
  sockets[0].onmessage(frame(PRIVMSG));
  assert.equal(h.messages.length, 1);
});

test("a message for another channel is not delivered", (t) => {
  const sockets = installFakeSocket(t);
  const h = handlers();
  const link = chat.connectChat("room", h.options);
  t.after(() => link.disconnect());
  sockets[0].onopen();
  sockets[0].onmessage(frame(PRIVMSG.replace("#room", "#other")));
  assert.equal(h.messages.length, 0);
});

test("a chat-wide clear is reported as clear with no target", (t) => {
  const sockets = installFakeSocket(t);
  const h = handlers();
  const link = chat.connectChat("room", h.options);
  t.after(() => link.disconnect());
  sockets[0].onopen();
  sockets[0].onmessage(frame(":tmi.twitch.tv CLEARCHAT #room"));
  assert.deepEqual(h.moderation, [{ type: "clear", userId: undefined, username: undefined }]);
});

test("a CLEARCHAT with a ban duration is a timeout of that user", (t) => {
  const sockets = installFakeSocket(t);
  const h = handlers();
  const link = chat.connectChat("room", h.options);
  t.after(() => link.disconnect());
  sockets[0].onopen();
  sockets[0].onmessage(frame("@ban-duration=600;target-user-id=7 :tmi.twitch.tv CLEARCHAT #room :ann"));
  assert.deepEqual(h.moderation, [{ type: "timeout", userId: "7", username: "ann" }]);
});

test("a CLEARCHAT with no ban duration is a ban", (t) => {
  const sockets = installFakeSocket(t);
  const h = handlers();
  const link = chat.connectChat("room", h.options);
  t.after(() => link.disconnect());
  sockets[0].onopen();
  sockets[0].onmessage(frame("@target-user-id=7 :tmi.twitch.tv CLEARCHAT #room :ann"));
  assert.deepEqual(h.moderation, [{ type: "ban", userId: "7", username: "ann" }]);
});

test("a CLEARMSG is a delete of one message", (t) => {
  const sockets = installFakeSocket(t);
  const h = handlers();
  const link = chat.connectChat("room", h.options);
  t.after(() => link.disconnect());
  sockets[0].onopen();
  sockets[0].onmessage(frame("@login=ann;target-msg-id=m1 :tmi.twitch.tv CLEARMSG #room :hello"));
  assert.deepEqual(h.moderation, [{ type: "delete", username: "ann", messageId: "m1" }]);
});

test("every status event carries only state and message, in connection order", (t) => {
  const sockets = installFakeSocket(t);
  const h = handlers();
  const link = chat.connectChat("room", h.options);
  sockets[0].onopen();
  sockets[0].onmessage(frame(":tmi.twitch.tv ROOMSTATE #room"));
  sockets[0].close();
  link.disconnect();
  for (const s of h.statuses) assert.deepEqual(Object.keys(s).sort(), ["message", "state"]);
  assert.deepEqual(
    h.statuses.map((s: Loose) => s.state),
    ["connecting", "connected", "reconnecting", "offline"],
  );
});

test("after a drop the chat opens a second socket within 1500 ms", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const sockets = installFakeSocket(t);
  const link = chat.connectChat("room", handlers().options);
  t.after(() => link.disconnect());
  sockets[0].onopen();
  sockets[0].onmessage(frame(":tmi.twitch.tv ROOMSTATE #room"));
  sockets[0].close();
  assert.equal(sockets.length, 1);
  t.mock.timers.tick(1500);
  assert.equal(sockets.length, 2);
});

test("PING is answered with PONG and a 001 welcome with JOIN", (t) => {
  const sockets = installFakeSocket(t);
  const link = chat.connectChat("room", handlers().options);
  t.after(() => link.disconnect());
  sockets[0].onopen();
  sockets[0].onmessage(frame("PING :x"));
  sockets[0].onmessage(frame(":tmi.twitch.tv 001 justinfan1 :Welcome, GLHF!"));
  assert.ok(sockets[0].sent.includes("PONG :x\r\n"));
  assert.ok(sockets[0].sent.includes("JOIN #room\r\n"));
});

test("a channel name that is not a Twitch login is refused before any socket opens", (t) => {
  const sockets = installFakeSocket(t);
  assert.throws(() => chat.connectChat("not a name!", handlers().options), /Invalid Twitch channel name/);
  assert.equal(sockets.length, 0);
});
