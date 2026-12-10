<template>
  <div class="section import-page">
    <div class="tabs-row" role="tablist">
      <button role="tab" :aria-selected="tab === 'import'" :class="tab === 'import' ? 'btn-primary' : 'btn-cancel'" @click="tab = 'import'">Import folders</button>
      <button role="tab" :aria-selected="tab === 'migrate'" :class="tab === 'migrate' ? 'btn-primary' : 'btn-cancel'" @click="openMigrate">Migrate existing series</button>
      <button class="btn-cancel" @click="$emit('close')">Back to series</button>
    </div>

    <!-- ===================== Import ===================== -->
    <div v-if="tab === 'import'" class="card"><div class="card-content"><div class="content">
      <div v-if="resumeOp" class="resume" role="status">
        <b>Resuming “{{ resumeOp.state.title }}”</b> ({{ resumeOp.state.status }}<template v-if="resumeOp.state.phase">, {{ resumeOp.state.phase }}</template>).
        <span v-if="phase === 'select'">Select the same folder again: your corrections, selections and conflict policy are restored and files already in storage are skipped.</span>
        <span v-if="resumeOp.state.failed && resumeOp.state.failed.length"> {{ resumeOp.state.failed.length }} files failed last time.</span>
      </div>
      <p v-if="op" class="help">Progress is saved to your account ({{ op.saveState }}).</p>
      <template v-if="phase === 'select'">
        <p>Select your whole <b>manga</b> folder, one series folder, or archives and PDFs (ZIP, CBZ, RAR, CBR, 7Z, CB7, PDF). Nothing is renamed: storage keeps the
          original folder and file names under <code>manga/</code>, and chapter numbers only appear in the published JSON.</p>
        <div class="drop" :class="{ over: dragging }" @dragover.prevent="dragging = true" @dragleave="dragging = false" @drop.prevent="onDrop">
          Drop folders or archives here
        </div>
        <p>
          <label class="btn-primary file-btn">Choose folder<input type="file" webkitdirectory multiple hidden @change="onPick"></label>
          <label class="btn-cancel file-btn">Choose files or archives<input type="file" multiple accept="image/*,.zip,.cbz,.rar,.cbr,.7z,.cb7,.pdf" hidden @change="onPickFiles"></label>
        </p>
        <p class="help">To resume an interrupted import, choose the same folder again: files already in storage are detected by checksum and skipped.</p>
        <details class="recover">
          <summary>Recover from files already in storage</summary>
          <p class="help">Builds chapters for an existing series from images and documents already uploaded, without uploading anything.
            Give the series' storage folder (its subfolders are chapters) or one folder per chapter, relative to <code>manga/</code>.</p>
          <div class="field inline">
            <label class="label" for="rc-target">Series</label>
            <select id="rc-target" v-model="recoverForm.target" class="input">
              <option value="">Choose…</option>
              <option v-for="e in existingList" :key="e.name" :value="e.name">{{ e.name }}</option>
            </select>
          </div>
          <textarea v-model="recoverForm.folders" class="input" rows="3" aria-label="Storage folders" placeholder="NPC/   or   1/, 2/, 3/"></textarea>
          <p><button class="btn-primary" :disabled="!recoverForm.target || !recoverForm.folders.trim()" @click="scanStorage">Scan storage</button></p>
        </details>
      </template>

      <p v-if="phase === 'scanning'" role="status">Scanning {{ scanned }} files…</p>

      <template v-if="phase === 'preview' && plan">
        <p><b>{{ plan.totals.series }}</b> series, <b>{{ plan.totals.chapters }}</b> chapters, <b>{{ plan.totals.images }}</b> images
          ({{ gib(plan.totals.bytes) }})<template v-if="recovery"> already in storage</template>. <span v-if="plan.excluded.length">{{ plan.excluded.length }} files excluded
          <a href="#" @click.prevent="showExcluded = !showExcluded">(show)</a>.</span></p>
        <ul v-if="showExcluded" class="excluded">
          <li v-for="e in plan.excluded.slice(0, 500)" :key="e.path"><code>{{ e.path }}</code> — {{ e.reason }}</li>
          <li v-if="plan.excluded.length > 500">…and {{ plan.excluded.length - 500 }} more</li>
        </ul>
        <div v-if="lastItems && lastRoot === undefined" class="field inline">
          <label class="label" for="ci-as">Selected folder is</label>
          <select id="ci-as" :value="selectionAs" class="input" @change="rescan($event.target.value)">
            <option value="auto">Detect automatically ({{ detectedAs === 'series' ? 'one series' : 'a collection' }})</option>
            <option value="series">One series (its subfolders are chapters)</option>
            <option value="collection">A collection (its subfolders are series)</option>
          </select>
        </div>
        <div class="field inline">
          <label class="label" for="ci-policy">When a chapter already exists</label>
          <select id="ci-policy" v-model="policy" class="input">
            <option value="skip">Skip it</option>
            <option value="replace">Replace its pages</option>
            <option value="append">Append new pages</option>
            <option value="group">Add as a separate group</option>
          </select>
          <label class="label" for="ci-mode">Archives and PDFs</label>
          <select id="ci-mode" v-model="storageMode" class="input">
            <option value="native">Store intact, serve pages (native)</option>
            <option value="extracted">Extract pages to ordinary images</option>
          </select>
          <label v-if="storageMode === 'extracted' || hasExtractChoice" class="checkbox"><input type="checkbox" v-model="keepOriginal"> Keep the original files too</label>
          <p v-if="storageMode === 'extracted' || hasExtractChoice" class="help">ZIP/CBZ are extracted in this browser. RAR, 7Z and PDF are uploaded intact and their pages written as images by your backend (PDF pages use the render settings below; full-page JPEGs are kept byte-identical).</p>
          <label class="label" for="ci-conc">Parallel uploads</label>
          <input id="ci-conc" v-model.number="concurrency" class="input narrow" type="number" min="1" max="12">
        </div>

        <div v-for="s in plan.series" :key="s.name" class="series-row" :class="{ review: s.needsReview }">
          <div class="series-head">
            <label><input type="checkbox" v-model="s.include"> <b>{{ s.name }}</b></label>
            <span>{{ s.chapters.length }} ch · {{ s.archives.length ? s.archives.length + ' archives · ' : '' }}{{ s.cover ? 'cover' : 'no cover' }}</span>
            <select v-model="s.target" class="input" :aria-label="'Target for ' + s.name">
              <option value="">New series</option>
              <option v-for="e in existingList" :key="e.name" :value="e.name">Update {{ e.name }}</option>
            </select>
            <span v-if="s.matchNote" class="help">{{ s.matchNote }}</span>
            <a href="#" @click.prevent="s.open = !s.open">{{ s.open ? 'Hide' : 'Review' }} chapters</a>
          </div>
          <p v-for="n in s.notes" :key="n" class="help is-warning">{{ n }}</p>
          <table v-if="s.open" class="table chapters">
            <thead><tr><th>Use</th><th>Ch.</th><th>Vol.</th><th>Title</th><th>Group</th><th>Folder</th><th>Pages</th><th>Notes</th></tr></thead>
            <tbody>
              <tr v-for="(c, i) in s.chapters" :key="i" :class="{ review: c.needsReview }">
                <td><input type="checkbox" v-model="c.include"></td>
                <td><input class="input narrow" v-model.number="c.number" :placeholder="c.suggestedNumber" type="number" step="any"></td>
                <td><input class="input narrow" v-model="c.volume"></td>
                <td><input class="input" v-model="c.title"></td>
                <td><input class="input" v-model="c.group"></td>
                <td><code>{{ c.folder || '(series folder)' }}</code></td>
                <td>{{ c.pages.length }}</td>
                <td class="help">{{ c.notes.join('; ') }}</td>
              </tr>
              <tr v-for="a in s.archives" :key="a.path">
                <td><input type="checkbox" v-model="a.include"></td>
                <td><input class="input narrow" v-model.number="a.number" type="number" step="any"></td>
                <td>{{ a.volume }}</td><td>{{ a.title }}</td><td></td>
                <td><code>{{ a.path }}</code></td><td>archive</td>
                <td class="help" v-if="modeFor(a) === 'native'">Stored intact; pages served from <code>{{ a.path }}</code><span v-if="docs[a.path]"> · {{ docs[a.path].status === 'ready' ? docs[a.path].pageCount + ' pages' : docs[a.path].error || docs[a.path].status }}</span>
                  <button v-if="docs[a.path] && docs[a.path].status === 'ready'" class="btn-cancel" @click="mapping = { series: s, archive: a }">Pages…{{ a.mapping ? ' (adjusted)' : '' }}</button>
                  <select v-model="a.mode" class="input inline" :aria-label="'Storage mode for ' + a.path"><option :value="undefined">Default</option><option value="native">Native</option><option value="extracted">Extract</option></select></td>
                <td class="help" v-else>Extracted to <code>{{ archiveFolder(a) }}/</code><span v-if="modeFor(a) === 'server-extracted'"> by the backend<span v-if="docs[a.path]"> · {{ docs[a.path].extracted ? docs[a.path].extracted + ' pages' : docs[a.path].error || docs[a.path].status }}</span></span>
                  <select v-model="a.mode" class="input inline" :aria-label="'Storage mode for ' + a.path"><option :value="undefined">Default</option><option value="native">Native</option><option value="extracted">Extract</option></select></td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="help" v-if="policy === 'skip'">Chapters that exist only as empty placeholders are filled; chapters with pages are skipped.</p>
        <p><button class="btn-primary" :disabled="!plan.series.some((s) => s.include)" @click="startUpload">{{ recovery ? 'Build from stored files' : 'Upload selected' }}</button>
          <button class="btn-cancel" @click="reset">Start over</button></p>
      </template>

      <template v-if="phase === 'uploading' || phase === 'done'">
        <p v-if="queue" role="status">
          {{ stats.done }} uploaded · {{ stats.skipped }} already stored · {{ stats.failed }} failed · {{ stats.conflict }} conflicts
          · {{ gib(stats.bytesDone) }} / {{ gib(stats.bytesTotal) }}
          <template v-if="stats.speed"> · {{ mib(stats.speed) }}/s · {{ eta(stats.eta) }} left</template>
        </p>
        <progress v-if="queue" :value="stats.bytesDone" :max="stats.bytesTotal || 1" class="bar"></progress>
        <p v-if="extracting" class="help">Extracting {{ extracting }}…</p>
        <p v-if="phase === 'uploading' && queue">
          <button v-if="!queue.paused" class="btn-cancel" @click="queue.pause()">Pause</button>
          <button v-else class="btn-primary" @click="queue.resume()">Resume</button>
          <button class="btn-danger" @click="cancel">Cancel</button>
        </p>
        <table class="table progress-table">
          <tbody>
            <tr v-for="r in chapterProgress" :key="r.key"><td>{{ r.key }}</td><td>{{ r.done }}/{{ r.total }}</td><td class="help">{{ r.problem }}</td></tr>
          </tbody>
        </table>
        <template v-if="phase === 'done'">
          <p v-if="stats.failed"><button class="btn-primary" @click="retry">Retry {{ stats.failed }} failed</button></p>
          <p v-if="Object.values(docs).some((d) => d.status === 'failed')">
            <button class="btn-primary" @click="retryIndexing">Retry indexing {{ Object.values(docs).filter((d) => d.status === 'failed').length }} document(s)</button>
            <span class="help">Uploaded documents are kept; indexing runs again without uploading.</span>
          </p>
          <div v-if="conflicts.length">
            <p><b>{{ conflicts.length }}</b> files differ from what is already stored at the same path.</p>
            <button class="btn-danger" @click="resolveAll('replace')">Replace all</button>
            <button class="btn-cancel" @click="resolveAll('skip')">Keep stored files</button>
          </div>
          <h4>Publish</h4>
          <div v-for="r in results" :key="r.name" class="result">
            <p><b>{{ r.name }}</b> {{ r.isNew ? '(new)' : '(update)' }}<span v-if="r.sources.length > 1" class="help"> from {{ r.sources.join(', ') }}</span>:
              {{ r.report.added.length }} added, {{ r.report.filled.length }} filled, {{ r.report.replaced.length }} replaced, {{ r.report.appended.length }} appended,
              {{ r.report.grouped.length }} as new group, {{ r.report.skipped.length }} skipped, {{ r.report.incomplete.length }} incomplete</p>
            <table class="table chapters">
              <thead><tr><th>Ch.</th><th>Pages</th><th>Uploaded</th><th>Already stored</th><th>Failed</th><th>Missing</th><th>In JSON</th><th>Result</th></tr></thead>
              <tbody>
                <tr v-for="row in rowCounts(r)" :key="row.series + row.label" :class="{ review: row.problem }">
                  <td>{{ row.label }}</td><td>{{ row.expected }}</td><td>{{ row.uploaded }}</td><td>{{ row.already }}</td><td>{{ row.failed }}</td>
                  <td>{{ row.expected - row.stored }}</td><td>{{ row.published }}</td><td>{{ row.state }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <ul v-if="problems.length" class="report">
            <li v-for="x in problems" :key="x.text" :class="x.kind === 'mismatch' ? 'is-danger' : 'is-warning'">{{ x.text }}</li>
          </ul>
          <p v-if="problems.some((x) => x.kind === 'mismatch')" class="is-danger">The generated JSON does not contain every uploaded page, so it cannot be published. Rescan and try again.</p>
          <label v-else-if="problems.length" class="checkbox"><input type="checkbox" v-model="allowIncomplete"> Publish the complete chapters; leave the incomplete ones out</label>
          <p><button class="btn-success" :disabled="!canPublish" @click="publish">Commit and push to GitHub</button></p>
        </template>
      </template>
    </div></div></div>

    <!-- ===================== Migrate ===================== -->
    <div v-if="tab === 'migrate'" class="card"><div class="card-content"><div class="content">
      <p>Rewrites repository-hosted image URLs (raw.githubusercontent.com and github.com/…?raw=true) to private gateway URLs
        when the same file exists in storage. Page order, titles, dates, groups, Cubari links and any other URLs stay untouched.
        Upload the images first with “Import folders”.</p>
      <div class="field inline">
        <label class="label" for="mg-src">Image repositories (owner/repo, comma separated)</label>
        <input id="mg-src" class="input" v-model="sourceText">
        <button class="btn-primary" :disabled="migrating" @click="planAll">Dry run</button>
      </div>
      <p v-if="migrating" role="status">Checking storage…</p>
      <table v-if="migrations.length" class="table">
        <thead><tr><th>Use</th><th>Series</th><th>Pages</th><th>Replace</th><th>Missing in storage</th><th>Other URLs</th><th>Already migrated</th></tr></thead>
        <tbody>
          <tr v-for="m in migrations" :key="m.name">
            <td><input type="checkbox" v-model="m.include" :disabled="!m.stats.replaced"></td>
            <td>{{ m.name }} <a href="#" @click.prevent="m.open = !m.open">details</a>
              <ul v-if="m.open" class="report">
                <li v-for="c in m.changes.slice(0, 50)" :key="c.chapter + c.group + c.index + (c.field || '')">
                  ch {{ c.chapter || 'cover' }} p{{ (c.index ?? 0) + 1 }}: <code>{{ c.before }}</code> → <code>{{ c.after }}</code></li>
                <li v-for="x in m.missing.slice(0, 50)" :key="'m' + x.chapter + x.group + x.index" class="is-danger">
                  missing: <code>{{ x.objectPath }}</code></li>
              </ul>
            </td>
            <td>{{ m.stats.pages }}</td><td>{{ m.stats.replaced }}</td><td>{{ m.stats.missing }}</td><td>{{ m.stats.external }}</td><td>{{ m.stats.alreadyMigrated }}</td>
          </tr>
        </tbody>
      </table>
      <button v-if="migrations.length" class="btn-success" :disabled="!migrations.some((m) => m.include)" @click="applyMigration">Commit and push selected</button>
    </div></div></div>
    <div v-if="mapping" class="mapper-overlay" role="dialog" aria-modal="true" :aria-label="'Pages of ' + mapping.archive.path">
      <div class="mapper-box">
        <h4>{{ mapping.archive.path }}</h4>
        <DocumentMapper :doc="{ id: docs[mapping.archive.path].id, pageCount: docs[mapping.archive.path].pageCount, pages: docs[mapping.archive.path].pages }"
          :model-value="mapping.archive.mapping" :chapter="{ number: mapping.archive.number, volume: mapping.archive.volume, title: mapping.archive.title }"
          @update:model-value="(m) => applyMapping(mapping.series, mapping.archive, m)" @cover="(r) => { mapping.series.cover = r; $message.success('Cover set to ' + r); }" @close="mapping = null"/>
      </div>
    </div>
  </div>
</template>

<script>
import { markRaw } from 'vue';
import { detectCollection, detectStoredSeries, normalizePaths, selectionKind, parseChapterName, EXTRACTABLE_EXTENSIONS, extensionOf } from '@/collection/detect';
import { readArchive } from '@/collection/archives';
import { buildImportResults, parseDetails, matchExistingSeries } from '@/collection/buildSeries';
import { planMigration, referencedRepoPaths, parseGitHubImageUrl } from '@/collection/migrate';
import { UploadQueue, remoteIndex, STATUS } from '@/cloud/uploader';
import { cloudApi, backendUrl } from '@/cloud/api';
import { account, updateSettings } from '@/cloud/settings';
import GitHubUtils from '@/GitHubUtils';
import { Operation } from '@/cloud/operations';
import { chaptersFromMappings, defaultMapping } from '@/collection/pageMapping';
import DocumentMapper from '@/components/DocumentMapper';

// Chapters with one document's page references removed (empty ones dropped).
const withoutDocument = (chapters, id) => chapters
  .map((c) => ({ ...c, pages: c.pages.filter((p) => !p.startsWith(`doc:${id}/`)) }))
  .filter((c) => c.pages.length || !c.document);

const chapterId = (c) => `${c.folder || '.'}|${c.originalGroup || ''}`;

const PREFIX = 'manga/';

export default {
  name: 'CollectionImport',
  components: { DocumentMapper },
  props: { existing: { type: Array, default: () => [] }, fs: { type: Object, default: null }, resumeId: { type: String, default: '' } },
  emits: ['close', 'apply'],
  data() {
    const uploads = (account.settings && account.settings.uploads) || {};
    return {
      tab: 'import',
      phase: 'select',
      dragging: false,
      scanned: 0,
      plan: null,
      showExcluded: false,
      policy: uploads.chapterPolicy || 'skip',
      storageMode: uploads.storageMode || 'native',
      mapping: null,
      keepOriginal: false,
      serverExtracted: new Set(),
      docs: {},
      concurrency: uploads.concurrency || 4,
      stats: {},
      queue: null,
      extracting: '',
      results: [],
      raw: {},
      tick: 0,
      sourceText: '',
      migrations: [],
      migrating: false,
      op: null,
      resumeOp: null,
      selectionAs: 'auto',
      lastItems: null,
      lastRoot: undefined,
      recoverForm: { target: '', folders: '' },
      recovery: false,
      storedPaths: null,
      allowIncomplete: false,
    };
  },
  computed: {
    hasExtractChoice() {
      return !!(this.plan && this.plan.series.some((x) => x.archives.some((a) => a.mode === 'extracted')));
    },
    detectedAs() {
      return this.lastItems ? selectionKind(this.lastItems.map((i) => ({ path: i.path }))) : 'collection';
    },
    problems() {
      return this.results.flatMap((r) => r.problems);
    },
    canPublish() {
      if (!this.results.some((r) => r.changed)) return false;
      if (this.problems.some((x) => x.kind === 'mismatch')) return false;
      return !this.problems.length || this.allowIncomplete;
    },
    existingList() {
      return this.existing.map((s) => ({ name: s.name, title: s.data && s.data.title }));
    },
    conflicts() {
      return this.tick >= 0 && this.queue ? this.queue.tasks.filter((t) => t.status === STATUS.CONFLICT) : [];
    },
    chapterProgress() {
      if (this.tick < 0 || !this.queue) return [];
      const rows = new Map();
      for (const t of this.queue.tasks) {
        const key = t.label;
        if (!rows.has(key)) rows.set(key, { key, total: 0, done: 0, problem: '' });
        const r = rows.get(key);
        r.total++;
        if (t.status === STATUS.DONE || t.status === STATUS.SKIPPED) r.done++;
        if (t.status === STATUS.FAILED) r.problem = t.error;
        if (t.status === STATUS.CONFLICT) r.problem = t.note;
      }
      return [...rows.values()].filter((r) => r.done < r.total || r.problem).slice(0, 200);
    },
  },
  watch: {
    policy(v) {
      updateSettings({ uploads: { chapterPolicy: v } });
      if (this.op && this.plan) this.op.update({ context: { ...this.op.state.context, policy: v } });
    },
    concurrency(v) { updateSettings({ uploads: { concurrency: v } }); },
    // Corrections made while reviewing are saved before anything is uploaded.
    plan: {
      deep: true,
      handler() {
        if (this.phase !== 'preview' || !this.plan) return;
        if (!this.op) this.op = markRaw(this.resumeOp || new Operation({ type: 'import', title: `Import ${this.plan.series.slice(0, 3).map((x) => x.name).join(', ')}` }));
        this.op.update({ phase: 'reviewing', context: { policy: this.policy, corrections: this.corrections() } });
      },
    },
  },
  async mounted() {
    if (!this.resumeId) return;
    try {
      const op = await Operation.load(this.resumeId);
      if (op.state.type === 'migration') {
        this.op = markRaw(op);
        this.tab = 'migrate';
        this.sourceText = op.state.context.sources || '';
        await this.planAll();
      } else {
        this.resumeOp = markRaw(op);
        if (op.state.context.policy) this.policy = op.state.context.policy;
      }
    } catch (e) {
      this.$message.error('Could not load the saved operation: ' + e.message);
    }
  },
  beforeUnmount() {
    if (this.queue && this.phase === 'uploading') this.queue.cancel();
    window.removeEventListener('beforeunload', this.guard);
  },
  methods: {
    gib: (b) => (b / 1024 ** 3).toFixed(2) + ' GiB',
    mib: (b) => (b / 1024 ** 2).toFixed(1) + ' MiB',
    eta(s) {
      if (s == null) return '…';
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      return h ? `${h}h ${m}m` : `${m}m ${s % 60}s`;
    },
    archiveFolder(a) {
      return a.path.replace(/\.(zip|cbz|rar|cbr|7z|cb7|pdf)$/i, '');
    },
    extractable(a) {
      return EXTRACTABLE_EXTENSIONS.has(extensionOf(a.path));
    },
    // Per-archive choice, else the import-wide default. ZIP/CBZ are extracted in
    // the browser; other formats are uploaded and extracted by the backend.
    modeFor(a) {
      const mode = a.mode || this.storageMode;
      if (mode !== 'extracted') return 'native';
      // Recovered files are already in storage: only the backend can extract them.
      return this.extractable(a) && !this.recovery ? 'extracted' : 'server-extracted';
    },
    // Indexes uploaded archives/PDFs and turns each into a chapter of document page references.
    async indexDocuments(uploadedPaths) {
      for (const s of this.plan.series.filter((x) => x.include)) {
        for (const a of s.archives.filter((x) => x.include && this.modeFor(x) !== 'extracted')) {
          const objectPath = PREFIX + a.path;
          if (!uploadedPaths.has(objectPath)) {
            this.docs = { ...this.docs, [a.path]: { status: 'not uploaded' } };
            continue;
          }
          this.extracting = a.path;
          try {
            const doc = await cloudApi.indexDocument(objectPath);
            this.docs = { ...this.docs, [a.path]: { id: doc.id, status: doc.status, pageCount: doc.pageCount, warnings: doc.warnings, skipped: doc.skipped.length } };
            const info = parseChapterName(a.path.split('/').pop());
            const folder = this.archiveFolder(a);
            s.chapters = withoutDocument(s.chapters, doc.id).filter((c) => c.folder !== folder.slice(s.name.length + 1));
            if (this.modeFor(a) === 'server-extracted') {
              const x = await cloudApi.extractDocument(doc.id, PREFIX + folder);
              x.pages.forEach((p) => this.serverExtracted.add(p));
              s.chapters.push({
                folder: folder.slice(s.name.length + 1), number: a.number ?? info.number ?? (s.archives.length === 1 && !s.chapters.length ? 1 : null), volume: a.volume || '', title: a.title || '',
                group: '', kind: 'chapter', include: true, notes: doc.warnings || [], pages: x.pages.map((p) => p.slice(PREFIX.length)),
              });
              this.docs = { ...this.docs, [a.path]: { ...this.docs[a.path], extracted: x.pages.length } };
              // The original was uploaded by this import; remove it unless asked to keep it.
              if (!this.keepOriginal && !this.recovery) await cloudApi.remove(objectPath, undefined, true).catch((e) => this.$message.warning(`${a.path}: extracted, but the original could not be removed (${e.message})`));
              continue;
            }
            this.docs[a.path].pages = doc.pages || [];
            const fallback = { number: a.number ?? info.number ?? (s.archives.length === 1 && !s.chapters.length ? 1 : null), volume: a.volume || '', title: a.title || '', group: '' };
            // A saved mapping applies only to the same document with the same pages.
            if (a.mapping && (a.mapping.documentId !== doc.id || a.mapping.pageCount !== doc.pageCount)) {
              this.$message.warning(`${a.path}: the document changed since its pages were adjusted; using all pages`);
              a.mapping = null;
            }
            const m = a.mapping || defaultMapping(doc, fallback);
            s.chapters = chaptersFromMappings([{ ...m, folder: folder.slice(s.name.length + 1), notes: doc.warnings || [] }], s.chapters);
          } catch (e) {
            // The upload stays; indexing can be retried without uploading again.
            this.docs = { ...this.docs, [a.path]: { status: 'failed', error: e.message } };
            this.$message.error(`${a.path}: ${e.message}`);
          }
        }
      }
      this.extracting = '';
      this.checkpoint({ context: { ...((this.op && this.op.state.context) || {}), documents: this.docs } });
    },
    guard(e) {
      e.preventDefault();
      e.returnValue = '';
    },
    reset() {
      Object.assign(this, { phase: 'select', plan: null, queue: null, results: [], files: null, recovery: false, storedPaths: null, lastItems: null, allowIncomplete: false });
    },
    rescan(as) {
      this.selectionAs = as;
      this.scanFiles(this.lastItems, this.lastRoot);
    },
    // Builds a plan for one existing series from objects already in storage.
    async scanStorage() {
      const target = this.recoverForm.target;
      const folders = this.recoverForm.folders.split(/[\n,]+/).map((f) => f.trim().replace(/^\/+/, '').replace(/^manga\//, '').replace(/\/*$/, '/')).filter((f) => f !== '/');
      if (folders.some((f) => f.split('/').some((x) => x === '..' || x === '.'))) return this.$message.error('Invalid folder');
      this.phase = 'scanning';
      try {
        const items = [];
        for (const folder of folders) {
          const files = [];
          let pageToken;
          do {
            const page = await cloudApi.list(PREFIX + folder, { recursive: '1', limit: 1000, pageToken });
            files.push(...page.files);
            pageToken = page.nextPageToken;
          } while (pageToken);
          if (!files.length) this.$message.warning(`Nothing stored under ${PREFIX}${folder}`);
          const rels = files.map((f) => f.path.slice(PREFIX.length + folder.length));
          // A folder whose files sit in subfolders is a series folder; otherwise it is one chapter.
          const isSeries = rels.some((r) => r.includes('/'));
          const name = folder.replace(/\/$/, '').split('/').pop();
          files.forEach((f, i) => items.push({ rel: isSeries ? rels[i] : `${name}/${rels[i]}`, path: f.path.slice(PREFIX.length), size: f.size }));
        }
        await this.repoReferences();
        const s = detectStoredSeries(target.replace(/\.json$/i, ''), items);
        Object.assign(s, { include: true, open: true, target, matchNote: 'Recovering from storage' });
        s.chapters.forEach((c) => { c.include = c.kind !== 'loose'; c.originalGroup = c.group || ''; });
        s.archives.forEach((a) => { a.include = a.number !== null; });
        this.storedPaths = markRaw(new Set(items.map((i) => PREFIX + i.path)));
        this.recovery = true;
        this.files = markRaw(new Map());
        this.plan = { series: [s], excluded: [], totals: { series: 1, chapters: s.chapters.length, images: s.chapters.reduce((n, c) => n + c.pages.length, 0), bytes: items.reduce((n, i) => n + (i.size || 0), 0) } };
        this.phase = 'preview';
      } catch (e) {
        this.phase = 'select';
        this.$message.error('Could not read storage: ' + e.message);
      }
    },
    onPick(e) {
      this.scanFiles([...e.target.files].map((f) => ({ path: f.webkitRelativePath || f.name, file: f })));
    },
    onPickFiles(e) {
      // Loose files need a series folder; archives named after chapters keep their own.
      const series = window.prompt('Series folder name for these files:', '');
      if (!series) return;
      this.scanFiles([...e.target.files].map((f) => ({ path: `${series}/${f.name}`, file: f })), '');
    },
    async onDrop(e) {
      this.dragging = false;
      const roots = [...e.dataTransfer.items].map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
      const out = [];
      const walk = async (entry, prefix) => {
        if (entry.isFile) {
          const file = await new Promise((res, rej) => entry.file(res, rej));
          out.push({ path: prefix + entry.name, file });
          this.scanned = out.length;
          return;
        }
        const reader = entry.createReader();
        for (;;) {
          const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
          if (!batch.length) break;
          for (const child of batch) await walk(child, `${prefix}${entry.name}/`);
        }
      };
      this.phase = 'scanning';
      for (const r of roots) await walk(r, '');
      this.scanFiles(out);
    },
    async scanFiles(items, rootName) {
      this.phase = 'scanning';
      this.scanned = items.length;
      this.lastItems = markRaw(items);
      this.lastRoot = rootName;
      await new Promise((r) => setTimeout(r));
      const entries = normalizePaths(items.map((i) => ({ path: i.path, size: i.file.size, file: i.file })), rootName === undefined ? { as: this.selectionAs } : { rootName });
      // File objects are only references to the disk; keep them out of Vue's reactivity.
      this.files = markRaw(new Map(entries.map((e) => [e.path, e.file])));
      const result = detectCollection(entries.map(({ path, size }) => ({ path, size })));
      const refs = await this.repoReferences();
      for (const s of result.series) {
        s.include = true;
        s.open = s.needsReview;
        s.chapters.forEach((c) => {
          c.include = c.kind !== 'loose';
          c.originalGroup = c.group || '';
        });
        s.archives.forEach((a) => { a.include = a.number !== null; });
        const m = matchExistingSeries(s, this.existingList, refs);
        s.target = m.match ? m.match.name : '';
        s.matchNote = m.match ? `Matched by ${m.how}` : m.ambiguous ? `Could be: ${m.ambiguous.join(', ')} — choose` : '';
      }
      if (this.resumeOp) this.applyCorrections(result, this.resumeOp.state.context.corrections || {});
      this.plan = result;
      this.phase = 'preview';
    },
    // Everything the user decided in the preview, keyed by folder so it can be
    // re-applied to a fresh scan of the same folder.
    corrections() {
      const out = {};
      for (const s of this.plan.series) {
        out[s.name] = {
          include: s.include,
          target: s.target,
          chapters: Object.fromEntries(s.chapters.filter((c) => c.originalGroup !== undefined).map((c) => [chapterId(c), { include: c.include, number: c.number, volume: c.volume, title: c.title, group: c.group }])),
          cover: s.cover,
          archives: Object.fromEntries(s.archives.map((a) => [a.path, { include: a.include, number: a.number, mode: a.mode, mapping: a.mapping || null }])),
        };
      }
      return out;
    },
    applyCorrections(result, saved) {
      let missing = 0;
      for (const s of result.series) {
        const c = saved[s.name];
        if (!c) continue;
        Object.assign(s, { include: c.include, target: c.target });
        if (c.cover) s.cover = c.cover;
        for (const ch of s.chapters) Object.assign(ch, (c.chapters || {})[chapterId(ch)] || {});
        for (const a of s.archives) Object.assign(a, (c.archives || {})[a.path] || {});
        missing += Object.keys(c.chapters || {}).filter((k) => !s.chapters.some((ch) => chapterId(ch) === k)).length;
      }
      const absent = Object.keys(saved).filter((n) => !result.series.some((s) => s.name === n));
      if (missing || absent.length) this.$message.warning(`Some saved decisions did not match this folder: ${absent.length} series and ${missing} chapters are missing.`);
    },
    // Rebuilds the chapters of one document from an edited mapping and saves it.
    applyMapping(s, a, mapping) {
      const doc = this.docs[a.path];
      a.mapping = mapping;
      s.chapters = chaptersFromMappings([{ ...mapping, folder: this.archiveFolder(a).slice(s.name.length + 1), notes: doc.warnings || [] }], withoutDocument(s.chapters, mapping.documentId));
      this.mapping = null;
      this.checkpoint({ context: { ...((this.op && this.op.state.context) || {}), corrections: this.corrections() } });
    },
    checkpoint(patch) {
      if (this.op) this.op.update(patch);
    },
    async repoReferences() {
      const refs = new Map();
      if (!this.fs) return refs;
      for (const s of this.existing) {
        try {
          const json = (this.raw[s.name] = await GitHubUtils.readSeriesJson(s.name, this.fs));
          const paths = new Set();
          for (const src of this.sourcesFrom(json)) referencedRepoPaths(json, [src]).forEach((p) => paths.add(p));
          refs.set(s.name, paths);
        } catch (e) {
          refs.set(s.name, new Set());
        }
      }
      return refs;
    },
    sourcesFrom(json) {
      const found = new Map();
      const add = (u) => {
        const gh = parseGitHubImageUrl(u);
        if (gh) found.set(`${gh.owner}/${gh.repo}`.toLowerCase(), { owner: gh.owner, repo: gh.repo });
      };
      if (json.cover) add(json.cover);
      for (const ch of Object.values(json.chapters || {})) for (const g of Object.values((ch && ch.groups) || {})) if (Array.isArray(g)) g.forEach(add);
      return [...found.values()];
    },

    async startUpload() {
      this.phase = 'uploading';
      if (this.recovery) {
        this.op = markRaw(new Operation({ type: 'import', title: `Recover ${this.plan.series[0].target}` }));
        this.op.update({ status: 'running', phase: 'indexing stored documents', error: '', context: { policy: this.policy, corrections: this.corrections() } });
        await this.indexDocuments(this.uploadedPaths());
        return this.finish();
      }
      const title = `Import ${this.plan.series.filter((x) => x.include).map((x) => x.name).slice(0, 3).join(', ')}${this.plan.series.filter((x) => x.include).length > 3 ? '…' : ''}`;
      this.op = markRaw(this.resumeOp && this.resumeOp.state.type === 'import' ? this.resumeOp : new Operation({ type: 'import', title }));
      this.op.update({ status: 'running', phase: 'uploading', error: '', context: { policy: this.policy, corrections: this.corrections() } });
      window.addEventListener('beforeunload', this.guard);
      this.index = markRaw(remoteIndex((prefix, opts) => cloudApi.list(prefix, opts)));
      const queue = new UploadQueue({
        api: cloudApi,
        remote: (p) => this.index.lookup(p),
        concurrency: Math.min(12, Math.max(1, this.concurrency)),
        conflictPolicy: 'ask',
        onChange: (stats) => {
          this.stats = stats;
          this.tick++;
          const now = Date.now();
          // At most one checkpoint every few seconds; the write itself is debounced too.
          if (!this.lastCheckpoint || now - this.lastCheckpoint > 5000 || stats.done + stats.skipped + stats.failed === stats.total) {
            this.lastCheckpoint = now;
            this.checkpoint({
              counts: { total: stats.total, done: stats.done, skipped: stats.skipped, failed: stats.failed, conflict: stats.conflict },
              pending: queue.tasks.filter((t) => t.status === STATUS.QUEUED || t.status === STATUS.UPLOADING || t.status === STATUS.HASHING).map((t) => t.path),
              failed: queue.tasks.filter((t) => t.status === STATUS.FAILED).slice(0, 500).map((t) => ({ path: t.path, error: t.error })),
            });
          }
        },
      });
      this.queue = markRaw(queue);
      const tasks = [];
      for (const s of this.plan.series.filter((x) => x.include)) {
        if (s.cover && !s.cover.startsWith('doc:')) tasks.push({ path: PREFIX + s.cover, file: this.files.get(s.cover), size: this.files.get(s.cover).size, label: `${s.name} cover` });
        for (const a of s.archives.filter((x) => x.include && this.modeFor(x) !== 'extracted')) {
          tasks.push({ path: PREFIX + a.path, file: this.files.get(a.path), size: this.files.get(a.path).size, label: `${s.name} ${a.path.split('/').pop()}` });
        }
        for (const c of s.chapters.filter((x) => x.include && !x.document)) {
          for (const p of c.pages) tasks.push({ path: PREFIX + p, file: this.files.get(p), size: this.files.get(p).size, label: `${s.name} ch ${c.number ?? c.suggestedNumber}` });
        }
      }
      queue.add(tasks);
      const running = queue.run();
      await this.extractArchives(queue);
      await running;
      await queue.run();
      await this.indexDocuments(this.uploadedPaths());
      this.finish();
    },
    // Archives are read one at a time and their pages queued as they come out.
    async extractArchives(queue) {
      for (const s of this.plan.series.filter((x) => x.include)) {
        for (const a of s.archives.filter((x) => x.include && this.modeFor(x) === 'extracted')) {
          this.extracting = a.path;
          try {
            const { images } = await readArchive(this.files.get(a.path));
            const folder = this.archiveFolder(a);
            const info = parseChapterName(a.path.split('/').pop());
            s.chapters.push({
              folder: folder.slice(s.name.length + 1), number: a.number ?? info.number, volume: a.volume || '', title: a.title || '',
              group: '', kind: 'chapter', include: true, notes: [], pages: images.map((i) => `${folder}/${i.name}`),
            });
            queue.add(images.map((i) => ({ path: `${PREFIX}${folder}/${i.name}`, file: i.blob, size: i.blob.size, label: `${s.name} ${a.path.split('/').pop()}` })));
          } catch (e) {
            this.$message.error(`${a.path}: ${e.message}`);
          }
        }
      }
      this.extracting = '';
    },
    uploadedPaths() {
      const tasks = this.queue ? this.queue.tasks : [];
      return new Set([...tasks.filter((t) => t.status === STATUS.DONE || (t.status === STATUS.SKIPPED && t.note === 'Already uploaded')).map((t) => t.path), ...this.serverExtracted, ...(this.storedPaths || [])]);
    },
    // Upload outcome of each page of a result row.
    rowCounts(result) {
      const byPath = new Map(((this.queue && this.queue.tasks) || []).map((t) => [t.path, t]));
      return result.rows.map((row) => {
        let uploaded = 0;
        let already = 0;
        let failed = 0;
        for (const p of row.objects) {
          const t = byPath.get(p);
          if (t && t.status === STATUS.DONE) uploaded++;
          else if ((t && t.status === STATUS.SKIPPED && t.note === 'Already uploaded') || (this.storedPaths && this.storedPaths.has(p)) || p.startsWith('doc:') || this.serverExtracted.has(p)) already++;
          else if (t && (t.status === STATUS.FAILED || t.status === STATUS.CONFLICT)) failed++;
        }
        return { ...row, uploaded, already: Math.min(already, row.stored), failed, problem: row.state === 'incomplete' || (row.state !== 'skipped' && row.published !== row.expected) };
      });
    },
    async retryIndexing() {
      await this.indexDocuments(this.uploadedPaths());
      this.finish();
    },
    cancel() {
      this.queue.cancel();
    },
    async retry() {
      this.phase = 'uploading';
      await this.queue.retryFailed();
      this.finish();
    },
    async resolveAll(choice) {
      this.conflicts.forEach((t) => this.queue.resolve(t, choice));
      this.phase = 'uploading';
      await this.queue.run();
      this.finish();
    },
    finish() {
      window.removeEventListener('beforeunload', this.guard);
      this.phase = 'done';
      const failedCount = (this.queue ? this.queue.tasks : []).filter((t) => t.status === STATUS.FAILED || t.status === STATUS.CONFLICT).length;
      this.checkpoint({ phase: failedCount ? 'uploaded with problems' : 'uploaded, not published', status: failedCount ? 'failed' : 'running' });
      if (this.op) this.op.flush();
      const ok = this.uploadedPaths();
      // Document pages count as stored once the document is indexed and ready.
      Object.values(this.docs).filter((d) => d.status === 'ready').forEach((d) => {
        for (let i = 1; i <= d.pageCount; i++) ok.add(`doc:${d.id}/${i}`);
      });
      this.allowIncomplete = false;
      this.results = buildImportResults(this.plan.series.filter((x) => x.include), {
        existing: (name) => this.raw[name] || null,
        taken: new Set(this.existing.map((e) => e.name)),
        details: (s) => (s.metadataText ? parseDetails(s.metadataText) : null),
        policy: this.policy,
        uploaded: (p) => ok.has(p),
        gatewayBase: backendUrl,
        storagePrefix: PREFIX,
      });
      this.loadDetails();
    },
    async loadDetails() {
      let again = false;
      for (const s of this.plan.series) {
        if (s.metadataFile && s.metadataText === undefined) {
          s.metadataText = await this.files.get(s.metadataFile).text().catch(() => null);
          again = true;
        }
      }
      if (again) this.finish();
    },
    publish() {
      if (!this.canPublish) return;
      const files = this.results.filter((r) => r.changed).map((r) => ({ name: r.name, json: r.json, isNew: r.isNew }));
      this.checkpoint({ phase: 'publishing', context: { ...this.op.state.context, publishing: files.map((f) => f.name) } });
      this.$emit('apply', files, `Import ${files.length} series from cloud storage`, async (ok, error) => {
        if (!this.op) return;
        if (ok) await this.op.finish('done');
        else {
          // Uploads stay in storage; publishing can be retried from Drafts & operations.
          this.op.update({ status: 'failed', phase: 'publish failed', error });
          await this.op.flush();
        }
      });
    },

    openMigrate() {
      this.tab = 'migrate';
      if (!this.sourceText) {
        this.repoReferences().then(() => {
          const all = new Map();
          Object.values(this.raw).forEach((j) => this.sourcesFrom(j).forEach((s) => all.set(`${s.owner}/${s.repo}`, s)));
          this.sourceText = [...all.keys()].join(', ');
        });
      }
    },
    async planAll() {
      this.migrating = true;
      try {
        await this.repoReferences();
        const sources = this.sourceText.split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
          const [owner, repo] = x.split('/');
          return { owner, repo };
        });
        const index = remoteIndex((prefix, opts) => cloudApi.list(prefix, opts));
        const present = new Set();
        const prefixes = new Set();
        for (const json of Object.values(this.raw)) {
          for (const p of referencedRepoPaths(json, sources)) prefixes.add(PREFIX + p.split('/')[0] + '/');
        }
        for (const prefix of prefixes) {
          const map = await index.preload(prefix);
          map.forEach((v, k) => present.add(k));
        }
        const saved = this.op && this.op.state.type === 'migration' ? this.op.state.context.include || {} : {};
        this.migrations = Object.entries(this.raw).map(([name, json]) => {
          const r = planMigration(json, { sources, storagePrefix: PREFIX, gatewayBase: backendUrl, exists: (p) => present.has(p) });
          const include = name in saved ? saved[name] && r.stats.replaced > 0 : r.stats.replaced > 0 && r.stats.missing === 0;
          return { name, ...r, include, open: false };
        }).filter((m) => m.stats.replaced || m.stats.missing || m.stats.alreadyMigrated);
        if (!this.op || this.op.state.type !== 'migration') this.op = markRaw(new Operation({ type: 'migration', title: 'Migrate series images to private storage' }));
        this.op.update({ phase: 'dry run reviewed', context: { sources: this.sourceText, include: Object.fromEntries(this.migrations.map((m) => [m.name, m.include])) }, counts: { series: this.migrations.length, replace: this.migrations.reduce((n, m) => n + m.stats.replaced, 0), missing: this.migrations.reduce((n, m) => n + m.stats.missing, 0) } });
      } catch (e) {
        this.$message.error('Dry run failed: ' + e.message);
      } finally {
        this.migrating = false;
      }
    },
    applyMigration() {
      const files = this.migrations.filter((m) => m.include).map((m) => ({ name: m.name, json: m.json, isNew: false }));
      this.op.update({ phase: 'publishing', context: { ...this.op.state.context, include: Object.fromEntries(this.migrations.map((m) => [m.name, m.include])) } });
      this.$emit('apply', files, `Move images of ${files.length} series to private storage`, async (ok, error) => {
        if (ok) await this.op.finish('done');
        else {
          this.op.update({ status: 'failed', phase: 'publish failed', error });
          await this.op.flush();
        }
      });
    },
  },
};
</script>

<style scoped>
.tabs-row { display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
.drop { border: 2px dashed var(--line, #444); border-radius: 8px; padding: 32px; text-align: center; margin: 12px 0; }
.drop.over { border-color: var(--accent, #5e6ad2); }
.file-btn { display: inline-block; cursor: pointer; margin-right: 8px; }
.field.inline { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.narrow { width: 6em; }
.series-row { border-top: 1px solid var(--line, #333); padding: 8px 0; }
.series-row.review .series-head b::after { content: ' • needs review'; color: var(--warning, #d4a72c); font-weight: 400; }
.series-head { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
.chapters td, .chapters th { padding: 2px 6px; vertical-align: middle; }
tr.review { background: rgba(212, 167, 44, 0.08); }
.bar { width: 100%; height: 10px; }
.excluded, .report { max-height: 240px; overflow: auto; font-size: 12px; }
.is-warning { color: var(--warning, #d4a72c); }
.is-danger { color: var(--danger, #e5484d); }
.resume { border: 1px solid var(--accent, #5e6ad2); border-radius: 6px; padding: 8px; margin-bottom: 8px; }
.mapper-overlay { position: fixed; inset: 0; background: rgba(0,0,0,.6); z-index: 50; overflow: auto; padding: 24px; }
.mapper-box { background: var(--surface, #111); padding: 16px; border-radius: 8px; max-width: 1200px; margin: 0 auto; }
</style>
