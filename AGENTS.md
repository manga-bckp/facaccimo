# AGENTS.md — facaccimo

## Project overview

`facaccimo` is a **static, client-side web app** for managing
[cubari.moe](https://cubari.moe) manga sources that live as JSON files in a
GitHub repository. The browser clones the repo in-memory, lets the user edit
series/chapter metadata, and commits the result back to GitHub. In local/desktop
mode there is no server. In cloud mode a Cloud Run backend (`server/`) keeps
credentials in Secret Manager, settings in Firestore, relays git, and serves
private images from Cloud Storage (see `docs/INFRASTRUCTURE.md`).

- **Repository:** https://github.com/stirante/facaccimo
- **Version:** 1.0.1 (`package.json`)
- **License/owner:** personal project (author "stirante").

## Tech stack

- Vue 3 (Options API) + naive-ui
- Vue CLI 5 / webpack 5
- isomorphic-git + @isomorphic-git/lightning-fs (in-browser repo clone)
- github-api (REST calls for topics, repo listing, creation)
- buffer polyfill (webpack ProvidePlugin)
- Node.js >= 18

## Repository layout

```
src/
  App.vue                 shell, page routing, clone/parse/save/delete flows
  main.js                 app bootstrap, global properties ($message, $dialog, ...)
  ui.js                   naive-ui discrete API wrappers (prompt, confirm, linkDialog)
  theme.css               design tokens
  CorsProxy.js            client-side proxy URL + host allowlist + timeout
  GitHubUtils.js          clone/commit/push/topics/rename/etc.
  DiscordWebhook.js       webhook sender + embed builders
  GDrive.js / Reddit.js / Imgur.js   page-list import parsers
  model/                  Series, Chapter, Groups, Proxy (PageProxy), MangaBaka, MangaDex
  pages/                  HomePage, SeriesManager, ChapterManager, ChapterEditor
  components/             RepoList
dev-cors-proxy.js         local CORS proxy (port 3000)
start.sh                  launcher: proxy + app (preview/dev/build)
vue.config.js             webpack fallbacks + Buffer ProvidePlugin
public/index.html         entry HTML
dist/                     production build output (generated)
issues/                   permanent review findings and follow-ups
tests/unit/               Jest specs (models, integrations, pages, components)
CHANGELOGS.md             one-line-per-change log (newest first)
```

## Running / building

- `npm install`
- `./start.sh` — CORS proxy (:3000) + production preview (:8080)
- `./start.sh dev` — dev server with hot reload
- `./start.sh build` — build only → `dist/`
- `./start.sh build --fast` — build without minification
- `npm run test:unit` — run Jest unit tests (jsdom; `tests/unit/setup.js` polyfills `Buffer`/`TextEncoder`)

The CORS proxy is **mandatory** at runtime: every external API call goes
through it. `CorsProxy.URL` must match `PROXY_PORT` in `start.sh`.

## Conventions

- Vue Options API, single-file components, `<style scoped>` where used.
- Domain logic lives in `src/model/`; integrations in `src/*.js`.
- Security guards: `Object.create(null)` for key/value maps, `__proto__`/
  `constructor`/`prototype` key filtering, `encodeURIComponent` for path
  segments, anchored regexes.
- Token is kept in `localStorage` (documented limitation); use a scoped token.
- PAT persistency behavior: onboarding step 9 asks "Do you want to save Personal Access
  Token and repository name for the future (using browser's Local Storage)?". Declining
  does not write anything. The "token expired" recovery path must only persist the token
  when credentials were already stored, never when the user declined saving.
- `github-api` sends credentials in an `Authorization` header (Basic), not the URL;
  do not "fix" this as a token-leak.
- CORS proxy host allowlist lives in `allowed-hosts.json` (shared by `src/CorsProxy.js`
  and `dev-cors-proxy.js`); runtime proxy origin overrides must match `ALLOWED_PROXY_ORIGINS`.
- `issues/` is permanent: record review findings and follow-ups there. Temporary
  review files are removed once their items ship; the changelog is the record of
  what changed.

## Changelog process

Changes are recorded in `CHANGELOGS.md`. Each entry is a single line:

```
MM.DD.YYYY — short description (affected files)
```

Entries are ordered newest first. The timestamp **must** be generated, never
guessed or reused. Run this in any browser console:

```js
const d = new Date();
const pad = n => String(n).padStart(2, '0');
pad(d.getMonth() + 1) + '.' + pad(d.getDate()) + '.' + d.getFullYear();
```

Copy the result and prefix the changelog line with it.

### Changelog rule (for agents)

- **When:** Every code change (fix, feature, refactor, or chore that ships) must get a
  new entry added **in the same change**, before reporting completion. Pure
  exploration/read-only tasks do not.
- **One entry per logical change:** Do not bundle unrelated edits under one line;
  split into separate dated entries when the changes are independent. Being in the
  same file does **not** make them one entry — if two changes could be reverted
  independently, they get separate lines.
- **Ordering:** Newest first. Never edit, reorder, or delete older entries
  (except to remove an entry for a change that was fully reverted before commit).
- **Content:** Short imperative description plus affected file paths in parentheses.
  No multi-line bodies, no code blocks.
- **Timestamp:** Must use the value produced by the snippet above. Never guess,
  reuse a previous date, or hand-type a date.
- **No stale entries:** If a change is reverted before it ships, remove its entry
  rather than leaving a misleading line.

## MCP (Termux) usage

An MCP server (`termux_restored`) may be available in this environment.

- **Allowed:** read/search operations — listing directories, grepping code,
  running `node --check`, linting, and other non-mutating diagnostics.
- **Not allowed:** using MCP to edit, create, or delete files. All file
  mutations must go through the AndroidHarness file tools (`edit_file`,
  `write_file`, `apply_patch`, etc.).
- **Not allowed:** running builds via MCP. Builds are run by the user in
  Termux (`./start.sh build`).
- Working directory for MCP commands: `/data/data/com.termux/files/home/facaccimo`.

## Notes for agents

- This workspace is a document-tree (picked folder) with no shell; do not
  assume `npm`/build tools are available here. Builds happen in Termux.
- Preserve the user's scope: plan mode is read-only.
- Keep changes minimal and behavior-preserving; run lint/build verification
  only when the user requests it.
- When delegating to multiple subagents concurrently, have them output (not write) the
  changelog line; the main agent adds it after reviewing, to avoid concurrent
  `CHANGELOGS.md` writes. A single subagent writes its own entry as usual.
- Always add a changelog entry for any code change (see "Changelog rule").
