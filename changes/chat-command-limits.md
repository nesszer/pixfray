---
bump: patch
page: Steadier chat commands
---
Chat commands have a limit per chatter and per channel, and `!` lines that are no PixFray command are no longer recorded.

<!-- page -->
- Changed: One chatter can play up to 20 commands a minute and 300 an hour in a channel. Past that the bot stays quiet until the time is up.
- Changed: A channel starts at most 500 duels a day (UTC). At the limit new challenges, bot fights and rematches start nothing, and the bot says so at most once every 10 minutes. A fight already in line ends quietly then, and `!rematch` still accepts an open challenge.
