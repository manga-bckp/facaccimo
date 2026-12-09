<template>
  <div class="section maintenance">
    <div class="card"><div class="card-content"><div class="content">
      <p>Scanning lists every object under <code>manga/</code> (one request per 1,000 files) and compares it with the series in
        <b>{{ repoName }}</b>. It only runs when you press the button.</p>
      <p v-if="lastScan" class="help">Last scan: {{ lastScan.at }} — {{ lastScan.files }} files, {{ gib(lastScan.bytes) }}</p>
      <button class="btn-primary" :disabled="scanning" @click="scan">{{ scanning ? `Scanning… ${listed} files` : 'Scan storage' }}</button>
      <button class="btn-cancel" @click="$emit('close')">Back</button>
      <p v-if="error" class="help is-danger">{{ error }}</p>

      <template v-if="result">
        <h4>Usage <span class="help">(measured)</span></h4>
        <p>{{ result.totals.files }} images · {{ gib(result.totals.bytes) }} · {{ result.totals.series }} series folders ·
          {{ result.totals.chapterFolders }} chapter folders · {{ result.totals.referenced }} referenced by published JSON</p>
        <details><summary>Per series</summary>
          <table class="table"><tbody><tr v-for="s in result.series" :key="s.series">
            <td>{{ s.series }}</td><td>{{ s.files }}</td><td>{{ gib(s.bytes) }}</td><td>{{ s.referenced ? '' : 'not referenced' }}</td>
          </tr></tbody></table>
        </details>
        <details><summary>Largest chapter folders</summary>
          <table class="table"><tbody><tr v-for="c in result.chapters.slice(0, 100)" :key="c.folder">
            <td>{{ c.folder }}</td><td>{{ c.files }}</td><td>{{ mib(c.bytes) }}</td></tr></tbody></table>
        </details>
        <details><summary>Recent uploads</summary>
          <ul><li v-for="o in result.recent" :key="o.path">{{ o.updated }} — {{ o.path }}</li></ul>
        </details>

        <h4>Estimated monthly cost <span class="help">(estimate, not a bill)</span></h4>
        <div class="field inline">
          <label>USD → BRL <input class="input narrow" type="number" step="0.01" v-model.number="usdToBrl"></label>
          <label>Pages read per month <input class="input narrow" type="number" v-model.number="reads"></label>
        </div>
        <table class="table"><tbody>
          <tr><td>Storage</td><td>R$ {{ cost.brl.storage.toFixed(2) }}</td></tr>
          <tr><td>Network egress ({{ cost.egressGiB.toFixed(2) }} GiB)</td><td>R$ {{ cost.brl.egress.toFixed(2) }}</td></tr>
          <tr><td>Storage operations</td><td>R$ {{ (cost.brl.classA + cost.brl.classB).toFixed(2) }}</td></tr>
          <tr><td>Cloud Run requests</td><td>R$ {{ cost.brl.cloudRun.toFixed(2) }}</td></tr>
          <tr><td><b>Total</b></td><td><b>R$ {{ cost.totalBrl.toFixed(2) }}</b> of your R$ 60 budget alert</td></tr>
        </tbody></table>
        <p class="help">Based on list prices for us-east1 Standard storage. Not included: Secret Manager, Firestore, logging,
          builds, Hosting transfer, taxes and free-tier changes. A budget alert notifies you; it does not stop spending.</p>

        <h4>Missing images ({{ result.missing.length }})</h4>
        <p class="help">Published pages that point at objects that do not exist.</p>
        <ul class="list"><li v-for="m in result.missing.slice(0, 200)" :key="m.path"><code>{{ m.path }}</code> — {{ m.usedBy.slice(0, 3).join(', ') }}</li></ul>

        <h4>Duplicates ({{ result.duplicates.length }} sets, {{ mib(result.duplicateBytes) }} extra)</h4>
        <p class="help">Identical bytes at different paths. Kept as-is so every folder stays intact; remove copies manually only if no series uses them.</p>
        <ul class="list"><li v-for="d in result.duplicates.slice(0, 100)" :key="d.md5">{{ d.paths.join(' = ') }} ({{ d.referenced }} referenced)</li></ul>

        <h4>Unreferenced images ({{ result.orphans.length }}, {{ gib(result.orphanBytes) }})</h4>
        <label><input type="checkbox" v-model="coverage">
          {{ repoName }} is the only repository and branch that publishes these images, and no unpublished drafts use them.</label>
        <p v-if="!coverage" class="help is-warning">Until you confirm that, these are only candidates: other repositories, branches or
          drafts may use them, so deletion is disabled.</p>
        <p class="help">Series folders with no published references: {{ result.deletedSeriesFolders.map((s) => s.series).join(', ') || 'none' }}</p>
        <ul class="list">
          <li v-for="o in result.orphans.slice(0, 300)" :key="o.path">
            <label><input type="checkbox" :disabled="!coverage" :checked="picked.has(o.path)" @change="pick(o.path)"> {{ o.path }} ({{ kib(o.size) }})</label>
          </li>
        </ul>
        <p v-if="coverage">
          <button class="btn-cancel" @click="pickAll">Select all {{ result.orphans.length }}</button>
          <button class="btn-danger" :disabled="!picked.size" @click="cleanup">Delete {{ picked.size }} selected (dry run first)</button>
        </p>
        <p v-if="cleanupNote" role="status">{{ cleanupNote }}</p>
        <p class="help">Unfinished resumable uploads are not listed as objects; Cloud Storage expires them after a week.</p>
      </template>
    </div></div></div>
  </div>
