---
bump: patch
---
Faster sprite and atlas uploads: base64 decoding now uses the runtime's native `Uint8Array.fromBase64` when available.

- `server/http.ts`: `fromBase64` tries native decoding first and falls back to the old `atob` decoder for runtimes without it, whitespace, `data:` prefixes and invalid text, keeping the same result and error.
