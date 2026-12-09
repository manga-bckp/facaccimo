import { Zip, ZipPassThrough } from 'fflate';

// Above this the in-memory fallback is refused; use a browser with
// showSaveFilePicker (Chrome, Edge) or the command line instead.
export const MEMORY_ZIP_LIMIT = 2 * 1024 ** 3;

// Writes chunks to a file chosen by the user, or collects them for a Blob.
export async function zipSink(name, totalBytes) {
  if (typeof window !== 'undefined' && window.showSaveFilePicker) {
    const handle = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'ZIP', accept: { 'application/zip': ['.zip'] } }] });
    const writable = await handle.createWritable();
    return { write: (c) => writable.write(c), close: () => writable.close(), abort: () => writable.abort(), streamed: true };
  }
  if (totalBytes > MEMORY_ZIP_LIMIT) {
    throw new Error('This download is too large for this browser. Use Chrome or Edge, or download it with the command line (see docs/CLI.md).');
  }
  const parts = [];
  return {
    write: (c) => parts.push(c),
    close: () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(parts, { type: 'application/zip' }));
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    },
    abort: () => parts.splice(0),
    streamed: false,
  };
}

/**
 * Streams files into a ZIP one at a time (stored, not recompressed), so memory
 * holds one image at most when streaming to disk. A failed file aborts the
 * archive instead of silently producing an incomplete ZIP.
 * files: [{ path, size }], names inside the ZIP are relative to `root`.
 */
export async function downloadZip({ files, root, sink, sign, fetchImpl = (u, o) => fetch(u, o), onProgress = () => {}, signal }) {
  let failed = null;
  let writeChain = Promise.resolve();
  const zip = new Zip((err, chunk, final) => {
    if (err) failed = err;
    else writeChain = writeChain.then(() => sink.write(chunk));
    if (final) writeChain = writeChain.then(() => sink.close());
  });
  let bytes = 0;
  try {
    for (let i = 0; i < files.length; i += 100) {
      const batch = files.slice(i, i + 100);
      let { urls } = await sign(batch.map((f) => f.path));
      for (const f of batch) {
        if (signal && signal.aborted) throw new Error('Download cancelled');
        let res = urls[f.path] ? await fetchImpl(urls[f.path], { signal }) : null;
        if (res && (res.status === 400 || res.status === 403)) {
          ({ urls } = await sign(batch.map((x) => x.path)));
          res = await fetchImpl(urls[f.path], { signal });
        }
        if (!res || !res.ok) throw new Error(`Could not download ${f.path}`);
        const data = new Uint8Array(await res.arrayBuffer());
        const entry = new ZipPassThrough(f.path.slice(root.length));
        zip.add(entry);
        entry.push(data, true);
        bytes += data.length;
        onProgress({ files: i + batch.indexOf(f) + 1, total: files.length, bytes });
        await writeChain;
        if (failed) throw failed;
      }
    }
    zip.end();
    await writeChain;
  } catch (e) {
    zip.terminate();
    await Promise.resolve(sink.abort()).catch(() => {});
    throw e;
  }
  return { files: files.length, bytes };
}
