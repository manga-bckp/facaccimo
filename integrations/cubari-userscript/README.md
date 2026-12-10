# Cubari userscript

`facaccimo-private-images.user.js` lets the original https://cubari.moe show images from the private Facaccimo gateway. No Cubari fork is needed.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/).
2. Open the raw `facaccimo-private-images.user.js` file and accept the install prompt.
3. On cubari.moe, open the Tampermonkey menu:
   - **Set gateway URL**: the Cloud Run URL, e.g. `https://facaccimo-backend-236455003296.us-east1.run.app`.
   - **Set access key**: the current `FACACCIMO_IMAGE_ACCESS_KEY` value. Tampermonkey keeps it in its script storage. It is not stored in the script file.
   - **Test connection**: checks that the gateway is reachable and that the key is accepted.

If your gateway is not on `*.run.app`, add a `// @connect your.host` line to the script header.

## How it works

Cubari loads reader pages by setting `img.src` (`UI_ReaderImage.load` and the preload strip). It renders covers as server-side `<img>`/`<source>` tags, and downloads chapters with `fetch()`. An `<img>` element can't send an `Authorization` header, so the script runs at `document-start` and handles each case:

| Cubari path | Hook |
| --- | --- |
| Reader pages, preloads | `HTMLImageElement.prototype.src` setter and `setAttribute('src')` |
| Covers, `insertAdjacentHTML` images | `MutationObserver` on `img[src]` and `source[srcset]` |
| Chapter download (zip) | `window.fetch`, answered from the script sandbox |
| Expired or failed image | one retry with a freshly signed URL, then Cubari's normal error placeholder |

Only URLs starting with `<gateway>/img/` are touched. Every other image (Google Drive, Imgur, other hosts) loads exactly as before.

For each gateway image, the script asks the gateway (`POST /img-sign`, batched, using the key) for a read-only signed Cloud Storage URL. Signed URLs last about 15 minutes. The browser then loads the image directly from storage, so no blob URLs pile up during long reading sessions. If the backend has signed URLs disabled, the script downloads through the gateway into blob URLs instead. It keeps at most 60 and revokes the oldest.

## Security

- The key is sent only to the configured gateway origin, over HTTPS, with cookies off. A response that ends up on any other origin is discarded.
- Page scripts never see the key, only short-lived signed URLs for individual images.
- The key is read-only: the backend rejects it on every management route.
- To rotate the key, follow `docs/INFRASTRUCTURE.md`, then run **Set access key** again.

## Limitations

- This has not been tested against live cubari.moe yet. It was built from Cubari's current `develop` source (`proxy/static/js/init.js`) and unit-tested under jsdom.
- Parser-inserted cover images can fire one unauthenticated request (answered 401) before the observer swaps in the signed URL. The page is unaffected.

## Archive and PDF pages (1.1.0)

Pages of archives and PDFs hosted natively are published as `https://<gateway>/doc/<documentId>/<page>`.
The script loads them like private images: through Tampermonkey, with the key in the `Authorization`
header, never in the URL. At most 4 gateway downloads run at once; a busy gateway (503) is retried with
backoff. Chapter downloads on Cubari work too: gateway URLs are always answered by the script (errors become
HTTP error responses), so Cubari never falls back to sending your private URLs to its public image proxy.

## Memory use (1.2.0, 1.2.1)

Downloaded pages are kept as object URLs within a byte budget (192 MiB by default, at most 200 pages),
least recently used first. A page still shown anywhere in the reader (single, double or webtoon mode,
or Cubari's preload strip) is never released. Leaving the page releases everything, except when the
browser keeps it in its back/forward cache. Pages handed to the reader in the last 10 seconds are also kept, so a page is never released before it appears (1.2.1). To change the budget, set the Tampermonkey storage value
`cacheMb` (32–1024) in the script's Storage tab.
