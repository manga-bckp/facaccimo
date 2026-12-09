import { drafts as defaultStore } from './settings';

// Firestore documents are limited to 1 MiB; checkpoints stay well below.
export const MAX_CHECKPOINT_BYTES = 800 * 1024;

// ['manga/A/1/01.jpg', 'manga/A/1/02.jpg'] -> { 'manga/A/1/': ['01.jpg', '02.jpg'] }
export function compactPaths(paths) {
  const out = {};
  for (const p of paths) {
    const i = p.lastIndexOf('/') + 1;
    const dir = p.slice(0, i);
    (out[dir] = out[dir] || []).push(p.slice(i));
  }
  return out;
}

export function expandPaths(compact) {
  return Object.entries(compact || {}).flatMap(([dir, names]) => names.map((n) => dir + n));
}

export const newOperationId = () => `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/**
 * A resumable operation (import, migration, move, bulk delete, publish).
 * Progress is saved to the signed-in account, debounced, so a refresh, crash
 * or another computer can pick it up. Path lists hold only unfinished work;
 * finished work is re-detected (checksums, idempotent moves) on resume.
 * Upload session URLs are never stored: they are bearer credentials.
 */
export class Operation {
  constructor({ id = newOperationId(), type, title, context = {}, store = defaultStore, delay = 2000 }) {
    Object.assign(this, { id, store, delay });
    const now = new Date().toISOString();
    this.state = { type, title, status: 'running', createdAt: now, updatedAt: now, context, counts: {}, pending: {}, failed: [], error: '', phase: '' };
    this.saveState = 'unsaved';
    this.timer = null;
    this.chain = Promise.resolve();
  }

  static async load(id, store = defaultStore) {
    const d = await store.get(id);
    const op = new Operation({ id, type: d.data.type, title: d.data.title, store });
    op.state = d.data;
    op.saveState = 'saved';
    return op;
  }

  get pendingPaths() {
    return expandPaths(this.state.pending);
  }

  update(patch) {
    Object.assign(this.state, patch, { updatedAt: new Date().toISOString() });
    if (patch.pending && Array.isArray(patch.pending)) this.state.pending = compactPaths(patch.pending);
    this.saveState = 'unsaved';
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.delay);
  }

  serialize() {
    let data = this.state;
    let json = JSON.stringify(data);
    if (json.length > MAX_CHECKPOINT_BYTES) {
      // Too many unfinished paths to list: keep the counts and decisions; resume
      // re-scans and skips what is already stored.
      data = { ...this.state, pending: {}, pendingTruncated: true, failed: this.state.failed.slice(0, 500) };
      json = JSON.stringify(data);
    }
    return data;
  }

  flush() {
    clearTimeout(this.timer);
    this.chain = this.chain.then(async () => {
      if (this.saveState === 'saved') return;
      this.saveState = 'saving';
      try {
        await this.store.save(this.id, 'operation', this.state.type, this.state.title, this.serialize());
        this.saveState = 'saved';
      } catch (e) {
        this.saveState = 'failed';
        this.saveError = e.status === 409 ? 'This operation is running in another browser.' : e.message;
      }
    });
    return this.chain;
  }

  async finish(status = 'done') {
    this.update({ status, pending: [] });
    await this.flush();
  }

  // Only removed once the operation's result is confirmed (for example, published).
  async discard() {
    clearTimeout(this.timer);
    await this.store.remove(this.id);
  }
}

export async function listOperations(store = defaultStore) {
  const all = await store.list();
  return all.filter((d) => d.kind === 'operation').sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}
