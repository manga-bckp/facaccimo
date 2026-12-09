# Native document hosting

Archives (ZIP, CBZ, RAR, CBR, 7Z, CB7) and PDFs are stored intact in the private bucket. Their pages are
served by the backend, so the original file is never modified or recompressed.

## URLs

| URL | Who | Purpose |
|---|---|---|
| `/doc/<id>/<page>` | readers (image access key) | page image used in Cubari JSON |
| `/api/documents/<id>/pages/<page>` | owner | preview in the app |
| `/api/documents/<id>/original` | owner | short-lived signed download of the original file |

`<id>` is a random 16-character ID that survives moves and renames. Authorization is checked before any
cache lookup or `304` answer. Documents are never served through `/img/`.

## Records

Firestore `documents/<id>` holds path, format, size, generation, `cacheGeneration`, status
(`indexing`, `ready`, `failed`, `deleted`), page count, warnings and skipped entries. The page manifest is
in `documents/<id>/manifest/<chunk>` (1000 pages per chunk). No file bytes are stored in Firestore.

- A move keeps the ID and the cache (same MD5, new generation recorded).
- Replacing the file's content makes its pages answer 409 until it is indexed again; reindexing refuses to
  lose pages unless explicitly allowed.
- Deleting a document that has a record needs `force=1`.

## Engines

| Format | Engine | Notes |
|---|---|---|
| ZIP/CBZ | own central-directory reader | range reads only; ZIP64, Shift_JIS/CP437 names, data descriptors, CRC check |
| RAR/CBR | node-unrar-js (WASM) | whole file buffered; all pages extracted in one pass and cached. **Not tested with a real RAR file** (no fixture available) |
| 7Z/CB7 | 7z-wasm | whole file buffered; solid archives extracted once |
| PDF | pdfjs-dist (legacy) + @napi-rs/canvas, pdf-lib | a page that is a single full-page JPEG is returned byte-identical; other pages are rendered (PNG default, WebP/JPEG optional) |

PDF work runs in a worker thread with memory limits and a hard timeout; `eval` is disabled in pdf.js.
These libraries need no native system packages on Cloud Run.

## Limits (environment-configurable)

Document 2048 MiB; buffered formats (RAR/7Z/PDF) 300 MiB; 20,000 entries; 64 MiB per page; 4096 MiB
expanded total; compression ratio 200; 3000 PDF pages; 40 megapixels and 6000 px per side when rendering;
30 s per render; 2 concurrent jobs with a queue of 24 (then 503 with `Retry-After`).
Entries with absolute paths, `..`, drive letters, control characters or symlinks are skipped and reported.

## Caching

Generated pages are cached in memory (128 MB) and, if `PERSISTENT_PAGE_CACHE=1`, in the bucket under
`facaccimo-cache/`. The cache key is document ID, `cacheGeneration`, page, render settings and cache
version. ETags follow the same identity. The persistent cache costs storage and is off by default.

## Cloud Run sizing

Rendering is memory-heavy. For documents, 1 GiB memory (2 GiB for large PDFs/RAR) and a concurrency of
about 8–10 instead of 80 are recommended, with minimum instances kept at 0. This has not been deployed.
