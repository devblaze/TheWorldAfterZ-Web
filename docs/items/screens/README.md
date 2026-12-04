# Admin Items screenshots (LOCAL DATA)

Captured on 2026-12-05 from the `web/items-publish-ui` branch running locally (`next start` on localhost) against a
throwaway local Postgres. The data is the committed game seed plus one draft edit by a local site admin and one publish
by a local owner (`owner@local.test` / `editor@local.test`, local-only accounts that do not exist in production). The two
servers (`local-eu-1`, `local-eu-2`) are local fake rows. Nothing here comes from or touched production.

1. `01-items-list.png`: list with filters and the unpublished-changes notice.
2. `02-item-edit.png`: edit form ("not used in game yet" labels, read-only legacy slot bonus, Save and publish) and history.
3. `03-item-history.png`: per-item revision history with the field diff.
4. `04-publish-preview.png`: publish page with the draft vs live diff, publish checks, a warning and the servers.
5. `05-versions.png`: versions list and servers behind.
6. `06-version-diff.png`: a version with its changes since the previous version.
7. `07-version-rollback.png`: an older version with the owner-only rollback panel.
