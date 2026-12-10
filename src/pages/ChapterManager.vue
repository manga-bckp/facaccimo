<template>
<!-- eslint-disable vue/no-mutating-props -->
  <div>
    <CloudImagePicker v-if="coverPicker" single :start="'manga/' + (series.title || name.replace(/\.json$/i, '')) + '/'"
                      @close="coverPicker = false" @pick="(urls) => { series.cover = urls[0]; coverPicker = false; }"/>
    <MetadataReview v-if="review" :title="review.title" :provider="review.provider" :fields="review.fields" :chapters="review.chapters"
                    @close="review = null" @apply="applyReview"/>
    <!-- MangaBaka modal -->
    <div v-if="isSearching" class="modal-overlay" role="dialog" aria-modal="true" @click.self="closeMangaBaka">
      <div class="modal-card">
        <header class="modal-card-head">
          <p class="modal-card-title">MangaBaka<span v-if="mbTotal" class="mb-total"> ({{ mbTotal }} total)</span></p>
        </header>
        <section class="modal-card-body">
          <div class="search-row">
            <input class="input" v-model="mbQuery" placeholder="Title, alternative title, MangaBaka URL or ID" aria-label="MangaBaka search" @keyup.enter="searchMangaBaka">
            <button class="btn-primary" @click="searchMangaBaka">Search</button>
          </div>
          <p v-if="mbLoading" class="mb-muted">Loading…</p>
          <template v-else>
            <p v-if="mbResults.length === 0" class="mb-muted">No matches found.</p>
            <button v-for="result in mbResults" :key="result.id" class="mb-item"
                    @click="pickMangaBaka(result)">
              <span class="mb-title">{{ result.title }}</span>
              <span class="mb-meta">{{ [result.type, result.year, result.status].filter(Boolean).join(' · ') }}</span>
            </button>
          </template>
        </section>
        <footer class="modal-card-foot">
          <button class="btn-cancel" @click="closeMangaBaka">Cancel</button>
        </footer>
      </div>
    </div>

    <!-- MangaDex modal -->
    <div v-if="isCoverSearching" class="modal-overlay" role="dialog" aria-modal="true" @click.self="closeCoverSearch">
      <div class="modal-card">
        <header class="modal-card-head">
          <p class="modal-card-title">MangaDex {{ { chapters: 'chapter titles and volumes', cover: 'covers', metadata: 'metadata' }[mdMode] }}</p>
        </header>
        <section class="modal-card-body">
          <div class="search-row">
            <input class="input" v-model="mdQuery" placeholder="Title, alternative title, MangaDex URL or ID" aria-label="MangaDex search" @keyup.enter="searchMangaDex">
            <button class="btn-primary" @click="searchMangaDex">Search</button>
          </div>
          <p v-if="mdLoading" class="mb-muted">Loading…</p>
          <template v-else>
            <p v-if="mdResults.length === 0" class="mb-muted">No matches found.</p>
            <button v-for="result in mdResults" :key="result.id" class="mb-item"
                    @click="pickMangaDexCover(result)" :disabled="mdMode === 'cover' && !result.coverUrl">
              <span v-if="mdMode === 'cover' && result.coverUrl && mdCoverUrls[result.id]" class="md-thumb-wrap">
                <img :src="mdCoverUrls[result.id]" alt="" class="md-thumb">
              </span>
              <span v-else-if="mdMode === 'cover' && result.coverUrl" class="md-thumb md-thumb-placeholder">…</span>
              <span class="mb-text">
                <span class="mb-title">{{ result.title }}</span>
                <span class="mb-meta">{{ [result.year, result.status].filter(Boolean).join(' · ') }}</span>
              </span>
            </button>
          </template>
        </section>
        <footer class="modal-card-foot">
          <button class="btn-cancel" @click="closeCoverSearch">Cancel</button>
        </footer>
      </div>
    </div>

    <!-- Import titles modal -->
    <div v-if="isImportingTitles" class="modal-overlay" role="dialog" aria-modal="true" @click.self="closeTitleImport">
      <div class="modal-card">
        <header class="modal-card-head">
          <p class="modal-card-title">Import titles</p>
        </header>
        <section class="modal-card-body">
          <p class="mb-muted">One chapter per line: "Chapter 27: Mash Burnedead and High-Tier Speed Magic". A leading bullet (- or *) is optional; "chapter" may be any case. Blank lines are ignored; lines that do not match are skipped.</p>
          <textarea class="textarea" v-model="titleImportContent" placeholder="Chapter 27: Mash Burnedead and High-Tier Speed Magic"></textarea>
        </section>
        <footer class="modal-card-foot">
          <button class="btn-cancel" @click="closeTitleImport">Cancel</button>
          <button class="btn-primary" @click="applyChapterTitles">Apply</button>
        </footer>
      </div>
    </div>

    <div>
      <div class="column">
        <div class="card">
          <header class="card-header">
            <p class="card-header-title">
              Overview
            </p>
            <div class="buttons">
              <button class="btn-primary" @click="openMangaDex('metadata')">MangaDex metadata</button>
              <button class="btn-primary" @click="openMangaBaka">
                Fetch metadata
              </button>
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
                    <input class="input" v-model="series.title">
                  </div>
                </div>
                <div class="field is-grouped">
                  <div class="field" style="flex: 1;">
                    <label class="label">Artist</label>
                    <div class="control">
                      <input class="input" v-model="series.artist">
                    </div>
                  </div>
                  <div class="field" style="flex: 1;">
                    <label class="label">Author</label>
                    <div class="control">
                      <input class="input" v-model="series.author">
                    </div>
                  </div>
                </div>
                <div class="field">
                  <label class="label">Description</label>
                  <div class="control">
                    <textarea class="textarea" v-model="series.description"></textarea>
                  </div>
                </div>
                <div class="field is-grouped">
                  <div class="field" style="flex: 1;">
                    <label class="label">Cover URL</label>
                    <div class="control">
                      <input class="input" v-model="series.cover">
                    </div>
                  </div>
                  <div class="control" style="align-self: flex-end;">
                    <button class="btn-primary" @click="openMangaDex('cover')">Fetch cover</button>
                    <button v-if="cloud" class="btn-primary" @click="coverPicker = true">Cloud cover</button>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </div>
      </div>
    </div>
    <div>
      <div class="column">
        <div class="card">
          <header class="card-header">
            <p class="card-header-title">
              Chapters
            </p>
          </header>
          <div class="card-content">
            <div class="content">
              <div class="has-text-right" style="margin-bottom: 12px;">
                <button class="btn-primary" @click="openMangaDex('chapters')">Fetch chapters</button>
                <button class="btn-primary" :disabled="checkedRows.length === 0" @click="groupEdit()">Group edit volume</button>
                <button class="btn-danger" :disabled="checkedRows.length === 0" @click="deleteSelected()">Delete selected<span v-if="checkedRows.length"> ({{ checkedRows.length }})</span></button>
                <button class="btn-primary" @click="addNewChapter()">Add new chapter</button>
                <button class="btn-primary" @click="batchCreateChapters()">Batch create</button>
                <button class="btn-primary" @click="openTitleImport()">Import titles</button>
                <button v-if="cloud" class="btn-primary" @click="$emit('open-storage')">Storage folder</button>
              </div>
            <div class="table-wrap">
              <table class="chapter-table">
              <thead>
                <tr>
                  <th class="select-cell">
                    <input type="checkbox"
                           :checked="allSelected"
                           :indeterminate.prop="someSelected"
                           @change="toggleAll"
                           aria-label="Select all chapters">
                  </th>
                  <th>Chapter number</th>
                  <th>Title</th>
                  <th>Volume</th>
                  <th>Last updated</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="chapter in sortedChapters" :key="chapter">
                  <td class="select-cell">
                    <input type="checkbox"
                           :checked="isChecked(chapter)"
                           @change="toggleRow(chapter)"
                           :aria-label="'Select chapter ' + chapter">
                  </td>
                  <td>{{ chapter }}</td>
                  <td>{{ series.chapters[chapter] ? (series.chapters[chapter].title || '') : '' }}</td>
                  <td>{{ series.chapters[chapter] ? (series.chapters[chapter].volume || '') : '' }}</td>
                  <td>{{ series.chapters[chapter] ? '' + new Date(series.chapters[chapter].getLastUpdated()).toLocaleDateString() : '' }}</td>
                  <td>
                    <div class="buttons">
                      <button class="btn-primary" @click="editChapter(chapter)">Edit</button>
                      <button class="btn-danger" @click="confirmDelete(chapter)">Delete</button>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
              </div>
              <div v-if="sortedChapters.length === 0" class="has-text-centered">No chapters</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
