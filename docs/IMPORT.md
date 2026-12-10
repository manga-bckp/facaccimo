# Importing folders

## What the selected folder is

- **A collection:** its subfolders are series (`manga/One Piece/…`). Each series is stored under
  `manga/<series>/`.
- **One series:** its subfolders are chapters or volumes (`NPC/1/`, `NPC/Chapter 2/`, `NPC/Vol 3/`).
  The series keeps its name, so its files go to `manga/NPC/1/…`.

The importer decides automatically: a folder whose subfolders all look like chapters or volumes
(a bare number, "Chapter 3", "Ch.4", "Vol 2") is one series. The preview's **Selected folder is**
choice overrides it. A detected series whose name looks like a chapter is flagged for review,
because its files would be stored as `manga/1/`, `manga/2/`… and collide with every other manga's
chapter folders.

## Existing chapters

| Policy | Chapter with pages | Empty placeholder (`{"": [""]}`) |
|---|---|---|
| Skip it | kept as is | filled |
| Replace its pages | the group's pages are replaced | filled |
| Append new pages | new pages added after the old ones | filled |
| Add as a separate group | added as a new group | filled |

Titles, volumes, dates, groups and any unknown properties are kept. Placeholder groups are removed
once the chapter has real pages.

Several plan entries that target the same series file are built on one JSON, one after another,
so none of them can overwrite another's chapters.

## Before publishing

The Publish table shows, per chapter, how many pages were uploaded, already stored, failed or
missing, and how many ended up in the JSON.

- If a chapter is incomplete, it is left out, and publishing needs an explicit confirmation.
- If the JSON is missing pages that were uploaded, publishing is blocked.

## Recovering an incomplete import

Use **Import folders → Recover from files already in storage**. Choose the series, then enter its
storage folder (relative to `manga/`):

- a series folder (`NPC/`), whose subfolders are its chapters; or
- one folder per chapter (`1/, 2/, 3/`).

Nothing is uploaded. Archives and PDFs already in storage are indexed in place and never deleted.
Pages keep their existing URLs. The usual policy and checks then apply before you publish.
