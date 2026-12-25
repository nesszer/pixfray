---
bump: patch
---
The privacy page says what Cloudflare's request log keeps about a visit.

- `privacy/index.html`: a new section names the IP address, rough location, browser, address, referring page and time, and the seven days they are kept. Checked against the fields and ages of production's stored logs.
- `docs/LIVE_FIX.md`: Workers Logs are kept 7 days, not 3.
