import { diffSeries, applyDiff, hashJson, DraftSync, loadSeriesDraft, seriesDraftId } from '@/cloud/seriesDraft';

const published = {
  title: 'Transfusions',
  author: 'A',
  custom: { keep: 1 },
  chapters: {
    1: { title: 'One', volume: '1', last_updated: '1', groups: { G: ['https://x/1.jpg', 'https://x/2.jpg'] } },
    16: { title: 'Book 2', volume: '2', last_updated: '2', groups: { G: ['https://x/3.jpg'] } },
  },
};

function memoryStore() {
  const docs = new Map();
  const versions = new Map();
  return {
    docs,
    writes: 0,
    async save(id, kind, key, title, data) {
      this.writes++;
      docs.set(id, { id, kind, key, title, data: JSON.parse(JSON.stringify(data)), updatedAt: 't' });
      versions.set(id, (versions.get(id) || 0) + 1);
    },
    async get(id) {
      if (!docs.has(id)) throw Object.assign(new Error('nf'), { status: 404 });
      return docs.get(id);
    },
    async remove(id) {
      docs.delete(id);
    },
  };
}

describe('series drafts', () => {
  it('stores only changed fields and chapters and restores the exact edit', () => {
    const edited = JSON.parse(JSON.stringify(published));
    edited.author = 'B';
    edited.chapters[16].groups.G.unshift('https://x/0.jpg');
    delete edited.chapters[1];
    edited.chapters['16.5'] = { title: 'Extra', volume: '2', last_updated: '3', groups: { '': [] } };
    const diff = diffSeries(published, edited);
    expect(diff.fields).toEqual({ author: 'B' });
    expect(Object.keys(diff.chapters).sort()).toEqual(['1', '16', '16.5']);
    expect(diff.chapters[1]).toBe(null);
    expect(applyDiff(published, diff)).toEqual(edited);
    expect(published.chapters[1]).toBeDefined();
  });

  it('hash ignores key order but not content', () => {
    expect(hashJson({ a: 1, b: [1, 2] })).toBe(hashJson({ b: [1, 2], a: 1 }));
    expect(hashJson({ a: 1 })).not.toBe(hashJson({ a: 2 }));
  });

  it('debounces, skips identical writes, restores after reload and detects newer GitHub content', async () => {
    const store = memoryStore();
    const statuses = [];
    const sync = new DraftSync({ fileName: 'Transfusions.json', store, delay: 0, onStatus: (s) => statuses.push(s) });
    const edited = { ...published, author: 'B' };
    sync.schedule(published, edited);
    sync.schedule(published, edited);
    await sync.flush();
    sync.schedule(published, edited);
    await sync.flush();
    expect(store.writes).toBe(1);
    expect(statuses).toContain('saving');
    expect(sync.status).toBe('saved');

    const restored = await loadSeriesDraft('Transfusions.json', published, store);
    expect(restored.series.author).toBe('B');
    expect(restored.stale).toBe(false);
    const newer = { ...published, description: 'changed on GitHub' };
    expect((await loadSeriesDraft('Transfusions.json', newer, store)).stale).toBe(true);

    await sync.discard();
    expect(store.docs.has(seriesDraftId('Transfusions.json'))).toBe(false);
    expect(await loadSeriesDraft('Transfusions.json', published, store)).toBe(null);
  });

  it('keeps unsaved work and reports conflicts and failures', async () => {
    const store = memoryStore();
    store.save = async () => {
      throw Object.assign(new Error('changed'), { status: 409 });
    };
    const sync = new DraftSync({ fileName: 'A.json', store, delay: 0 });
    sync.schedule(null, { title: 'New', chapters: {} });
    await sync.flush();
    expect(sync.status).toBe('conflict');
    expect(sync.next).not.toBe(null);
    store.save = async () => {
      throw new Error('offline');
    };
    await sync.flush();
    expect([sync.status, sync.error]).toEqual(['failed', 'offline']);
  });

  it('removes the draft when edits return to the published state', async () => {
    const store = memoryStore();
    const sync = new DraftSync({ fileName: 'A.json', store, delay: 0 });
    sync.schedule(published, { ...published, author: 'B' });
    await sync.flush();
    sync.schedule(published, published);
    await sync.flush();
    expect(store.docs.size).toBe(0);
  });
});
