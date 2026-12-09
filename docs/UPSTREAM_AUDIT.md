# Upstream audit

Audited 2026-12-09 on branch `modernize/zenvinny-integration`, which has since been merged into `master` (published at `origin/master`).

## Repository state

| Ref | Head | Notes |
| --- | --- | --- |
| `main` (this fork) | `aa1f5d6` | Content identical to stirante upstream. Only fork commit (`47fb563 m`) was reverted in `4d10918`. |
| `upstream/master` (stirante) | `ee562d1` | No commits newer than the fork. |
| `zenvinny/master` | `1772f7c` | 16 commits on top of `ee562d1` (the common ancestor). |

The fork had no custom functionality that differed from upstream, so nothing fork-specific was at risk of being overwritten. The only feature ZenVinny removed is the Electron `desktop-wrapper/`, which has been kept.

## Disposition of ZenVinny commits

All 16 commits were merged with their original history and authorship (merge commit `8cd5c2a`).

| Commit | Subject | Disposition |
| --- | --- | --- |
| 24846e5 | Apply facaccimo improvements: discard confirmation, chapter validation, Discord webhook, etc. | Merged |
| 8ea7956 | . | Merged |
| bb8c40a | fix issues | Merged |
| 64e4546 | fix issues | Merged |
| bfded62 | fix syntax issue | Merged |
| 15ed55f | fix | Merged |
| 2be5fe2 | fix more issues | Merged |
| e60d3ed | fix session restore and remove duplicated text in series page | Merged |
| 061c57d | reduce build time | Merged |
| 52d3d06 | fix start.sh | Merged |
| b698729 | fix | Merged |
| 2318326 | fix save pat issue | Merged |
| d1cb702 | whole lot of fixes too | Merged |
| 97bc047 | cleanup | Merged, except the deletion of `desktop-wrapper/`, which was reverted |
| 7b911be | wao | Merged |
| 1772f7c | add "import titles" feature | Merged |

## What the merge brings in

- Vue 2 + Buefy is replaced by Vue 3 + naive-ui, and Vue CLI 4 by Vue CLI 5 / webpack 5.
- New modules: `src/model/MangaBaka.js`, `src/model/MangaDex.js`, `src/DiscordWebhook.js`, `src/ui.js`, and `src/theme.css`.
- Reworked: SeriesManager, ChapterManager (multi-select, bulk ops, ranges, import titles), ChapterEditor, HomePage, CorsProxy, Proxy, GitHubUtils, and the GDrive/Imgur/Reddit providers.
- `dev-cors-proxy.js` gains allowed origins and hosts (`allowed-hosts.json`).
- Jest unit test suite: 17 suites, 144 tests.

## Follow-up adaptations (commit `3ea9ba2`)

- `npm start` builds into `desktop-wrapper/dist` (the web build now goes to `dist/`) and launches Electron.
- ESLint gets a `jest` env override for `tests/`. Unused variables and an empty catch block in two specs are fixed.

## Verification

- `npm test`: 144/144 pass.
- `npm run lint`: clean.
- `npm run build`: succeeds.
- Not verified: manual run-through of the UI, and the Electron wrapper launch.

## Known gaps against the specification (not yet addressed)

The following need work beyond ZenVinny's implementation and are tracked for later phases:

- MangaBaka/MangaDex: field-level import preview and selection, caching, cancellation.
- Discord: per-event toggles, chunking, retry. The webhook URL is still stored client-side.
- The GitHub PAT and Discord webhook are stored in plain `localStorage` (`HomePage.vue`).
- CORS proxy: it already blocks private, loopback and metadata hosts and limits request body size. Still needed: DNS-resolution checks, response size limits, timeouts and Cloud Run deployment.
