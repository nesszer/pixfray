// The AI redraw route when the room's take answers badly (bug-23) and when a refund after a limit refusal fails (bug-24).
// Run with: node --import ./tests/register.ts --test tests/sprite-redraw-degraded.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { handleSprites, type SpritesContext } from "../server/sprites.ts";
import { asEnv } from "./fakes.ts";
import type { Loose } from "./fakes.ts";
import { namespace } from "./worker-fakes.ts";
import { b64, makePng } from "./upload-helpers.ts";

const REDRAW = new Request("https://chat.miolaf.xyz/api/sprite/u1/redraw", { method: "POST" });

function viewer(roomFetch: (path: string, init?: RequestInit) => Promise<Response>): SpritesContext {
  return {
    user: { id: "u1", login: "u1", displayName: "u1" },
    id: "redraw",
    access: async () => ({ canManage: false }),
    roomFetch,
    bodyJson: async () => ({ image: b64(makePng(64, 64)) }),
  };
}

test("AI redraw: a room take that answers non-JSON is a 502 ai_failed, and no model run", async () => {
  let runs = 0;
  const env = asEnv({
    AI: {
      run: async () => {
        runs++;
        return { image: "QUJD" };
      },
    },
  });
  const c = viewer(async () => new Response("busy", { status: 503 }));
  const r = await handleSprites(REDRAW, env, c, true);
  assert.equal(r.status, 502);
  assert.equal((await r.json<Loose>()).reason, "ai_failed");
  assert.equal(runs, 0);
});

test("AI redraw: a refund that fails after an account-limit refusal is logged, not swallowed", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const ops: string[] = [];
  const env = asEnv({
    AI: { run: async () => ({ image: "QUJD" }) },
    // A daily count that is already over its limit
    AUTH: namespace(async () => Response.json({ limited: true, retryAfter: 60 })),
  });
  const c = viewer(async (path, init) => {
    if (path !== "/sprites/ai") return new Response("no", { status: 404 });
    const op = JSON.parse(String(init?.body)).op as string; // as: postJson sends a JSON string body, op is always a string here
    ops.push(op);
    if (op === "take") return Response.json({ ok: true, left: 5 });
    throw new Error("room unreachable");
  });
  const r = await handleSprites(REDRAW, env, c, true);
  assert.equal(r.status, 429);
  assert.equal((await r.json<Loose>()).reason, "ai_account_limit");
  assert.deepEqual(ops, ["take", "refund"]);
  assert.ok(
    warn.mock.calls.some((call) => String(call.arguments[0]).includes("sprite AI quota refund failed")),
    "the failed refund is logged",
  );
});
