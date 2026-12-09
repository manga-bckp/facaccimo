export const CONFLICT_POLICIES = ['ask', 'skip', 'replace', 'keepBoth'];

// "page.jpg" -> "page (2).jpg", the first free name.
export function keepBothPath(path, taken) {
  const slash = path.lastIndexOf('/');
  const dir = path.slice(0, slash + 1);
  const name = path.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 2; ; i++) {
    const candidate = `${dir}${base} (${i})${ext}`;
    if (!taken(candidate)) return candidate;
  }
}

// Destination path for each source when copying or moving into a folder.
// Files keep their names; folders keep their relative structure.
export function planTransfer(files, sourceRoot, destFolder) {
  return files.map((f) => ({ from: f.path, to: destFolder + f.path.slice(sourceRoot.length), generation: f.generation }));
}

/**
 * Copies or moves objects one by one with bounded concurrency. Each server
 * move is idempotent, so re-running the same plan resumes it. `ask(item)` is
 * called for conflicts when the policy is 'ask' and may return
 * { choice: 'skip'|'replace'|'keepBoth', all: boolean }.
 * `checkpoint(state)` receives the remaining work after every item.
 */
export async function runTransfer({ items, mode, policy = 'ask', api, ask, exists, onProgress = () => {}, checkpoint = () => {}, concurrency = 4, signal }) {
  const state = { done: [], skipped: [], failed: [], pending: items.map((i) => ({ ...i })) };
  let standing = policy === 'ask' ? null : policy;
  let asking = Promise.resolve();
  const call = (item, opts) => (mode === 'move' ? api.move(item.from, item.to, opts) : api.copy(item.from, item.to, opts));
  const decide = (item) => {
    // Questions are asked one at a time even with parallel workers.
    const p = asking.then(async () => {
      if (standing) return standing;
      const answer = await ask(item);
      if (answer.all) standing = answer.choice;
      return answer.choice;
    });
    asking = p.catch(() => {});
    return p;
  };
  const one = async (item) => {
    const opts = item.generation ? { sourceGeneration: item.generation } : {};
    try {
      await call(item, opts);
      return 'done';
    } catch (e) {
      if (e.status !== 409 || !/exists/i.test(e.message)) throw e;
    }
    const choice = await decide(item);
    if (choice === 'skip') return 'skipped';
    if (choice === 'replace') {
      await call(item, { ...opts, overwrite: true });
      return 'done';
    }
    item.to = keepBothPath(item.to, (p) => p === item.to || (exists && exists(p)));
    // The suggested name can be taken by now; let the server decide again.
    return one(item);
  };
  const queue = [...state.pending];
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      if (signal && signal.aborted) return;
      let outcome;
      try {
        outcome = await one(item);
      } catch (e) {
        outcome = 'failed';
        item.error = e.message;
      }
      state.pending = state.pending.filter((p) => p !== item);
      state[outcome === 'done' ? 'done' : outcome === 'skipped' ? 'skipped' : 'failed'].push(item);
      onProgress(state);
      await checkpoint(state);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) || 1 }, worker));
  return state;
}
