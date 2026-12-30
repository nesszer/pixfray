---
bump: minor
page: A sign-up screen of its own
---
Streamers now agree to the Terms and Privacy page as part of a short, playful sign-up flow, and the agreement is saved by the server once per version.

- `server/terms.ts`: one `TERMS_VERSION` date constant, the saved `terms:<userId>` agreement record, and the broadcaster-only mod page notice fields and action.
- `server/sign-up.ts`: `/auth/confirm` reports `termsNeeded` and `termsVersion`, requires the current version in the yes when it is still needed, and saves the agreement with the sign-up. Missing or outdated versions are refused with a readable reason and nothing turns on.
- `server/worker.ts`, `server/auth.ts`: the admin page returns `termsNeeded` and `termsVersion`, accepts the `agreeTerms` action from the channel's own broadcaster, and the owner overview includes each channel's agreement summary. AuthStore accepts `terms:` records and `list("terms:")`.
- `src/start-pact.ts`, `src/start-pact.css`, `src/start-scene.ts`: the sign-up pact chat with the bot, three torches, the hold-to-seal wax seal with Terms and Privacy links, and a small arena clash when it stamps. It works by mouse, touch and keyboard, fits a phone screen and respects reduced motion.
- `src/admin/terms.ts`, `admin/index.html`, `src/admin/setup.css`: the calm broadcaster notice above the mod page tabs with an I agree button.
- `index.html`, `src/dashboard/save.ts`, `src/dashboard/fighter.css`: the signed-out viewer line "By signing in you agree to the Terms." on the fighter page.
- `terms/index.html`, `privacy/index.html`, `vite.config.ts`: the Terms page shows its version date, and the Privacy page explains the streamer agreement record.
- `admin/dev/index.html`, `src/dev.ts`, `src/parse.ts`: the owner channel table gains a Terms column showing Agreed, Older or Not yet from the existing channels answer.
- `start/onboarding/index.html`, `src/start-onboarding.ts`, `src/start-onboarding-3d.ts`, `src/start-tags.ts`, `server/hosts.ts`: sign-up is its own full screen at `/start/` with `?confirm=`, `?error=` or `?switch=`. The arena starts dark and brightens with each torch. `/start/` without them is counted, then redirects to `/`.

<!-- page -->
- New: Streamer sign-up has its own full screen: the arena starts dark, each answer lights a torch, and the seal lights up the whole arena.
- New: Streamers agree to the Terms and Privacy page in a short chat with the PixFray bot, light three torches and hold a wax seal during sign-up.
- New: The channel's broadcaster sees a calm Terms notice on the mod page until they agree; nothing is blocked while it shows.
- New: Signed-out viewers see one small line by Sign in to save: "By signing in you agree to the Terms."
- Changed: The Terms page shows its version date, the Privacy page explains the streamer agreement record, and the owner page shows each channel's agreement.
