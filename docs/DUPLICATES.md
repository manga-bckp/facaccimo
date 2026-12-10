# Duplicate files

## Exact duplicates (stored once)

Identical content is identified by **SHA-256**. Size and the MD5 that Cloud Storage reports are
cheap first checks, and must agree before a SHA-256 claim is trusted.

- **Content index** (Firestore `contentIndex/<sha256>`): every physical copy of a content, as
  `{ path, generation }`, with its size and MD5. `contentPaths/<id>` records which object
  generations are already indexed, so a scan never reads the same object twice.
- **Links** (the existing `imageAliases` collection, `kind: "link"`): a logical path that serves
  another stored object. The gateway already resolves aliases for moved files. Links reuse that, so a
  linked page is a normal `…/img/manga/<path>` URL and Cubari, the userscript and the Android
  extension need no changes.

### When uploading (Import folders, Storage Browser, upload-and-assign)

1. Each file's MD5 and SHA-256 are computed in the browser, in 4 MiB slices (bounded memory).
2. Identical files in the same batch wait for the first one: it is uploaded once and the rest are
   linked to it. Concurrent identical uploads cannot both create links to different copies, because
   links are created in a Firestore transaction.
3. Remaining files are looked up in batches of up to 500 in a single Firestore read. An entry is
   only used when its object still exists at the **same generation, MD5 and size**. Otherwise it is
   stale (replaced, moved or deleted outside the app), so it is dropped and the file is uploaded.
4. A file that already exists is linked at its requested path. The logical folder structure is
   kept, and the page URL is the destination manga's own path. It counts as **Reused**, which is
   success, not skipped or failed.
5. Uploads are recorded in batches. The server accepts a claim only if the live object has the MD5
   and size the browser computed from the same bytes.

**Keep separate physical copies** (Import preview and Storage Browser) turns this off.
**Check for duplicates before uploading** in the Import preview hashes everything first and shows
new files, identical stored files, duplicates within the upload and the bytes that would be
transferred.

| Situation | Result |
|---|---|
| Same path, identical content | already uploaded, nothing changes |
| Different path, identical content | linked to the stored copy |
| Same file name, different content | a separate file |
| Same destination path, different content | your file conflict policy (ask, skip, replace, keep both); never overwritten silently |
| Existing chapter with only empty placeholders | filled |
| Populated chapter with identical pages | unchanged JSON |
| Populated chapter with different pages | your chapter policy |

File policies (Storage Browser) and chapter policies (Import) are independent.

Repeated pages are never removed. A credits page in 100 chapters is stored once and keeps 100
logical references, so page counts and order stay the same.

### Archives and PDFs

An identical archive or PDF is linked like an image. Indexing a linked archive reuses the stored
document's index and ID. Archives are never extracted or repacked for deduplication, and a copy
that has its own document index is never consolidated away.

### Safety

- A stored object with links pointing at it cannot be deleted. The existing "earlier paths" check
  covers links too.
- Maintenance's unreferenced-image cleanup treats link targets as in use.
- Deleting a linked file removes only the link. Moving or copying it links the new path, and a moved
  link keeps its old path working.

## Duplicate files (Maintenance)

1. **Index stored files**: hashes objects that were stored before the index existed or uploaded by
   other tools (CLI, console). It runs in bounded batches (300 objects or 256 MiB per request), can
   be stopped and resumed, and skips objects already indexed at their current generation.
2. **Exact duplicates**: groups with more than one physical copy.
   - Scope: entire collection, one manga or one folder. Filters: images, archives or PDFs, and only
     groups with an unreferenced copy.
   - Each group shows a thumbnail, its paths, size, hash, the published and draft references, the
     links and the recoverable space.
   - Actions: choose the copy to keep, Compare, Ignore, Export report (JSON).
   - **Dry run**, then **Consolidate** after confirmation.
3. **Visually similar images** (optional, on demand, up to 1,500 images): a 64-bit difference hash
   of each image finds re-compressed, resized, converted or slightly edited copies. These are
   reported for review only and never changed.
4. **Repeated pages in chapters**: lists pages that appear more than once in one chapter, by URL or
   by checksum. Remove unintended ones in the chapter editor.

### Consolidation

For every copy you are not keeping, consolidation runs these steps:

1. It checks that the copy still has the indexed generation, MD5 and size.
2. It refuses the copy if a native document index uses it.
3. It turns the copy's path into a link to the kept copy. Any alias that pointed at it is repointed,
   so a URL that worked before still shows the same bytes.
4. It deletes the redundant object at the verified generation only.

It is disabled while an import, move or other operation is unfinished. Nothing changes without a
dry run and your confirmation. Interrupted runs are safe to repeat: finished copies are already
links, and repeating the step is a no-op.

## Costs (us-east1 list prices; your free tier may cover most of it)

| Action | Cloud Storage | Firestore | Cloud Run |
|---|---|---|---|
| Upload with duplicate check | unchanged, fewer uploads when reused | about 1 read per 500 files (lookup), plus 1 read and 2 writes per uploaded file (record) | 2 small requests per batch |
| Reused file (link) | no storage for the copy | 1 transaction (1 read, 1 write) | 1 request |
| Serving a linked page | same as any page | 1 alias read per path per instance per minute (cached), like moved files | — |
| Indexing existing files | 1 read operation per object; download within the region is free | about 3 reads and 3 writes per object | about 1 s of CPU per 100–300 MiB hashed |
| Listing a folder | unchanged | 1 read per linked file in the folder | — |
| Visual similarity | downloads each scanned image to your browser (Class B reads and egress) | — | signing requests |

**Example:** indexing 50,000 images (about 25 GiB) once costs about 50,000 Class B operations
(roughly US$0.02), about 150,000 Firestore reads and writes (within a few days of free tier, or
under US$0.30), and a few minutes of Cloud Run CPU. Cloud Run still scales to zero: there is no
background service, and nothing runs unless you start it.

## Limitations

- The CLI does not use the content index yet: CLI uploads are physical copies until **Index stored
  files** runs.
- Visual similarity runs in your browser on up to 1,500 images per scan.
- Repeated pages inside one archive are not detected: archives are not extracted for hashing.
