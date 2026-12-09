# Progress and requirement audit

Branch `main` (tracking `origin/master`). The ZenVinny integration branch `modernize/zenvinny-integration` is merged into `master`. The commits from this round (document hosting) are local and **not pushed**. No live deployment or live reader test has been run: gcloud, firebase and docker are not installed on the development machine.

Statuses: **Verified (automated)** (tests, lint or local runs) · **Requires live testing** (implemented, needs the deployed backend) · **Partial** · **Not implemented** · **Blocked**.

| Requirement | Status | Where / evidence |
|---|---|---|
| Stable URLs: moved-away paths reserved, never silently reused | Verified (automated) | server/src/app.js, server/test/aliases.test.js |
| Native storage of ZIP/CBZ, RAR/CBR, 7Z/CB7, PDF with page endpoints | Verified (automated) except RAR | server/src/documents/, server/test/documents.test.js |
| RAR/CBR | **Partial — not tested** (no RAR file or tool available) | server/src/documents/archives.js |
| ZIP range reads, ZIP64, Shift_JIS names, CRC, unsafe names skipped | Verified (automated, plus 61 real ZIPs indexed read-only: 4 MiB read in 37 ms) | server/src/documents/zip.js |
| PDF embedded JPEG byte-identical, rendering, rotation, limits, worker timeout | Verified (automated) | server/src/documents/pdf*.js |
| Storage mode native/extracted (global, per archive) | Verified (automated) | src/pages/CollectionImport.vue |
| Import preview with page thumbnails, PDF page ranges, splitting/combining | **Partial** | page ranges in the cloud picker only; no split/combine UI |
| Document records, chunked manifests, original download, cache identity, ETags | Verified (automated), requires live testing | server/src/documents/service.js, store.js |
| Cubari JSON with mixed sources | Verified (automated) | src/collection/buildSeries.js, tests/unit/collection/documents.spec.js |
| Userscript 1.1.0: document pages, concurrency, retries, safe downloads | Verified (automated, jsdom) — requires live testing | integrations/cubari-userscript/ |
| Android extension: document pages, busy gateway | Built (Spotless + assembleDebug, v1.6.5) — requires live testing | extensions-source `facaccimo-private-gateway` 4e1d50741 (local, not pushed) |
| Storage browser and picker document support | Verified (lint/build), requires live testing | src/pages/StorageBrowser.vue, src/components/CloudImagePicker.vue |
| Orphan cleanup: drafts, operations, aliases, documents; disabled when incomplete | Verified (automated) | src/collection/maintenance.js |
| Discord: per-event preferences, test, replace/remove, dedupe, publish-only | Verified (automated), requires live testing | server/src/discord.js, src/cloud/discordEvents.js. Dedupe is per instance |
| PAT stays server-side | Verified (code review) | server/src/github.js returns username/login/scopes only |
| Public-repo secret scan (tree + all history) | Verified: no tokens, webhooks, API keys or private keys | regex scan; no values printed |
| GitHub Actions | Fixed: CI token restricted to read | .github/workflows/ci.yml |
| CLI native mode | Verified (automated) | tools/facaccimo-cli.mjs, tools/firestoreRest.mjs |
| Cloud Run sizing for documents | Documented, not applied | docs/DOCUMENTS.md, docs/INFRASTRUCTURE.md rollout |
| Electron verification | **Not done** | |
| Live deployment and acceptance (40 items) | Written, not run | docs/ACCEPTANCE.md |
| Full collection migration | Blocked by design | owner runs it after the small test |

Collection inventory (read-only): 22,450 files, 33.03 GiB including 16.4 GiB of `.git`; 61 ZIPs (1.6 GiB), no RAR/7Z/PDF.

## Performance (measured on the development machine)

Synthetic dataset of 22,448 files in 642 folders (`npm run bench`): natural sort 7 ms, detection 32 ms, Cubari JSON for all series 25 ms, migration planning 69 ms, heap growth 23 MiB. MD5 of 2,000 real collection files (1,234 MiB) at about 764 MiB/s with a warm disk cache; a cold first run is slower. Upload speed is **estimated** only: it depends on the uplink (e.g. 15 GiB at 50 Mbit/s ≈ 45 min).

## Owner steps to go live
1. Run docs/INFRASTRUCTURE.md sections 1–6 in Cloud Shell (approve before running).
2. Deploy backend (section 7) and hosting (section 8).
3. Follow docs/ACCEPTANCE.md with one small series.
4. Only then run docs/CLI.md for the full collection.
