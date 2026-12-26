---
bump: patch
---
Daily backups log a failure of their list or prune step (as a Worker error, before the Workflow instance errors), and
run before pruning the report of failed rooms, so a failed prune no longer hides which rooms failed. A same-day cron
retry now backs channels up itself when today's Workflow instance already errored or was terminated; a running,
queued or complete instance still counts as today's backup.

- `server/backup-workflow.ts`: `failedStep` logs the list and prune failures; `startBackupFlow` reads the status of an existing same-day instance.
