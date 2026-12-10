<template>
  <div class="section storage explorer" @click="menu = null" @keydown="onKey" tabindex="-1">
    <div class="bar">
      <button class="icon" :disabled="!history.length" title="Back" aria-label="Back" @click="back">←</button>
      <button class="icon" :disabled="!forward.length" title="Forward" aria-label="Forward" @click="fwd">→</button>
      <button class="icon" :disabled="prefix === ROOT" title="Up" aria-label="Up" @click="open(parentOf(prefix))">↑</button>
      <button class="icon" title="Refresh" aria-label="Refresh" @click="reload">⟳</button>
      <div class="path" @dblclick="editPath">
        <input v-if="pathEdit !== null" ref="pathInput" v-model="pathEdit" class="input path-input" aria-label="Path" @keyup.enter="goPath" @keyup.esc="pathEdit = null" @blur="pathEdit = null">
        <nav v-else class="crumbs" aria-label="Folder path">
          <a v-for="c in crumbs" :key="c.prefix" href="#" @click.prevent="open(c.prefix)">{{ c.label }}</a>
          <button class="icon small" title="Edit path" aria-label="Edit path" @click.stop="editPath">✎</button>
        </nav>
      </div>
      <input class="input search" v-model="query" placeholder="Search" aria-label="Search" @keyup.enter="runSearch">
      <select class="input compact" v-model="scope" aria-label="Search scope">
        <option value="folder">This folder</option>
        <option value="recursive">Subfolders</option>
        <option value="all">Whole collection</option>
      </select>
      <button v-if="searching" class="btn-cancel" @click="cancelSearch">Stop</button>
      <button v-else-if="searchInfo" class="btn-cancel" @click="reload">Clear</button>
      <div class="seg" role="group" aria-label="View">
        <button v-for="v in VIEWS" :key="v.id" :class="{ on: view === v.id }" :title="v.label" :aria-label="v.label" @click="view = v.id">{{ v.icon }}</button>
      </div>
      <select class="input compact" v-model="sort" aria-label="Sort">
        <option value="name">Name</option><option value="size">Size</option><option value="updated">Updated</option>
      </select>
      <button class="btn-cancel" @click="$emit('close')">{{ seriesName ? 'Back to series' : 'Close' }}</button>
    </div>

    <div class="bar">
      <select class="input compact" v-model="uploadMode" aria-label="Upload mode">
        <option value="assign">Upload and assign to series</option>
        <option value="files">Upload files only</option>
      </select>
      <label class="btn-primary file-btn">Upload folder<input type="file" webkitdirectory multiple hidden @change="uploadPicked($event, true)"></label>
      <label class="btn-cancel file-btn">Upload files<input type="file" multiple accept="image/*,.zip,.cbz,.rar,.cbr,.7z,.cb7,.pdf" hidden @change="uploadPicked($event, false)"></label>
      <select v-if="uploadMode === 'files'" class="input compact" v-model="uploadPolicy" aria-label="When an uploaded file exists">
        <option value="ask">Ask on conflicts</option><option value="skip">Skip conflicting files</option><option value="replace">Replace conflicting files</option><option value="keepBoth">Keep both</option>
      </select>
      <label v-if="uploadMode === 'files'" class="checkbox help"><input type="checkbox" v-model="keepCopies"> Keep separate copies</label>
      <button class="btn-cancel" @click="newFolder">New folder</button>
      <button class="btn-cancel" :disabled="!clipboard" @click="paste">Paste{{ clipboard ? ` (${clipboard.paths.length})` : '' }}</button>
      <button class="btn-cancel" @click="downloadFolder(prefix)">Download folder</button>
    </div>

    <div v-if="seriesName" class="series-bar">
      <b>{{ seriesName }}</b> · storage folder <code>{{ seriesPrefix }}</code>
      <template v-if="seriesInfo"> · {{ seriesInfo.populated }} of {{ seriesInfo.total }} chapters have pages<template v-if="seriesInfo.empty.length">, empty: {{ seriesInfo.empty.slice(0, 12).join(', ') }}{{ seriesInfo.empty.length > 12 ? '…' : '' }}</template></template>
      <button class="btn-cancel" @click="open(seriesPrefix)">Open folder</button>
      <button class="btn-primary" @click="assign(seriesName, [prefix], 'skip')">Detect and assign all chapters here</button>
      <button class="btn-cancel" @click="$emit('open-series', seriesName)">Chapter manager</button>
    </div>

    <p v-if="error" class="help is-danger">{{ error }}</p>
    <p v-if="searchInfo" class="help" role="status">{{ searchInfo }}</p>

    <div class="body" :class="{ dropping }" @dragover.prevent="dropping = true" @dragleave.self="dropping = false" @drop.prevent="onDrop">
      <aside class="tree" aria-label="Folders">
        <div v-for="n in treeRows" :key="n.prefix" class="node" :class="{ cur: n.prefix === prefix }" :style="{ paddingLeft: 6 + n.depth * 14 + 'px' }">
          <button class="twisty" :aria-label="(tree[n.prefix] && tree[n.prefix].open ? 'Collapse ' : 'Expand ') + n.label" @click.stop="toggleNode(n.prefix)">{{ tree[n.prefix] && tree[n.prefix].open ? '▾' : '▸' }}</button>
          <a href="#" :title="n.prefix" @click.prevent="open(n.prefix)">{{ n.label }}</a>
        </div>
      </aside>

      <main class="pane" @contextmenu.prevent="openMenu($event, null)">
        <div v-if="view === 'details'" class="row head">
          <span class="c-name">Name</span><span class="c-size">Size</span><span class="c-upd">Updated</span><span class="c-ref">Used by</span><span class="c-flag">Status</span>
        </div>
        <div ref="scroller" class="scroll" @scroll="onScroll">
          <div :style="{ height: totalHeight + 'px', position: 'relative' }">
            <div v-if="view === 'thumbs'" class="grid" :style="{ transform: `translateY(${firstRow * rowH}px)`, gridTemplateColumns: `repeat(${cols}, 1fr)` }">
              <figure v-for="e in visibleEntries" :key="e.path" :class="{ sel: selected.has(e.path), cut: isCut(e.path) }"
                      @click.stop="select(e, $event)" @dblclick="activate(e)" @contextmenu.prevent.stop="openMenu($event, e)">
                <div v-if="e.folder" class="ph folder">📁</div>
                <img v-else-if="thumbs[thumbKey(e)]" :src="thumbs[thumbKey(e)]" :alt="name(e.path)" draggable="false">
                <div v-else class="ph" :class="{ doc: isDoc(e.path) }">{{ isDoc(e.path) ? docType(e.path) : '' }}</div>
                <figcaption :title="e.path">{{ label(e) }}<br><span class="help">{{ e.folder ? 'folder' : kib(e.size) }}</span>
                  <span v-for="f in flags(e)" :key="f.t" class="flag" :class="f.c" :title="f.title">{{ f.t }}</span></figcaption>
              </figure>
            </div>
            <div v-else :style="{ transform: `translateY(${firstRow * rowH}px)` }">
              <div v-for="e in visibleEntries" :key="e.path" class="row" :class="{ sel: selected.has(e.path), cut: isCut(e.path) }"
                   @click.stop="select(e, $event)" @dblclick="activate(e)" @contextmenu.prevent.stop="openMenu($event, e)">
                <span class="c-name" :title="e.path">{{ e.folder ? '📁' : isDoc(e.path) ? '📦' : '🖼' }} {{ label(e) }}</span>
                <template v-if="view === 'details'">
                  <span class="c-size">{{ e.folder ? '' : kib(e.size) }}</span>
                  <span class="c-upd">{{ e.updated ? String(e.updated).slice(0, 16).replace('T', ' ') : '' }}</span>
                  <span class="c-ref help">{{ refsFor(e.path).slice(0, 2).join(', ') }}{{ refsFor(e.path).length > 2 ? '…' : '' }}</span>
                </template>
                <span class="c-flag"><span v-for="f in flags(e)" :key="f.t" class="flag" :class="f.c" :title="f.title">{{ f.t }}</span></span>
              </div>
            </div>
          </div>
        </div>
        <p v-if="loading" role="status" class="help">Loading… {{ files.length }} files</p>
        <p v-if="!loading && !searching && !folders.length && !files.length" class="help empty">{{ searchInfo ? 'Nothing found.' : 'This folder is empty. Drop files or folders here to upload.' }}</p>
      </main>

      <aside v-if="previewFile" class="preview" aria-label="Preview">
        <img v-if="previewUrl" :src="previewUrl" :alt="previewFile.path">
        <div v-else class="ph" :class="{ doc: isDoc(previewFile.path) }">{{ isDoc(previewFile.path) ? docType(previewFile.path) : '' }}</div>
        <p class="pv-name">{{ name(previewFile.path) }}</p>
        <table class="table small"><tbody>
          <tr><td>Size</td><td>{{ kib(previewFile.size) }}</td></tr>
          <tr><td>MD5</td><td><code>{{ previewFile.md5 }}</code></td></tr>
          <tr><td>Used by</td><td><div v-for="r in refsFor(previewFile.path)" :key="r">{{ r }}</div><span v-if="!refsFor(previewFile.path).length">not referenced by loaded series</span></td></tr>
          <tr v-if="previewFile.link"><td>Stored once</td><td>Shared with <code>{{ previewFile.link }}</code></td></tr>
          <tr v-if="dupCount(previewFile) > 1"><td>Identical here</td><td>{{ dupCount(previewFile) }} copies in this folder</td></tr>
        </tbody></table>
        <p><button class="btn-cancel" @click="inspect(previewFile)">Details and earlier paths</button>
          <button class="btn-cancel" @click="findIdentical(previewFile)">Find identical files</button></p>
      </aside>
    </div>

    <footer class="status" role="status">
      <span>{{ folders.length }} folders · {{ files.length }} files · {{ mib(folderBytes) }}<template v-if="linkedBytes"> logical, {{ mib(folderBytes - linkedBytes) }} stored here ({{ files.filter((f) => f.link).length }} shared files)</template></span>
      <span v-if="selected.size"> · {{ selected.size }} selected<template v-if="selectedFiles.length"> ({{ mib(selectedBytes) }})</template></span>
      <span v-if="unreferenced"> · {{ unreferenced }} not used by any loaded series</span>
      <span v-if="duplicateFiles"> · {{ duplicateFiles }} files identical to another file here</span>
      <span v-if="progress" class="progress"> · {{ progress }} <button v-if="abort" class="btn-cancel" @click="abort.abort()">Cancel</button></span>
    </footer>
    <div v-if="uploadReport" class="report" role="status">
      <b>Upload:</b> {{ uploadReport.done }} uploaded, {{ uploadReport.reused }} already stored (reused), {{ uploadReport.skipped }} skipped,
      {{ uploadReport.failed.length }} failed<template v-if="uploadReport.ignored">, {{ uploadReport.ignored }} non-image or system files ignored</template>.
      <div v-for="f in uploadReport.failed.slice(0, 5)" :key="f.path" class="help is-danger">{{ f.path }}: {{ f.error }}</div>
      <button class="btn-cancel" @click="uploadReport = null">Dismiss</button>
    </div>

    <input ref="replaceInput" type="file" accept="image/*" hidden @change="replaceSelected">
    <ul v-if="menu" class="menu" role="menu" :style="{ left: menu.x + 'px', top: menu.y + 'px' }" @click.stop>
      <li v-for="(m, i) in menuItems" :key="i" role="menuitem" :class="{ sep: m.sep, disabled: m.disabled }" @click="m.run && !m.disabled && runMenu(m)">{{ m.label }}</li>
    </ul>

    <div v-if="seriesPick" class="modal" role="dialog" aria-modal="true" aria-label="Choose series">
      <div class="panel">
        <h4>{{ seriesPick.title }}</h4>
        <select v-model="seriesPick.target" class="input" aria-label="Series">
          <option value="">Choose…</option>
          <option v-for="s in series" :key="s.name" :value="s.name">{{ s.name }}</option>
        </select>
        <p><button class="btn-primary" :disabled="!seriesPick.target" @click="seriesPick.done(seriesPick.target)">Continue</button>
          <button class="btn-cancel" @click="seriesPick = null">Cancel</button></p>
      </div>
    </div>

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
import { seriesFolder } from '@/collection/destination';
import { isPopulated } from '@/collection/buildSeries';

