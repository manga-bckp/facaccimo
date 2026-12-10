# Command-line bulk migration

For large collections (tens of thousands of images) the command-line tool is faster and more robust than the browser importer. It uses the same detection rules, storage layout and checks. It never writes to the collection folder, never overwrites stored objects, never commits or pushes, and uses no service-account key file.

## Prerequisites (Windows PowerShell)

```powershell
winget install Google.CloudSDK
gcloud auth login
gcloud config set project facaccimo-and-imgs
cd $env:USERPROFILE\Documents\GitHub\facaccimo
npm install
```

Your own Google account needs write access to the bucket (`roles/storage.objectAdmin` on `kanashii-images`). The tool gets a short-lived token from `gcloud auth print-access-token`; alternatively set `$env:FACACCIMO_GCS_TOKEN`.

## 1. Scan (read-only, no network)

```powershell
npm run migrate -- scan "$env:USERPROFILE\Documents\GitHub\manga"
```

Prints series, chapters, images and exclusions (`.git`, `.github`, `.gitignore`, `.gitattributes`, `Thumbs.db`, `desktop.ini`, `.DS_Store`, `.noxml`, `details.json` as metadata) and writes a JSON report listing anything that needs review.

## 2. Dry run, then upload

```powershell
npm run migrate -- upload "$env:USERPROFILE\Documents\GitHub\manga" --bucket kanashii-images --dry-run
npm run migrate -- upload "$env:USERPROFILE\Documents\GitHub\manga" --bucket kanashii-images --concurrency 4
```

- Objects are stored at `manga/<path relative to the collection>`; never `manga/manga/`.
- Every upload sends its MD5; Cloud Storage rejects corrupted bytes. `ifGenerationMatch=0` means an existing object is never overwritten: a different file at the same path is reported as a conflict.
- Progress, speed and ETA are printed every 2 seconds. Checksums and finished files are checkpointed in `facaccimo-upload-state.json`. If the run stops (Ctrl+C, network, expired token), run the same command again: unchanged files are not re-hashed and stored files are skipped.
- `--mode native` (default): ZIP, CBZ, RAR, CBR, 7Z, CB7 and PDF files are uploaded intact and then indexed with
  the backend's own indexer (bytes are read from the local file, which is checked by MD5 against the stored object).
  The document record is written to Firestore with your own `gcloud` login (no key file); `--project` defaults to
  `facaccimo-and-imgs`. An unchanged, already indexed document is not indexed again. `build-json` turns indexed
  documents into chapters whose pages are `/doc/<id>/<page>` URLs (pass the same `--state` file).
- `--mode extracted`: every archive and PDF is processed on your computer and its pages uploaded as ordinary
  images to a folder named after the file (`Chapter 3.cbr` → `Chapter 3/`). Archive images keep their exact bytes
  (RAR/7Z entries are checked by CRC). A PDF page that is one full-page JPEG is kept byte-identical; any other page
  is rendered (`--format png|webp|jpeg`, `--dpi`, `--quality`, `--pdf-mode render` to always render). Existing
  different files are never overwritten; reruns skip identical pages. `--keep-original` also uploads and indexes the
  original file. `build-json` publishes extracted chapters from the state file.

## 3. Series JSON

```powershell
npm run migrate -- json "$env:USERPROFILE\Documents\GitHub\manga" --bucket kanashii-images --gateway https://<backend URL> --existing <folder with your current series JSON> --out .\migration-out
```

Writes new series files, updated files for matched series, and `migrated-<name>.json` for existing JSON whose GitHub image URLs can all be pointed at stored objects (unrelated URLs, extra properties and manual metadata are preserved). Ambiguous matches are only reported. Review the output, then publish through the app (Collection import → Publish) or commit it yourself.

## Rollback

Nothing is deleted: original GitHub-hosted images stay where they are. To roll back published JSON, revert the commit in the series repository; the previous URLs work again immediately.

## Trust boundary

The CLI runs as you, with your own `gcloud` login (`gcloud auth login`; no key files). It needs write access
to the bucket and to Firestore, which only project owners/editors have; it is an administrator tool, not
something to hand to others. It does not bypass the backend's rules for documents:

- uploads are create-only (`ifGenerationMatch=0`) with an MD5 that Cloud Storage verifies; a different
  existing file is never overwritten;
- documents are indexed with the backend's own indexer (`server/src/documents/service.js`): the same file
  signature checks, archive limits, stable IDs, chunked manifests (1,000 pages per Firestore document) and
  the same refusal to change published pages of a replaced file (the CLI cannot confirm such a change; use
  the storage browser, which shows the preview);
- an interrupted run leaves the document as `indexing` or `failed`; running again indexes it again, and the
  storage sync in Maintenance lists it.

Do not run the CLI and a browser import on the same folder at the same time: each could index the same new
file under a different ID.

## Single manga folders

`scan`, `upload` and `json` accept a collection folder or a single manga folder. A folder whose
subfolders are all chapters or volumes is read as one manga and stored under its own name
(`manga/<manga>/<chapter>/…`), exactly as Import folders does. Use `--as collection` or
`--as series` to override detection.
