<template>
  <div class="section storage">
    <div class="toolbar">
      <button class="btn-cancel" :disabled="!history.length" aria-label="Back" @click="back">←</button>
      <button class="btn-cancel" :disabled="!forward.length" aria-label="Forward" @click="fwd">→</button>
      <nav class="crumbs" aria-label="Folder path">
        <a v-for="(c, i) in crumbs" :key="c.prefix" href="#" @click.prevent="open(c.prefix)">{{ c.label }}<span v-if="i < crumbs.length - 1"> / </span></a>
      </nav>
      <button class="btn-cancel" @click="$emit('close')">Back to series</button>
    </div>

    <div class="toolbar">
      <input class="input search" v-model="query" placeholder="Search" aria-label="Search" @keyup.enter="runSearch">
      <select class="input" v-model="scope" aria-label="Search scope">
        <option value="folder">This folder</option>
        <option value="recursive">This folder and subfolders</option>
        <option value="all">Whole collection</option>
      </select>
      <button v-if="scope !== 'folder'" class="btn-primary" :disabled="!query || searching" @click="runSearch">Search</button>
      <button v-if="searching" class="btn-cancel" @click="cancelSearch">Stop</button>
      <button v-if="searchInfo && !searching" class="btn-cancel" @click="reload">Clear search</button>
      <select class="input" v-model="sort" aria-label="Sort">
        <option value="name">Name</option><option value="size">Size</option><option value="updated">Updated</option>
      </select>
      <label class="btn-cancel file-btn">Upload files<input type="file" multiple accept="image/*,.zip,.cbz,.rar,.cbr,.7z,.cb7,.pdf" hidden @change="uploadPicked($event, false)"></label>
      <label class="btn-cancel file-btn">Upload folder<input type="file" webkitdirectory multiple hidden @change="uploadPicked($event, true)"></label>
      <select class="input" v-model="uploadPolicy" aria-label="When an uploaded file exists">
        <option value="ask">Ask on conflicts</option><option value="skip">Skip existing</option><option value="replace">Replace existing</option><option value="keepBoth">Keep both</option>
      </select>
      <button class="btn-cancel" @click="newFolder">New folder</button>
      <button class="btn-cancel" @click="downloadFolder(prefix)">Download folder (ZIP)</button>
    </div>

    <p v-if="error" class="help is-danger">{{ error }}</p>
    <p v-if="loading" role="status">Loading… {{ files.length }} files</p>
    <p v-if="searchInfo" class="help" role="status">{{ searchInfo }}</p>

    <div v-if="selected.size" class="toolbar selection">
      <b>{{ selected.size }} selected</b>
      <button class="btn-cancel" @click="copyText('url')">Copy gateway URLs</button>
      <button class="btn-cancel" @click="copyText('path')">Copy paths</button>
      <button class="btn-cancel" @click="downloadSelected">Download</button>
      <button class="btn-cancel" @click="startTransfer('copy')">Copy to…</button>
      <button class="btn-cancel" @click="startTransfer('move')">Move to…</button>
      <button class="btn-cancel" :disabled="selected.size !== 1" @click="renameSelected">Rename</button>
      <label class="btn-cancel file-btn" :class="{ disabled: selectedFiles.length !== 1 }">Replace image<input type="file" accept="image/*" hidden :disabled="selectedFiles.length !== 1" @change="replaceSelected"></label>
      <button class="btn-danger" @click="deleteSelected">Delete</button>
      <button class="btn-cancel" @click="selected = new Set()">Clear</button>
    </div>
    <p v-if="progress" role="status">{{ progress }} <button v-if="abort" class="btn-cancel" @click="abort.abort()">Cancel</button></p>

    <ul class="folders">
      <li v-for="f in shownFolders" :key="f" :class="{ sel: selected.has(f) }">
        <input type="checkbox" :checked="selected.has(f)" :aria-label="'Select ' + f" @change="toggle(f, { ctrlKey: true })">
        <a href="#" @click.prevent="open(f)">📁 {{ folderLabel(f) }}</a>
        <span v-if="refsFor(f).length" class="help">used by {{ refsFor(f).slice(0, 3).join(', ') }}</span>
      </li>
    </ul>

    <div ref="scroller" class="grid-scroll" @scroll="onScroll">
      <div :style="{ height: totalHeight + 'px', position: 'relative' }">
        <div class="grid" :style="{ transform: `translateY(${firstRow * ROW_H}px)`, gridTemplateColumns: `repeat(${cols}, 1fr)` }">
          <figure v-for="f in visibleFiles" :key="f.path" :class="{ sel: selected.has(f.path) }" @click="toggle(f.path, $event)" @dblclick="inspect(f)">
            <img v-if="thumbs[thumbKey(f)]" :src="thumbs[thumbKey(f)]" :alt="name(f.path)" draggable="false">
            <div v-else class="ph" :class="{ doc: isDoc(f.path) }">{{ isDoc(f.path) ? docType(f.path) : '' }}</div>
            <figcaption :title="f.path">{{ searchInfo ? f.path.slice(ROOT.length) : name(f.path) }}<br>
              <span class="help">{{ kib(f.size) }}<template v-if="refsFor(f.path).length"> · {{ refsFor(f.path).length }} refs</template></span></figcaption>
          </figure>
        </div>
      </div>
    </div>
    <p v-if="!loading && !searching && !folders.length && !files.length" class="help">{{ searchInfo ? 'Nothing found.' : 'This folder is empty.' }}</p>

    <div v-if="picker" class="modal" role="dialog" aria-modal="true" aria-label="Choose destination">
      <div class="panel">
        <h4>{{ picker.mode === 'move' ? 'Move' : 'Copy' }} {{ picker.count }} item(s) to:</h4>
        <nav class="crumbs">
          <a v-for="c in pickerCrumbs" :key="c.prefix" href="#" @click.prevent="pickerOpen(c.prefix)">{{ c.label }} / </a>
        </nav>
        <ul class="folders single">
          <li v-for="f in picker.folders" :key="f"><a href="#" @click.prevent="pickerOpen(f)">📁 {{ f.slice(picker.prefix.length, -1) }}</a></li>
          <li v-if="!picker.folders.length" class="help">No subfolders</li>
        </ul>
        <div class="field inline">
          <input class="input" v-model="picker.newName" placeholder="New folder name" aria-label="New folder name">
          <button class="btn-cancel" :disabled="!validName(picker.newName)" @click="pickerOpen(picker.prefix + picker.newName + '/')">Create and open</button>
        </div>
        <label>If a file exists
          <select class="input" v-model="picker.policy">
            <option value="ask">Ask</option><option value="skip">Skip</option><option value="replace">Replace</option><option value="keepBoth">Keep both</option>
          </select></label>
        <p class="help">Published chapters keep working after a move: their existing URLs lead to the new location.</p>
        <button class="btn-primary" @click="confirmPicker">{{ picker.mode === 'move' ? 'Move here' : 'Copy here' }}</button>
        <button class="btn-cancel" @click="picker = null">Cancel</button>
      </div>
    </div>

    <div v-if="conflict" class="modal" role="dialog" aria-modal="true" aria-label="File exists">
      <div class="panel">
        <h4>{{ name(conflict.item.to) }} already exists</h4>
        <p class="help">{{ conflict.item.to }}</p>
        <label><input type="checkbox" v-model="conflict.all"> Do this for all remaining conflicts</label>
        <p>
          <button class="btn-cancel" @click="answer('skip')">Skip</button>
          <button class="btn-danger" @click="answer('replace')">Replace</button>
          <button class="btn-primary" @click="answer('keepBoth')">Keep both</button>
        </p>
      </div>
    </div>

    <div v-if="details" class="modal" role="dialog" aria-modal="true" @click.self="closeDetails" @keydown.esc="closeDetails" tabindex="-1">
      <div class="panel wide">
        <img v-if="details.full" :src="details.full" :alt="details.file.path" class="full">
        <p v-else role="status">Loading full image…</p>
        <table class="table"><tbody>
          <tr><td>Path</td><td><code>{{ details.file.path }}</code></td></tr>
          <tr><td>Gateway URL</td><td><code>{{ gatewayUrl(details.file.path) }}</code></td></tr>
          <tr><td>Size</td><td>{{ kib(details.file.size) }}</td></tr>
          <tr><td>Type</td><td>{{ details.file.contentType }}</td></tr>
          <tr><td>MD5</td><td>{{ details.file.md5 }}</td></tr>
          <tr><td>Generation</td><td>{{ details.file.generation }}</td></tr>
          <tr><td>Updated</td><td>{{ details.file.updated }}</td></tr>
          <tr><td>Earlier paths (still served)</td><td><div v-for="a in details.aliases" :key="a"><code>{{ a }}</code></div><span v-if="!details.aliases.length">none</span></td></tr>
          <tr><td>Used by</td><td><div v-for="r in details.refs" :key="r">{{ r }}</div><span v-if="!details.refs.length">no loaded series</span></td></tr>
          <template v-if="details.isDocument">
            <tr><td>Document</td><td>
              <template v-if="details.doc">
                <code>{{ details.doc.id }}</code> · {{ details.doc.format ? details.doc.format.toUpperCase() : '' }} · {{ details.doc.status }}{{ details.doc.status === 'ready' ? ' · ' + details.doc.pageCount + ' pages' : '' }}
                <div v-if="details.doc.error" class="help">{{ details.doc.error }}</div>
                <div v-for="w in details.doc.warnings" :key="w" class="help">{{ w }}</div>
                <div v-if="details.doc.skipped && details.doc.skipped.length" class="help">{{ details.doc.skipped.length }} entries skipped: {{ details.doc.skipped.slice(0, 5).map((x) => x.name + ' (' + x.reason + ')').join(', ') }}</div>
                <div class="help">Page URL: <code>{{ docPageUrl(details.doc.id, 1) }}</code></div>
              </template>
              <span v-else>not indexed</span>
            </td></tr>
          </template>
        </tbody></table>
        <p v-if="details.isDocument">
          <button class="btn-primary" @click="indexDetails(false)">{{ details.doc ? 'Reindex' : 'Index document' }}</button>
          <button v-if="details.doc" class="btn-cancel" @click="clearDocCache">Clear generated pages</button>
          <button v-if="details.doc" class="btn-cancel" @click="downloadOriginal">Download original</button>
        </p>
        <div v-if="details.docThumbs && details.docThumbs.length" class="doc-pages">
          <img v-for="(u, i) in details.docThumbs" :key="i" :src="u" :alt="'Page ' + (i + 1)">
        </div>
        <button class="btn-cancel" @click="closeDetails">Close</button>
      </div>
    </div>
  </div>