const ROOT = 'manga/';
const ROW_H = 200;
const LIST_H = 28;
const COL_W = 140;
const VIEWS = [{ id: 'list', label: 'List', icon: '☰' }, { id: 'details', label: 'Details', icon: '▤' }, { id: 'thumbs', label: 'Thumbnails', icon: '▦' }];
const IMAGE_RE = /\.(jpe?g|png|gif|webp|avif|bmp)$/i;
const DOC_RE = /\.(zip|cbz|rar|cbr|7z|cb7|pdf)$/i;

export default {
  name: 'StorageBrowser',
  props: {
    series: { type: Array, default: () => [] },
    startPrefix: { type: String, default: '' },
    // The series the browser was opened from, if any (its JSON file name).
    seriesName: { type: String, default: '' },
  },
  emits: ['close', 'assign', 'open-series'],
  data() {
    const prefs = (account.settings && account.settings.storage) || {};
    return {
      ROOT,
      VIEWS,
      view: prefs.view || 'thumbs',
      uploadMode: this.seriesName ? 'assign' : 'files',
      tree: { [ROOT]: { open: true, children: null } },
      pathEdit: null,
      anchor: null,
      menu: null,
      clipboard: null,
      dropping: false,
      previewUrl: null,
      seriesPick: null,
      uploadReport: null,
      keepCopies: false,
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
    rowH() {
      return this.view === 'thumbs' ? ROW_H : LIST_H;
    },
    seriesEntry() {
      return this.series.find((s) => s.name === this.seriesName) || null;
    },
    seriesPrefix() {
      return ROOT + seriesFolder(this.seriesEntry && this.seriesEntry.data, this.seriesName);
    },
    seriesInfo() {
      const chapters = (this.seriesEntry && this.seriesEntry.data && this.seriesEntry.data.chapters) || {};
      const keys = Object.keys(chapters);
      const empty = keys.filter((k) => !isPopulated(chapters[k]));
      return keys.length ? { total: keys.length, populated: keys.length - empty.length, empty } : null;
    },
    // Folders first, then files; one list for every view so selection ranges work.
    entries() {
      return [...this.shownFolders.map((path) => ({ path, folder: true })), ...this.shownFiles];
    },
    treeRows() {
      const out = [];
      const walk = (prefix, depth) => {
        const node = this.tree[prefix];
        out.push({ prefix, depth, label: prefix === ROOT ? 'manga' : this.name(prefix) });
        if (node && node.open && node.children) for (const c of node.children) walk(c, depth + 1);
      };
      walk(ROOT, 0);
      return out;
    },
    md5Counts() {
      const m = new Map();
      for (const f of this.files) if (f.md5) m.set(f.md5 + f.size, (m.get(f.md5 + f.size) || 0) + 1);
      return m;
    },
    duplicateFiles() {
      return this.files.filter((f) => this.dupCount(f) > 1).length;
    },
    unreferenced() {
      return this.files.filter((f) => IMAGE_RE.test(f.path) && !this.refsFor(f.path).length).length;
    },
    folderBytes() {
      return this.files.reduce((n, f) => n + (f.size || 0), 0);
    },
    linkedBytes() {
      return this.files.filter((f) => f.link).reduce((n, f) => n + (f.size || 0), 0);
    },
    selectedBytes() {
      return this.selectedFiles.reduce((n, f) => n + (f.size || 0), 0);
    },
    previewFile() {
      return this.selected.size === 1 ? this.files.find((f) => this.selected.has(f.path)) || null : null;
    },
    menuItems() {
      if (!this.menu) return [];
      const e = this.menu.entry;
      const sel = this.selected.size;
      const one = sel === 1;
      const folderSel = [...this.selected].filter((p) => p.endsWith('/'));
      const targets = () => [...this.selected];
      const items = [];
      if (e) {
        items.push({ label: e.folder ? 'Open' : 'Details', run: () => this.activate(e) });
        if (!e.folder) items.push({ label: 'Find identical files', run: () => this.findIdentical(e) });
        items.push({ label: 'Show referencing manga and chapters', run: () => this.showRefs(targets()) });
        items.push({ sep: true, label: '' });
        if (this.seriesName) {
          items.push({ label: `Assign to ${this.seriesName}`, run: () => this.assign(this.seriesName, targets(), 'skip') });
          if (e.folder && one) items.push({ label: 'Detect and assign all chapters', run: () => this.assign(this.seriesName, targets(), 'skip') });
          items.push({ label: 'Append to existing chapter', run: () => this.assign(this.seriesName, targets(), 'append') });
          items.push({ label: 'Replace chapter pages', run: () => this.assign(this.seriesName, targets(), 'replace') });
          if (!e.folder && one && IMAGE_RE.test(e.path)) items.push({ label: 'Set as cover', run: () => this.$emit('assign', { cover: { target: this.seriesName, path: e.path } }) });
        }
        items.push({ label: 'Assign to another series…', run: () => this.pickSeries('Assign to which series?', (t) => this.assign(t, targets(), 'skip')) });
        items.push({ label: 'Assign as chapter…', run: () => this.pickSeries('Add as a chapter of which series?', (t) => this.assign(t, targets(), 'skip')) });
        items.push({ sep: true, label: '' });
        items.push({ label: 'Cut', run: () => this.setClipboard('move') });
        items.push({ label: 'Copy', run: () => this.setClipboard('copy') });
      }
      items.push({ label: `Paste${this.clipboard ? ` ${this.clipboard.paths.length} item(s)` : ''}`, disabled: !this.clipboard, run: () => this.paste() });
      if (e) {
        items.push({ label: 'Rename', disabled: !one, run: () => this.renameSelected() });
        if (!e.folder && one && IMAGE_RE.test(e.path)) items.push({ label: 'Replace image…', run: () => this.$refs.replaceInput.click() });
        items.push({ label: 'Move to…', run: () => this.startTransfer('move') });
        items.push({ label: 'Copy to…', run: () => this.startTransfer('copy') });
        items.push({ label: 'Download', run: () => this.downloadSelected() });
        items.push({ label: 'Copy gateway URLs', disabled: !!folderSel.length, run: () => this.copyText('url') });
        items.push({ label: 'Copy paths', run: () => this.copyText('path') });
        items.push({ sep: true, label: '' });
        items.push({ label: 'Delete', run: () => this.deleteSelected() });
      } else {
        items.push({ label: 'New folder', run: () => this.newFolder() });
        items.push({ label: 'Refresh', run: () => this.reload() });
        items.push({ label: 'Select all', run: () => { this.selected = new Set(this.entries.map((x) => x.path)); } });
      }
      return items;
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
      return this.view === 'thumbs' ? Math.max(1, Math.floor(this.width / COL_W)) : 1;
    },
    totalHeight() {
      return Math.ceil(this.entries.length / this.cols) * this.rowH;
    },
    firstRow() {
      return Math.max(0, Math.floor(this.scrollTop / this.rowH) - 1);
    },
    // Only the rows in view (plus one either side) are rendered.
    visibleEntries() {
      const rows = Math.ceil(this.viewH / this.rowH) + 2;
      return this.entries.slice(this.firstRow * this.cols, (this.firstRow + rows) * this.cols);
    },
    visibleFiles() {
      return this.view === 'thumbs' ? this.visibleEntries.filter((e) => !e.folder) : [];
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
    view(v) {
      updateSettings({ storage: { view: v } });
      this.scrollTop = 0;
      if (this.$refs.scroller) this.$refs.scroller.scrollTop = 0;
      this.$nextTick(this.measure);
    },
    // One signed preview at a time, for the single selected image.
    async previewFile(f) {
      if (this.previewUrl && this.previewOwned) URL.revokeObjectURL(this.previewUrl);
      this.previewUrl = null;
      if (!f || !IMAGE_RE.test(f.path)) return;
      const key = this.thumbKey(f);
      if (this.thumbs[key]) {
        this.previewUrl = this.thumbs[key];
        this.previewOwned = false;
        return;
      }
      try {
        const { urls } = await cloudApi.sign([f.path]);
        const blob = await (await fetch(urls[f.path])).blob();
        if (this.previewFile === f) { this.previewUrl = URL.createObjectURL(blob); this.previewOwned = true; }
      } catch (e) { /* preview is optional */ }
    },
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
    this.revealInTree(this.prefix);
  },
  beforeUnmount() {
    window.removeEventListener('resize', this.measure);
    this.loader.destroy();
    this.cancelSearch();
    if (this.abort) this.abort.abort();
    if (this.details && this.details.full) URL.revokeObjectURL(this.details.full);
    if (this.previewUrl && this.previewOwned) URL.revokeObjectURL(this.previewUrl);
  },
  methods: {
    gatewayUrl,
    name: (p) => p.replace(/\/$/, '').split('/').pop(),
    kib: (b) => (b / 1024).toFixed(0) + ' KiB',
    mib: (b) => (b / 1024 ** 2).toFixed(1) + ' MiB',
    label(e) {
      if (e.folder) return this.folderLabel(e.path);
      return this.searchInfo ? e.path.slice(ROOT.length) : this.name(e.path);
    },
    dupCount(f) {
      return f && f.md5 ? this.md5Counts.get(f.md5 + f.size) || 0 : 0;
    },
    // Small status badges: published, unreferenced, duplicate.
    flags(e) {
      const out = [];
      const refs = this.refsFor(e.path).length;
      if (refs) out.push({ t: e.folder ? 'used' : `${refs}×`, c: 'pub', title: `Used by ${this.refsFor(e.path).slice(0, 5).join(', ')}` });
      else if (!e.folder && IMAGE_RE.test(e.path)) out.push({ t: '○', c: 'unref', title: 'Not used by any loaded series' });
      if (e.link) out.push({ t: '⇄', c: 'link', title: `Identical to ${e.link}; stored once and shared` });
      if (!e.folder && this.dupCount(e) > 1) out.push({ t: '≡', c: 'dup', title: `${this.dupCount(e)} identical files in this folder` });
      return out;
    },
    isCut(path) {
      return !!this.clipboard && this.clipboard.mode === 'move' && this.clipboard.paths.includes(path);
    },
    editPath() {
      this.pathEdit = this.prefix.slice(ROOT.length);
      this.$nextTick(() => this.$refs.pathInput && this.$refs.pathInput.focus());
    },
    goPath() {
      const parts = (this.pathEdit || '').split('/').map((x) => x.trim()).filter(Boolean);
      this.pathEdit = null;
      if (parts.some((x) => x === '.' || x === '..')) return this.$message.error('Invalid path');
      this.open(ROOT + (parts.length ? parts.join('/') + '/' : ''));
    },
    async loadNode(prefix) {
      const node = this.tree[prefix] || { open: false, children: null };
      if (node.children) return node;
      const page = await cloudApi.list(prefix, { limit: 1000 });
      const next = { ...node, children: page.folders.sort(naturalCompare) };
      this.tree = { ...this.tree, [prefix]: next };
      return next;
    },
    async toggleNode(prefix) {
      try {
        const node = await this.loadNode(prefix);
        this.tree = { ...this.tree, [prefix]: { ...node, open: !node.open } };
      } catch (e) {
        this.error = e.message;
      }
    },
    // Expands the tree down to a folder, loading each level once.
    async revealInTree(prefix) {
      const parts = prefix.slice(ROOT.length).split('/').filter(Boolean);
      let cur = ROOT;
      try {
        for (let i = 0; i <= parts.length; i++) {
          const node = await this.loadNode(cur);
          this.tree = { ...this.tree, [cur]: { ...node, open: true } };
          if (i < parts.length) cur += parts[i] + '/';
        }
      } catch (e) { /* the tree is a convenience; the pane shows the error */ }
    },
    select(e, ev) {
      const list = this.entries;
      if (ev.shiftKey && this.anchor) {
        const a = list.findIndex((x) => x.path === this.anchor);
        const b = list.findIndex((x) => x.path === e.path);
        if (a >= 0 && b >= 0) {
          const range = list.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.path);
          this.selected = new Set([...(ev.ctrlKey || ev.metaKey ? this.selected : []), ...range]);
          return;
        }
      }
      this.anchor = e.path;
      this.toggle(e.path, ev);
    },
    activate(e) {
      if (e.folder) this.open(e.path);
      else this.inspect(e);
    },
    openMenu(ev, e) {
      if (e && !this.selected.has(e.path)) {
        this.selected = new Set([e.path]);
        this.anchor = e.path;
      }
      this.menu = { x: Math.min(ev.clientX, window.innerWidth - 260), y: Math.min(ev.clientY, window.innerHeight - 420), entry: e };
    },
    runMenu(m) {
      this.menu = null;
      m.run();
    },
    onKey(ev) {
      if (ev.target && /INPUT|SELECT|TEXTAREA/.test(ev.target.tagName)) return;
      const mod = ev.ctrlKey || ev.metaKey;
      if (mod && ev.key === 'a') { ev.preventDefault(); this.selected = new Set(this.entries.map((x) => x.path)); }
      else if (mod && ev.key === 'c' && this.selected.size) this.setClipboard('copy');
      else if (mod && ev.key === 'x' && this.selected.size) this.setClipboard('move');
      else if (mod && ev.key === 'v' && this.clipboard) this.paste();
      else if (ev.key === 'Delete' && this.selected.size) this.deleteSelected();
      else if (ev.key === 'F2' && this.selected.size === 1) this.renameSelected();
      else if (ev.key === 'Backspace' && this.prefix !== ROOT) this.open(this.parentOf(this.prefix));
      else if (ev.key === 'Escape') { this.menu = null; this.selected = new Set(); }
    },
    setClipboard(mode) {
      this.clipboard = { mode, paths: [...this.selected], files: this.files.filter((f) => this.selected.has(f.path)) };
      this.$message.info(`${this.clipboard.paths.length} item(s) ${mode === 'move' ? 'cut' : 'copied'}; open a folder and paste`);
    },
    async paste() {
      const clip = this.clipboard;
      if (!clip) return;
      if (clip.paths.some((p) => p.endsWith('/') && this.prefix.startsWith(p))) return this.$message.error('A folder cannot be moved or copied into itself');
      const groups = [];
      for (const f of clip.files) groups.push({ root: this.parentOf(f.path), files: [f] });
      for (const folder of clip.paths.filter((p) => p.endsWith('/'))) groups.push({ root: this.parentOf(folder), files: await this.listAll(folder) });
      const items = groups.flatMap((g) => planTransfer(g.files, g.root, this.prefix));
      if (clip.mode === 'move') this.clipboard = null;
      await this.runOperation(`${clip.mode === 'move' ? 'Move' : 'Copy'} ${items.length} files to ${this.prefix}`, clip.mode, { dest: this.prefix, policy: 'ask' }, items, 'ask');
    },
    pickSeries(title, done) {
      this.seriesPick = { title, target: this.seriesName || '', done: (t) => { this.seriesPick = null; done(t); } };
    },
    // Assigns stored files or folders to a series through Import's recovery
    // path: chapters are detected, previewed and checked there, nothing is uploaded.
    assign(target, paths, policy) {
      const folders = paths.filter((p) => p.endsWith('/')).map((p) => p.slice(ROOT.length));
      const files = this.files.filter((f) => paths.includes(f.path)).map((f) => ({ path: f.path, size: f.size }));
      if (!folders.length && !files.length) return;
      this.$emit('assign', { recover: { target, folders, files }, policy });
    },
    showRefs(paths) {
      const refs = [...new Set(paths.flatMap((p) => this.refsFor(p)))];
      this.$dialog.info({ title: 'Used by', content: refs.length ? refs.slice(0, 60).join('\n') + (refs.length > 60 ? `\n…and ${refs.length - 60} more` : '') : 'Not used by any loaded series (drafts and earlier paths are checked in Details).' });
    },
    // Exact matches by stored checksum and size, read from listings only:
    // nothing is downloaded.
    async findIdentical(file) {
      if (!file.md5) return this.$message.warning('This object has no stored checksum');
      this.cancelSearch();
      const controller = new AbortController();
      this.searchAbort = controller;
      const epoch = ++this.epoch;
      Object.assign(this, { files: [], folders: [], thumbs: {}, searching: true, selected: new Set(), searchInfo: `Looking for files identical to ${this.name(file.path)}…` });
      let pageToken;
      let scanned = 0;
      try {
        do {
          if (controller.signal.aborted) throw new Error('stopped');
          const page = await cloudApi.list(ROOT, { recursive: '1', limit: 1000, pageToken });
          if (epoch !== this.epoch) return;
          scanned += page.files.length;
          this.files.push(...page.files.filter((f) => f.md5 === file.md5 && f.size === file.size));
          pageToken = page.nextPageToken;
          this.searchInfo = `${this.files.length} identical files · ${scanned} objects checked${pageToken ? '…' : ''}`;
        } while (pageToken);
      } catch (e) {
        if (epoch === this.epoch) this.searchInfo += ' — stopped, results are incomplete';
      } finally {
        if (epoch === this.epoch) this.searching = false;
      }
    },
    async onDrop(ev) {
      this.dropping = false;
      const roots = [...ev.dataTransfer.items].map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
      const out = [];
      const walk = async (entry, prefix) => {
        if (entry.isFile) {
          out.push(Object.assign(await new Promise((res, rej) => entry.file(res, rej)), { rel: prefix + entry.name }));
          return;
        }
        const reader = entry.createReader();
        for (;;) {
          const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
          if (!batch.length) break;
          for (const child of batch) await walk(child, `${prefix}${entry.name}/`);
        }
      };
      for (const r of roots) await walk(r, '');
      if (out.length) this.uploadFiles(out, roots.some((r) => r.isDirectory));
    },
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
      const queue = new UploadQueue({ api: cloudApi, dedupe: false, remote: async () => ({ md5: target.md5, generation: target.generation }), conflictPolicy: 'replace' });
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

    uploadPicked(e, isFolder) {
      const picked = [...e.target.files].map((f) => Object.assign(f, { rel: isFolder ? f.webkitRelativePath : f.name }));
      e.target.value = '';
      this.uploadFiles(picked, isFolder);
    },
    // "Upload and assign" hands the files to Import (same detection, storage
    // folder, duplicate checks, review and publishing as Import folders).
    uploadFiles(picked, isFolder) {
      if (this.uploadMode !== 'assign') return this.uploadOnly(picked);
      const go = (target) => {
        // Loose files are grouped under a placeholder root, which Import
        // replaces with the series' storage folder.
        const items = picked.map((f) => ({ path: isFolder ? f.rel : `upload/${f.rel}`, file: f }));
        const tops = new Set(items.map((i) => i.path.split('/')[0]));
        const flat = items.every((i) => i.path.split('/').length === 2);
        // One picked folder with only files in it is a single chapter.
        const as = tops.size > 1 ? 'collection' : isFolder && flat ? 'chapter' : 'series';
        this.$emit('assign', { items, target, as, policy: 'skip' });
      };
      if (this.seriesName) go(this.seriesName);
      else this.pickSeries('Upload and assign to which series?', go);
    },
    async uploadOnly(picked) {
      const items = picked
        .map((f) => ({ path: this.prefix + f.rel, file: f, size: f.size }))
        .filter((i) => !i.path.split('/').some((seg) => seg.startsWith('.') || /^(thumbs\.db|desktop\.ini)$/i.test(seg)) && (IMAGE_RE.test(i.path) || DOC_RE.test(i.path)));
      const ignored = picked.length - items.length;
      const index = remoteIndex((prefix, opts) => cloudApi.list(prefix, opts));
      const queue = new UploadQueue({
        api: cloudApi,
        remote: (p) => index.lookup(p),
        conflictPolicy: this.uploadPolicy === 'keepBoth' ? 'ask' : this.uploadPolicy,
        dedupe: !this.keepCopies,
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
      this.progress = '';
      this.uploadReport = {
        done: queue.tasks.filter((t) => t.status === STATUS.DONE && t.note !== 'Reused').length,
        reused: queue.tasks.filter((t) => t.note === 'Reused' || (t.status === STATUS.SKIPPED && t.note === 'Already uploaded')).length,
        skipped: queue.tasks.filter((t) => t.status === STATUS.SKIPPED && t.note !== 'Already uploaded').length,
        failed: failed.map((t) => ({ path: t.path, error: t.error })),
        ignored,
      };
      this.tree = { ...this.tree, [this.prefix]: { ...(this.tree[this.prefix] || {}), children: null, open: false } };
      this.reload();
      this.revealInTree(this.prefix);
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
.explorer { display: flex; flex-direction: column; gap: 6px; outline: none; }
.bar { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.bar .input, .bar button, .bar .file-btn { height: 30px; padding-top: 0; padding-bottom: 0; font-size: 13px; }
.icon { min-width: 30px; padding: 0 6px; background: transparent; border: 1px solid var(--hair); border-radius: 6px; color: inherit; cursor: pointer; }
.icon:disabled { opacity: .4; cursor: default; }
.icon.small { height: 22px !important; min-width: 22px; font-size: 11px; border: none; }
.path { flex: 1 1 260px; min-width: 200px; border: 1px solid var(--hair); border-radius: 6px; padding: 0 6px; height: 30px; display: flex; align-items: center; overflow: hidden; }
.path-input { width: 100%; border: none; height: 26px; }
.crumbs { display: flex; align-items: center; white-space: nowrap; overflow-x: auto; }
.crumbs a + a::before { content: '›'; margin: 0 6px; opacity: .6; }
.search { width: 180px; }
.compact { width: auto; }
.seg { display: inline-flex; border: 1px solid var(--hair); border-radius: 6px; overflow: hidden; }
.seg button { border: none; background: transparent; color: inherit; padding: 0 9px; cursor: pointer; }
.seg button.on { background: var(--accent); color: #fff; }
.file-btn { cursor: pointer; display: inline-flex; align-items: center; }
.series-bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding: 6px 8px; border-radius: 6px; background: rgba(94, 106, 210, .12); font-size: 13px; }
.body { display: flex; height: 68vh; min-height: 320px; border: 1px solid var(--hair); border-radius: 8px; overflow: hidden; }
.body.dropping { outline: 2px dashed var(--accent); outline-offset: -4px; }
.tree { width: 220px; min-width: 120px; max-width: 50%; resize: horizontal; overflow: auto; border-right: 1px solid var(--hair); padding: 4px 0; font-size: 13px; }
.node { display: flex; align-items: center; gap: 2px; white-space: nowrap; height: 24px; }
.node.cur { background: rgba(94, 106, 210, .18); }
.node a { color: inherit; overflow: hidden; text-overflow: ellipsis; }
.twisty { width: 18px; border: none; background: none; color: inherit; cursor: pointer; padding: 0; font-size: 11px; }
.pane { flex: 1; display: flex; flex-direction: column; min-width: 0; position: relative; }
.scroll { flex: 1; overflow-y: auto; }
.grid { display: grid; gap: 10px; padding: 8px; }
figure { margin: 0; cursor: pointer; border: 2px solid transparent; border-radius: 6px; padding: 4px; height: 186px; overflow: hidden; user-select: none; }
figure.sel, .row.sel { border-color: var(--accent); background: rgba(94, 106, 210, .14); }
.cut { opacity: .5; }
figure img, .ph { width: 100%; height: 140px; object-fit: contain; background: rgba(127, 127, 127, 0.1); }
.ph.folder { display: flex; align-items: center; justify-content: center; font-size: 48px; background: transparent; }
.ph.doc { display: flex; align-items: center; justify-content: center; font-weight: 700; letter-spacing: .05em; }
figcaption { font-size: 11px; word-break: break-all; }
.row { display: flex; align-items: center; gap: 8px; height: 28px; padding: 0 8px; border: 1px solid transparent; cursor: default; user-select: none; font-size: 13px; white-space: nowrap; }
.row.head { font-weight: 600; border-bottom: 1px solid var(--hair); }
.c-name { flex: 1; overflow: hidden; text-overflow: ellipsis; }
.c-size { width: 80px; text-align: right; }
.c-upd { width: 130px; }
.c-ref { width: 180px; overflow: hidden; text-overflow: ellipsis; }
.c-flag { width: 70px; text-align: right; }
.flag { display: inline-block; font-size: 10px; padding: 0 4px; margin-left: 3px; border-radius: 4px; }
.flag.pub { background: rgba(46, 160, 67, .25); }
.flag.unref { opacity: .6; }
.flag.link { background: rgba(94, 106, 210, .3); }
.flag.dup { background: rgba(210, 153, 34, .3); }
.empty { padding: 16px; }
.preview { width: 280px; min-width: 180px; max-width: 50%; resize: horizontal; direction: rtl; overflow: auto; border-left: 1px solid var(--hair); padding: 8px; }
.preview > * { direction: ltr; }
.preview img, .preview .ph { width: 100%; max-height: 300px; object-fit: contain; }
.pv-name { font-weight: 600; word-break: break-all; }
.table.small { font-size: 12px; }
.status { font-size: 12px; opacity: .85; display: flex; flex-wrap: wrap; gap: 4px; }
.report { font-size: 13px; padding: 6px 8px; border-radius: 6px; background: rgba(127,127,127,.1); }
.menu { position: fixed; z-index: 60; list-style: none; margin: 0; padding: 4px 0; min-width: 230px; background: var(--surface-2); border: 1px solid var(--hair); border-radius: 8px; box-shadow: 0 8px 24px rgba(0,0,0,.35); font-size: 13px; }
.menu li { padding: 5px 14px; cursor: pointer; }
.menu li:hover:not(.sep):not(.disabled) { background: rgba(94, 106, 210, .2); }
.menu li.sep { height: 1px; padding: 0; margin: 4px 0; background: var(--hair); cursor: default; }
.menu li.disabled { opacity: .45; cursor: default; }
.modal { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.75); display: flex; align-items: center; justify-content: center; z-index: 50; }
.panel { background: var(--surface-2); padding: 16px; border-radius: 8px; max-width: 560px; width: 92vw; max-height: 90vh; overflow: auto; }
.panel.wide { max-width: 1000px; }
.full { max-width: 100%; max-height: 60vh; display: block; margin: 0 auto 8px; }
.field.inline { display: flex; gap: 8px; margin: 8px 0; }
.folders { list-style: none; padding: 0; max-height: 30vh; overflow: auto; }
.doc-pages { display: flex; gap: 6px; overflow-x: auto; }
.doc-pages img { height: 140px; }
@media (max-width: 760px) { .tree, .preview { display: none; } }
</style>
