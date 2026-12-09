# Progress and requirement audit

Branch `modernize/zenvinny-integration`, not pushed. No live deployment or live reader test has been run yet: gcloud, firebase and docker are not installed on the development machine.

Statuses: **Complete and verified** (automated tests/build) · **Requires live testing** (implemented, needs the deployed backend) · **Partial** · **Blocked** · **Not implemented**.

| Requirement | Status | Where |
|---|---|---|
| Integrate ZenVinny fork, keep desktop wrapper | Complete and verified | 8cd5c2a, 3ea9ba2, docs/UPSTREAM_AUDIT.md |
| Cloud Run backend, private GCS gateway with access key | Requires live testing | server/ (ea84acd, 1f4dcae) |
| Firebase Google auth limited to owner UID, fail closed | Requires live testing | src/cloud/auth.js, server/src/index.js |
| GitHub PAT in Secret Manager, never returned; git relay | Requires live testing | server/src/github.js, src/GitHubUtils.js |
| Discord webhook stored and sent server-side | Requires live testing | server/src/discord.js, src/DiscordWebhook.js |
| Firestore settings and drafts with versioning | Requires live testing | server/src/settings.js, src/cloud/settings.js |
| Draft integration in series editor | Partial | API and client exist; editor does not autosave drafts yet |
| Collection detection (one-shots, volumes, exclusions, no manga/manga) | Complete and verified | src/collection/detect.js (tested on real listing) |
| Resumable, deduplicating, verified uploads | Complete and verified (unit) / requires live testing | src/cloud/uploader.js |
| ZIP/CBZ reading with bomb/traversal limits | Complete and verified | src/collection/archives.js |
| Import UI with review, conflict policy, publish | Requires live testing | src/pages/CollectionImport.vue |
| Migration of GitHub image URLs to gateway URLs (dry run first) | Requires live testing | src/collection/migrate.js, CollectionImport.vue |
| Storage browser (thumbnails, rename, move, delete, upload) | Requires live testing | src/pages/StorageBrowser.vue |
| Usage stats, orphans, missing, duplicates, BRL cost vs R$60 | Requires live testing | src/pages/MaintenancePage.vue |
| Tampermonkey userscript for cubari.moe | Requires live testing | integrations/cubari-userscript |
| Cubari extension gateway support | Requires live testing | xkana-extensions-source branch facaccimo-private-gateway (1a0e32a86, not pushed) |
| Command-line bulk migration | Not implemented | import UI covers the workflow |
| Full collection migration | Blocked by design | must be run by the owner after deployment |

## Owner steps to go live
1. Run docs/INFRASTRUCTURE.md sections 1–6a in Cloud Shell (adds IAM and Firestore; approve before running).
2. Deploy backend and hosting (`npm run deploy:hosting`).
3. Sign in, save the GitHub token in Settings, import one small series, check it in Cubari with the userscript, then the extension.
4. Only then import the full collection and run the migration dry run.