</template>

<script>
import { markRaw } from 'vue';
import { cloudApi, gatewayUrl, backendUrl, documentPageUrl, documentPagePreview } from '@/cloud/api';
import { naturalCompare } from '@/collection/detect';
import { objectPathFromGatewayUrl, documentIdFromUrl } from '@/collection/migrate';
import { UploadQueue, remoteIndex, STATUS } from '@/cloud/uploader';
import { ThumbLoader } from '@/cloud/thumbs';
import { runTransfer, planTransfer, keepBothPath } from '@/cloud/transfer';
import { downloadZip, zipSink } from '@/cloud/zipDownload';
import { Operation } from '@/cloud/operations';
import { account, updateSettings } from '@/cloud/settings';

const ROOT = 'manga/';
const ROW_H = 200;
const COL_W = 140;
const IMAGE_RE = /\.(jpe?g|png|gif|webp|avif|bmp)$/i;
const DOC_RE = /\.(zip|cbz|rar|cbr|7z|cb7|pdf)$/i;

export default {
  name: 'StorageBrowser',
  props: { series: { type: Array, default: () => [] }, startPrefix: { type: String, default: '' } },
  emits: ['close'],
  data() {
    const prefs = (account.settings && account.settings.storage) || {};
    return {
      ROOT,
      ROW_H,
      prefix: this.startPrefix || prefs.lastPrefix || ROOT,
      history: [],
      forward: [],
      folders: [],
      files: [],
      loading: false,
      error: '',
      query: '',
      scope: prefs.scope || 'folder',
      searching: false,
      searchInfo: '',
      searchAbort: null,
      sort: prefs.sort || 'name',
      uploadPolicy: prefs.uploadPolicy || 'ask',
      selected: new Set(),
      thumbs: {},
      scrollTop: 0,
      viewH: 600,
      width: 800,
      progress: '',
      abort: null,
      picker: null,
      conflict: null,
      details: null,
      epoch: 0,
    };
  },
  computed: {
    crumbs() {
      return this.crumbsOf(this.prefix);
    },
    pickerCrumbs() {
      return this.picker ? this.crumbsOf(this.picker.prefix) : [];
    },
    references() {
      const map = new Map();
      const add = (url, label) => {
        const doc = documentIdFromUrl(backendUrl, url);
        const p = doc ? `doc:${doc.id}` : objectPathFromGatewayUrl(backendUrl, url);
        if (!p) return;
        if (!map.has(p)) map.set(p, []);
        map.get(p).push(label);
      };
      for (const s of this.series) {
        const data = s.data || {};
        if (data.cover) add(data.cover, `${s.name} cover`);
        for (const [key, ch] of Object.entries(data.chapters || {})) {
          for (const pages of Object.values((ch && ch.groups) || {})) if (Array.isArray(pages)) pages.forEach((u) => add(u, `${s.name} ch ${key}`));
        }
      }
      return markRaw(map);
    },
    shownFolders() {
      const q = this.scope === 'folder' ? this.query.toLowerCase() : '';
      return this.folders.filter((f) => this.folderLabel(f).toLowerCase().includes(q)).sort(naturalCompare);
    },
    shownFiles() {
      const q = this.scope === 'folder' ? this.query.toLowerCase() : '';
      const by = { name: (a, b) => naturalCompare(a.path, b.path), size: (a, b) => b.size - a.size, updated: (a, b) => String(b.updated).localeCompare(String(a.updated)) };
      const list = q ? this.files.filter((f) => this.name(f.path).toLowerCase().includes(q)) : this.files.slice();
      return list.sort(by[this.sort]);
    },
    selectedFiles() {
      return this.files.filter((f) => this.selected.has(f.path));
    },
    cols() {
      return Math.max(1, Math.floor(this.width / COL_W));
    },
    totalHeight() {
      return Math.ceil(this.shownFiles.length / this.cols) * ROW_H;
    },
    firstRow() {
      return Math.max(0, Math.floor(this.scrollTop / ROW_H) - 1);
    },
    // Only the rows in view (plus one either side) are rendered.
    visibleFiles() {
      const rows = Math.ceil(this.viewH / ROW_H) + 2;
      return this.shownFiles.slice(this.firstRow * this.cols, (this.firstRow + rows) * this.cols);
    },
  },
  watch: {
    visibleFiles(list) {
      this.loader.retain(list.map((f) => this.thumbKey(f)));
      for (const f of list) {
        if (DOC_RE.test(f.path)) continue; // documents show a type badge; pages are previewed on demand
        const key = this.thumbKey(f);
        if (this.thumbs[key]) continue;
        const epoch = this.epoch;
        const ready = this.loader.want(f, (url) => {
          if (epoch === this.epoch) this.thumbs = { ...this.thumbs, [key]: url };
        });
        if (ready) this.thumbs = { ...this.thumbs, [key]: ready };
      }
    },
    sort(v) { updateSettings({ storage: { sort: v } }); },
    scope(v) { updateSettings({ storage: { scope: v } }); },
    uploadPolicy(v) { updateSettings({ storage: { uploadPolicy: v } }); },
  },
  created() {
    this.loader = markRaw(new ThumbLoader({ sign: (paths) => cloudApi.sign(paths) }));
  },
  mounted() {
    this.measure();
    window.addEventListener('resize', this.measure);
    this.open(this.prefix, false);
  },
  beforeUnmount() {
    window.removeEventListener('resize', this.measure);
    this.loader.destroy();
    this.cancelSearch();
    if (this.abort) this.abort.abort();
    if (this.details && this.details.full) URL.revokeObjectURL(this.details.full);
  },
  methods: {
    gatewayUrl,
    name: (p) => p.replace(/\/$/, '').split('/').pop(),
    kib: (b) => (b / 1024).toFixed(0) + ' KiB',
    thumbKey(f) {
      return this.loader.key(f);
    },
    validName: (n) => !!n && !/[\\/]/.test(n) && !n.startsWith('.') && n.trim() === n,
    crumbsOf(prefix) {
      const parts = prefix.split('/').filter(Boolean);
      return parts.map((p, i) => ({ label: p, prefix: parts.slice(0, i + 1).join('/') + '/' }));
    },
    folderLabel(f) {
      return f.startsWith(this.prefix) && !this.searchInfo ? f.slice(this.prefix.length, -1) : f.slice(ROOT.length, -1);
    },
    measure() {
      const el = this.$refs.scroller;
      if (!el) return;
      this.viewH = el.clientHeight || 600;
      this.width = el.clientWidth || 800;
    },
    onScroll(e) {
      this.scrollTop = e.target.scrollTop;
    },
    refsFor(path) {
      if (!path.endsWith('/')) return [...new Set(this.references.get(path) || [])];
      const out = new Set();
      for (const [p, labels] of this.references) if (p.startsWith(path)) labels.forEach((l) => out.add(l.replace(/ ch .*$/, '')));
      return [...out];
    },
    parentOf(path) {
      const trimmed = path.replace(/\/$/, '');
      return trimmed.slice(0, trimmed.lastIndexOf('/') + 1);
    },

    async open(prefix, record = true) {
      if (record && prefix !== this.prefix) {
        this.history.push(this.prefix);
        this.forward = [];
      }
      this.prefix = prefix;
      updateSettings({ storage: { lastPrefix: prefix } });
      await this.reload();
    },
    back() {
      this.forward.push(this.prefix);
      this.open(this.history.pop(), false);
    },
    fwd() {
      this.history.push(this.prefix);
      this.open(this.forward.pop(), false);
    },
    // Loads every page of the folder so filtering and sorting see all files.
    // A newer navigation bumps `epoch`; older responses are then ignored.
    async reload() {
      const epoch = ++this.epoch;
      this.loader.reset();
      this.cancelSearch();
      Object.assign(this, { folders: [], files: [], selected: new Set(), thumbs: {}, error: '', searchInfo: '', loading: true, scrollTop: 0 });
      if (this.$refs.scroller) this.$refs.scroller.scrollTop = 0;
      let pageToken;
      try {
        do {
          const page = await cloudApi.list(this.prefix, { pageToken, limit: 1000 });
          if (epoch !== this.epoch) return;
          this.folders.push(...page.folders);
          this.files.push(...page.files);
          pageToken = page.nextPageToken;
        } while (pageToken);
      } catch (e) {
        if (epoch === this.epoch) this.error = e.message;
      } finally {
        if (epoch === this.epoch) this.loading = false;
        this.$nextTick(this.measure);
      }
    },
    cancelSearch() {
      if (this.searchAbort) this.searchAbort.abort();
      this.searchAbort = null;
      this.searching = false;
    },
    // The server scans in bounded pages; every page is followed, so results
    // are complete unless stopped, and then the summary says so.
    async runSearch() {
      if (this.scope === 'folder' || !this.query) return;
      this.cancelSearch();
      const controller = new AbortController();
      this.searchAbort = controller;
      const epoch = ++this.epoch;
      this.loader.reset();
      Object.assign(this, { files: [], folders: [], thumbs: {}, searching: true, selected: new Set(), searchInfo: 'Searching…' });
      const base = this.scope === 'all' ? ROOT : this.prefix;
      let token;
      let scanned = 0;
      try {
        do {
          const r = await cloudApi.search(base, this.query, token, { signal: controller.signal });
          if (epoch !== this.epoch) return;
          this.files.push(...r.files);
          this.folders.push(...r.folders.filter((f) => !this.folders.includes(f)));
          scanned += r.scanned;
          token = r.nextPageToken;
          this.searchInfo = `${this.files.length} files and ${this.folders.length} folders found · ${scanned} objects checked${token ? '…' : ''}`;
        } while (token);
      } catch (e) {
        if (epoch === this.epoch) this.searchInfo += controller.signal.aborted ? ' — stopped, results are incomplete' : '';
        if (!controller.signal.aborted) this.error = e.message;
      } finally {
        if (epoch === this.epoch) this.searching = false;
      }
    },

    toggle(path, e) {
      const next = new Set(e.ctrlKey || e.metaKey || e.shiftKey ? this.selected : []);
      next.has(path) ? next.delete(path) : next.add(path);
      this.selected = next;
    },
    async copyText(kind) {
      const paths = [...this.selected];
      await navigator.clipboard.writeText(paths.map((p) => (kind === 'url' ? gatewayUrl(p) : p.slice(ROOT.length))).join('\n'));
      this.$message.success('Copied');
    },
    isDoc(p) {
      return DOC_RE.test(p);
    },
    docType(p) {
      const m = DOC_RE.exec(p);
      return m ? m[1].toUpperCase() : '';
    },
    docPageUrl(id, n) {
      return documentPageUrl(id, n);
    },
    async inspect(file) {
      this.closeDetails();
      const isDocument = DOC_RE.test(file.path);
      const details = { file, full: null, aliases: [], refs: this.refsFor(file.path), isDocument, doc: null, docThumbs: [] };
      this.details = details;
      if (isDocument) {
        const found = await cloudApi.documents({ path: file.path }).catch(() => ({ documents: [] }));
        if (this.details !== details) return;
        details.doc = found.documents[0] || null;
        if (details.doc) {
          details.refs = [...new Set([...details.refs, ...(this.references.get(`doc:${details.doc.id}`) || [])])];
          this.loadDocPreviews(details);
        }
        return;
      }
      const [{ urls }, info] = await Promise.all([cloudApi.sign([file.path]), cloudApi.aliases(file.path).catch(() => ({ aliases: [] }))]);
      if (this.details !== details) return;
      details.aliases = info.aliases;
      // References made through earlier paths still reach this image.
      details.refs = [...new Set([...details.refs, ...info.aliases.flatMap((a) => this.refsFor(a))])];
      const blob = await (await fetch(urls[file.path])).blob();
      if (this.details === details) details.full = URL.createObjectURL(blob);
    },
    // First pages only, one at a time; stops when the dialog closes.
    async loadDocPreviews(details) {
      if (!details.doc || details.doc.status !== 'ready') return;
      for (let n = 1; n <= Math.min(6, details.doc.pageCount); n++) {
        if (this.details !== details) return;
        try {
          const url = URL.createObjectURL(await documentPagePreview(details.doc.id, n));
          if (this.details !== details) return URL.revokeObjectURL(url);
          details.docThumbs.push(url);
        } catch (e) {
          return;
        }
      }
    },
    async indexDetails() {
      const d = this.details;
      try {
        d.doc = d.doc ? await cloudApi.reindexDocument(d.doc.id) : await cloudApi.indexDocument(d.file.path);
        this.$message.success(`${d.doc.pageCount} pages indexed`);
        this.loadDocPreviews(d);
      } catch (e) {
        const changes = e.status === 409 && d.doc && e.data && e.data.changes;
        if (!changes) return this.$message.error(e.message);
        // Preview exactly which published pages would show something else.
        const label = { removed: 'removed', different: 'different image', unverified: 'cannot be compared' };
        const list = changes.pages.slice(0, 12).map((p) => `page ${p.n}: ${label[p.change]}${p.now ? ` (${p.was} → ${p.now})` : ` (${p.was})`}`).join('\n');
        const more = changes.pages.length > 12 ? `\n…and ${changes.pages.length - 12} more` : '';
        const ok = await this.$confirm({
          title: 'Replace published pages?',
          content: `${e.message}.\nNow ${changes.oldPageCount} pages, new file ${changes.newPageCount}.\n${list}${more}\nEveryone reading these URLs will see the new content.`,
          positiveText: 'Replace pages',
          type: 'warning',
        });
        if (ok) {
          d.doc = await cloudApi.reindexDocument(d.doc.id, { confirmChanges: true });
          this.$message.success(`${d.doc.pageCount} pages indexed`);
          this.loadDocPreviews(d);
        }
      }
    },
    async clearDocCache() {
      const r = await cloudApi.clearDocumentCache(this.details.doc.id);
      this.$message.success(`Generated pages cleared (${r.removed} stored)`);
    },
    async downloadOriginal() {
      const { url } = await cloudApi.originalDocument(this.details.doc.id);
      const a = document.createElement('a');
      a.href = url;
      a.rel = 'noopener';
      a.click();
    },
    closeDetails() {
      if (this.details && this.details.docThumbs) this.details.docThumbs.forEach((u) => URL.revokeObjectURL(u));
      if (this.details && this.details.full) URL.revokeObjectURL(this.details.full);
      this.details = null;
    },

    async listAll(prefix) {
      const out = [];
      let pageToken;
      do {
        const page = await cloudApi.list(prefix, { recursive: '1', limit: 1000, pageToken });
        out.push(...page.files);
        pageToken = page.nextPageToken;
      } while (pageToken);
      return out;
    },
    // Selected files plus every file inside selected folders, each with the
    // folder it is relative to, so structure is kept on copy, move and download.
    async expandSelection() {
      const groups = [];
      for (const f of this.files.filter((x) => this.selected.has(x.path))) groups.push({ root: this.parentOf(f.path), files: [f] });
      for (const folder of [...this.selected].filter((p) => p.endsWith('/'))) {
        groups.push({ root: this.parentOf(folder), files: await this.listAll(folder) });
      }
      return groups;
    },

    async startTransfer(mode) {
      this.picker = { mode, prefix: this.prefix, folders: [], newName: '', policy: 'ask', count: this.selected.size };
      await this.pickerOpen(this.prefix);
    },
    async pickerOpen(prefix) {
      this.picker.prefix = prefix;
      this.picker.newName = '';
      const page = await cloudApi.list(prefix, { limit: 1000 });
      if (this.picker) this.picker.folders = page.folders.sort(naturalCompare);
    },
    ask(item) {
      return new Promise((resolve) => { this.conflict = { item, all: false, resolve }; });
    },
    answer(choice) {
      const c = this.conflict;
      this.conflict = null;
      c.resolve({ choice, all: c.all });
    },
    async confirmPicker() {
      const { mode, prefix: dest, policy } = this.picker;
      this.picker = null;
      const groups = await this.expandSelection();
      const items = groups.flatMap((g) => planTransfer(g.files, g.root, dest));
      if ([...this.selected].some((p) => p.endsWith('/') && dest.startsWith(p))) return this.$message.error('A folder cannot be moved or copied into itself');
      await this.runOperation(`${mode === 'move' ? 'Move' : 'Copy'} ${items.length} files to ${dest}`, mode, { dest, policy }, items, policy);
    },
    // Runs a transfer and checkpoints what is left, so it can be resumed from
    // Operations after a refresh or a failure.
    async runOperation(title, mode, context, items, policy) {
      const op = new Operation({ type: mode, title, context });
      const remaining = (s) => s.pending.concat(s.failed).map(({ from, to, generation }) => ({ from, to, generation }));
      op.update({ items: items.map(({ from, to, generation }) => ({ from, to, generation })), counts: { total: items.length } });
      this.abort = new AbortController();
      const state = await runTransfer({
        items,
        mode,
        policy,
        api: cloudApi,
        ask: (item) => this.ask(item),
        signal: this.abort.signal,
        onProgress: (s) => { this.progress = `${title}: ${s.done.length + s.skipped.length}/${items.length}${s.failed.length ? `, ${s.failed.length} failed` : ''}`; },
        checkpoint: (s) => op.update({
          items: remaining(s),
          failed: s.failed.map((i) => ({ path: i.from, to: i.to, error: i.error })),
          counts: { total: items.length, done: s.done.length, skipped: s.skipped.length, failed: s.failed.length },
        }),
      });
      this.abort = null;
      await op.finish(state.failed.length || state.pending.length ? 'failed' : 'done');
      this.progress = state.failed.length || state.pending.length ? `${state.failed.length + state.pending.length} not finished — resume from Operations` : '';
      if (state.failed.length) this.$message.error(state.failed.slice(0, 3).map((i) => `${i.from}: ${i.error}`).join('\n'));
      this.reload();
    },
    async renameSelected() {
      const [path] = [...this.selected];
      const current = this.name(path);
      const next = await this.$prompt({ title: `Rename ${current}`, defaultValue: current });
      if (!next || next === current) return;
      if (!this.validName(next)) return this.$message.error('Names cannot contain / or \\ or start with a dot');
      const parent = this.parentOf(path);
      if (!path.endsWith('/')) {
        const f = this.files.find((x) => x.path === path) || {};
        return this.runOperation(`Rename ${current}`, 'move', {}, [{ from: path, to: parent + next, generation: f.generation }], 'ask');
      }
      const files = await this.listAll(path);
      await this.runOperation(`Rename folder ${current}`, 'move', {}, planTransfer(files, path, `${parent}${next}/`), 'ask');
      await cloudApi.createFolder(`${parent}${next}`).catch(() => {});
    },
    async replaceSelected(e) {
      const [file] = e.target.files;
      e.target.value = '';
      const target = this.selectedFiles[0];
      if (!file || !target) return;
      if (!(await this.$confirm({ title: 'Replace this image?', content: `${target.path} will show the new image everywhere it is published.`, positiveText: 'Replace', type: 'warning' }))) return;
      const queue = new UploadQueue({ api: cloudApi, remote: async () => ({ md5: target.md5, generation: target.generation }), conflictPolicy: 'replace' });
      queue.add([{ path: target.path, file, size: file.size }]);
      const stats = await queue.run();
      if (stats.failed) this.$message.error(queue.tasks[0].error);
      else this.$message.success(stats.skipped ? 'That image is identical; nothing changed' : 'Replaced');
      this.reload();
    },
    async deleteSelected() {
      const files = (await this.expandSelection()).flatMap((g) => g.files);
      const markers = [...this.selected].filter((p) => p.endsWith('/'));
      const used = files.filter((f) => this.refsFor(f.path).length);
      const content = `${files.length} files will be deleted permanently. This cannot be undone.` + (used.length ? ` ${used.length} are used by published series (${[...new Set(used.flatMap((f) => this.refsFor(f.path)))].slice(0, 4).join(', ')}); those pages will stop loading.` : '');
      if (!(await this.$confirm({ title: `Delete ${files.length} files?`, content, positiveText: 'Delete', type: 'error' }))) return;
      const op = new Operation({ type: 'delete', title: `Delete ${files.length} files`, context: {} });
      op.update({ items: files.map((f) => ({ from: f.path, generation: f.generation })) });
      let done = 0;
      const failed = [];
      const aliased = [];
      for (const [i, f] of files.entries()) {
        try {
          await cloudApi.remove(f.path, f.generation);
          done++;
        } catch (e) {
          if (e.status === 409 && /earlier path/.test(e.message)) aliased.push(f);
          else if (e.status !== 404) failed.push({ path: f.path, error: e.message });
        }
        this.progress = `Deleting ${i + 1}/${files.length}`;
        op.update({ items: files.slice(i + 1).concat(aliased).map((x) => ({ from: x.path, generation: x.generation })), failed, counts: { done } });
      }
      if (aliased.length && (await this.$confirm({ title: `${aliased.length} images are still reached through earlier paths`, content: 'Published chapters that use their earlier paths will stop loading. Delete them anyway?', positiveText: 'Delete', type: 'error' }))) {
        for (const f of aliased) await cloudApi.remove(f.path, f.generation, true).then(() => done++, (e) => failed.push({ path: f.path, error: e.message }));
      }
      for (const m of markers) await cloudApi.remove(`${m}.facaccimo-folder`).catch(() => {});
      await op.finish(failed.length ? 'failed' : 'done');
      this.progress = failed.length ? `${failed.length} could not be deleted (changed since listing)` : '';
      this.reload();
    },
    async newFolder() {
      const name = await this.$prompt({ title: 'New folder', defaultValue: '' });
      if (!name) return;
      if (!this.validName(name)) return this.$message.error('Names cannot contain / or \\ or start with a dot');
      await cloudApi.createFolder(this.prefix + name);
      this.reload();
    },

    async uploadPicked(e, isFolder) {
      const picked = [...e.target.files];
      e.target.value = '';
      const items = picked
        .map((f) => ({ path: this.prefix + (isFolder ? f.webkitRelativePath : f.name), file: f, size: f.size }))
        .filter((i) => !i.path.split('/').some((seg) => seg.startsWith('.') || /^(thumbs\.db|desktop\.ini)$/i.test(seg)) && (IMAGE_RE.test(i.path) || DOC_RE.test(i.path)));
      const ignored = picked.length - items.length;
      const index = remoteIndex((prefix, opts) => cloudApi.list(prefix, opts));
      const queue = new UploadQueue({
        api: cloudApi,
        remote: (p) => index.lookup(p),
        conflictPolicy: this.uploadPolicy === 'keepBoth' ? 'ask' : this.uploadPolicy,
        onChange: (s) => { this.progress = `Uploading ${s.done + s.skipped}/${s.total}${s.failed ? `, ${s.failed} failed` : ''}`; },
      });
      queue.add(items);
      await queue.run();
      let standing = this.uploadPolicy === 'keepBoth' ? 'keepBoth' : null;
      const conflicts = queue.tasks.filter((t) => t.status === STATUS.CONFLICT);
      for (const t of conflicts) {
        let choice = standing;
        if (!choice) {
          const a = await this.ask({ to: t.path });
          choice = a.choice;
          if (a.all) standing = choice;
        }
        if (choice === 'keepBoth') {
          const taken = new Set(queue.tasks.map((x) => x.path));
          const stored = await index.preload(t.path.split('/').slice(0, 2).join('/') + '/');
          queue.add([{ path: keepBothPath(t.path, (p) => taken.has(p) || stored.has(p)), file: t.file, size: t.size }]);
          queue.resolve(t, 'skip');
        } else queue.resolve(t, choice);
      }
      if (conflicts.length) await queue.run();
      const failed = queue.tasks.filter((t) => t.status === STATUS.FAILED);
      this.progress = (failed.length ? `${failed.length} uploads failed. ` : '') + (ignored ? `${ignored} non-image or system files were not uploaded.` : '');
      this.reload();
    },

    async downloadSelected() {
      const groups = await this.expandSelection();
      const files = groups.flatMap((g) => g.files);
      if (files.length === 1 && groups.length === 1) {
        const { urls } = await cloudApi.sign([files[0].path]);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(await (await fetch(urls[files[0].path])).blob());
        a.download = this.name(files[0].path);
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        return;
      }
      await this.zip(files, this.prefix, `${this.name(this.prefix) || 'manga'}-selection.zip`);
    },
    async downloadFolder(prefix) {
      const files = await this.listAll(prefix);
      if (!files.length) return this.$message.warning('Nothing to download');
      await this.zip(files, this.parentOf(prefix), `${this.name(prefix)}.zip`);
    },
    async zip(files, root, fileName) {
      const total = files.reduce((n, f) => n + f.size, 0);
      const inside = files.filter((f) => f.path.startsWith(root));
      this.abort = new AbortController();
      try {
        const sink = await zipSink(fileName, total);
        await downloadZip({
          files: inside.map((f) => ({ path: f.path, size: f.size })),
          root,
          sink,
          sign: (paths) => cloudApi.sign(paths),
          signal: this.abort.signal,
          onProgress: (p) => { this.progress = `Downloading ${p.files}/${p.total} (${(p.bytes / 1024 ** 2).toFixed(0)} of ${(total / 1024 ** 2).toFixed(0)} MiB)`; },
        });
        this.progress = `Downloaded ${inside.length} files`;
      } catch (e) {
        this.progress = '';
        if (e.name !== 'AbortError' && !/cancel/i.test(e.message)) this.$message.error(e.message);
      } finally {
        this.abort = null;
      }
    },
  },
};
</script>

