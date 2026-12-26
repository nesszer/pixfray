// Addresses the server sends become page links only when they are web addresses (src/safe-href.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { webHref } from "../src/safe-href.ts";

const SITE = "https://pixfray.xyz";
const LOCAL = "http://127.0.0.1:5173";

test("javascript:, data: and vbscript: never become links, whatever the case or leading whitespace", () => {
  for (const value of [
    "javascript:alert(1)",
    "JaVaScript:alert(1)",
    " javascript:alert(1)",
    "\tjavascript:alert(1)",
    "\njavascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
  ]) {
    assert.equal(webHref(value, SITE), null, value);
  }
});

test("a protocol-relative address resolves to https, so it stays a link", () => {
  assert.equal(webHref("//other.example/x", SITE), "//other.example/x");
});

test("https links and relative paths stay links", () => {
  assert.equal(webHref("https://www.twitch.tv/pixfray", SITE), "https://www.twitch.tv/pixfray");
  assert.equal(webHref("/auth/login?channel=x&connect=points", SITE), "/auth/login?channel=x&connect=points");
});

test("plain http is a link only on the page's own origin (local dev)", () => {
  assert.equal(webHref(LOCAL + "/admin/", LOCAL), LOCAL + "/admin/");
  assert.equal(webHref("http://evil.example/", SITE), null);
  assert.equal(webHref("http://127.0.0.1:5173/", SITE), null);
});

test("empty, blank and non-string values are not links", () => {
  for (const value of ["", "   ", undefined, null, 42, { href: "https://x.example" }]) {
    assert.equal(webHref(value, SITE), null, String(value));
  }
});
