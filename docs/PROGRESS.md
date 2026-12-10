# Progress and requirement audit

Branch `main` (tracking `origin/master`), 23 local commits, nothing pushed. The ZenVinny integration branch `modernize/zenvinny-integration` is merged into `master`. The commits from this round (document hosting) are local and **not pushed**. No live deployment or live reader test has been run: gcloud, firebase and docker are not installed on the development machine.

Statuses: **Verified (automated)** (tests, lint or local runs) · **Requires live testing** (implemented, needs the deployed backend) · **Partial** · **Not implemented** · **Blocked**.

Legend: **Verified** = automated tests plus a real local run · **Automated** = automated tests only ·
**Live** = implemented, needs the deployed backend or a reader to confirm · **Partial** · **Not implemented** · **Blocked**.

| Requirement | Status | Workflow / files | Evidence | Commit | Limits and remaining live checks |
|---|---|---|---|---|---|
| Stable URLs: moved-away paths reserved | Automated | server/src/app.js | aliases.test.js | 6648a6e | — |
| Native ZIP/CBZ pages | Verified | server/src/documents/zip.js, service.js | documents.test.js; 61 real ZIPs indexed read-only; benchmark | c5ecd98 | Live: Cloud Run timings |
| Native RAR/CBR pages | Automated (real archives) | archives.js | libarchive RAR4/RAR5 fixtures (solid, compressed, Unicode, Japanese, links, encrypted, damaged) + RAR5 image archives | ec9db61 | Multi-volume RAR unsupported; encrypted refused |
| Native 7Z/CB7 pages | Automated | archives.js | solid 7Z test; benchmark | c5ecd98 | — |
| PDF: direct JPEG, rendering, rotation, limits | Automated | pdf.js, pdfWorker.js | PDF test; benchmark | c5ecd98 | Encrypted PDFs refused |
| Replacement never silently changes published pages | Automated | service.js index/pageChanges, StorageBrowser.vue | replacement test (identical, reordered, appended, renamed, fewer, render-only) | 20d6a97 | PDF pages can't be compared: any PDF change asks for confirmation |
| Extracted mode, all formats | Automated | facaccimo-cli.mjs (local), service.extractTo + CollectionImport.vue (browser) | CLI extracted test (CBR, CB7, PDF), server extract test | 1d9a18d | Browser RAR/7Z/PDF extraction runs on the backend, not in the browser |
| Document preview: thumbnails, selection, exclusion, reorder, split, combine, cover, recovery | Automated | pageMapping.js, DocumentMapper.vue, CollectionImport.vue | pageMapping.spec, DocumentMapper.spec | d632596 | Live: real thumbnails; drag-and-drop reorder not implemented (buttons instead) |
| Combining with images and external URLs in the chapter editor | Automated (existing) | CloudImagePicker.vue, ChapterEditor.vue | picker uses shared selection syntax | b9a9f64, d632596 | — |
| Storage sync of existing documents | Automated | service.sync, MaintenancePage.vue | sync test (new, identical, changed, missing; no downloads) | 26d2e0b | Chapters for synced documents are added in the chapter editor |
| Orphan protection (drafts, operations, aliases, documents, covers, caches, concurrent publish) | Automated | maintenance.js, MaintenancePage.vue | maintenance.spec; re-check before delete; documents with records refused by the server | 42439c9, 567555f | Other repositories/branches: covered only by the user's explicit confirmation checkbox |
| Discord: preferences, test, chunking, durable idempotency | Automated | discord.js, deliveries.js, discordEvents.js, DiscordWebhook.js | services.test (instances, concurrency, retries, ambiguous, stale, expiry), DiscordWebhook.spec | fbd7681, c9b0bfc | At-most-once after ambiguous failures, never exactly-once; Live: TTL policy (deploy step 5) |
| Userscript 1.2.0 | Automated (jsdom) | integrations/cubari-userscript | userscript specs (key only to gateway, redirects, downloads never to public proxy, byte-bounded cache) | 8c77f0b, 5e116d8 | Live: Cubari single/double/webtoon modes |
| Android extension (versionCode 5) | Built | extensions-source facaccimo-private-gateway 4e1d50741 | compile, Spotless, Android lint (0 issues on changed lines), debug and release APKs, APK secret scan | — | No unit tests in the module; Live: Mihon/Komikku on a device |
| CLI native and extracted modes | Automated | facaccimo-cli.mjs, firestoreRest.mjs | 6 CLI tests | 3586569, 1d9a18d | Trust boundary in docs/CLI.md |
| PAT persistence | Automated | server/src/github.js, CloudConnect.vue | services.test (save, validate, replace, invalid replacement, revoked, removal, fresh browser) | ca424ff | Live: real GitHub token |
| Production fails closed | Automated | src/cloud/auth.js, App.vue | settings.spec | earlier | — |
| Electron | Verified (startup, local mode, isolation, packaging) | desktop-wrapper/main.js, preload.js | launched Electron 26, inspected window: isolated, no Node in page, proxy detected; forge package built | f0a0e38 | Live: repository flows need your GitHub token |
| Security scan | Verified | — | tree, full history, web bundles, Electron package, release APK: no secrets | — | — |
| Dependencies | Partial | package-lock.json | server: 0 advisories; frontend: Firebase/gRPC fixed | 9a934a7 | Open: axios via github-api (no non-breaking fix); websocket-driver in Firebase's Node-only database code, not in the bundle |
| Benchmarks | Verified (local) | server/bench/documents.bench.js | see docs/DOCUMENTS.md | 7e7597e | Live: Cloud Run timings and memory |
| Deployment guide / acceptance | Written | docs/INFRASTRUCTURE.md, docs/ACCEPTANCE.md (48 items) | — | — | Not run |
| Full collection migration | Blocked by design | — | — | — | After the small live test and your approval |

