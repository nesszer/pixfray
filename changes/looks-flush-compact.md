---
bump: patch
---
Large-channel looks flushes now select only the look columns and build the compact pushed look directly, prefetching `custom_pets` once for flushes of 100+ off-stage looks instead of running correlated profile subqueries per row. Pushed looks omit empty string fields and empty lists, cutting wire bytes roughly in half on big flushes; `/api/looks` keeps the full saved look shape and overlays read absent fields as empty.
