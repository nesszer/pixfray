---
bump: patch
---
An untrusted `role=overlay` socket (no overlay key) now connects as an ordinary socket in every respect: it gets no welcome fight, does not mark the channel's overlay setup step, and is not treated as having asked for the overlay slot.

- `server/channel.ts`: `serializeAttachment` stores `overlay: protectedOverlay`; `welcomeFirstOverlay` runs only for a protected (trusted, keyed) overlay socket.
- `docs/CONTRACTS.md`: first protected overlay gets the welcome; untrusted sockets do not mark the step.
