<template>
  <div class="modal" role="dialog" aria-modal="true" :aria-label="single ? 'Choose a cloud image' : 'Choose cloud images'" @keydown.esc="$emit('close')">
    <div class="panel">
      <header class="head">
        <nav class="crumbs" aria-label="Folder path">
          <a v-for="c in crumbs" :key="c.prefix" href="#" @click.prevent="open(c.prefix)">{{ c.label }} / </a>
        </nav>
        <button class="btn-cancel" @click="$emit('close')">Close</button>
      </header>

      <div class="toolbar">
        <label class="btn-cancel file-btn">Upload here<input type="file" :multiple="!single" accept="image/*" hidden @change="upload"></label>
        <input class="input" v-model="newName" placeholder="New folder" aria-label="New folder name">
        <button class="btn-cancel" :disabled="!validName(newName)" @click="createFolder">Create</button>
        <span v-if="status" class="help" role="status">{{ status }}</span>
      </div>

      <ul class="folders">
        <li v-for="f in folders" :key="f">
          <input v-if="!single" type="checkbox" :checked="pickedFolders.has(f)" :aria-label="'Use all images in ' + label(f)" @change="toggleFolder(f)">
          <a href="#" @click.prevent="open(f)">📁 {{ label(f) }}</a>
        </li>
      </ul>

      <div class="grid">
        <figure v-for="f in files" :key="f.path" :class="{ sel: picked.has(f.path) }" @click="toggle(f.path)">
          <img v-if="thumbs[f.path]" :src="thumbs[f.path]" :alt="name(f.path)" loading="lazy">
          <div v-else class="ph"></div>
          <figcaption>{{ name(f.path) }}</figcaption>
        </figure>
      </div>
      <p v-if="nextPageToken"><button class="btn-cancel" @click="more">Load more</button></p>
      <p v-if="!loading && !files.length && !folders.length" class="help">This folder is empty. Upload images or create a folder.</p>

      <footer class="foot">
        <span class="help">{{ summary }}</span>
        <button v-if="!single" class="btn-cancel" :disabled="!files.length" @click="pickAll">Select all in this folder</button>
        <button class="btn-primary" :disabled="!picked.size && !pickedFolders.size" @click="confirm">{{ single ? 'Use image' : 'Add selected' }}</button>
      </footer>
    </div>
  </div>
</template>

<script>
import { markRaw } from 'vue';
import { cloudApi, gatewayUrl } from '@/cloud/api';
import { naturalCompare } from '@/collection/detect';
import { ThumbLoader } from '@/cloud/thumbs';
import { UploadQueue, remoteIndex, STATUS } from '@/cloud/uploader';

const ROOT = 'manga/';

