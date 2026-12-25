---
bump: patch
---
The home page's phone styles set the roll line in one block, not two. The two `.plate` rules inside the 760 px query are merged, so the font size and the max width sit together. The page looks the same.

- `src/intro/intro.css`: the two `.plate` blocks are one.

Lines: 3 removed, 1 added.

Risk: low, every selector keeps the same values.

Left for later:

- `public/dashboard.css` has a `justify-self: end` that the same rule overrides a few lines below; the chat-first pages branch already removes it.
