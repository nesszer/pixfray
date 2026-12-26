---
bump: patch
---
The character list that the overlay and the fighter page re-read after a new sprite is approved now comes from a copy
that is less than a second old when one is there, so repeated re-reads no longer make the server read its sprite
table every time. A new sprite can take about one second longer to show on stream after it is approved.