<style scoped>
.toolbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 8px; }
.crumbs { flex: 1; min-width: 200px; }
.search { max-width: 220px; }
.file-btn { cursor: pointer; }
.file-btn.disabled { opacity: 0.5; pointer-events: none; }
.folders { list-style: none; padding: 0; columns: 2; max-height: 30vh; overflow: auto; }
.folders.single { columns: 1; }
.folders li.sel { font-weight: 600; }
.grid-scroll { height: 65vh; overflow-y: auto; }
.grid { display: grid; gap: 10px; }
figure { margin: 0; cursor: pointer; border: 2px solid transparent; border-radius: 6px; padding: 4px; height: 186px; overflow: hidden; }
figure.sel { border-color: var(--accent, #5e6ad2); }
figure img, .ph { width: 100%; height: 140px; object-fit: contain; background: rgba(127, 127, 127, 0.1); }
figcaption { font-size: 11px; word-break: break-all; }
.modal { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.75); display: flex; align-items: center; justify-content: center; z-index: 50; }
.panel { background: var(--bg-1, #1b1b1f); padding: 16px; border-radius: 8px; max-width: 560px; width: 92vw; max-height: 90vh; overflow: auto; }
.panel.wide { max-width: 1000px; }
.full { max-width: 100%; max-height: 60vh; display: block; margin: 0 auto 8px; }
.field.inline { display: flex; gap: 8px; margin: 8px 0; }
.doc-pages { display: flex; gap: 6px; overflow-x: auto; }
.doc-pages img { height: 140px; }
.ph.doc { display: flex; align-items: center; justify-content: center; font-weight: 700; letter-spacing: .05em; }
</style>
