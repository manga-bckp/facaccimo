<template>
<!-- eslint-disable vue/no-mutating-props -->
  <div>
    <CloudImagePicker v-if="picker" :start="seriesFolder" :single="picker.replace >= 0" @close="picker = null" @pick="onPick"/>
    <div class="modal-overlay" v-if="isImporting" role="dialog" aria-modal="true" @click.self="isImporting = false" @keydown.esc="isImporting = false">
      <div class="modal-card">
        <header class="modal-card-head">
          <p class="modal-card-title">Import</p>
        </header>
        <section class="modal-card-body">
          <div v-if="importType === IMPORT_TYPE_REDDIT">
            Paste URL to Reddit Post
            <p class="is-italic">You can include multiple posts by pasting multiple URLs in separate lines</p>
          </div>
          <div v-else-if="importType === IMPORT_TYPE_GDRIVE">
            Paste URL to Google Drive shared image
            <p class="is-italic">You can include multiple images by pasting multiple URLs in separate lines</p>
          </div>
          <div v-else-if="importType === IMPORT_TYPE_IMGUR">
            Paste URL to Imgur album
            <p class="is-italic">You can include multiple albums by pasting multiple URLs in separate lines</p>
          </div>
          <div class="field">
            <div class="control">
              <textarea class="textarea" v-model="importContent"></textarea>
            </div>
          </div>
        </section>
        <footer class="modal-card-foot">
          <button class="btn-cancel" @click="isImporting = false">Cancel</button>
          <button class="btn-primary" @click="finishImport()">Import</button>
        </footer>
      </div>
    </div>

    <div>
      <div class="column">
        <div class="card">
          <header class="card-header">
            <p class="card-header-title">
              Chapter
            </p>
            <div class="buttons">
              <button class="btn-danger" @click="discard">Discard</button>
              <button class="btn-success" @click="save">Save</button>
            </div>
          </header>
          <div class="card-content">
            <div class="content">
              <section>
                <div class="field">
                  <label class="label">Title</label>
                  <div class="control">
                    <input class="input" v-model="chapter.title">
                  </div>
                </div>
                <div class="field is-grouped">
                  <div class="field" style="flex: 1;">
                    <label class="label">Volume</label>
                    <div class="control">
                      <input class="input" type="number" v-model="chapter.volume" @input="coerceVolume">
                    </div>
                  </div>
                  <div class="field" style="flex: 1;">
                    <label class="label">Last updated</label>
                    <div class="control">
                      <input class="input" type="datetime-local" v-model="datetimeLocal">
                    </div>
                  </div>
                </div>
                <div class="field">
                  <label class="label">Group name</label>
                  <div class="control">
                    <input class="input" v-model="groupName">
                  </div>
                </div>
                <div class="field">
                  <label class="checkbox">
                    <input type="checkbox" v-model="isProxy">
                    Proxy
                  </label>
                </div>
                <div v-if="isProxy" class="field">
                  <label class="label">Chapter URL</label>
                  <div class="control">
                    <input class="input" v-model="pages" @input="onProxyUrlChange">
                  </div>
                  <p class="help">Paste MangaDex/MangaSee/Imgur/MangaKatana URL above and it should be automatically turned into <code>/proxy/api/</code> URL</p>
                </div>
                <div v-else class="field">
                  <label class="label">List of image URLs</label>
                  <div class="control">
                    <textarea class="textarea" v-model="pages"></textarea>
                  </div>
                  <div v-if="cloud" class="cloud-row">
                    <label>Add
                      <select v-model="addWhere" class="input inline-select" aria-label="Where to add pages">
                        <option value="append">at the end</option>
                        <option value="insert">before page</option>
                        <option value="replace">replacing from page</option>
                      </select></label>
                    <input v-if="addWhere !== 'append'" v-model.number="addPosition" class="input narrow" type="number" min="1" aria-label="Page number">
                    <button class="btn-primary" @click="openPicker(-1)">Cloud images</button>
                    <button class="btn-cancel" @click="$emit('open-storage', seriesFolder)">Open storage folder</button>
                    <button class="btn-cancel" @click="showList = !showList">{{ showList ? 'Hide' : 'Show' }} pages ({{ pageList.length }})</button>
                  </div>
                  <ol v-if="showList" class="page-list">
                    <li v-for="(url, i) in pageList" :key="i + url">
                      <img v-if="previewFor(url)" :src="previewFor(url)" :alt="'Page ' + (i + 1)">
                      <div v-else class="ph"></div>
                      <span class="page-url" :title="url">{{ i + 1 }}. {{ shortUrl(url) }}</span>
                      <span class="page-actions">
                        <button class="btn-cancel" :disabled="i === 0" :aria-label="'Move page ' + (i + 1) + ' up'" @click="setPages(movePage(pageList, i, i - 1))">↑</button>
                        <button class="btn-cancel" :disabled="i === pageList.length - 1" :aria-label="'Move page ' + (i + 1) + ' down'" @click="setPages(movePage(pageList, i, i + 1))">↓</button>
                        <button v-if="cloud" class="btn-cancel" @click="openPicker(i)">Replace</button>
                        <button class="btn-cancel" :aria-label="'Remove page ' + (i + 1) + ' from this chapter'" @click="setPages(removePage(pageList, i))">Remove</button>
                      </span>
                    </li>
                  </ol>
                  <p v-if="showList" class="help">Removing a page only removes it from this chapter; the stored image is kept.</p>
                  <div class="has-text-right" style="margin-top: 8px;">
                    <button class="btn-primary" @click="openRedditDialog">Reddit Gallery</button>
                    <button class="btn-primary" @click="openGDriveDialog">Google Drive</button>
                    <button class="btn-primary" @click="openImgurDialog">Imgur Album</button>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
