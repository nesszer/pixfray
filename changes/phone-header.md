---
bump: patch
page: Room in the header
---
On phones the header's links no longer run into the PixFray wordmark on the privacy, changelog, sign-up and owner pages.

- `public/dashboard.css`: up to 480px, a bar with "For streamers" and "Pick your fighter" leaves "See a duel" to the footer; up to 350px the mark stands in for the wordmark.
- `tests/ui.ts`: measures the header on every page from 320px to 480px.

<!-- page -->
- Fixed: on phones, the links at the top of the page no longer overlap the PixFray name.
