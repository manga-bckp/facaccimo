import { Operation, compactPaths, expandPaths, listOperations, MAX_CHECKPOINT_BYTES } from '@/cloud/operations';

function memoryStore() {
  const docs = new Map();
  return {
    docs,
    async save(id, kind, key, title, data) {
      docs.set(id, { id, kind, key, title, data: JSON.parse(JSON.stringify(data)), updatedAt: new Date().toISOString() });
      return { version: 1 };
    },
    async get(id) {
      return docs.get(id);
    },
    async list() {
      return [...docs.values()].map((d) => ({ id: d.id, kind: d.kind, key: d.key, title: d.title, updatedAt: d.updatedAt }));
    },
    async remove(id) {
      docs.delete(id);
    },
  };
}

describe('operation checkpoints', () => {
  it('compacts paths by folder and restores them exactly', () => {
    const paths = ['manga/Tusk AU：オメガ/Ch 01/001.jpg', 'manga/Tusk AU：オメガ/Ch 01/002.jpg', 'manga/One/cover.jpg'];
    expect(compactPaths(paths)).toEqual({ 'manga/Tusk AU：オメガ/Ch 01/': ['001.jpg', '002.jpg'], 'manga/One/': ['cover.jpg'] });
    expect(expandPaths(compactPaths(paths))).toEqual(paths);
  });

  it('survives a reload with decisions, pending and failed work', async () => {
    const store = memoryStore();
    const op = new Operation({ type: 'import', title: 'Import manga', store, delay: 0, context: { policy: 'append', corrections: { 'Tusk/Bond1': { number: 1 } } } });
    op.update({ pending: ['manga/Tusk/Bond1/01.jpg'], failed: [{ path: 'manga/Tusk/Bond1/02.jpg', error: 'timeout' }], counts: { done: 40 } });
    await op.flush();
    const again = await Operation.load(op.id, store);
    expect(again.state.context.corrections['Tusk/Bond1']).toEqual({ number: 1 });
    expect(again.pendingPaths).toEqual(['manga/Tusk/Bond1/01.jpg']);
    expect(again.state.failed[0].error).toBe('timeout');
    expect((await listOperations(store))[0].id).toBe(op.id);
  });

  it('stays under the Firestore document limit for a full collection', async () => {
    const store = memoryStore();
    const op = new Operation({ type: 'import', title: 'all', store, delay: 0 });
    const paths = [];
    for (let s = 0; s < 610; s++) for (let p = 0; p < 37; p++) paths.push(`manga/Some Long Manga Title Number ${s}/Chapter ${p % 10} - Long Chapter Name/${String(p).padStart(4, '0')}.jpg`);
    op.update({ pending: paths });
    await op.flush();
    const saved = store.docs.get(op.id).data;
    expect(JSON.stringify(saved).length).toBeLessThan(MAX_CHECKPOINT_BYTES);
    expect(expandPaths(saved.pending)).toHaveLength(22570);
  });

  it('marks a checkpoint conflict from another browser instead of overwriting', async () => {
    const store = memoryStore();
    store.save = async () => {
      throw Object.assign(new Error('changed'), { status: 409 });
    };
    const op = new Operation({ type: 'move', title: 'm', store, delay: 0 });
    op.update({ counts: { done: 1 } });
    await op.flush();
    expect(op.saveState).toBe('failed');
    expect(op.saveError).toMatch(/another browser/);
  });
});
