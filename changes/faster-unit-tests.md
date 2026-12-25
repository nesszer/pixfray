---
bump: patch
---
The unit tests run about 45% faster on the cloud box (10.7 s to 5.8 s), with the same 882 tests.

- `tests/register.ts`: a Node compile cache under `node_modules/.cache`, and `module.registerHooks` for the `cloudflare:workers` stub.
- `tests/agent-rules.test.ts`: the checker processes of one case run side by side.
- `tests/channel.test.ts`: split by topic into five files that run side by side; the shared room harness is `tests/channel-room.ts`.
