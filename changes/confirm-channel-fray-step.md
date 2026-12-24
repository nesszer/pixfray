---
bump: minor
page: The right channel, first time
---
Sign-up asks which channel to set up before anything turns on, and setup ends with the bot answering `!fray`.

- `server/sign-up.ts` (new, split from `server/auth.ts`): a sign-up waits sealed in AuthStore for 10 minutes after
  Twitch. `GET /auth/confirm` names the account; a same-origin `POST` turns the channel on, signs in and joins the bot,
  or forgets the sign-up. Before that there is no channel, session or stored broadcaster token.
- `src/start.ts`: "Set up PixFray on <name>?" with **Yes, set it up** and **Use another account**, which explains
  switching on Twitch. Turnstile loads only with a sign-in link.
- `src/admin/stream.ts`: a `!fray` step after the overlay step, Done when the bot heard a command and Twitch took an
  answer; a line naming the channel with **Switch account** until the overlay is in OBS.

<!-- page -->
- New: PixFray asks "Set up PixFray on your channel?" before it turns on or its bot joins, so a wrong Twitch account is caught first.
- New: the last setup step has you type `!fray` in chat and tells you when the bot answered.
