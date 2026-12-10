'use strict';

class DocumentError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}

function int(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// Every limit can be changed through the environment; see docs/DOCUMENTS.md.
function documentLimits(env = process.env) {
  const MiB = 1024 * 1024;
  return {
    maxDocumentBytes: int(env.MAX_DOCUMENT_BYTES, 2048) * MiB,
    // RAR, 7Z and PDF are processed from a full copy held in memory.
    // RAR/7Z/PDF are processed in memory: about 5x the file size at peak (measured).
    maxBufferedDocumentBytes: int(env.MAX_BUFFERED_DOCUMENT_MB, 128) * MiB,
    maxEntries: int(env.MAX_ARCHIVE_ENTRIES, 20000),
    maxDirectoryBytes: 32 * MiB,
    maxEntryBytes: int(env.MAX_PAGE_MB, 64) * MiB,
    maxTotalBytes: int(env.MAX_ARCHIVE_EXPANDED_MB, 4096) * MiB,
    maxRatio: int(env.MAX_COMPRESSION_RATIO, 200),
    maxNesting: 1,
    maxPdfPages: int(env.MAX_PDF_PAGES, 3000),
    maxRenderPixels: int(env.MAX_RENDER_MEGAPIXELS, 40) * 1e6,
    maxRenderSide: int(env.MAX_RENDER_SIDE, 6000),
    renderTimeoutMs: int(env.RENDER_TIMEOUT_MS, 30000),
    concurrency: int(env.DOCUMENT_CONCURRENCY, 2),
    // Decompression and rendering jobs at once per instance, whatever the request concurrency.
    heavyConcurrency: int(env.HEAVY_DOCUMENT_CONCURRENCY, 1),
    queueLimit: int(env.DOCUMENT_QUEUE, 24),
    memoryCacheBytes: int(env.PAGE_CACHE_MB, 128) * MiB,
    documentCacheBytes: int(env.DOCUMENT_CACHE_MB, 320) * MiB,
    persistentCache: env.PERSISTENT_PAGE_CACHE === '1',
  };
}

module.exports = { DocumentError, documentLimits };
