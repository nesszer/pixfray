---
bump: patch
---
First of two steps to keep the internal secret out of Workers Logs.

- `server/internal-key.ts`: rooms and AuthStore take the secret as `X-Mini-Internal-Secret`, a name Workers Logs hide, and still as `X-Mini-Internal`. Senders switch in the next release, so a gradual rollout never mixes versions that refuse each other.
