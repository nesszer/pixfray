---
bump: patch
---
Deleting an uploaded pet no longer scans every owned item: a partial index `owned_items_pet_item` on `owned_items(item_id, price, bought_at) WHERE kind = 'pet'` serves the delete, built best-effort at room start like the unrolled-pet index. Custom pet deletes drop from 12.9 ms to 2.54 ms (about 5x) on a 2,000-fighter, 212,400-purchase channel; pet and hat buys are unchanged.
