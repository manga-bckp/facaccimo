<template>
  <div class="section recovery">
    <div class="card"><div class="card-content"><div class="content">
      <p>Unpublished drafts and unfinished operations are saved to your Google account, so they survive refreshes,
        cleared site data and other computers. Published content on GitHub is never changed from here.</p>
      <p>
        <button class="btn-cancel" :disabled="loading" @click="load">Refresh</button>
        <button class="btn-cancel" @click="$emit('close')">Back</button>
      </p>
      <p v-if="error" class="help is-danger">{{ error }}</p>
      <p v-if="loading" role="status">Loading…</p>

      <h4>Series drafts ({{ seriesDrafts.length }})</h4>
      <table v-if="seriesDrafts.length" class="table">
        <thead><tr><th>Series file</th><th>Saved</th><th></th></tr></thead>
        <tbody>
          <tr v-for="d in seriesDrafts" :key="d.id">
            <td>{{ d.key }}</td><td>{{ when(d.updatedAt) }}</td>
            <td><button class="btn-primary" @click="$emit('open-series', d.key)">Open</button>
              <button class="btn-danger" @click="remove(d)">Delete draft</button></td>
          </tr>
        </tbody>
      </table>
      <p v-else class="help">No unpublished series edits.</p>

      <h4>Operations ({{ operations.length }})</h4>
      <table v-if="operations.length" class="table">
        <thead><tr><th>Operation</th><th>Status</th><th>Progress</th><th>Updated</th><th></th></tr></thead>
        <tbody>
          <tr v-for="o in operations" :key="o.id">
            <td>{{ o.title }}<div v-if="o.data && o.data.error" class="help is-danger">{{ o.data.error }}</div>
              <div v-if="o.data && o.data.failed && o.data.failed.length" class="help">{{ o.data.failed.length }} failed, e.g. {{ o.data.failed[0].path }}: {{ o.data.failed[0].error }}</div></td>
            <td>{{ o.data ? o.data.status : '…' }}{{ o.data && o.data.phase ? ` (${o.data.phase})` : '' }}</td>
            <td>{{ counts(o) }}</td>
            <td>{{ when(o.updatedAt) }}</td>
            <td>
              <button v-if="canResume(o)" class="btn-primary" :disabled="!!busy" @click="resume(o)">Resume</button>
              <button class="btn-danger" @click="remove(o)">{{ o.data && o.data.status === 'done' ? 'Clear' : 'Forget' }}</button>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-else class="help">No unfinished operations.</p>
      <p v-if="busy" role="status">{{ busy }}</p>
    </div></div></div>
  </div>
</template>

<script>
import { drafts } from '@/cloud/settings';
import { Operation, listOperations } from '@/cloud/operations';
import { runTransfer } from '@/cloud/transfer';
import { cloudApi } from '@/cloud/api';

export default {
  name: 'RecoveryPage',
  emits: ['close', 'open-series', 'resume-import', 'resume-migration'],
  data() {
    return { loading: false, error: '', seriesDrafts: [], operations: [], busy: '' };
  },
  mounted() {
    this.load();
  },
  methods: {
    when: (t) => (t ? new Date(t).toLocaleString() : ''),
    counts(o) {
      const c = (o.data && o.data.counts) || {};
      return Object.entries(c).map(([k, v]) => `${v} ${k}`).join(', ');
    },
    canResume(o) {
      return o.data && o.data.status !== 'done';
    },
    async load() {
      this.loading = true;
      this.error = '';
      try {
        const all = await drafts.list();
        this.seriesDrafts = all.filter((d) => d.kind === 'series').sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
        const ops = await listOperations();
        // Details are loaded per operation; the list itself only has titles.
        this.operations = ops.map((o) => ({ ...o, data: null }));
        for (const o of this.operations) o.data = (await drafts.get(o.id)).data;
      } catch (e) {
        this.error = e.message;
      } finally {
        this.loading = false;
      }
    },
    async remove(d) {
      const ok = await this.$confirm({ title: 'Delete this saved state?', content: d.kind === 'series' ? 'The unpublished edits in this draft will be lost. Published content is not affected.' : 'Progress information for this operation will be forgotten. Files already uploaded, moved or published stay as they are.', positiveText: 'Delete', type: 'warning' });
      if (!ok) return;
      await drafts.remove(d.id);
      this.load();
    },
    async resume(o) {
      const type = o.data.type;
      if (type === 'import') return this.$emit('resume-import', o.id);
      if (type === 'migration' || type === 'publish') return this.$emit('resume-migration', o.id);
      const op = await Operation.load(o.id);
      const items = (op.state.items || []).map((i) => ({ ...i }));
      if (!items.length) return this.$message.warning('Nothing left to do; the remaining work was not recorded. Run the operation again.');
      this.busy = `Resuming: ${op.state.title}`;
      try {
        if (type === 'delete') {
          let done = 0;
          const failed = [];
          for (const [i, it] of items.entries()) {
            await cloudApi.remove(it.from, it.generation).then(() => done++, (e) => { if (e.status !== 404) failed.push({ path: it.from, error: e.message }); });
            op.update({ items: items.slice(i + 1), failed, counts: { done } });
            this.busy = `Deleting ${i + 1}/${items.length}`;
          }
          await op.finish(failed.length ? 'failed' : 'done');
        } else {
          // Moves are idempotent on the server: already-finished items are recognised and skipped.
          const policy = (op.state.context && op.state.context.policy) || 'skip';
          const state = await runTransfer({
            items,
            mode: type,
            policy: policy === 'ask' ? 'skip' : policy,
            api: cloudApi,
            onProgress: (s) => { this.busy = `${op.state.title}: ${s.done.length + s.skipped.length}/${items.length}`; },
            checkpoint: (s) => op.update({ items: s.pending.concat(s.failed).map(({ from, to }) => ({ from, to })), failed: s.failed.map((i) => ({ path: i.from, error: i.error })) }),
          });
          await op.finish(state.failed.length ? 'failed' : 'done');
        }
      } catch (e) {
        this.$message.error(e.message);
      } finally {
        this.busy = '';
        this.load();
      }
    },
  },
};
</script>
