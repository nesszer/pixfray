---
bump: patch
---
A page that is refreshed too quickly now loads by itself. The site blocks a network for 10 seconds after 20 requests in 10 seconds, and the pages gave up after 8, so the fighter page told signed-in viewers that sign-in was unavailable. Pages now wait until the block ends and ask again. If that still fails, the fighter page says to wait 10 seconds and reload. The limit itself is unchanged, and saves are never sent twice.
