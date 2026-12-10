# Importing folders

## Import mode

| Mode | The selected folder is | Stored as |
|---|---|---|
| Auto-detect (default) | decided from its subfolders | see below |
| Entire manga collection | a folder of manga | `manga/<manga>/…` for each |
| Single manga | one manga; subfolders are chapters, volumes or release groups | `manga/<manga>/<chapter>/…` |
| Single chapter | one chapter's pages | `manga/<series folder>/<chapter>/…` of the series you choose |

Auto-detect reads a folder as a single manga when all its subfolders look like chapters or volumes
(a bare number, "Chapter 3", "Ch.4", "Vol 2"). Numeric folders are never treated as separate manga
just because they sit directly under the selected folder. When the structure could be read either
way (chapter-like and other subfolders mixed, or images next to subfolders), uploading waits until
you choose a mode. The mode can be changed in the preview without selecting the files again.

The preview lists each manga with its exact destination folder, and lets you open the chapter
table to check numbers, volumes, titles, groups, page counts, source folders and repeated chapter numbers.

## Storage folders

Each series has one storage folder, used by every entry point (Import folders, the Storage Browser,
the chapter editor, recovery and the CLI):

1. the folder saved in the series JSON as `facaccimo.storageFolder` (Cubari ignores this field);
2. otherwise the top folder its pages are already stored in, unless that is a generic chapter
   folder such as `1/`;
3. otherwise, for a new series, the name of the selected local folder.

The folder is saved in the JSON the first time an import fills the series and is never changed by
renaming the title. When you upload into an existing series, your local folder name (for example the
original-language title) is replaced by the series' folder, not nested inside it: files go to
`manga/English Title/1/`, never `manga/English Title/Japanese Title/1/`.

## Storage Browser

Opened from a series (**Storage folder** in the chapter manager, or **Open storage folder** in the
chapter editor), the Storage Browser defaults to **Upload and assign to series**: picked or dropped
folders and files go through Import folders with that series as the target. Its detection, storage
folder, conflict policy, checks and review all apply, and the result is saved as a draft. Opened
from the menu, it defaults to **Upload files only**, which uploads to the current folder and
reuses identical files that are already stored.

Right-click stored files or folders to assign them to the current or another series, as a chapter,
to every detected chapter, to append to or replace a chapter's pages, or to set a cover. Assignment
never uploads or moves anything: the files are mapped in the import preview and you review the
result before publishing. Other actions: find identical files (by stored checksum and size), show
the referencing chapters, cut, copy, paste, rename, move, download and delete.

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

## Drafts

The series files an import builds are saved to your account as drafts. Open the series (the
**Open … in the chapter manager** button) to review or change them and save from there, or use
**Commit and push to GitHub** on the import page. Nothing is published without one of those.

## Before publishing

The Publish table shows, per chapter, how many pages were uploaded, already stored, failed or
missing, and how many ended up in the JSON.

- If a chapter is incomplete, it is left out, and publishing needs an explicit confirmation.
- If the JSON is missing pages that were uploaded, publishing is blocked.

## Recovering an incomplete import

Use **Import folders → Recover from files already in storage**, or right-click the folder in the
Storage Browser and choose **Detect and assign all chapters**. Choose the series, then enter its
storage folder (relative to `manga/`):

- a series folder (`NPC/`), whose subfolders are its chapters; or
- one folder per chapter (`1/, 2/, 3/`).

If you enter more than one folder, their files are compared by stored checksum and size (nothing is
downloaded) and the preview says how many are identical, so two copies of one upload can be told
apart. Keep one copy's chapters selected. Nothing is uploaded. Archives and PDFs already in storage are indexed in place and never deleted.
Pages keep their existing URLs. The usual policy and checks then apply before you publish.
