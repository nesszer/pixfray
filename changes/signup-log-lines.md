---
bump: patch
---
Each step of a sign-up prints one line to Workers Logs, so a sign-up that stops can be placed.

- `server/sign-up.ts`: `logSignUp` prints `{log:"signup", message:<step>}` when the question is asked, shown, cancelled,
  answered, refused or fails. Lines about a named account hold the channel name, never a token, account id or IP address.
- `server/auth.ts`: the steps before the question: sent to Twitch, and each reason a sign-up is refused on the way back.
- `node scripts/logs.ts --source signup` reads them; docs/LIVE_FIX.md "Follow a sign-up" says what each line means.
- `privacy/index.html`: says the server logs note sign-up steps and that most name the channel.
