import { Unzip, UnzipInflate } from 'fflate';
import { IMAGE_EXTENSIONS, extensionOf, exclusionReason, naturalCompare } from './detect.js';

export const ARCHIVE_LIMITS = {
  maxEntries: 5000,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalBytes: 2 * 1024 * 1024 * 1024,
  // Compression ratios above this are treated as a zip bomb.
  maxRatio: 200,
};

export class ArchiveError extends Error {}

// Only plain image names inside the archive are kept, flattened under one folder.
// Directory parts, traversal and odd characters never reach a storage path.
export function safeEntryName(name) {
  const base = String(name).replace(/\\/g, '/').split('/').pop();
  if (!base || base === '.' || base === '..') return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(base)) return null;
  if (exclusionReason(base) || !IMAGE_EXTENSIONS.has(extensionOf(base))) return null;
  return base;
}

/**
 * Streams a ZIP/CBZ, inflating one entry at a time, and returns its images as
 * Blobs in natural order. Memory is bounded by the per-entry and total limits.
 */
export async function readArchive(file, limits = ARCHIVE_LIMITS) {
  const images = [];
  const skipped = [];
  const names = new Set();
  let total = 0;
  let entries = 0;
  let failure = null;
  const pending = [];

  const unzip = new Unzip((entry) => {
    entries++;
    if (entries > limits.maxEntries) {
      failure = failure || new ArchiveError(`More than ${limits.maxEntries} entries`);
      return;
    }
    const name = safeEntryName(entry.name);
    if (!name || entry.name.endsWith('/')) {
      if (!entry.name.endsWith('/')) skipped.push(entry.name);
      return;
    }
    if (names.has(name)) {
      skipped.push(`${entry.name} (duplicate name)`);
      return;
    }
    names.add(name);
    const chunks = [];
    let size = 0;
    pending.push(new Promise((resolve) => {
      entry.ondata = (err, chunk, final) => {
        if (failure) return resolve();
        if (err) {
          failure = new ArchiveError(`Corrupt entry ${entry.name}`);
          return resolve();
        }
        size += chunk.length;
        total += chunk.length;
        const ratio = entry.size ? size / Math.max(1, entry.size) : 0;
        if (size > limits.maxEntryBytes || total > limits.maxTotalBytes || ratio > limits.maxRatio) {
          failure = new ArchiveError(`Archive expands beyond safe limits at ${entry.name}`);
          entry.terminate();
          return resolve();
        }
        chunks.push(chunk);
        if (final) {
          images.push({ name, blob: new Blob(chunks) });
          resolve();
        }
      };
      entry.start();
    }));
  });
  unzip.register(UnzipInflate);

  const reader = file.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (failure) {
      await reader.cancel();
      break;
    }
    unzip.push(done ? new Uint8Array(0) : value, done);
    if (done) break;
  }
  await Promise.all(pending);
  if (failure) throw failure;
  images.sort((a, b) => naturalCompare(a.name, b.name));
  return { images, skipped };
}
