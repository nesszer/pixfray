# Change fragments

Each pull request adds one file here instead of bumping the version. The release cut (`bun run release:cut`, see
docs/LIVE_FIX.md "Versions") rolls every fragment into `package.json`, `CHANGELOG.md`, `changelog/index.html` and
`server/release.ts`, bumps the version once and deletes the fragments. This README is never read by the cut.

Name the file after your branch or a short slug: `changes/<slug>.md` (lowercase letters, digits, `.`, `-`, `_`).
Fragments roll up in file-name order.

## Format

A front matter block, then the `CHANGELOG.md` text, written as today's entries are (paragraphs and bullets; use
`###` or lower for headings, since `##` is the version heading the cut writes):

```md
---
bump: patch
---
What changed and why, for someone reading the code history.

- `server/file.ts`: the detail.
```

- `bump:` is required: `minor` for anything a player or streamer can see, `patch` for fixes and behind-the-scenes
  work. Any `minor` fragment makes the release a minor bump.
- `page: <release name>` is optional: set it when players or streamers would notice. Then add a `<!-- page -->` line
  after the text, followed by the page items, one `- <Badge>: text` bullet each. The badge is `New`, `Fixed`,
  `Changed` or `Removed`; the text is plain (the cut escapes `<`, `>` and `&`), `` `code` `` becomes `<code>`, and an
  indented line continues the item above. The release name may not contain `<`, `>`, `&` or `"`.

```md
---
bump: minor
page: Taunts
---
Viewers can taunt.

- `server/room-bot.ts`: the `!taunt` command.

<!-- page -->
- New: `!taunt` makes your fighter taunt on stream.
```

With several page fragments in one release, the page uses the first name (file-name order) and every item.
`tests/changelog.test.ts` parses every fragment here, so `bun run check` fails on a bad one.
