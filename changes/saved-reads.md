---
bump: patch
---
A channel that wakes up now answers the leaderboard, the character list and the sprite list from saved rows in its own storage, so a quiet channel reads far fewer rows when it wakes. Every change that affects an answer clears its saved copy in the same write, so the answer never goes stale, and a restore starts with none. Saved answers are checked against their query before use and are rebuilt from the database when they do not match.
