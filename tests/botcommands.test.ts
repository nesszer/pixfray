// The pure parts of the bot's own text commands (server/botcommands.ts): names, reply variables and line fitting.
// Run with: node --import ./tests/register.ts --test tests/botcommands.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import {
  commandName,
  counterName,
  commandReplyText,
  replyCounters,
  renderCommandReply,
  replyWorstCase,
  fitChatLine,
  MAX_CHAT_LINE,
  MAX_COUNTER,
} from "../server/botcommands.ts";

test("commandName lowercases, trims and adds one leading !, or gives '' for a bad name", () => {
  assert.equal(commandName("!Sens"), "!sens");
  assert.equal(commandName(" sens "), "!sens");
  assert.equal(commandName("!my_cmd_2"), "!my_cmd_2");
  assert.equal(commandName("a".repeat(24)), "!" + "a".repeat(24));
  assert.equal(commandName("a".repeat(25)), "");
  assert.equal(commandName("se-ns"), "");
  assert.equal(commandName("!!sens"), "");
  assert.equal(commandName("se ns"), "");
  assert.equal(commandName("!"), "");
  assert.equal(commandName(""), "");
  assert.equal(commandName(null), "");
  assert.equal(commandName(undefined), "");
});

test("counterName lowercases and trims, without a !, or gives '' for a bad name", () => {
  assert.equal(counterName(" Deaths "), "deaths");
  assert.equal(counterName("hit_2"), "hit_2");
  assert.equal(counterName("a".repeat(24)), "a".repeat(24));
  assert.equal(counterName("a".repeat(25)), "");
  assert.equal(counterName("!deaths"), "");
  assert.equal(counterName(""), "");
  assert.equal(counterName(null), "");
  assert.equal(counterName(undefined), "");
});

test("commandReplyText collapses whitespace runs and trims", () => {
  assert.equal(commandReplyText("  hi \n\t there   ${user} "), "hi there ${user}");
  assert.equal(commandReplyText(null), "");
  assert.equal(commandReplyText(undefined), "");
});

test("replyCounters lists the counters ${count} adds to, lowercased and once each, not ${getcount}", () => {
  assert.deepEqual(replyCounters("$(count a) ${count A} ${ count  b } ${getcount c} $(getcount a)"), ["a", "b"]);
  assert.deepEqual(replyCounters("${count} ${user} plain"), []);
  assert.deepEqual(replyCounters(""), []);
});

test("renderCommandReply fills in ${user}, ${sender} and ${touser}", () => {
  const reply = "${user}/$(sender)/${touser}";
  assert.equal(renderCommandReply(reply, { user: "Al", toUser: "@Bob" }), "Al/Al/Bob");
  assert.equal(renderCommandReply(reply, { user: "Al", toUser: "Bob, hi" }), "Al/Al/Bob");
  assert.equal(renderCommandReply(reply, { user: "Al" }), "Al/Al/Al", "no @name falls back to the user");
  assert.equal(renderCommandReply(reply, { user: "Al", toUser: "" }), "Al/Al/Al");
  assert.equal(renderCommandReply(reply, { user: "Al", toUser: "@!!!" }), "Al/Al/Al", "an invalid name falls back");
  assert.equal(renderCommandReply("${USER} ${TouSer}", { user: "Al", toUser: "Bob" }), "Al Bob");
  assert.equal(renderCommandReply(reply), "//", "no options fills in empty names");
});

test("renderCommandReply asks count() to add 1 for ${count} and 0 for ${getcount}, lowercased", () => {
  const calls: [string, number][] = [];
  const count = (name: string, add: number) => {
    calls.push([name, add]);
    return add ? 7 : 3;
  };
  assert.equal(renderCommandReply("$(count Deaths) and ${getcount wins}", { count }), "7 and 3");
  assert.deepEqual(calls, [
    ["deaths", 1],
    ["wins", 0],
  ]);
});

test("renderCommandReply leaves unknown variables and counters without a name as they are", () => {
  const reply = "${foo} $(count) ${getcount} ${user name} plain";
  let called = false;
  const count = () => {
    called = true;
    return 1;
  };
  assert.equal(renderCommandReply(reply, { user: "Al", count }), "${foo} $(count) ${getcount} Al plain");
  assert.equal(called, false);
});

test("replyWorstCase counts names as 25 characters and counters as MAX_COUNTER's 10 digits", () => {
  assert.equal(String(MAX_COUNTER).length, 10);
  assert.equal(replyWorstCase("hi"), 2);
  assert.equal(replyWorstCase("${user} hits ${touser}"), 25 + 6 + 25);
  assert.equal(replyWorstCase("$(count hits) ${getcount wins}"), 10 + 1 + 10);
  assert.equal(replyWorstCase("${count}"), "${count}".length);
});

test("fitChatLine keeps a short line and cuts a long one at a word break with an ellipsis", () => {
  assert.equal(fitChatLine("short line", 12), "short line");
  assert.equal(fitChatLine("a".repeat(12), 12), "a".repeat(12), "exactly max is kept");
  assert.equal(fitChatLine("aaaa bbbb cccc dddd", 12), "aaaa bbbb\u2026");
  assert.equal(fitChatLine("a".repeat(20), 10), "a".repeat(9) + "\u2026", "no space: hard cut");
  assert.equal(fitChatLine("ab cdefghijklmnop", 10), "ab cdefgh\u2026", "a space in the first half: hard cut");
  assert.equal(fitChatLine("aaaaaa    bbbbbbbbbb", 12), "aaaaaa\u2026", "spaces before the cut are trimmed");
  const long = "word ".repeat(200);
  const fitted = fitChatLine(long);
  assert.ok(fitted.length <= MAX_CHAT_LINE, "default max is MAX_CHAT_LINE");
  assert.ok(fitted.endsWith("word\u2026"));
  for (const max of [5, 9, 10, 11, 31])
    for (const line of ["x".repeat(40), "ab cd ef gh ij kl mn op qr st uv wx yz"])
      assert.ok(fitChatLine(line, max).length <= max, `${line} at ${max}`);
});
