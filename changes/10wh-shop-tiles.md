---
bump: patch
---
The fighter page's shop builds tiles only while their panel or section is shown, and draws a hidden one when its tab
or section opens, so a pet change or purchase no longer rebuilds all 194 tiles.

- `src/dashboard/shop.ts`, `src/dashboard/shop-lazy.ts`: skip a shop container inside `[hidden]`, remember it is waiting, and redraw it when revealed.
- `src/dashboard.ts`: `showTab` draws the waiting containers after switching the panel and shop section.