/* eslint-disable */
import Groups from "@/model/Groups";
import Reddit from "@/Reddit";
import GDrive from "@/GDrive";
import Imgur from "@/Imgur";
import PageProxy from "@/model/Proxy";
import { markRaw } from "vue";
import CloudImagePicker from "@/components/CloudImagePicker";
import { backendUrl, cloudApi } from "@/cloud/api";
import { deploymentMode } from "@/cloud/auth";
import { objectPathFromGatewayUrl } from "@/collection/migrate";
import { ThumbLoader } from "@/cloud/thumbs";
import { addPages, movePage, removePage, toList, toText } from "@/collection/pageList";

export default {
  name: 'ChapterEditor',
  components: { CloudImagePicker },
  emits: ['save', 'discard', 'loading', 'loaded', 'working', 'open-storage'],
  data: function () {
    return {
      cloud: deploymentMode === 'cloud',
      picker: null,
      addWhere: 'append',
      addPosition: 1,
      showList: false,
      previews: {},
      IMPORT_TYPE_REDDIT: 'reddit',
      IMPORT_TYPE_GDRIVE: 'gdrive',
      IMPORT_TYPE_IMGUR: 'imgur',
      isProxy: false,
      pages: '',
      pagesAtProxyOn: '',
      groupName: '',
      originalGroupName: '',
      datetime: new Date(),
      datetimeLocal: '',
      originalDatetimeLocal: '',
    savedFingerprint: '',
      isImporting: false,
      importType: null,
      importContent: ''
    }
  },
  beforeMount() {
    if (!this.chapter) return;
    this.isProxy = Groups.isProxy(this.chapter.groups);
    this.pages = Groups.getPages(this.chapter.groups);
    this.groupName = Groups.getGroupName(this.chapter.groups);
    this.originalGroupName = Groups.getGroupName(this.chapter.groups);
    this.datetime = this.chapter.getLastUpdated();
    // Convert to datetime-local format
    let d = this.datetime;
    if (!(d instanceof Date) || isNaN(d.getTime())) {
      d = new Date();
    }
    this.datetime = d;
    const pad = n => String(n).padStart(2, '0');
    this.datetimeLocal = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    this.originalDatetimeLocal = this.datetimeLocal;
    // Fingerprint of the chapter as it stands when the editor opens or after
    // a save; used to show the discard confirmation only when there are
    // unsaved edits.
    this.savedFingerprint = this.computeFingerprint();
    // Unfinished edits restored from a saved draft.
    if (this.working && this.working.key === this.chapterKey) {
      this.pages = this.working.pages;
      this.groupName = this.working.groupName;
      this.isProxy = !!this.working.isProxy;
    }
  },
  created() {
    if (this.cloud) this.loader = markRaw(new ThumbLoader({ sign: (paths) => cloudApi.sign(paths), concurrency: 4 }));
  },
  beforeUnmount() {
    if (this.loader) this.loader.destroy();
  },
  computed: {
    pageList() {
      return toList(this.pages);
    },
  },
  watch: {
    chapter() {
      this.beforeMount();
    },
    pages() { this.reportWorking(); },
    groupName() { this.reportWorking(); },
    isProxy(newVal, oldVal) {
      if (newVal && !oldVal) {
        this.pagesAtProxyOn = this.pages;
        this.onProxyUrlChange();
      }
    }
  },
  methods: {
    movePage,
    removePage,
    reportWorking() {
      this.$emit('working', { key: this.chapterKey, pages: this.pages, groupName: this.groupName, isProxy: this.isProxy });
    },
    setPages(list) {
      this.pages = toText(list);
    },
    shortUrl(url) {
      const p = objectPathFromGatewayUrl(backendUrl, url);
      return p ? 'cloud: ' + p.replace(/^manga\//, '') : url;
    },
    // Private images are previewed through short-lived signed URLs; others load directly.
    previewFor(url) {
      const path = this.cloud && objectPathFromGatewayUrl(backendUrl, url);
      if (!path) return /^https?:\/\//.test(url) ? url : null;
      if (this.previews[path]) return this.previews[path];
      const ready = this.loader.want({ path }, (u) => { this.previews = { ...this.previews, [path]: u }; });
      return ready;
    },
    openPicker(replaceIndex) {
      this.picker = { replace: replaceIndex };
    },
    onPick(urls) {
      const replace = this.picker.replace;
      this.picker = null;
      if (replace >= 0) this.setPages(addPages(this.pageList, urls.slice(0, 1), 'replace', replace + 1));
      else this.setPages(addPages(this.pageList, urls, this.addWhere, this.addPosition));
      this.showList = true;
    },
    coerceVolume() {
      if (this.chapter && this.chapter.volume === null) {
        this.chapter.volume = '';
      }
    },
    computeFingerprint() {
      const c = this.chapter;
      let groups = {};
      if (c && c.groups && typeof c.groups === 'object') {
        try { groups = JSON.parse(JSON.stringify(c.groups)); } catch (e) { groups = c.groups; }
      }
      return JSON.stringify({
        title: c ? (c.title || '') : '',
        volume: c ? (c.volume || '') : '',
        last_updated: c ? (c.last_updated || '') : '',
        groups,
        pages: this.pages || '',
        groupName: this.groupName || '',
        isProxy: !!this.isProxy,
        datetimeLocal: this.datetimeLocal || ''
      });
    },
    hasUnsavedChanges() {
      return this.computeFingerprint() !== this.savedFingerprint;
    },
    async discard() {
      // Only warn when there are actual unsaved edits; skip the dialog
      // otherwise (no changes, or changes already saved/sent to GitHub).
      if (this.hasUnsavedChanges()) {
        const ok = await this.$confirm({
          title: 'Discard changes?',
          content: 'All unsaved edits to this chapter will be lost.',
          positiveText: 'Discard',
          negativeText: 'Keep editing',
          type: 'warning'
        });
        if (!ok) return;
      }
      this.$emit('discard');
    },
    save() {
      const dateChanged = this.datetimeLocal !== this.originalDatetimeLocal;
      if (dateChanged) {
        const date = new Date(this.datetimeLocal);
        if (isNaN(date.getTime())) {
          this.$message.error('Invalid date');
          return;
        }
        this.chapter.setLastUpdated(date);
      }
      // Copy into a null-proto map and drop dangerous keys to avoid
      // prototype pollution from repo-controlled JSON.
      const groups = Object.create(null);
      if (this.chapter.groups && typeof this.chapter.groups === 'object') {
        for (const k of Object.keys(this.chapter.groups)) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
          groups[k] = this.chapter.groups[k];
        }
      }
      // '' is a valid group key (chapters created by batch create or imports),
      // so test for the key itself rather than for a truthy name.
      if (this.originalGroupName !== this.groupName &&
          Object.prototype.hasOwnProperty.call(groups, this.originalGroupName)) {
        delete groups[this.originalGroupName];
      }
      if (this.groupName !== this.originalGroupName &&
          Object.prototype.hasOwnProperty.call(groups, this.groupName)) {
        this.$message.error('A group with that name already exists');
        return;
      }
      Object.assign(groups, Groups.getGroups(this.groupName, this.pages, this.isProxy));
      this.chapter.groups = groups;
      // The save was accepted; treat the current state as the baseline so
      // a subsequent discard does not prompt.
      this.savedFingerprint = this.computeFingerprint();
      this.$emit('save', this.chapterKey, this.chapter);
    },
    openRedditDialog() {
      this.importType = this.IMPORT_TYPE_REDDIT;
      this.importContent = '';
      this.isImporting = true;
    },
    openGDriveDialog() {
      this.importType = this.IMPORT_TYPE_GDRIVE;
      this.importContent = '';
      this.isImporting = true;
    },
    openImgurDialog() {
      this.importType = this.IMPORT_TYPE_IMGUR;
      this.importContent = '';
      this.isImporting = true;
    },
    finishImport() {
      if (this.importType === this.IMPORT_TYPE_REDDIT) {
        this.parseReddit(this.importContent);
      } else if (this.importType === this.IMPORT_TYPE_GDRIVE) {
        this.parseGDrive(this.importContent);
      } else if (this.importType === this.IMPORT_TYPE_IMGUR) {
        this.parseImgur(this.importContent);
      }
    },
    parseGDrive(urls) {
      if (GDrive.isGDriveUrl(urls)) {
        this.isImporting = false;
        try {
          this.pages += (this.pages.length === 0 ? '' : '\n') + GDrive.getImgArray(urls).join('\n');
        } catch (error) {
          this.$message.error(error && error.message ? error.message : 'Failed to read Google Drive URLs!');
        }
      } else {
        this.$message.error('URLs are not a valid Google Drive URLs!');
      }
    },
    parseReddit(urls) {
      if (Reddit.isRedditUrl(urls)) {
        this.isImporting = false;
        this.$emit('loading', 'Getting data from Reddit');
        Reddit.getImgArray(urls).then(result => {
          if (result.urls.length > 0) {
            this.pages += (this.pages.length === 0 ? '' : '\n') + result.urls.join('\n');
          }
          this.$emit('loaded');
          if (result.urls.length === 0) {
            this.$message.error('No images found in the pasted Reddit post(s).');
          } else if (result.failures.length > 0) {
            this.$message.warning(result.failures.length + ' of ' + result.attempted +
                ' Reddit post(s) could not be imported: ' + result.failures[0].message);
          }
        })
            .catch(error => {
              this.$emit('loaded');
              this.$message.error('Failed to parse Reddit Galleries! ' + (error && error.message ? error.message : 'Please try again later.'));
            });
      } else {
        this.$message.error('URLs are not a valid Reddit Posts!');
      }
    },
    parseImgur(urls) {
      if (Imgur.isImgurUrl(urls)) {
        this.isImporting = false;
        this.$emit('loading', 'Getting data from Imgur');
        Imgur.getImgArray(urls).then(value => {
          if (!value || value.length === 0) {
            this.$emit('loaded');
            return;
          }
          this.pages += (this.pages.length === 0 ? '' : '\n') + value.join('\n');
          this.$emit('loaded');
        })
            .catch(() => {
              this.$emit('loaded');
              this.$message.error('Failed to get images from Imgur! You can use the imgur proxy instead.');
            });
      } else {
        this.$message.error('URLs are not a valid Imgur albums!');
      }
    },
    onProxyUrlChange() {
      let proxy = PageProxy.getProxyByUrl(this.pages);
      if (proxy) {
        this.pages = proxy.getProxyUrl(this.pages);
      }
    }
  },
  props: {
    chapter: Object,
    chapterKey: String,
    seriesFolder: { type: String, default: 'manga/' },
    working: { type: Object, default: null }
  }
}
</script>

