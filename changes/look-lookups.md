---
bump: patch
---
The stream overlay asks the server for saved fighters far less often while its live connection is up: only for viewers whose fighter it doesn't have or that may be out of date, plus one check of everyone on stage every 15 minutes. When it reconnects after a drop, it checks everyone on stage right away. Deleting a custom pet now takes it off the viewers wearing it on stream straight away.