## Collection inventory (read-only, `%USERPROFILE%\Documents\GitHub\manga`)

| | Files | Size |
|---|---|---|
| Everything on disk | 22,450 | 33.03 GiB |
| Git repository data (`.git`, not imported) | 610 | 16.36 GiB |
| Loose images (jpg 13,353, png 6,364, jpeg 1,189, webp 867, gif 1) | 21,774 | 15.07 GiB |
| ZIP archives (60 chapters of one series + 1) | 61 | 1.60 GiB |
| Excluded metadata (`details.json` 1, `.noxml` 4) | 5 | < 1 MiB |
| **Importable total** | **21,835** | **16.67 GiB** |
| Logical pages (loose images + 1,935 images inside ZIPs) | 23,709 | |
| Duplicate copies of identical files (kept; listed in Maintenance) | 109 | 49 MiB |

21,774 + 61 + 5 + 610 = 22,450: every file is accounted for. No RAR, 7Z or PDF files are in the collection.

## Monthly cost estimate (list prices, us-east1, USD→BRL 5.4)

| Item | Estimate |
|---|---|
| Storage, 16.67 GiB Standard (native or extracted: the ZIPs hold stored JPEGs, so the size is the same) | US$0.36 ≈ R$1.93 |
| Generated page cache | 0 (memory only unless `PERSISTENT_PAGE_CACHE=1`) |
| One-time upload operations (≈ 21,900 writes) | US$0.11 once |
| Reading 2,000 pages a month (≈ 1.4 GB egress) | ≈ US$0.10 |
| Cloud Run (2 GiB, scale to zero), Firestore, Secret Manager | within free tiers at this use |
| **Total** | **≈ R$2.50–3 a month**, far below R$60 |

A budget alert notifies you; it is **not** a spending cap. Costs rise mainly with egress (sharing links widely).

## Performance (measured on the development machine)

Synthetic dataset of 22,448 files in 642 folders (`npm run bench`): natural sort 7 ms, detection 32 ms, Cubari JSON for all series 25 ms, migration planning 69 ms, heap growth 23 MiB. MD5 of 2,000 real collection files (1,234 MiB) at about 764 MiB/s with a warm disk cache; a cold first run is slower. Upload speed is **estimated** only: it depends on the uplink (e.g. 15 GiB at 50 Mbit/s ≈ 45 min).

## Owner steps to go live
1. Run docs/INFRASTRUCTURE.md sections 1–6 in Cloud Shell (approve before running).
2. Deploy backend (section 7) and hosting (section 8).
3. Follow docs/ACCEPTANCE.md with one small series.
4. Only then run docs/CLI.md for the full collection.
