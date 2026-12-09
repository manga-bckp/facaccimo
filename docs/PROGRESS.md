# Progress and requirement audit

Branch `main` (tracking `origin/master`). The ZenVinny integration branch `modernize/zenvinny-integration` is merged into `master`. The commits from this round are local and **not pushed**. No live deployment or live reader test has been run: gcloud, firebase and docker are not installed on the development machine.

Statuses: **Verified (automated)** (tests, lint or local runs) · **Requires live testing** (implemented, needs the deployed backend) · **Partial** · **Not implemented** · **Blocked**.

| Requirement | Status | Where / evidence |
|---|---|---|
| §2 Stable image URLs across moves and renames | Verified (automated), requires live testing | server/src/aliases.js, server/test/aliases.test.js (repeated moves, move back, interrupted moves, Unicode) |
| §3 Draft autosave and account sync | Verified (automated), requires live testing | src/cloud/seriesDraft.js, src/App.vue, tests/unit/cloud/seriesDraft.spec.js |
| §4 Durable operation checkpoints and recovery page | Verified (automated), requires live testing | src/cloud/operations.js, src/pages/RecoveryPage.vue |
| §5 Storage browser: copy, move, rename, bulk, replace, ZIP, conflict policies, empty folders, search, thumbnails, virtualization | Verified (automated), requires live testing | src/pages/StorageBrowser.vue, src/cloud/{transfer,thumbs,zipDownload}.js |
| §6 Cloud images in the chapter editor and cover field | Verified (automated, page list), requires live testing | src/components/CloudImagePicker.vue, src/pages/ChapterEditor.vue |
| §7 MangaBaka/MangaDex: title/URL/ID search, per-field review, chapter titles and volumes, cache, dedupe, cancel, retries | Verified (automated) | src/collection/metadataMerge.js, src/model/metaRequest.js, src/components/MetadataReview.vue |
| §8 Discord per-event preferences, test, duplicate prevention | Partial | server-side sending, limits and retries exist; per-event preferences and test button not done |
| §9 CLI bulk migration | Verified (automated + read-only scan of real collection) | tools/facaccimo-cli.mjs, docs/CLI.md; scan: 21,840 files, 36 series, 339 chapters, 15.07 GiB, 4 excluded |
| §10 Real-collection detection quirks | Verified (automated) | src/collection/detect.js, tools/test/cli.test.mjs |
| §11 JSON migration safety and rollback | Verified (automated) | src/collection/migrate.js, docs/CLI.md (Rollback) |
| §12 PAT persistence | Unchanged from previous audit | server/src/github.js |
| §13 Proxy hardening (DNS rebinding, size limits, credential forwarding) | Verified (local run) | dev-cors-proxy.js; Firestore rules deny all (firestore.rules) |
| Owner authorization by UID only (ADMIN_EMAILS removed) | Verified (automated) | server/src/app.js, server/src/config.js |
| §14 Userscript completion | Not reviewed this round | integrations/cubari-userscript |
| §15 Android extension | Not built or linted this round | xkana-extensions-source `facaccimo-private-gateway` (1a0e32a86) |
| §16 Orphan protection using aliases, drafts, pending operations | Partial | aliases block deletes server-side; maintenance page does not yet consult drafts/operations |
| §17 Electron testing | Not done | |
| §18 INFRASTRUCTURE.md fixes | Done | docs/INFRASTRUCTURE.md |
| §19 Performance | Measured | see below |
| §21 Live acceptance test | Written, not run | docs/ACCEPTANCE.md |
| Full collection migration | Blocked by design | the owner runs it after deployment |

## Performance (measured on the development machine)

Synthetic dataset of 22,448 files in 642 folders (`npm run bench`): natural sort 7 ms, detection 32 ms, Cubari JSON for all series 25 ms, migration planning 69 ms, heap growth 23 MiB. MD5 of 2,000 real collection files (1,234 MiB) at about 764 MiB/s with a warm disk cache; a cold first run is slower. Upload speed is **estimated** only: it depends on the uplink (e.g. 15 GiB at 50 Mbit/s ≈ 45 min).

## Owner steps to go live
1. Run docs/INFRASTRUCTURE.md sections 1–6 in Cloud Shell (approve before running).
2. Deploy backend (section 7) and hosting (section 8).
3. Follow docs/ACCEPTANCE.md with one small series.
4. Only then run docs/CLI.md for the full collection.
