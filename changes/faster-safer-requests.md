---
bump: minor
page: Faster sign-in checks
---
Signed-in requests make fewer round trips, the overlay's look lookups are cached for 2 seconds, and a viewer whose AI redraws failed 3 times in a channel gets no more there that day, so repeated failures use up less of the site's daily limit.

- `server/request-auth.ts`: a signed-in request to a channel route reads its session, the owner record, the channel record and the cached moderator verdict in one AuthStore call (`readSignedIn`) instead of up to four. An AuthStore without the method gets the old calls.
- `server/worker.ts`: `GET /api/looks/:channel` is kept 2 s in the edge cache per login list; the owner's and the dev token's answers are not stored.
- `server/sprite-ai.ts`: after 3 failed AI redraws by one viewer in one channel in one UTC day, the room refuses more until the next day, before the site counter and the model. `sprite_usage` gains `ai_failed`.
- `server/hosts.ts`: `safeNext` answers `/` for a return path that resolves to one starting with `//`, such as `/x/..//evil.example`. It and `seoFile` moved here.

<!-- page -->
- Changed: pages and saves for signed-in viewers need fewer trips to the server.
- Changed: after 3 failed AI redraws in a day, the AI redraw is off for you on that channel until the next day (UTC). The pixel version still works.