/* eslint-disable */
import Chapter from "@/model/Chapter";
import Groups from "@/model/Groups";
import MangaBaka from "@/model/MangaBaka";
import MangaDex from "@/model/MangaDex";
import CorsProxy from "@/CorsProxy";
import CloudImagePicker from "@/components/CloudImagePicker";
import MetadataReview from "@/components/MetadataReview";
import { proposeSeriesFields, applySeriesFields, proposeChapterMeta, applyChapterMeta, normalizeChapterNumber, parseMetadataQuery } from "@/collection/metadataMerge";
import { deploymentMode } from "@/cloud/auth";

// Guard against a typo in the batch range locking up the tab.
const MAX_BATCH = 500;
// One "Chapter 27: Some title" line; an optional bullet and any case are allowed.
const TITLE_LINE_REGEX = /^\s*(?:[-*]\s*)?chapter\s+([^\s:]+)\s*:\s*(.+?)\s*$/i;
// Sentinel group set used for freshly created chapters that have no pages yet.
const EMPTY_GROUPS = { "": [""] };

export default {
  name: 'ChapterManager',
  components: { CloudImagePicker, MetadataReview },
  data: function () {
    return {
      cloud: deploymentMode === 'cloud',
      coverPicker: false,
      review: null,
      checkedRows: [],
      isSearching: false,
      mbLoading: false,
      mbQuery: '',
      mbResults: [],
      mbTotal: 0,
      isCoverSearching: false,
      mdLoading: false,
      mdQuery: '',
      mdResults: [],
      mdCoverUrls: {},
      mdMode: 'cover',
      isImportingTitles: false,
      titleImportContent: ''
    }
  },
  computed: {
    sortedChapters() {
      const chapters = (this.series && this.series.chapters) ? this.series.chapters : {};
      return Object.keys(chapters).sort(this.compareChapterNames);
    },
    allSelected() {
      return this.sortedChapters.length > 0 && this.checkedRows.length === this.sortedChapters.length;
    },
    someSelected() {
      return this.checkedRows.length > 0 && this.checkedRows.length < this.sortedChapters.length;
    }
  },
  watch: {
    'series.chapters': {
      deep: true,
      handler() {
        const ch = (this.series && this.series.chapters) ? this.series.chapters : {};
        this.checkedRows = (this.checkedRows || []).filter(k => Object.prototype.hasOwnProperty.call(ch, k));
      }
    }
  },
  methods: {
    openMangaBaka() {
      const query = this.seriesQuery();
      this.mbQuery = query;
      this.mbResults = [];
      this.mbTotal = 0;
      this.isSearching = true;
      if (query) this.searchMangaBaka();
    },
    closeMangaBaka() {
      if (this.metaAbort) this.metaAbort.abort();
      this.isSearching = false;
      this.mbLoading = false;
    },
    newMetaRequest() {
      if (this.metaAbort) this.metaAbort.abort();
      this.metaAbort = new AbortController();
      return this.metaAbort.signal;
    },
    async searchMangaBaka() {
      const q = parseMetadataQuery(this.mbQuery);
      if (!q.id && !q.query) return;
      const signal = this.newMetaRequest();
      if (q.provider === 'mangadex') {
        this.closeMangaBaka();
        this.mdQuery = this.mbQuery;
        this.mdMode = 'metadata';
        this.isCoverSearching = true;
        return this.searchMangaDex();
      }
      if (q.id) return this.pickMangaBaka({ id: q.id });
      this.mbLoading = true;
      try {
        const { results, total } = await MangaBaka.search(q.query, 10, 1, signal);
        this.mbResults = results;
        this.mbTotal = total;
      } catch (error) {
        if (error.name !== 'AbortError') this.$message.error(error.message);
      } finally {
        if (!signal.aborted) this.mbLoading = false;
      }
    },
    async pickMangaBaka(result) {
      const signal = this.newMetaRequest();
      this.mbLoading = true;
      try {
        const data = MangaBaka.toImport(await MangaBaka.getSeries(result.id, signal));
        this.openFieldReview('MangaBaka', data);
        this.isSearching = false;
      } catch (error) {
        if (error.name !== 'AbortError') this.$message.error('Could not load series: ' + error.message);
      } finally {
        if (!signal.aborted) this.mbLoading = false;
      }
    },
    openFieldReview(provider, data) {
      const fields = proposeSeriesFields(this.series, data, provider);
      if (!fields.length) return this.$message.warning(provider + ' has no metadata for this series');
      this.review = { title: 'Import metadata from ' + provider, provider, fields, chapters: null };
    },
    async applyReview({ addMissing }) {
      const r = this.review;
      this.review = null;
      if (r.fields) {
        applySeriesFields(this.series, r.fields);
        const n = r.fields.filter((f) => f.selected && !f.same).length;
        if (n) this.$emit('dirty');
        this.$message.success(n + ' field(s) imported from ' + r.provider);
      }
      if (r.chapters) {
        const changed = applyChapterMeta(this.series.chapters, r.chapters.rows);
        let added = 0;
        if (addMissing) {
          for (const key of r.chapters.unmatched) {
            const src = r.chapters.source.find((c) => normalizeChapterNumber(c.number) === key);
            if (src && !this.series.chapters[src.number]) {
              this.series.chapters[src.number] = new Chapter(src.title, src.volume, src.lastUpdated, EMPTY_GROUPS);
              added++;
            }
          }
        }
        if (changed || added) this.$emit('dirty');
        this.$message.success(changed + ' title/volume change(s)' + (added ? ', ' + added + ' chapter(s) created' : ''));
      }
    },
    openMangaDex(mode) {
      this.mdMode = mode || 'cover';
      this.revokeCoverUrls();
      this.mdQuery = this.seriesQuery();
      this.mdResults = [];
      this.isCoverSearching = true;
      if (this.mdQuery) this.searchMangaDex();
    },
    async searchMangaDex() {
      const q = parseMetadataQuery(this.mdQuery);
      if (!q.id && !q.query) return;
      const signal = this.newMetaRequest();
      if (q.provider === 'mangadex') return this.pickMangaDexCover({ id: q.id, title: q.id, coverUrl: null });
      this.mdLoading = true;
      this.revokeCoverUrls();
      try {
        const results = await MangaDex.search(q.query, 10, signal);
        this.mdResults = results;
        if (this.mdMode === 'cover') {
          results.forEach(result => {
            if (!result.coverUrl) return;
            CorsProxy.get(result.coverUrl, { 'User-Agent': 'facaccimo/1.0 (local tool)' })
                .then(response => {
                  if (!response.ok) throw new Error('HTTP ' + response.status);
                  return response.blob();
                })
                .then(blob => {
                  const url = URL.createObjectURL(blob);
                  if (!this.isCoverSearching || signal.aborted) {
                    URL.revokeObjectURL(url);
                    return;
                  }
                  this.mdCoverUrls[result.id] = url;
                })
                .catch(() => { /* leave placeholder */ });
          });
        }
      } catch (error) {
        if (error.name !== 'AbortError') this.$message.error(error.message);
      } finally {
        if (!signal.aborted) this.mdLoading = false;
      }
    },
    async pickMangaDexCover(result) {
      const signal = this.newMetaRequest();
      if (this.mdMode === 'metadata') {
        this.mdLoading = true;
        try {
          this.openFieldReview('MangaDex', MangaDex.toImport(await MangaDex.getSeries(result.id, signal)));
          this.closeCoverSearch();
        } catch (error) {
          if (error.name !== 'AbortError') this.$message.error(error.message);
        } finally {
          this.mdLoading = false;
        }
        return;
      }
      if (this.mdMode === 'chapters') {
        this.$emit('loading', 'Fetching chapters from MangaDex');
        try {
          const source = await MangaDex.getChapters(result.id, signal, { allReleases: true });
          const proposal = proposeChapterMeta(this.series.chapters, source);
          this.closeCoverSearch();
          if (!proposal.rows.length && !proposal.unmatched.length) {
            this.$message.warning('MangaDex has no chapter titles or volumes for this series');
          } else {
            this.review = { title: 'Chapter titles and volumes from MangaDex · ' + result.title, provider: 'MangaDex', fields: null, chapters: { ...proposal, source } };
          }
        } catch (error) {
          if (error.name !== 'AbortError') this.$message.error('Failed to fetch chapters: ' + error.message);
        } finally {
          this.$emit('loaded');
        }
        return;
      }
      if (!result.coverUrl) {
        this.$message.warning('No cover available for this result');
        return;
      }
      this.series.cover = result.coverUrl;
      this.revokeCoverUrls();
      this.isCoverSearching = false;
      this.$message.success('Cover URL set from MangaDex!');
    },
    isChecked(key) {
      return this.checkedRows.indexOf(key) !== -1;
    },
    toggleRow(key) {
      const index = this.checkedRows.indexOf(key);
      if (index === -1) {
        this.checkedRows.push(key);
      } else {
        this.checkedRows.splice(index, 1);
      }
    },
    toggleAll(event) {
      this.checkedRows = event.target.checked ? this.sortedChapters.slice() : [];
    },
    async groupEdit() {
      const value = await this.$prompt({
        title: 'Set volume',
        text: 'Volume for ' + this.checkedRows.length + ' selected chapter(s).',
        placeholder: 'e.g. 3',
        positiveText: 'Apply'
      });
      if (value === null) return;
      this.checkedRows.forEach(e => {
        this.series.chapters[e].volume = value;
      });
      this.checkedRows = [];
      this.$message.success('Volume set!');
    },
    deleteChapter(number) {
      delete this.series.chapters[number];
      this.checkedRows = this.checkedRows.filter(key => key !== number);
      this.$message.success('Chapter deleted!')
    },
    async confirmDelete(number) {
      const ok = await this.$confirm({
        title: 'Delete chapter ' + number,
        content: 'This removes the chapter and its links from the series.',
        positiveText: 'Delete',
        type: 'error'
      });
      if (!ok) return;
      this.deleteChapter(number);
    },
    // Batch version of confirmDelete for every chapter ticked in the table.
    async deleteSelected() {
      const keys = this.checkedRows.slice();
      if (keys.length === 0) {
        return;
      }
      const label = keys.length === 1 ? 'chapter' : 'chapters';
      const preview = keys.slice(0, 10).join(', ') + (keys.length > 10 ? ', …' : '');
      const ok = await this.$confirm({
        title: 'Delete ' + keys.length + ' ' + label,
        content: 'Remove ' + label + ' ' + preview + ' and their links from this series? Nothing is written to GitHub until you press Save.',
        positiveText: 'Delete ' + keys.length,
        negativeText: 'Cancel',
        type: 'error'
      });
      if (!ok) {
        return;
      }
      keys.forEach(key => {
        delete this.series.chapters[key];
      });
      this.checkedRows = [];
      this.$message.success(keys.length + ' ' + label + ' deleted. Press Save to keep the change.');
    },
    editChapter(number) {
      let lastVolume = '';
      let lastGroup = '';
      // sortedChapters is descending (compareChapterNames default isAsc=false),
      // so keys[0] is the highest chapter; its volume/group seed new chapters.
      let keys = this.sortedChapters;
      if (keys.length > 0) {
        let lastChapter = this.series.chapters[keys[0]];
        lastVolume = lastChapter ? lastChapter.volume : '';
        lastGroup = lastChapter ? Groups.getGroupName(lastChapter.groups) : '';
      }
      this.$emit('chapter', number, this.series.chapters[number] ?? new Chapter(number, lastVolume, null, Groups.getImagesGroup(lastGroup, '')));
    },
    async addNewChapter() {
      let key = '';
      let maxNum = null;
      for (const k of Object.keys(this.series.chapters)) {
        const n = Number(k);
        if (!isNaN(n) && (maxNum === null || n > maxNum)) {
          maxNum = n;
        }
      }
      if (maxNum !== null) {
        key = maxNum + 1;
      }
      const value = await this.$prompt({
        title: 'New chapter',
        text: 'Chapter number',
        defaultValue: key + '',
        positiveText: 'Create',
        validate: value => {
            const trimmed = String(value).trim();
            if (trimmed === '') {
              return 'Chapter number cannot be empty';
            }
            if (!/^[A-Za-z0-9._-]+$/.test(trimmed)) {
              return 'Invalid chapter key';
            }
            if (Object.prototype.hasOwnProperty.call(this.series.chapters, trimmed)) {
              return 'Chapter ' + trimmed + ' already exists';
            }
            return null;
          }
      });
      if (value !== null) {
        this.editChapter(value.trim());
      }
    },
    async batchCreateChapters() {
      const numbers = this.sortedChapters.map(Number).filter(n => !isNaN(n));
      const highest = numbers.length ? numbers.reduce((a, b) => Math.max(a, b), 0) : 0;
      const next = String(highest + 1);

      const values = await this.$promptPair({
        title: 'Batch create chapters',
        text: 'Creates an empty chapter for every whole number in the range. Existing chapters are left untouched.',
        fields: [
          { key: 'from', label: 'From', placeholder: '1', defaultValue: '1' },
          { key: 'to', label: 'To', placeholder: next, defaultValue: next }
        ],
        positiveText: 'Create',
        validate: range => {
          const from = Number(range.from);
          const to = Number(range.to);
          if (!Number.isInteger(from) || from < 1) {
            return 'Start must be a whole number of 1 or more';
          }
          if (!Number.isInteger(to) || to < from) {
            return 'End must be a whole number, at least the start';
          }
          if (to - from + 1 > MAX_BATCH) {
            return 'That is more than ' + MAX_BATCH + ' chapters at once \u2014 use a smaller range';
          }
          return null;
        }
      });
      if (!values) return;

      const from = Number(values.from);
      const to = Number(values.to);
      let added = 0;
      for (let i = from; i <= to; i++) {
        const key = String(i);
        if (!this.series.chapters[key]) {
          this.series.chapters[key] = new Chapter('', '', null, EMPTY_GROUPS);
          added++;
        }
      }
      this.$message.success(added + ' chapter(s) created!');
    },
    // "Import titles" modal helpers: open/close the modal and parse the
    // pasted lines ("Chapter 27: Some title", optional bullet, any case).
    openTitleImport() {
      this.titleImportContent = '';
      this.isImportingTitles = true;
    },
    closeTitleImport() {
      this.isImportingTitles = false;
    },
    parseChapterTitles(text) {
      const titles = Object.create(null);
      let ignored = 0;
      const lines = String(text == null ? '' : text).split(/\r?\n/);
      for (const line of lines) {
        if (line.trim() === '') continue;
        const match = TITLE_LINE_REGEX.exec(line);
        if (!match) {
          ignored++;
          continue;
        }
        const title = match[2].trim();
        if (title === '') {
          ignored++;
          continue;
        }
        titles[match[1]] = title;
      }
      return { titles, ignored };
    },
    applyChapterTitles() {
      const chapters = (this.series && this.series.chapters) ? this.series.chapters : {};
      const parsed = this.parseChapterTitles(this.titleImportContent);
      const titles = parsed.titles;
      let updated = 0;
      const missing = [];
      for (const key of Object.keys(titles)) {
        if (!Object.prototype.hasOwnProperty.call(chapters, key)) {
          missing.push(key);
          continue;
        }
        const chapter = chapters[key];
        if (chapter && chapter.title !== titles[key]) {
          chapter.title = titles[key];
          updated++;
        }
      }
      this.isImportingTitles = false;
      let summary = updated + ' updated, ' + parsed.ignored + ' ignored, ' + missing.length + ' missing';
      if (missing.length > 0) {
        summary += ' (' + missing.join(', ') + ')';
      }
      if (updated > 0) {
        this.$message.success('Import titles: ' + summary);
      } else {
        this.$message.warning('Import titles: ' + summary);
      }
      if (updated > 0) {
        this.$emit('dirty');
      }
    },
    discard() {
      this.$emit('discard');
    },
    save() {
      this.$emit('save', this.name, this.series);
    },
    revokeCoverUrls() {
      Object.values(this.mdCoverUrls).forEach(url => URL.revokeObjectURL(url));
      this.mdCoverUrls = {};
    },
    closeCoverSearch() {
      if (this.metaAbort) this.metaAbort.abort();
      this.mdLoading = false;
      this.revokeCoverUrls();
      this.isCoverSearching = false;
    },
    seriesQuery() {
      return (this.series.title || this.name || '').replace(/\.json$/i, '').trim();
    },
    compareChapterNames(a, b, isAsc = false) {
      if (a === b) return 0;
      const na = Number(a);
      const nb = Number(b);
      const aNum = !isNaN(na) && String(a).trim() !== '';
      const bNum = !isNaN(nb) && String(b).trim() !== '';
      if (aNum && bNum) {
        return isAsc ? na - nb : nb - na;
      }
      if (aNum) return -1;
      if (bNum) return 1;
      return isAsc ? String(a).localeCompare(String(b)) : String(b).localeCompare(String(a));
    }
  },
  beforeUnmount() {
    this.revokeCoverUrls();
  },
  props: {
    series: Object,
    name: String
  }
}
</script>

<style scoped>
  /* ... (keeping existing styles) */
  .search-row { display: flex; gap: 8px; margin-bottom: 10px; }
</style>
