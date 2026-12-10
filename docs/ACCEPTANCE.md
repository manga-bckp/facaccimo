# Live acceptance test (one small series, 48 items)

Run after deployment. Use a short series (1–3 chapters). Record pass/fail for each step.

1. Open the hosted app and sign in with Google; the owner account reaches the home page.
2. Sign in with a different Google account in a private window: it is refused (403).
3. Save the GitHub token in Settings; reload; the token is not shown, only "stored".
4. Open the series repository; the series list loads.
5. Collection import: pick the small series folder; review shows correct chapters, cover and exclusions.
6. Upload; progress completes, no failures.
7. Upload again: everything reported as already stored.
8. Publish the series JSON; the commit appears on GitHub.
9. Open the series in Cubari with the userscript installed: every page loads.
10. Same in the Android extension.
11. Open the image URL without the key: 401.
12. Storage browser: thumbnails appear for the series folder.
13. Rename one page; reload the Cubari chapter: the page still loads (alias).
14. Move the chapter folder to another folder; Cubari still loads all pages.
15. Move it back; still loads.
16. Try to delete a moved page: a second confirmation warns about aliases.
17. Create an empty folder; reload; it is still listed.
18. Download the chapter as ZIP; it opens and has every page.
19. Chapter editor: insert a cloud image at position 2, reorder, save; Cubari shows the new order.
20. Edit a title, close the tab without saving, reopen: the draft is offered and restores the edit.
21. Interrupt a folder move (close the tab mid-way); the Recovery page offers to resume; resume completes.
22. Import metadata from MangaBaka with "Only missing fields"; filled fields stay unchanged.
23. Import chapter titles from MangaDex; pages and groups are unchanged.
24. Publish with Discord configured: one notification arrives; a failed publish sends none.
25. Maintenance page: costs shown in BRL against R$60, measured values labelled as measured.
26. Upload one CBZ in native mode: it is stored intact (same size/MD5 as the local file) and indexed; page count matches.
27. Open that chapter in Cubari with the userscript: every `/doc/` page loads; the same in the Android extension.
28. Open a `/doc/<id>/1` URL without the key: 401. With the owner session but no key: 401.
29. Upload a small PDF: the full-page JPEG page is byte-identical to the embedded image; other pages render.
30. Storage browser: the document shows its type, status, page count and first-page previews; "Download original" returns the identical file.
31. Move the document to another folder: pages still load and are not regenerated (same ETag).
32. Replace the document with different content: pages answer 409 until reindexed; reindex with fewer pages asks for confirmation.
33. Upload a fake `.pdf` (renamed image): refused by signature.
34. Import a mixed series (image folders + one archive): review shows both, JSON contains both kinds of pages.
35. CLI `upload --mode native --dry-run` lists the document; a real run indexes it once; a second run indexes nothing.
36. Maintenance: a document referenced only by a draft is protected; cleanup stays disabled if a source cannot be read.
37. Discord: the Test button delivers; turning off "Metadata changed" suppresses a metadata-only publish; publishing the same result twice sends one message.
38. Remove the webhook: Test reports none configured; publishing sends nothing.
39. Many page requests at once on a PDF: some may answer 503 with Retry-After; the readers retry and every page loads.
40. Check the monthly cost view after the test: still within R$60; minimum instances is 0.
41. Import a PDF in native mode, open **Pages…**: thumbnails load as you scroll; exclude a page, move one, split into two chapters with different numbers; publish: both chapters read correctly in Cubari.
42. Close the tab during that import and resume from Recovery: the same split, order and exclusions come back.
43. Import a CBR and a PDF in extracted mode: their folders contain images; the originals are removed unless "Keep the original files too" was ticked.
44. Replace an indexed CBZ with a reordered copy and reindex from the storage browser: the dialog lists the changed pages; cancel keeps readers on 409 rather than wrong pages; confirm replaces them.
45. Maintenance → Check documents: a newly uploaded archive shows as new and indexes from there; nothing is downloaded until you press Index.
46. Publish twice quickly from two tabs: Discord shows one message; restart the service (deploy) and publish the same content again: still no duplicate.
47. Userscript: read a long webtoon chapter; memory in the browser task manager stays bounded and visible pages never break.
48. Electron (local mode): the app starts, the CORS proxy is detected, a repository opens with your token, and links open in the system browser.
