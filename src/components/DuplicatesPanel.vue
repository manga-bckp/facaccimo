<template>
  <section class="dups">
    <h4>Duplicate files</h4>
    <p class="help">Exact duplicates are files with identical bytes (same SHA-256). Each logical file keeps its own path and URL; consolidating
      keeps one physical copy and serves every other path from it. Visually similar images are only reported, never changed.</p>

    <div class="field inline">
      <label>Scope
        <select v-model="scope" class="input compact" aria-label="Scope">
          <option value="all">Entire collection</option>
          <option value="series">A manga</option>
          <option value="folder">A folder or chapter</option>
        </select></label>
      <select v-if="scope === 'series'" v-model="seriesPick" class="input compact" aria-label="Manga">
        <option value="">Choose…</option>
        <option v-for="s in seriesFolders" :key="s.name" :value="s.folder">{{ s.name }} ({{ s.folder }})</option>
      </select>
      <input v-if="scope === 'folder'" v-model="folderPick" class="input" placeholder="Folder below manga/, e.g. NPC/1/" aria-label="Folder">
      <select v-model="kind" class="input compact" aria-label="File types">
        <option value="all">Images, archives and PDFs</option>
        <option value="images">Images only</option>
        <option value="documents">Archives and PDFs only</option>
      </select>
      <label class="checkbox"><input type="checkbox" v-model="onlyUnreferenced"> Only groups with an unreferenced copy</label>
    </div>

    <h5>1. Index stored files</h5>
    <p class="help">Reads each object once to compute its SHA-256 (in Cloud Run, a bounded batch per request). Objects already indexed at their
      current version are skipped, so a stopped scan resumes where it left off. New uploads are indexed automatically.</p>
    <button class="btn-primary" :disabled="indexing || !prefix" @click="runIndex">{{ indexing ? 'Indexing…' : resumeToken ? 'Resume indexing' : 'Index ' + prefix }}</button>
    <button v-if="indexing" class="btn-cancel" @click="stop = true">Stop</button>
    <span v-if="indexStats" class="help" role="status"> {{ indexStats.scanned }} checked · {{ indexStats.hashed }} hashed ({{ mib(indexStats.bytes) }}) · {{ indexStats.skipped }} already indexed</span>

    <h5>2. Exact duplicates</h5>
    <button class="btn-primary" :disabled="loading" @click="loadGroups">{{ loading ? 'Loading…' : 'Find duplicate groups' }}</button>
    <button class="btn-cancel" :disabled="!shown.length" @click="exportReport">Export report</button>
    <label v-if="ignored.size" class="checkbox"><input type="checkbox" v-model="showIgnored"> Show {{ ignored.size }} ignored</label>
    <p v-if="groups" role="status">{{ shown.length }} groups · {{ shown.reduce((n, g) => n + g.copies.length, 0) }} physical copies ·
      <b>{{ mib(savings) }}</b> recoverable by consolidating<span v-if="refsNote" class="help"> · {{ refsNote }}</span></p>
    <p v-if="busyOps.length" class="is-warning">Consolidation is disabled while operations are unfinished: {{ busyOps.join(', ') }}.</p>

    <div v-for="g in shown" :key="g.sha256" class="group">
      <div class="g-head">
        <img v-if="thumbs[g.sha256]" :src="thumbs[g.sha256]" alt="" class="thumb">
        <div v-else class="thumb ph">{{ isDoc(g.copies[0].path) ? ext(g.copies[0].path) : '' }}</div>
        <div class="g-info">
          <div><b>{{ g.copies.length }} copies</b> · {{ kib(g.size) }} each · {{ kib(saving(g)) }} recoverable · exact (identical bytes)</div>
          <div class="help"><code :title="g.sha256">SHA-256 {{ g.sha256.slice(0, 16) }}…</code></div>
        </div>
        <button class="btn-cancel" @click="compare(g)">Compare</button>
        <button class="btn-cancel" @click="toggleIgnore(g)">{{ ignored.has(g.sha256) ? 'Unignore' : 'Ignore' }}</button>
      </div>
      <table class="table small">
        <thead><tr><th>Keep</th><th>Path</th><th>Used by</th><th>Shared links</th></tr></thead>
        <tbody>
          <tr v-for="c in g.copies" :key="c.path">
            <td><input type="radio" :name="'keep' + g.sha256" :checked="keepOf(g) === c.path" :aria-label="'Keep ' + c.path" @change="setKeep(g, c.path)"></td>
            <td><code>{{ c.path }}</code></td>
            <td>
              <span v-for="r in uses(c.path).published.slice(0, 3)" :key="r" class="tag pub">{{ r }}</span>
              <span v-for="r in uses(c.path).drafts.slice(0, 3)" :key="'d' + r" class="tag draft">draft: {{ r }}</span>
              <span v-if="!uses(c.path).published.length && !uses(c.path).drafts.length" class="help">not referenced</span>
            </td>
            <td>{{ c.links || 0 }}</td>
          </tr>
        </tbody>
      </table>
      <p>
        <button class="btn-cancel" :disabled="!!busyOps.length" @click="dryRun(g)">Dry run</button>
        <button class="btn-danger" :disabled="!plans[g.sha256] || !plans[g.sha256].plan.some((p) => p.ok) || !!busyOps.length" @click="consolidate(g)">Consolidate</button>
      </p>
      <ul v-if="plans[g.sha256]" class="plan">
        <li v-for="p in plans[g.sha256].plan" :key="p.path" :class="p.ok ? '' : 'is-warning'">
          <code>{{ p.path }}</code>: {{ p.ok ? `becomes a link to ${plans[g.sha256].keep}${p.links ? ` (with ${p.links} earlier paths)` : ''}, then its stored copy is deleted` : 'kept: ' + p.reasons.join('; ') }}
        </li>
        <li v-if="plans[g.sha256].dryRun"><b>Dry run</b>: frees {{ kib(plans[g.sha256].savedBytes) }}. Nothing has changed yet.</li>
        <li v-else><b>Done</b>: {{ plans[g.sha256].consolidated.length }} copies consolidated, {{ kib(plans[g.sha256].savedBytes) }} freed.</li>
      </ul>
    </div>
    <button v-if="next" class="btn-cancel" :disabled="loading" @click="loadGroups(true)">Load more</button>

    <h5>3. Visually similar images <span class="help">(optional, on demand)</span></h5>
    <p class="help">Compares small previews of up to {{ MAX_SIMILAR }} images in the chosen scope (downloads each image once to this browser).
      Results are potential duplicates for you to review: resized, re-compressed, other formats or alternate scans. Nothing is changed.</p>
    <button class="btn-cancel" :disabled="similarRunning || !prefix" @click="findSimilar">{{ similarRunning ? `Comparing ${similarDone}/${similarTotal}…` : 'Find similar images in ' + prefix }}</button>
    <button v-if="similarRunning" class="btn-cancel" @click="stop = true">Stop</button>
    <div v-for="(g, i) in similar" :key="i" class="group sim">
      <span class="help">Potential duplicate ({{ g.length }} images):</span>
      <figure v-for="x in g" :key="x.path"><img v-if="x.preview" :src="x.preview" :alt="x.path"><figcaption>{{ x.path.slice(5) }} · {{ kib(x.size) }}</figcaption></figure>
    </div>
    <p v-if="similar && !similar.length" class="help">No visually similar images found.</p>

    <h5>4. Repeated pages in chapters</h5>
    <p class="help">Lists pages that appear more than once in the same chapter (same URL or identical content). Imports never remove pages;
      remove unintended repeats in the chapter editor.</p>
    <select v-model="repeatSeries" class="input compact" aria-label="Series to inspect">
      <option value="">Choose a series…</option>
      <option v-for="s in series" :key="s.name" :value="s.name">{{ s.name }}</option>
    </select>
    <button class="btn-cancel" :disabled="!repeatSeries || repeating" @click="inspectRepeats">{{ repeating ? 'Checking…' : 'Inspect' }}</button>
    <ul v-if="repeats" class="plan">
      <li v-for="r in repeats" :key="r.chapter + r.key">Chapter {{ r.chapter }}: pages {{ r.positions.join(', ') }} are the same image
        <a href="#" @click.prevent="$emit('open-series', repeatSeries)">open series</a></li>
      <li v-if="!repeats.length" class="help">No repeated pages.</li>
    </ul>

    <div v-if="comparing" class="modal" role="dialog" aria-modal="true" aria-label="Compare copies" @click.self="closeCompare">
      <div class="panel wide">
        <div class="compare">
          <figure v-for="c in comparing" :key="c.path"><img v-if="c.url" :src="c.url" :alt="c.path"><figcaption><code>{{ c.path }}</code></figcaption></figure>
        </div>
        <button class="btn-cancel" @click="closeCompare">Close</button>
      </div>
    </div>
  </section>