</template>

<script>
import { markRaw } from 'vue';
import { cloudApi, backendUrl } from '@/cloud/api';
import { analyse, collectReferences, estimateCost } from '@/collection/maintenance';
import { account, updateSettings } from '@/cloud/settings';

export default {
  name: 'MaintenancePage',
  props: { series: { type: Array, default: () => [] }, repoName: { type: String, default: '' } },
  emits: ['close'],
  data() {
    const prefs = (account.settings && account.settings.costs) || {};
    return {
      scanning: false, listed: 0, error: '', result: null, objects: null, coverage: false, picked: new Set(), cleanupNote: '',
      usdToBrl: prefs.usdToBrl || 5.4, reads: prefs.monthlyPageReads || 2000,
      lastScan: (account.settings && account.settings.lastScan) || null,
    };
  },
  computed: {
    cost() {
      const t = this.result ? this.result.totals : { bytes: 0, files: 0 };
      return estimateCost({ bytes: t.bytes, files: t.files, monthlyPageReads: this.reads, usdToBrl: this.usdToBrl });
    },
  },
  watch: {
    usdToBrl(v) { updateSettings({ costs: { usdToBrl: v } }); },
    reads(v) { updateSettings({ costs: { monthlyPageReads: v } }); },
    coverage() { this.picked = new Set(); this.analyse(); },
  },
  methods: {
    gib: (b) => (b / 1024 ** 3).toFixed(2) + ' GiB',
    mib: (b) => (b / 1024 ** 2).toFixed(1) + ' MiB',
    kib: (b) => (b / 1024).toFixed(0) + ' KiB',
    async scan() {
      this.scanning = true;
      this.error = '';
      this.listed = 0;
      try {
        const objects = [];
        let pageToken;
        do {
          const page = await cloudApi.list('manga/', { recursive: '1', limit: 1000, pageToken });
          objects.push(...page.files);
          this.listed = objects.length;
          pageToken = page.nextPageToken;
        } while (pageToken);
        this.objects = markRaw(objects);
        this.analyse();
        this.lastScan = { at: new Date().toLocaleString(), files: objects.length, bytes: this.result.totals.bytes };
        updateSettings({ lastScan: this.lastScan });
      } catch (e) {
        this.error = e.message;
      } finally {
        this.scanning = false;
      }
    },
    analyse() {
      if (!this.objects) return;
      const refs = collectReferences(this.series.map((s) => ({ name: s.name, json: s.data || {} })), backendUrl);
      this.result = markRaw(analyse(this.objects, refs, { coverageComplete: this.coverage }));
    },
    pick(path) {
      const next = new Set(this.picked);
      next.has(path) ? next.delete(path) : next.add(path);
      this.picked = next;
    },
    pickAll() {
      this.picked = new Set(this.result.orphans.map((o) => o.path));
    },
    async cleanup() {
      const files = this.result.orphans.filter((o) => this.picked.has(o.path));
      const bytes = files.reduce((n, o) => n + o.size, 0);
      const ok = await this.$confirm({
        title: `Delete ${files.length} unreferenced images?`,
        content: `Dry run: ${files.length} files, ${this.mib(bytes)}, none referenced by ${this.repoName}. Each delete targets the exact stored version. This cannot be undone.`,
        positiveText: 'Delete',
        type: 'error',
      });
      if (!ok) return;
      let done = 0;
      const failed = [];
      for (const f of files) {
        try {
          await cloudApi.remove(f.path, f.generation);
          done++;
        } catch (e) {
          failed.push(f.path);
        }
        this.cleanupNote = `Deleted ${done}/${files.length}`;
      }
      this.cleanupNote = `Deleted ${done} files${failed.length ? `, ${failed.length} failed (changed or already gone)` : ''}.`;
      this.picked = new Set();
      this.scan();
    },
  },
};
</script>

<style scoped>
.field.inline { display: flex; gap: 16px; flex-wrap: wrap; }
.narrow { width: 7em; display: inline-block; }
.list { max-height: 260px; overflow: auto; font-size: 12px; }
.is-warning { color: var(--warning, #d4a72c); }
</style>