<style scoped>
  .cloud-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 8px; }
  .inline-select { display: inline-block; width: auto; }
  .narrow { width: 5em; }
  .page-list { list-style: none; padding: 0; max-height: 60vh; overflow: auto; }
  .page-list li { display: flex; gap: 8px; align-items: center; padding: 4px 0; border-bottom: 1px solid var(--hair); }
  .page-list img, .page-list .ph { width: 48px; height: 64px; object-fit: cover; background: rgba(127, 127, 127, .15); flex: none; }
  .page-url { flex: 1; font-size: 12px; word-break: break-all; }
  .page-actions { display: flex; gap: 4px; }
  .page-actions .btn-cancel { padding: 4px 8px; }
  .is-italic {
    font-style: italic;
    color: var(--ink-3);
    font-size: 12.5px;
  }
  code {
    background: #0e1013;
    color: var(--ink);
    padding: 2px 6px;
    border-radius: 4px;
    font-size: 12px;
  }
  .modal-overlay {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background: rgba(4, 5, 7, .72);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1000;
  }
  .modal-card {
    background: var(--surface);
    border: 1px solid var(--hair);
    border-radius: 12px;
    box-shadow: 0 30px 70px rgba(0, 0, 0, .6);
    color: var(--ink);
    max-width: 500px;
    width: 90%;
    max-height: 80vh;
    overflow-y: auto;
  }
  .modal-card-head {
    padding: 14px 18px;
    border-bottom: 1px solid var(--hair);
  }
  .modal-card-title {
    font-size: 15px;
    font-weight: 600;
    color: var(--ink);
  }
  .modal-card-body {
    padding: 18px;
    color: var(--ink-2);
  }
  .modal-card-foot {
    padding: 14px 18px;
    border-top: 1px solid var(--hair);
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
  .btn-cancel {
    background: var(--surface-2);
    border: 1px solid var(--hair);
    color: var(--ink);
    border-radius: 7px;
    padding: 8px 16px;
    cursor: pointer;
    font-size: 13.5px;
  }
  .btn-primary {
    background: var(--accent);
    border: 0;
    color: #fff;
    border-radius: 7px;
    padding: 8px 16px;
    cursor: pointer;
    font-size: 13.5px;
    font-weight: 500;
  }
  .btn-primary:hover { background: var(--accent-hi); }
  .btn-danger {
    background: var(--danger);
    border: 0;
    color: #fff;
    border-radius: 7px;
    padding: 8px 16px;
    cursor: pointer;
    font-size: 13.5px;
  }
  .btn-success {
    background: #2f9e63;
    border: 0;
    color: #fff;
    border-radius: 7px;
    padding: 8px 16px;
    cursor: pointer;
    font-size: 13.5px;
  }
</style>
