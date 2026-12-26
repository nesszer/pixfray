---
bump: patch
---
A second restore of a channel is refused with 409 `restore_running` while one is still running, so the saved undo point always belongs to the restore the room applied. The lock expires after two minutes. When three or more channel changes overlap, the next read of the channel list compares it with the saved records again instead of waiting up to an hour.
