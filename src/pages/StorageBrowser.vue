<template>
  <div class="section storage">
    <div class="toolbar">
      <nav class="crumbs" aria-label="Folder path">
        <a v-for="(c, i) in crumbs" :key="c.prefix" href="#" @click.prevent="open(c.prefix)">{{ c.label }}<span v-if="i < crumbs.length - 1"> / </span></a>
      </nav>
      <input class="input search" v-model="filter" placeholder="Filter this folder" aria-label="Filter this folder">
      <select class="input" v-model="sort" aria-label="Sort">
        <option value="name">Name</option><option value="size">Size</option><option value="updated">Updated</option>
      </select>
      <label class="btn-cancel file-btn">Upload here<input type="file" multiple accept="image/*" hidden @change="uploadHere"></label>
      <button class="btn-cancel" @click="newFolder">New folder</button>
      <button class="btn-cancel" @click="$emit('close')">Back</button>
    </div>
    <p v-if="error" class="help is-danger">{{ error }}</p>
    <p v-if="loading" role="status">Loading…</p>

    <div v-if="selected.size" class="toolbar selection">
      <b>{{ selected.size }} selected</b>
      <button class="btn-cancel" @click="copyUrls">Copy gateway URLs</button>
      <button class="btn-cancel" @click="downloadSelected">Download</button>
      <button class="btn-cancel" :disabled="selected.size !== 1" @click="renameSelected">Rename / move</button>
      <button class="btn-danger" @click="deleteSelected">Delete</button>
    </div>
    <p v-if="progress" role="status">{{ progress }}</p>

    <ul class="folders">
      <li v-for="f in shownFolders" :key="f">
        <a href="#" @click.prevent="open(f)">📁 {{ f.slice(prefix.length, -1) }}</a>
        <button class="link" @click="renameFolder(f)">rename</button>
        <button class="link danger" @click="deleteFolder(f)">delete</button>
        <span v-if="refsFor(f).length" class="help">used by {{ refsFor(f).slice(0, 3).join(', ') }}</span>
      </li>
    </ul>

    <div class="grid">
      <figure v-for="f in shownFiles" :key="f.path" :class="{ sel: selected.has(f.path) }" @click="toggle(f.path, $event)">
        <img v-if="thumbs[f.path]" :src="thumbs[f.path]" loading="lazy" :alt="name(f.path)" @dblclick.stop="preview = f">
        <div v-else class="ph"></div>
        <figcaption :title="f.path">{{ name(f.path) }}<br><span class="help">{{ kib(f.size) }}</span>
          <span v-if="refsFor(f.path).length" class="help"> · {{ refsFor(f.path).length }} refs</span></figcaption>
      </figure>
    </div>
    <p v-if="nextPageToken"><button class="btn-cancel" @click="more">Load more</button></p>
    <p v-if="!loading && !folders.length && !files.length" class="help">This folder is empty.</p>

    <div v-if="preview" class="modal" role="dialog" aria-modal="true" @click="preview = null" @keydown.esc="preview = null" tabindex="-1">
      <img :src="thumbs[preview.path]" :alt="preview.path">
      <p class="help">{{ preview.path }} · {{ kib(preview.size) }} · {{ preview.contentType }} · md5 {{ preview.md5 }} · gen {{ preview.generation }}</p>
      <p class="help" v-for="r in refsFor(preview.path)" :key="r">Used by {{ r }}</p>
    </div>
  </div>
</template>

<script>
import { markRaw } from 'vue';
import { cloudApi, gatewayUrl, backendUrl } from '@/cloud/api';
import { naturalCompare } from '@/collection/detect';
import { objectPathFromGatewayUrl } from '@/collection/migrate';
import { UploadQueue, remoteIndex, STATUS } from '@/cloud/uploader';

const ROOT = 'manga/';

