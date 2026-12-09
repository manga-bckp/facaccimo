'use strict';

// One long-lived worker thread processes PDFs one job at a time. A job that
// exceeds the time limit (or the worker's memory limit) kills the worker; the
// next job starts a fresh one.

const { Worker } = require('worker_threads');
const path = require('path');
const { DocumentError } = require('./limits');

class PdfEngine {
  constructor(limits, { memoryMb = 768 } = {}) {
    this.limits = limits;
    this.memoryMb = memoryMb;
    this.worker = null;
    this.seq = 0;
    this.pending = new Map();
    this.chain = Promise.resolve();
  }

  spawn() {
    const w = new Worker(path.join(__dirname, 'pdfWorker.js'), {
      workerData: { limits: this.limits },
      resourceLimits: { maxOldGenerationSizeMb: this.memoryMb },
    });
    w.on('message', ({ id, result, error }) => {
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      if (error) p.reject(Object.assign(new DocumentError(error.message, error.status), { detail: error.detail }));
      else p.resolve(result);
    });
    const failAll = (msg) => {
      for (const p of this.pending.values()) p.reject(new DocumentError(msg, 422));
      this.pending.clear();
      if (this.worker === w) this.worker = null;
    };
    w.on('error', () => failAll('PDF processing failed (resource limit)'));
    w.on('exit', () => failAll('PDF processing stopped'));
    w.unref();
    this.worker = w;
    return w;
  }

  // Jobs run one after another; parallelism comes from the service's queue.
  run(op, args, transfer) {
    const job = this.chain.then(() => this._run(op, args, transfer));
    this.chain = job.catch(() => {});
    return job;
  }

  _run(op, args) {
    const w = this.worker || this.spawn();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new DocumentError('PDF processing timed out', 503));
        w.terminate();
        if (this.worker === w) this.worker = null;
      }, this.limits.renderTimeoutMs);
      this.pending.set(id, {
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      w.postMessage({ id, op, args });
    });
  }

  info(key, data, password) {
    return this.run('info', { key, data, password });
  }

  async page(key, data, page, render, password) {
    const r = await this.run('page', { key, data, page, render, password });
    return { ...r, bytes: Buffer.from(r.bytes) };
  }

  close() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
  }
}

module.exports = { PdfEngine };
