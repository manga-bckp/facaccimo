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
| RAR/CBR | node-unrar-js (WASM) | whole file buffered; all pages extracted in one pass and cached; every entry checked by size and CRC; links skipped. Tested with libarchive's real RAR4/RAR5 archives (solid, compressed, Unicode, encrypted, damaged) and stored RAR5 image archives. Multi-volume archives are not supported |
| 7Z/CB7 | 7z-wasm | whole file buffered; solid archives extracted once |
| PDF | pdfjs-dist (legacy) + @napi-rs/canvas, pdf-lib | a page that is a single full-page JPEG is returned byte-identical; other pages are rendered (PNG default, WebP/JPEG optional) |

PDF work runs in a worker thread with memory limits and a hard timeout; `eval` is disabled in pdf.js.
These libraries need no native system packages on Cloud Run.

## Limits (environment-configurable)

Document 2048 MiB; buffered formats (RAR/7Z/PDF) 128 MiB (`MAX_BUFFERED_DOCUMENT_MB`; peak memory is about 5x the file); 20,000 entries; 64 MiB per page; 4096 MiB
expanded total; compression ratio 200; 3000 PDF pages; 40 megapixels and 6000 px per side when rendering;
30 s per render; 2 concurrent ZIP jobs and 1 RAR/7Z/PDF job per instance (`HEAVY_DOCUMENT_CONCURRENCY`), independent of Cloud Run request concurrency, each with a queue of 24 (then 503 with `Retry-After`).
Entries with absolute paths, `..`, drive letters, control characters or symlinks are skipped and reported.

## Caching

Generated pages are cached in memory (128 MB) and, if `PERSISTENT_PAGE_CACHE=1`, in the bucket under
`facaccimo-cache/`. The cache key is document ID, `cacheGeneration`, page, render settings and cache
version. ETags follow the same identity. The persistent cache costs storage and is off by default.

## Cloud Run sizing (measured locally, not on Cloud Run)

`node server/bench/documents.bench.js` (synthetic 60 MB chapters of 40 × 1.5 MB pages; Ryzen 9 9950X3D):

| Operation | Time | Notes |
|---|---|---|
| ZIP index | 5 ms | 66 KiB read from storage |
| ZIP random page (miss / hit) | 1.1 ms / 0.04 ms | reads only that entry (1.56 MiB) |
| ZIP 40 pages sequential | 20 ms | |
| RAR index (download + verify) | 125 ms | rss 395 MiB |
| RAR first page / later pages | 82 ms / 0.06 ms | whole file downloaded once |
| 7Z solid index / last page | 116 ms / 77 ms | rss 685 MiB |
| PDF index (30 pages) | 399 ms | |
| PDF page, embedded JPEG | 51 ms | byte-identical |
| PDF page rendered (150 dpi PNG) | 196 ms | |
| PDF 4 rendered pages at once | 427 ms | serialized by the heavy-job queue |

Memory is the limit, not CPU: after one RAR, one 7Z and one PDF the process held about 720 MiB. Cloud Run
CPUs are slower than this machine (expect roughly 3–5x the times above).

Recommendation: **2 GiB memory, concurrency 10, minimum instances 0, maximum 3**. With only ZIP/CBZ and
images, 1 GiB is enough. Memory is billed only while requests run, so for a single reader this stays inside
the free tier (180,000 vCPU-seconds and 360,000 GiB-seconds per month): an hour of active reading is about
7,200 GiB-seconds at 2 GiB.