</template>

<script>
import { markRaw } from 'vue';
import { cloudApi, backendUrl } from '@/cloud/api';
import { account, updateSettings, drafts as draftStore } from '@/cloud/settings';
import { listOperations } from '@/cloud/operations';
import { collectReferences } from '@/collection/maintenance';
import { seriesFolder, cleanPath } from '@/collection/destination';
import { dHash, similarGroups, repeatedPages, duplicateReport, recoverableBytes } from '@/collection/duplicates';
import { objectPathFromGatewayUrl } from '@/collection/migrate';

const ROOT = 'manga/';
const DOC_RE = /\.(zip|cbz|rar|cbr|7z|cb7|pdf)$/i;
const IMAGE_RE = /\.(jpe?g|png|gif|webp|avif|bmp)$/i;
const MAX_SIMILAR = 1500;

// 9x8 grayscale pixels of an image, for dHash.
async function grayPixels(blob) {
  const bmp = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = 9;
  canvas.height = 8;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bmp, 0, 0, 9, 8);
  bmp.close && bmp.close();
  const d = ctx.getImageData(0, 0, 9, 8).data;
  return Uint8Array.from({ length: 72 }, (_, i) => Math.round(0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]));
}

export default {
  name: 'DuplicatesPanel',
  props: { series: { type: Array, default: () => [] } },
  emits: ['open-series'],
  data() {
    const prefs = (account.settings && account.settings.duplicates) || {};
    return {
      MAX_SIMILAR,
      scope: 'all', seriesPick: '', folderPick: '', kind: 'all', onlyUnreferenced: false,
      indexing: false, stop: false, indexStats: null, resumeToken: prefs.scan && prefs.scan.token ? prefs.scan : null,
      loading: false, groups: null, next: null, keep: {}, plans: {}, thumbs: {}, showIgnored: false,
      ignored: new Set(prefs.ignored || []),
      refs: markRaw({ published: new Map(), drafts: new Map() }), refsNote: '', busyOps: [],
      similar: null, similarRunning: false, similarDone: 0, similarTotal: 0,
      repeatSeries: '', repeating: false, repeats: null, comparing: null,
    };
  },
  computed: {
    seriesFolders() {
      return this.series.map((s) => ({ name: s.name, folder: seriesFolder(s.data, s.name) })).filter((s) => s.folder);
    },
    prefix() {
      if (this.scope === 'series') return this.seriesPick ? ROOT + this.seriesPick : '';
      if (this.scope === 'folder') {
        const p = cleanPath(this.folderPick);
        return p ? ROOT + p : '';
      }
      return ROOT;
    },
    shown() {
      if (!this.groups) return [];
      return this.groups.filter((g) => {
        if (!this.showIgnored && this.ignored.has(g.sha256)) return false;
        if (!g.copies.some((c) => c.path.startsWith(this.prefix || ROOT))) return false;
        const doc = DOC_RE.test(g.copies[0].path);
        if (this.kind === 'images' && doc) return false;
        if (this.kind === 'documents' && !doc) return false;
        if (this.onlyUnreferenced && !g.copies.some((c) => !this.uses(c.path).published.length && !this.uses(c.path).drafts.length && !c.links)) return false;
        return true;
      });
    },
    savings() {
      return this.shown.reduce((n, g) => n + recoverableBytes(g), 0);
    },
  },
  beforeUnmount() {
    this.stop = true;
    Object.values(this.thumbs).forEach((u) => URL.revokeObjectURL(u));
    (this.similar || []).flat().forEach((x) => x.preview && URL.revokeObjectURL(x.preview));
    this.closeCompare();
  },
  methods: {
    kib: (b) => (b / 1024).toFixed(0) + ' KiB',
    mib: (b) => (b / 1024 ** 2).toFixed(1) + ' MiB',
    isDoc: (p) => DOC_RE.test(p),
    ext: (p) => (DOC_RE.exec(p) || ['', ''])[1].toUpperCase(),
    saving: (g) => recoverableBytes(g),
    uses(path) {
      return { published: this.refs.published.get(path) || [], drafts: this.refs.drafts.get(path) || [] };
    },
    // Keep the copy most in use by default: published first, then links.
    keepOf(g) {
      if (this.keep[g.sha256]) return this.keep[g.sha256];
      const score = (c) => this.uses(c.path).published.length * 1000 + this.uses(c.path).drafts.length * 100 + (c.links || 0) * 10 - c.path.split('/').length;
      return [...g.copies].sort((a, b) => score(b) - score(a))[0].path;
    },
    setKeep(g, path) {
      this.keep = { ...this.keep, [g.sha256]: path };
      const rest = { ...this.plans };
      delete rest[g.sha256];
      this.plans = rest;
    },

    async runIndex() {
      this.indexing = true;
      this.stop = false;
      const prefix = this.prefix;
      let token = this.resumeToken && this.resumeToken.prefix === prefix ? this.resumeToken.token : null;
      const s = { scanned: 0, hashed: 0, bytes: 0, skipped: 0 };
      this.indexStats = s;
      try {
        do {
          const r = await cloudApi.contentScan(prefix, token);
          s.scanned += r.scanned - (r.restart ? r.skipped : 0);
          s.hashed += r.hashed;
          s.bytes += r.bytes;
          s.skipped += r.skipped;
          token = r.nextPageToken;
          if (token !== null) updateSettings({ duplicates: { scan: { prefix, token } } });
        } while (token !== null && !this.stop);
        if (token === null) {
          updateSettings({ duplicates: { scan: null } });
          this.resumeToken = null;
        } else this.resumeToken = { prefix, token };
      } catch (e) {
        this.$message.error('Indexing stopped: ' + e.message);
      } finally {
        this.indexing = false;
      }
    },

    // Published references from the loaded series and unpublished ones from drafts.
    async loadReferences() {
      const published = new Map();
      for (const [p, labels] of collectReferences(this.series.map((s) => ({ name: s.name, json: s.data || {} })), backendUrl)) published.set(p, labels);
      const drafts = new Map();
      const notes = [];
      try {
        const all = await draftStore.list();
        for (const d of all.filter((x) => x.kind === 'series')) {
          const data = (await draftStore.get(d.id)).data || {};
          const chapters = (data.diff && data.diff.chapters) || {};
          for (const [key, ch] of Object.entries(chapters)) {
            for (const pages of Object.values((ch && ch.groups) || {})) {
              for (const u of Array.isArray(pages) ? pages : []) {
                const p = objectPathFromGatewayUrl(backendUrl, u);
                if (!p) continue;
                if (!drafts.has(p)) drafts.set(p, []);
                drafts.get(p).push(`${d.key} ch ${key}`);
              }
            }
          }
        }
      } catch (e) {
        notes.push('drafts could not be read');
      }
      try {
        const busy = [];
        for (const o of await listOperations()) {
          const status = ((await draftStore.get(o.id)).data || {}).status;
          if (status === 'running' || status === 'paused') busy.push(o.title);
        }
        this.busyOps = busy;
      } catch (e) {
        notes.push('operations could not be read');
        this.busyOps = ['(could not check operations)'];
      }
      this.refs = markRaw({ published, drafts });
      this.refsNote = notes.join('; ');
    },
    async loadGroups(more = false) {
      this.loading = true;
      try {
        if (!more) {
          await this.loadReferences();
          this.groups = [];
          this.next = null;
          this.plans = {};
        }
        const r = await cloudApi.contentDuplicates(more ? this.next : null);
        this.groups = [...this.groups, ...r.groups];
        this.next = r.groups.length ? r.next : null;
        this.loadThumbs(r.groups);
      } catch (e) {
        this.$message.error(e.message);
      } finally {
        this.loading = false;
      }
    },
    // One small preview per group, signed in one request.
    async loadThumbs(groups) {
      const imgs = groups.filter((g) => IMAGE_RE.test(g.copies[0].path)).slice(0, 100);
      if (!imgs.length) return;
      try {
        const { urls } = await cloudApi.sign(imgs.map((g) => g.copies[0].path));
        for (const g of imgs) {
          const u = urls[g.copies[0].path];
          if (!u) continue;
          const blob = await (await fetch(u)).blob();
          this.thumbs = { ...this.thumbs, [g.sha256]: URL.createObjectURL(blob) };
        }
      } catch (e) { /* previews are optional */ }
    },
    toggleIgnore(g) {
      const next = new Set(this.ignored);
      next.has(g.sha256) ? next.delete(g.sha256) : next.add(g.sha256);
      this.ignored = next;
      updateSettings({ duplicates: { ignored: [...next] } });
    },
    async dryRun(g) {
      const keep = this.keepOf(g);
      try {
        const r = await cloudApi.contentConsolidate({ sha256: g.sha256, keep, remove: g.copies.map((c) => c.path).filter((p) => p !== keep), dryRun: true });
        this.plans = { ...this.plans, [g.sha256]: r };
      } catch (e) {
        this.$message.error(e.message);
      }
    },
    async consolidate(g) {
      const plan = this.plans[g.sha256];
      const ok = plan.plan.filter((p) => p.ok);
      const confirmed = await this.$confirm({
        title: `Consolidate ${ok.length + 1} identical copies?`,
        content: `Keeps ${plan.keep}. ${ok.map((p) => p.path).join(', ')} will be served from it (their URLs keep working), then their stored copies are deleted, freeing ${this.kib(plan.savedBytes)}. Deleting a stored copy cannot be undone.`,
        positiveText: 'Consolidate',
        type: 'warning',
      });
      if (!confirmed) return;
      try {
        const r = await cloudApi.contentConsolidate({ sha256: g.sha256, keep: plan.keep, remove: ok.map((p) => p.path), dryRun: false });
        this.plans = { ...this.plans, [g.sha256]: r };
        g.copies = g.copies.filter((c) => !r.consolidated.includes(c.path));
      } catch (e) {
        this.$message.error(e.message);
      }
    },
    exportReport() {
      const report = duplicateReport(this.shown, this.refs);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
      a.download = `facaccimo-duplicates-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    },
    async compare(g) {
      this.closeCompare();
      const copies = g.copies.slice(0, 4).map((c) => ({ path: c.path, url: null }));
      this.comparing = copies;
      if (!IMAGE_RE.test(g.copies[0].path)) return;
      const { urls } = await cloudApi.sign(copies.map((c) => c.path));
      for (const c of copies) {
        if (this.comparing !== copies || !urls[c.path]) continue;
        c.url = URL.createObjectURL(await (await fetch(urls[c.path])).blob());
      }
    },
    closeCompare() {
      (this.comparing || []).forEach((c) => c.url && URL.revokeObjectURL(c.url));
      this.comparing = null;
    },

    async findSimilar() {
      this.similarRunning = true;
      this.stop = false;
      (this.similar || []).flat().forEach((x) => x.preview && URL.revokeObjectURL(x.preview));
      this.similar = null;
      try {
        const files = [];
        let pageToken;
        do {
          const page = await cloudApi.list(this.prefix, { recursive: '1', limit: 1000, pageToken });
          files.push(...page.files.filter((f) => IMAGE_RE.test(f.path) && !f.link));
          pageToken = page.nextPageToken;
        } while (pageToken && files.length < MAX_SIMILAR);
        const list = files.slice(0, MAX_SIMILAR);
        this.similarTotal = list.length;
        this.similarDone = 0;
        const items = [];
        for (let i = 0; i < list.length && !this.stop; i += 50) {
          const batch = list.slice(i, i + 50);
          const { urls } = await cloudApi.sign(batch.map((f) => f.path));
          let n = 0;
          await Promise.all(Array.from({ length: 4 }, async () => {
            while (n < batch.length && !this.stop) {
              const f = batch[n++];
              try {
                const blob = await (await fetch(urls[f.path])).blob();
                items.push({ path: f.path, md5: f.md5, size: f.size, hash: dHash(await grayPixels(blob)), blob });
              } catch (e) { /* unreadable images are skipped */ }
              this.similarDone++;
            }
          }));
        }
        const groups = similarGroups(items);
        const keep = new Set(groups.flat().map((x) => x.path));
        // Only the reported images keep a preview; everything else is released.
        this.similar = groups.map((g) => g.map(({ blob, ...x }) => ({ ...x, preview: keep.has(x.path) ? URL.createObjectURL(blob) : null })));
      } catch (e) {
        this.$message.error(e.message);
      } finally {
        this.similarRunning = false;
      }
    },

    // Repeated pages: identical URLs, plus identical content found from folder
    // listings (checksums only, nothing downloaded).
    async inspectRepeats() {
      const s = this.series.find((x) => x.name === this.repeatSeries);
      if (!s) return;
      this.repeating = true;
      try {
        const chapters = Object.entries((s.data && s.data.chapters) || {});
        const paths = new Set();
        for (const [, ch] of chapters) for (const pages of Object.values((ch && ch.groups) || {})) (Array.isArray(pages) ? pages : []).forEach((u) => { const p = objectPathFromGatewayUrl(backendUrl, u); if (p) paths.add(p); });
        const folders = new Set([...paths].map((p) => p.slice(0, p.lastIndexOf('/') + 1)));
        const md5 = new Map();
        for (const f of [...folders].slice(0, 500)) {
          let pageToken;
          do {
            const page = await cloudApi.list(f, { limit: 1000, pageToken });
            page.files.forEach((x) => x.md5 && md5.set(x.path, `${x.md5}:${x.size}`));
            pageToken = page.nextPageToken;
          } while (pageToken);
        }
        const out = [];
        for (const [key, ch] of chapters) {
          for (const pages of Object.values((ch && ch.groups) || {})) {
            if (!Array.isArray(pages)) continue;
            for (const r of repeatedPages(pages, (u) => md5.get(objectPathFromGatewayUrl(backendUrl, u)) || null)) out.push({ chapter: key, ...r });
          }
        }
        this.repeats = out;
      } catch (e) {
        this.$message.error(e.message);
      } finally {
        this.repeating = false;
      }
    },
  },
};
</script>

<style scoped>
.dups { margin-top: 24px; }
.field.inline { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin: 8px 0; }
.compact { width: auto; }
.group { border: 1px solid var(--hair); border-radius: 8px; padding: 8px; margin: 8px 0; }
.g-head { display: flex; gap: 10px; align-items: center; }
.g-info { flex: 1; }
.thumb { width: 64px; height: 64px; object-fit: contain; background: rgba(127, 127, 127, .1); border-radius: 4px; }
.ph { display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 11px; }
.tag { display: inline-block; font-size: 11px; padding: 0 5px; margin: 1px 3px 1px 0; border-radius: 4px; }
.tag.pub { background: rgba(46, 160, 67, .25); }
.tag.draft { background: rgba(210, 153, 34, .3); }
.table.small { font-size: 12px; }
.plan { font-size: 13px; }
.sim { display: flex; gap: 8px; flex-wrap: wrap; align-items: flex-start; }
.sim figure, .compare figure { margin: 0; width: 160px; }
.sim img { width: 160px; height: 200px; object-fit: contain; background: rgba(127, 127, 127, .1); }
.sim figcaption, .compare figcaption { font-size: 11px; word-break: break-all; }
.compare { display: flex; gap: 10px; flex-wrap: wrap; }
.compare figure { width: 45%; min-width: 220px; }
.compare img { width: 100%; max-height: 60vh; object-fit: contain; }
.modal { position: fixed; inset: 0; background: rgba(0, 0, 0, .75); display: flex; align-items: center; justify-content: center; z-index: 50; }
.panel { background: var(--surface-2); padding: 16px; border-radius: 8px; width: 92vw; max-height: 90vh; overflow: auto; }
.panel.wide { max-width: 1100px; }
.is-warning { color: var(--warn); }
</style>