export default {
  name: 'CloudImagePicker',
  props: { start: { type: String, default: ROOT }, single: { type: Boolean, default: false } },
  emits: ['close', 'pick'],
  data() {
    return { prefix: ROOT, folders: [], files: [], nextPageToken: null, loading: false, picked: new Set(), pickedFolders: new Set(), thumbs: {}, status: '', newName: '', epoch: 0 };
  },
  computed: {
    crumbs() {
      const parts = this.prefix.split('/').filter(Boolean);
      return parts.map((p, i) => ({ label: p, prefix: parts.slice(0, i + 1).join('/') + '/' }));
    },
    summary() {
      const n = this.picked.size;
      const f = this.pickedFolders.size;
      return [n && `${n} image(s)`, f && `${f} folder(s), in natural order`].filter(Boolean).join(' + ');
    },
  },
  created() {
    this.loader = markRaw(new ThumbLoader({ sign: (paths) => cloudApi.sign(paths), concurrency: 4 }));
  },
  async mounted() {
    // Fall back to the nearest existing parent of the suggested folder.
    let prefix = this.start.startsWith(ROOT) ? this.start : ROOT;
    await this.open(prefix);
    while (!this.files.length && !this.folders.length && prefix !== ROOT && !this.loading) {
      prefix = prefix.replace(/[^/]+\/$/, '');
      await this.open(prefix);
    }
  },
  beforeUnmount() {
    this.loader.destroy();
  },
  methods: {
    name: (p) => p.split('/').pop(),
    validName: (n) => !!n && !/[\\/]/.test(n) && !n.startsWith('.'),
    label(f) {
      return f.slice(this.prefix.length, -1);
    },
    async open(prefix) {
      const epoch = ++this.epoch;
      this.loader.reset();
      Object.assign(this, { prefix, folders: [], files: [], nextPageToken: null, thumbs: {} });
      await this.more(epoch);
    },
    async more(epoch = this.epoch) {
      this.loading = true;
      try {
        const page = await cloudApi.list(this.prefix, { pageToken: this.nextPageToken || undefined, limit: 300 });
        if (epoch !== this.epoch) return;
        this.folders.push(...page.folders.sort(naturalCompare));
        const added = page.files.sort((a, b) => naturalCompare(a.path, b.path));
        this.files.push(...added);
        this.nextPageToken = page.nextPageToken;
        for (const f of added) {
          const url = this.loader.want({ path: f.path, md5: f.md5 }, (u) => {
            if (epoch === this.epoch) this.thumbs = { ...this.thumbs, [f.path]: u };
          });
          if (url) this.thumbs = { ...this.thumbs, [f.path]: url };
        }
      } catch (e) {
        this.status = e.message;
      } finally {
        this.loading = false;
      }
    },
    toggle(path) {
      const next = new Set(this.single ? [] : this.picked);
      next.has(path) ? next.delete(path) : next.add(path);
      this.picked = next;
    },
    toggleFolder(f) {
      const next = new Set(this.pickedFolders);
      next.has(f) ? next.delete(f) : next.add(f);
      this.pickedFolders = next;
    },
    pickAll() {
      this.picked = new Set(this.files.map((f) => f.path));
    },
    async createFolder() {
      await cloudApi.createFolder(this.prefix + this.newName);
      const target = `${this.prefix}${this.newName}/`;
      this.newName = '';
      await this.open(target);
    },
    async upload(e) {
      const picked = [...e.target.files];
      e.target.value = '';
      const index = remoteIndex((prefix, opts) => cloudApi.list(prefix, opts));
      const queue = new UploadQueue({
        api: cloudApi,
        remote: (p) => index.lookup(p),
        conflictPolicy: 'skip',
        onChange: (s) => { this.status = `Uploading ${s.done + s.skipped}/${s.total}`; },
      });
      queue.add(picked.map((f) => ({ path: this.prefix + f.name, file: f, size: f.size })));
      await queue.run();
      const failed = queue.tasks.filter((t) => t.status === STATUS.FAILED);
      const kept = queue.tasks.filter((t) => t.status === STATUS.CONFLICT || (t.status === STATUS.SKIPPED && t.note !== 'Already uploaded'));
      this.status = [failed.length && `${failed.length} failed: ${failed[0].error}`, kept.length && `${kept.length} not uploaded because a different file has that name`].filter(Boolean).join('; ');
      const uploaded = queue.tasks.filter((t) => t.status === STATUS.DONE || (t.status === STATUS.SKIPPED && t.note === 'Already uploaded')).map((t) => t.path);
      await this.open(this.prefix);
      this.picked = new Set([...(this.single ? [] : this.picked), ...uploaded.slice(0, this.single ? 1 : undefined)]);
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
    async confirm() {
      this.status = 'Collecting images…';
      const paths = [...this.picked];
      // Each folder contributes its images in natural order, folders in natural order.
      for (const f of [...this.pickedFolders].sort(naturalCompare)) {
        paths.push(...(await this.listAll(f)).map((x) => x.path).sort(naturalCompare));
      }
      const ordered = this.pickedFolders.size ? [...new Set(paths)] : paths.sort(naturalCompare);
      this.$emit('pick', ordered.map((p) => gatewayUrl(p)), ordered);
    },
  },
};
</script>

<style scoped>
.modal { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.75); display: flex; align-items: center; justify-content: center; z-index: 60; }
.panel { background: var(--bg-1, #1b1b1f); padding: 16px; border-radius: 8px; width: 94vw; max-width: 1100px; height: 88vh; display: flex; flex-direction: column; }
.head, .foot, .toolbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.head .crumbs { flex: 1; }
.foot { justify-content: flex-end; margin-top: 8px; }
.foot .help { margin-right: auto; }
.folders { list-style: none; padding: 0; columns: 3; max-height: 20vh; overflow: auto; }
.grid { flex: 1; overflow: auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 8px; align-content: start; }
figure { margin: 0; cursor: pointer; border: 2px solid transparent; border-radius: 6px; padding: 3px; }
figure.sel { border-color: var(--accent, #5e6ad2); }
figure img, .ph { width: 100%; height: 140px; object-fit: contain; background: rgba(127, 127, 127, 0.1); }
figcaption { font-size: 11px; word-break: break-all; }
.file-btn { cursor: pointer; }
</style>
