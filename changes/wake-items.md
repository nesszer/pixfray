---
bump: patch
---
A waking channel no longer reads every owned item.

- `server/pets.ts`: the room start finds unrolled pets through a partial index on `owned_items` (`owned_items_unrolled`), and the legendary list is one `IN` query. Which pets get rolled is unchanged.