export default {
  name: 'StorageBrowser',
  props: { series: { type: Array, default: () => [] }, startPrefix: { type: String, default: ROOT } },
  emits: ['close'],
  data() {
    return { prefix: this.startPrefix, folders: [], files: [], nextPageToken: null, loading: false, error: '', filter: '', sort: 'name', selected: new Set(), thumbs: {}, preview: null, progress: '' };
  },
  computed: {
    crumbs() {
      const parts = this.prefix.split('/').filter(Boolean);
      return parts.map((p, i) => ({ label: p, prefix: parts.slice(0, i + 1).join('/') + '/' }));
    },
    // object path -> ["Series.json ch 3", ...], built from the loaded series JSON.
    references() {
      const map = new Map();
      for (const s of this.series) {
        const chapters = (s.data && s.data.chapters) || {};
        const add = (url, label) => {
          const p = objectPathFromGatewayUrl(backendUrl, url);
          if (!p) return;
          if (!map.has(p)) map.set(p, []);
          map.get(p).push(label);
        };
        if (s.data && s.data.cover) add(s.data.cover, `${s.name} cover`);
        for (const [key, ch] of Object.entries(chapters)) {
          for (const pages of Object.values((ch && ch.groups) || {})) if (Array.isArray(pages)) pages.forEach((u) => add(u, `${s.name} ch ${key}`));
        }
      }
      return markRaw(map);
    },
    shownFolders() {
      const q = this.filter.toLowerCase();
      return this.folders.filter((f) => f.toLowerCase().includes(q)).sort(naturalCompare);
    },
    shownFiles() {
      const q = this.filter.toLowerCase();
      const by = { name: (a, b) => naturalCompare(a.path, b.path), size: (a, b) => b.size - a.size, updated: (a, b) => String(b.updated).localeCompare(String(a.updated)) };
      return this.files.filter((f) => f.path.toLowerCase().includes(q)).sort(by[this.sort]);
    },
  },
  mounted() {
    this.open(this.prefix);
  },
  methods: {
    name: (p) => p.split('/').pop(),
    kib: (b) => (b / 1024).toFixed(0) + ' KiB',
    refsFor(path) {
      if (!path.endsWith('/')) return [...new Set(this.references.get(path) || [])];
      const out = new Set();
      for (const [p, labels] of this.references) if (p.startsWith(path)) labels.forEach((l) => out.add(l.replace(/ ch .*$/, '')));
      return [...out];
    },
    async open(prefix) {
      this.prefix = prefix;
      this.folders = [];
      this.files = [];
      this.selected = new Set();
      this.thumbs = {};
      this.nextPageToken = null;
      await this.more();
    },
    async more() {
      this.loading = true;
      this.error = '';
      try {
        const page = await cloudApi.list(this.prefix, { pageToken: this.nextPageToken || undefined, limit: 200 });
        this.folders.push(...page.folders);
        this.files.push(...page.files);
        this.nextPageToken = page.nextPageToken;
        await this.loadThumbs(page.files.map((f) => f.path));
      } catch (e) {
        this.error = e.message;
      } finally {
        this.loading = false;
      }
    },
    // Signed URLs show the stored image itself; no thumbnails are generated or stored.
    async loadThumbs(paths) {
      for (let i = 0; i < paths.length; i += 200) {
        const { urls } = await cloudApi.sign(paths.slice(i, i + 200));
        this.thumbs = { ...this.thumbs, ...urls };
      }
    },
    toggle(path, e) {
      const next = new Set(e.ctrlKey || e.metaKey || e.shiftKey ? this.selected : []);
      next.has(path) ? next.delete(path) : next.add(path);
      this.selected = next;
    },
    async copyUrls() {
      await navigator.clipboard.writeText([...this.selected].map((p) => gatewayUrl(p)).join('\n'));
      this.$message.success('Copied');
    },
    async downloadSelected() {
      const { urls } = await cloudApi.sign([...this.selected]);
      for (const [path, url] of Object.entries(urls)) {
        const blob = await (await fetch(url)).blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = this.name(path);
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }
    },
    async confirmShared(paths) {
      const used = paths.flatMap((p) => this.refsFor(p));
      if (!used.length) return true;
      return this.$confirm({
        title: 'Images are still referenced',
        content: `Published series use these images (${[...new Set(used)].slice(0, 5).join(', ')}…). Their pages will break. Continue anyway?`,
        positiveText: 'Continue',
        type: 'warning',
      });
    },
    async deleteSelected() {
      const files = this.files.filter((f) => this.selected.has(f.path));
      if (!(await this.confirmShared(files.map((f) => f.path)))) return;
      if (!(await this.$confirm({ title: `Delete ${files.length} files?`, content: 'This cannot be undone.', positiveText: 'Delete', type: 'error' }))) return;
      await this.runBatch(files, 'Deleting', (f) => cloudApi.remove(f.path, f.generation));
      this.open(this.prefix);
    },
    async renameSelected() {
      const [path] = [...this.selected];
      const to = window.prompt('New path (inside manga/):', path);
      if (!to || to === path) return;
      if (!(await this.confirmShared([path]))) return;
      try {
        await cloudApi.move(path, to);
        this.open(this.prefix);
      } catch (e) {
        this.$message.error(e.message);
      }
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
    // Folders are prefixes: renaming moves every object. Each move checks that the
    // destination does not exist and the source is unchanged; failures are reported
    // and can be re-run, since already-moved objects are no longer under the source.
    async renameFolder(folder) {
      const to = window.prompt('New folder path:', folder);
      if (!to || to === folder) return;
      const dest = to.endsWith('/') ? to : to + '/';
      if (!(await this.confirmShared([folder]))) return;
      const files = await this.listAll(folder);
      await this.runBatch(files, 'Moving', (f) => cloudApi.move(f.path, dest + f.path.slice(folder.length)));
      this.open(this.prefix);
    },
    async deleteFolder(folder) {
      if (!(await this.confirmShared([folder]))) return;
      const files = await this.listAll(folder);
      if (!(await this.$confirm({ title: `Delete ${folder}?`, content: `${files.length} files will be deleted permanently.`, positiveText: 'Delete', type: 'error' }))) return;
      await this.runBatch(files, 'Deleting', (f) => cloudApi.remove(f.path, f.generation));
      this.open(this.prefix);
    },
    async runBatch(files, verb, fn) {
      const failed = [];
      let done = 0;
      const queue = [...files];
      const worker = async () => {
        for (let f = queue.shift(); f; f = queue.shift()) {
          try {
            await fn(f);
          } catch (e) {
            failed.push(`${f.path}: ${e.message}`);
          }
          this.progress = `${verb} ${++done}/${files.length}`;
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
      this.progress = failed.length ? `${failed.length} failed — run again to finish` : '';
      if (failed.length) this.$message.error(failed.slice(0, 3).join('\n'));
    },
    newFolder() {
      const name = window.prompt('Folder name:');
      if (name && !name.includes('/')) this.open(this.prefix + name + '/');
    },
    async uploadHere(e) {
      const files = [...e.target.files];
      const index = remoteIndex((prefix, opts) => cloudApi.list(prefix, opts));
      const queue = new UploadQueue({
        api: cloudApi,
        remote: (p) => index.lookup(p),
        conflictPolicy: 'ask',
        onChange: (s) => { this.progress = `Uploading ${s.done + s.skipped}/${s.total}`; },
      });
      queue.add(files.map((f) => ({ path: this.prefix + f.name, file: f, size: f.size })));
      const stats = await queue.run();
      const conflicts = queue.tasks.filter((t) => t.status === STATUS.CONFLICT);
      if (conflicts.length && (await this.$confirm({ title: `${conflicts.length} files already exist`, content: 'Replace the stored files with these?', positiveText: 'Replace', type: 'warning' }))) {
        conflicts.forEach((t) => queue.resolve(t, 'replace'));
        await queue.run();
      }
      this.progress = stats.failed ? `${stats.failed} uploads failed` : '';
      this.open(this.prefix);
    },
  },
};
</script>

<style scoped>
.toolbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 8px; }
.crumbs { flex: 1; min-width: 200px; }
.search { max-width: 220px; }
.file-btn { cursor: pointer; }
.folders { list-style: none; padding: 0; columns: 2; }
.link { background: none; border: 0; color: var(--ink-3); cursor: pointer; font-size: 11px; }
.link.danger { color: var(--danger, #e5484d); }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 10px; }
figure { margin: 0; cursor: pointer; border: 2px solid transparent; border-radius: 6px; padding: 4px; }
figure.sel { border-color: var(--accent, #5e6ad2); }
figure img, .ph { width: 100%; height: 160px; object-fit: contain; background: rgba(127, 127, 127, 0.1); }
figcaption { font-size: 11px; word-break: break-all; }
.modal { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.85); display: flex; flex-direction: column; align-items: center; justify-content: center; z-index: 50; }
.modal img { max-width: 95vw; max-height: 85vh; }
</style>
