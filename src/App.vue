<template>
  <div id="app" class="container">
    <div v-if="loading" class="loading-overlay" role="status" aria-live="polite" aria-label="Loading">
      <div class="card">
        <div class="card-content">
          <div class="content">
            <span class="spinner" aria-hidden="true"></span>
            {{ loadingStatus || 'Loading…' }}
          </div>

        </div>
      </div>
    </div>
    <header class="masthead">
      <div class="crumb">
        <span>{{ appName }}</span>
        <span aria-hidden="true">/</span>
        <b>{{ repoName || 'not connected' }}</b>
        <CloudAccount/>
      </div>
      <nav v-if="mode === 'cloud' && fs && !loading" class="cloud-nav" aria-label="Library tools">
        <button class="btn-cancel" @click="page = SERIES_MANAGER_PAGE">Series</button>
        <button class="btn-cancel" @click="page = IMPORT_PAGE">Import &amp; migrate</button>
        <button class="btn-cancel" @click="openStorage()">Storage</button>
        <button class="btn-cancel" @click="page = MAINTENANCE_PAGE">Maintenance</button>
        <button class="btn-cancel" @click="page = RECOVERY_PAGE">Drafts &amp; operations</button>
        <span v-if="draftStatus" class="draft-status" :class="draftStatus" role="status" :title="draftError">{{ draftLabel }}</span>
      </nav>
      <h1 class="page-title">{{ pageTitle }}</h1>
      <p class="page-sub" v-if="pageSub">{{ pageSub }}</p>
    </header>
    <VersionBadge/>
    <div v-if="mode === 'misconfigured'" class="section" role="alert">
      <div class="card"><div class="card-content"><div class="content">
        <p><b>Facaccimo is not configured.</b> This build has no Firebase/backend settings, so management is disabled.</p>
        <p>Set the <code>VUE_APP_FIREBASE_*</code> and <code>VUE_APP_BACKEND_URL</code> values (see <code>.env.example</code>) and rebuild.
          For a local-only build, set <code>VUE_APP_LOCAL_MODE=1</code> explicitly.</p>
      </div></div></div>
    </div>
    <CloudConnect v-else-if="page === HOME_PAGE && mode === 'cloud'" @finished="cloneRepo"/>
    <HomePage v-else-if="page === HOME_PAGE" @finished="cloneRepo" @loading="displayLoader"
              @loaded="finishLoader"/>
    <SeriesManager v-if="page === SERIES_MANAGER_PAGE" :series="series" @series="goToSeries"
                   @delete="deleteSeries" @show="showUrl"/>
    <ChapterManager v-if="page === CHAPTER_MANAGER_PAGE" ref="manager" :name="fileName" :series="selectedSeries"
                    @discard="discardSeries" @save="saveSeries" @chapter="goToChapter"
                    @loading="displayLoader" @loaded="finishLoader" @dirty="markSeriesDirty" @open-storage="openStorage(seriesFolder, fileName)"/>
    <CollectionImport v-if="page === IMPORT_PAGE" :key="resumeOperationId + importKey" :resume-id="resumeOperationId" :preset="importPreset" :existing="series" :fs="fs"
                      @close="closeImport" @apply="applySeriesFiles" @open-series="goToSeries"/>
    <StorageBrowser v-if="page === STORAGE_PAGE" :key="storagePrefix + storageSeries" :series="series" :start-prefix="storagePrefix" :series-name="storageSeries"
                    @close="closeStorage" @assign="assignFromStorage" @open-series="goToSeries"/>
    <RecoveryPage v-if="page === RECOVERY_PAGE" @close="page = SERIES_MANAGER_PAGE" @open-series="goToSeries"
                  @resume-import="resumeImport" @resume-migration="resumeImport"/>
    <MaintenancePage v-if="page === MAINTENANCE_PAGE" :series="series" :repo-name="repoName" @close="page = SERIES_MANAGER_PAGE" @open-series="goToSeries"/>
    <ChapterEditor v-if="page === CHAPTER_EDITOR_PAGE" :chapterKey="chapterKey" :chapter="chapter"
                   :series-folder="seriesFolder" :working="restoredWorking" @working="onChapterWorking" @open-storage="openStorage($event, fileName)"
                   @discard="discardChapter" @save="saveChapter" @loading="displayLoader"
                   @loaded="finishLoader"/>
  </div>
</template>

<script>
import HomePage from "@/pages/HomePage";
import SeriesManager from "@/pages/SeriesManager";
import ChapterManager from "@/pages/ChapterManager";
import GitHubUtils from "@/GitHubUtils";
import Series from "@/model/Series";
import Chapter from "@/model/Chapter";
import ChapterEditor from "@/pages/ChapterEditor";
import DiscordWebhook from "./DiscordWebhook";
import CorsProxy from "@/CorsProxy";
import CloudAccount from "@/components/CloudAccount";
import CloudConnect from "@/pages/CloudConnect";
import CollectionImport from "@/pages/CollectionImport";
import VersionBadge from "@/components/VersionBadge";
import { seriesFolder } from "@/collection/destination";
import { gatewayUrl } from "@/cloud/api";
import StorageBrowser from "@/pages/StorageBrowser";
import MaintenancePage from "@/pages/MaintenancePage";
import RecoveryPage from "@/pages/RecoveryPage";
import { markRaw } from "vue";
import { DraftSync, loadSeriesDraft } from "@/cloud/seriesDraft";
import { deploymentMode } from "@/cloud/auth";
import { updateSettings, account } from "@/cloud/settings";
import { classifyChange, discordPrefs, shouldNotify } from "@/cloud/discordEvents";
import { hashJson } from "@/cloud/seriesDraft";

const HOME_PAGE = 'home';
const SERIES_MANAGER_PAGE = 'seriesManager';
const CHAPTER_MANAGER_PAGE = 'chapterManager';
const CHAPTER_EDITOR_PAGE = 'chapterEditor';
const IMPORT_PAGE = 'import';
const STORAGE_PAGE = 'storage';
const MAINTENANCE_PAGE = 'maintenance';
const RECOVERY_PAGE = 'recovery';
const plain = (v) => (v ? JSON.parse(JSON.stringify(v)) : null);
const APP_NAME = 'facaccimo';

export default {
  name: 'App',
  components: {
    ChapterEditor,
    CloudAccount,
    CloudConnect,
    CollectionImport,
    StorageBrowser,
    MaintenancePage,
    RecoveryPage,
    ChapterManager,
    HomePage,
    SeriesManager,
    VersionBadge
  },
  computed: {
    draftLabel() {
      return { unsaved: 'Draft: unsaved changes', saving: 'Draft: saving…', saved: 'Draft saved to your account', failed: 'Draft: not saved', conflict: 'Draft: changed in another browser' }[this.draftStatus] || '';
    },
    // The open series' storage folder: the one saved in its JSON, else where its
    // pages already are, else its title. Shared with Import and the Storage Browser.
    seriesFolder() {
      const entry = this.series.find((s) => s.name === this.fileName);
      const title = (this.selectedSeries && this.selectedSeries.title) || '';
      return 'manga/' + seriesFolder(entry && entry.data, this.fileName, title);
    },
    pageTitle() {
      if (this.page === SERIES_MANAGER_PAGE) {
        return 'Series';
      }
      if (this.page === CHAPTER_MANAGER_PAGE) {
        return (this.selectedSeries && this.selectedSeries.title) || this.fileName || 'Series';
      }
      if (this.page === CHAPTER_EDITOR_PAGE) {
        return 'Chapter ' + this.chapterKey;
      }
      return 'Get started';
    },
    pageSub() {
      if (this.page === HOME_PAGE) {
        return 'Easy cubari.moe sources, straight from your repository.';
      }
      if (this.page === SERIES_MANAGER_PAGE) {
        return '';
      }
      return this.fileName || '';
    }
  },
  methods: {
    async showUrl(fileName) {
      if (this.loading) return;
      this.loadingStatus = 'Creating URL';
      this.loading = true;
      try {
        const branch = await GitHubUtils.getCurrentBranch(this.repoName, this.fs);
        const value = await GitHubUtils.getBase64EncodedSlug(
          GitHubUtils.getSeriesUrl(fileName, branch, this.repoName)
        );
        this.loading = false;
        this.loadingStatus = '';
        const url = 'https://cubari.moe/proxy/gist/' + value + '/';
        this.$link({
          title: 'Cubari URL',
          text: fileName,
          url,
        });
      } catch (err) {
        console.error(err);
        this.loading = false;
        this.loadingStatus = '';
        this.$message.error('Failed to create URL: ' + (err && err.message ? err.message : 'unknown error'));
      }
    },
    async cloneRepo(data) {
      if (this.cloneInProgress) return;
      if (!data || !data.pat || !data.username || !data.repoName) {
        this.$message.error('Missing required credentials (token, username or repository).');
        return;
      }
      this.cloneInProgress = true;
      this.pat = data.pat;
      this.username = data.username;
      this.repoName = data.repoName;
      this.email = data.email || '';
      this.discordWebhook = data.discordWebhook || '';
      if (this.email === '') {
        const email = await this.$prompt({
          title: 'Email for commits',
          text: 'Provide the email address that will be associated with your commits (usually the same as your GitHub one).',
          placeholder: 'user@example.org',
          positiveText: 'Continue',
          validate: value => /^(([^<>()[\]\\.,;:\s@"]+(\.[^<>()[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/.test(String(value).toLowerCase())
            ? null
            : 'Invalid email address'
        });
        if (!email) {
          this.pat = '';
          this.username = '';
          this.repoName = '';
          this.discordWebhook = '';
          this.fs = null;
          this.loading = false;
          this.cloneInProgress = false;
          return;
        }
        this.email = email;
        if (deploymentMode === 'cloud') updateSettings({ github: { email } });
        else window.localStorage.setItem('email', this.email);
      }
      this.loading = true;
      this.loadingStatus = 'Cloning repo';
      GitHubUtils.cloneRepo(this.repoName).then(async value => {
        this.fs = value;
        this.loadingStatus = 'Parsing data';
        await this.parseData();
        this.loading = false;
        this.loadingStatus = '';
      }).catch((err) => {
        console.error(err);
        this.loading = false;
        this.loadingStatus = '';
        this.cloneInProgress = false;
        this.$message.error('Failed to clone repo!\n' + (err && err.message ? err.message : 'unknown error'));
      }).finally(() => { this.cloneInProgress = false; });
    },
    parseData(/*createIndex*/) {
      if (this.parsingData) return this.parsingPromise;
      this.parsingData = true;
      this.series = [];
      let noExt = [];
      let parseErrors = [];
      let resolveParse;
      const parsePromise = new Promise((res) => { resolveParse = res; });
      this.parsingPromise = parsePromise.finally(() => { this.parsingData = false; });
      this.fs.readdir('/', {}, (err, files) => {
        if (err) {
          this.loading = false;
          this.loadingStatus = '';
          this.$message.error('Failed to read the repository: ' + (err && err.message ? err.message : err));
          resolveParse();
          return;
        }
        if (!Array.isArray(files)) {
          this.loading = false;
          this.loadingStatus = '';
          this.$message.error('Failed to read the repository: unexpected file list');
          resolveParse();
          return;
        }
        let promises = [];
        files.forEach(file => {
          if (file.endsWith('.json') && file !== 'index.json') {
            promises.push(this.fs.promises.readFile('/' + file, {}).then(data => {
              this.loadingStatus = 'Parsing ' + file;
              try {
                this.series.push({
                  name: file,
                  data: Series.fromJson(JSON.parse(new TextDecoder().decode(data)))
                });
              } catch (e) {
                parseErrors.push(file + ': ' + (e && e.message ? e.message : e));
              }
            }).catch(e => {
              parseErrors.push(file + ': ' + (e && e.message ? e.message : e));
            }))
          } else if (file.indexOf('.') === -1) {
            promises.push(this.fs.promises.readFile('/' + file, {}).then(data => {
              this.loadingStatus = 'Parsing ' + file;
              try {
                noExt.push({
                  name: file,
                  data: Series.fromJson(JSON.parse(new TextDecoder().decode(data)))
                });
              } catch (e) {
                // We only check whether those files potentially could be series
                parseErrors.push(file + ': ' + (e && e.message ? e.message : e));
              }
            }).catch(e => {
              parseErrors.push(file + ': ' + (e && e.message ? e.message : e));
            }))
          }
        });
        return Promise.all(promises).then(async () => {
          this.loading = false;
          this.loadingStatus = '';
          if (parseErrors.length > 0) {
            this.$dialog.warning({
              title: 'Some files could not be parsed',
              content: parseErrors.join('\\n'),
              positiveText: 'OK',
            });
          }
          if (noExt.length > 0) {
            // rename files without extension
            let noExtNames = noExt.map(item => String(item.name).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')).join(', ');
            this.$dialog.warning({
              title: 'Rename files?',
              content: 'The following files do not have .json extension: ' + noExtNames + '. Do you want to rename them?',
              positiveText: 'Rename',
              negativeText: 'Cancel',
              onPositiveClick: () => {
                this.renameChapters(noExt);
              },
              onNegativeClick: () => {
                noExt.forEach(item => this.series.push(item));
                this.page = SERIES_MANAGER_PAGE;
              }
            });
          } else {
            this.page = SERIES_MANAGER_PAGE;
          }
          resolveParse();
          if (!window.localStorage || !window.localStorage.getItem('skipTopics')) {
            GitHubUtils.getTopics(this.repoName, this.username, this.pat).then(value => {
              let names = value && value.data && Array.isArray(value.data.names) ? value.data.names : null;
              if (!names) return;
              if (names.indexOf('cubari-source') === -1) {
                this.$dialog.warning({
                  title: 'Add GitHub topic?',
                  content: 'Do you want to add "cubari-source" topic to the repo, so that it will be possible to discover?',
                  positiveText: 'Add',
                  negativeText: 'Cancel',
                  onPositiveClick: () => {
                    names.push('cubari-source');
                    return GitHubUtils.setTopics(names, this.repoName, this.username, this.pat)
                        .catch(e => {
                          console.error(e);
                          this.$message.error('Failed to add the topic: ' + (e && e.message ? e.message : 'unknown error'));
                        });
                  },
                  onNegativeClick: () => {
                    window.localStorage.setItem('skipTopics', "1");
                  }
                });
              }
            })
                .catch(e => {
                  // Optional convenience feature: never block the series list for it.
                  console.error('Failed to check repository topics', e);
                })
          }
        }).catch(e => {
          this.loading = false;
          this.loadingStatus = '';
          this.$message.error('Failed to parse the repository: ' + (e && e.message ? e.message : e));
          resolveParse();
        });
      })
      return this.parsingPromise;
    },
    async renameChapters(noExt) {
      this.loadingStatus = "Renaming files";
      this.loading = true;
      const items = Array.isArray(noExt) ? noExt.slice() : [];
      const results = await Promise.allSettled(items.map(item =>
        Promise.all([
          this.fs.promises.rename('/' + item.name, '/' + item.name + '.json'),
          GitHubUtils.rename(item.name, item.name + '.json', this.fs)
        ]).then(() => { item.name = item.name + '.json'; })
      ));
      const failed = items.filter((_, i) => results[i].status === 'rejected');
      if (failed.length > 0) {
        console.error('Rename failures:', results.filter(r => r.status === 'rejected').map(r => r.reason));
        this.loading = false;
        this.loadingStatus = '';
        this.$message.error('Failed to rename: ' + failed.map(i => i.name).join(', '));
        items.forEach((item, i) => {
          if (results[i].status === 'fulfilled' && !this.series.find(s => s.name === item.name)) {
            this.series.push(item);
          }
        });
        return;
      }
      items.forEach(item => {
        if (!this.series.find(s => s.name === item.name)) this.series.push(item);
      });
      try {
        await GitHubUtils.push(GitHubUtils.commit(Promise.resolve(), this.fs, 'Add .json extensions', this.email), this.fs, this.username, this.pat);
        this.loading = false;
        this.loadingStatus = '';
        this.page = SERIES_MANAGER_PAGE;
      } catch (err) {
        console.error(err);
        this.loading = false;
        this.loadingStatus = '';
        this.$message.error('Failed to rename files: ' + (err && err.message ? err.message : 'unknown error'));
      }
    },
    deleteSeries(fileName) {
      this.loadingStatus = 'Deleting ' + fileName;
      this.loading = true;
      GitHubUtils.deleteSeries(fileName, this.username, this.pat, this.fs, this.email).then(() => {
        const deleted = this.series.find(s => s.name === fileName);
        this.series = this.series.filter(s => s.name !== fileName);
        this.loading = false;
        this.loadingStatus = '';
        this.$message.success('Series deleted!')
        if (deleted) {
          this.notifyDiscord(fileName, deleted.data, null, [DiscordWebhook.buildSummaryEmbed(deleted.data, 'delete')]);
        }
      }).catch(async err => {
        console.error(err);
        this.loading = false;
        this.loadingStatus = '';
        if (err && err.remoteChanged) {
          const ok = await this.$confirm({
            title: 'Repository changed on GitHub',
            content: err.message + ' Force-push the deletion so ' + fileName + ' is removed from the remote copy?',
            positiveText: 'Force push',
            negativeText: 'Cancel',
            type: 'warning'
          });
          if (!ok) {
            this.$message.warning('Nothing was pushed. Reload the page to pick up the remote changes.');
            return;
          }
          await this.forcePush(() => {
            const deleted = this.series.find(s => s.name === fileName);
            this.series = this.series.filter(s => s.name !== fileName);
            if (deleted) {
              this.notifyDiscord(fileName, deleted.data, null, [DiscordWebhook.buildSummaryEmbed(deleted.data, 'delete')]);
            }
          }, 'Series deleted with a force push!');
          return;
        }
        this.$message.error('Failed to delete ' + fileName + ': ' + (err && err.message ? err.message : 'unknown error'));
      })
    },
    async goToSeries(name) {
      if (this.seriesOpening) return;
      this.seriesOpening = true;
      let raw;
      try {
        raw = await this.fs.promises.readFile('/' + name, {});
      } catch (err) {
        // Only a genuinely missing file means "new series": every other read
        // failure must not silently open an empty editor that would then
        // overwrite the real file on GitHub.
        if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
          this.fileName = name;
          this.selectedSeries = new Series(name.replace(/\.json$/i, ''));
          this.page = CHAPTER_MANAGER_PAGE;
          this.dirty = true;
          this.originalSeries = null;
          this.seriesOpening = false;
          await this.offerDraft(name);
          return;
        }
        this.$message.error('Failed to open ' + name + ': ' + (err && err.message ? err.message : 'unknown error'));
        this.seriesOpening = false;
        return;
      }
      let series;
      try {
        series = Series.fromJson(JSON.parse(new TextDecoder().decode(raw)));
      } catch (err) {
        // Refuse to open a malformed file: its first save would replace the
        // real content with an empty series.
        this.$message.error('Failed to parse ' + name + ': ' + (err && err.message ? err.message : 'unknown error') + '. The file was left untouched.');
        this.seriesOpening = false;
        return;
      }
      this.fileName = name;
      this.selectedSeries = series;
      this.page = CHAPTER_MANAGER_PAGE;
      this.dirty = false;
      this.originalSeries = structuredClone(series);
      this.seriesOpening = false;
      await this.offerDraft(name);
    },
    // Cloud mode keeps unpublished edits in the account. Opening a series offers
    // the saved draft, warning when GitHub changed after the draft began.
    async offerDraft(name) {
      this.draftSync = null;
      this.draftStatus = '';
      if (this.mode !== 'cloud') return;
      this.draftSync = markRaw(new DraftSync({ fileName: name, onStatus: (s, err) => { this.draftStatus = s; this.draftError = err; } }));
      let found;
      try {
        found = await loadSeriesDraft(name, plain(this.originalSeries));
      } catch (e) {
        this.draftStatus = 'failed';
        this.draftError = 'Could not check for a saved draft: ' + e.message;
        return;
      }
      if (!found || this.fileName !== name) return;
      const ok = await this.$confirm({
        title: 'Restore unpublished changes?',
        content: 'A draft of ' + name + ' saved ' + new Date(found.savedAt).toLocaleString() + ' was found.' +
          (found.stale ? ' The published series changed on GitHub after this draft started; restoring applies the changed fields and chapters of the draft on top of the current version, replacing those parts.' : ''),
        positiveText: 'Restore draft',
        negativeText: 'Keep published version',
        type: found.stale ? 'warning' : 'info'
      });
      if (!ok || this.fileName !== name) return;
      this.selectedSeries = Series.fromJson(found.series);
      this.dirty = true;
      if (found.openChapter && found.openChapter.key) {
        const c = found.openChapter.chapter || {};
        this.goToChapter(found.openChapter.key, Chapter.fromJson({ [found.openChapter.key]: c })[found.openChapter.key] || null);
        this.restoredWorking = found.openChapter.working || null;
      }
    },
    onChapterWorking(working) {
      this.chapterWorking = working;
      this.queueDraft();
    },
    queueDraft() {
      if (!this.draftSync || this.draftSync.fileName !== this.fileName || !this.selectedSeries) return;
      if (this.page !== CHAPTER_MANAGER_PAGE && this.page !== CHAPTER_EDITOR_PAGE) return;
      const extra = this.page === CHAPTER_EDITOR_PAGE && this.chapter ? { openChapter: { key: this.chapterKey, chapter: plain(this.chapter), working: this.chapterWorking } } : {};
      this.draftSync.schedule(plain(this.originalSeries), plain(this.selectedSeries), extra);
    },
    resumeImport(id) {
      this.resumeOperationId = id;
      this.page = IMPORT_PAGE;
    },
    seriesFingerprint(series) {
      const norm = value => {
        if (value === null || value === undefined) return '';
        return String(value);
      };
      const groupNorm = groups => {
        const out = Object.create(null);
        const src = groups && typeof groups === 'object' ? groups : {};
        for (const gk of Object.keys(src)) {
          if (gk === '__proto__' || gk === 'constructor' || gk === 'prototype') continue;
          const v = src[gk];
          if (Array.isArray(v)) {
            out[gk] = v.map(x => norm(x));
          } else if (v && typeof v === 'object') {
            const inner = Object.create(null);
            for (const ik of Object.keys(v)) {
              if (ik === '__proto__' || ik === 'constructor' || ik === 'prototype') continue;
              const iv = v[ik];
              inner[ik] = Array.isArray(iv) ? iv.map(x => norm(x)) : norm(iv);
            }
            out[gk] = inner;
          } else {
            out[gk] = norm(v);
          }
        }
        return out;
      };
      const out = Object.create(null);
      const src = series && typeof series === 'object' ? series : {};
      for (const k of Object.keys(src)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (k === 'chapters') {
          const chapters = Object.create(null);
          const csrc = src.chapters && typeof src.chapters === 'object' ? src.chapters : {};
          for (const ck of Object.keys(csrc)) {
            if (ck === '__proto__' || ck === 'constructor' || ck === 'prototype') continue;
            const c = csrc[ck] || {};
            chapters[ck] = JSON.stringify({
              title: norm(c.title),
              volume: norm(c.volume),
              last_updated: norm(c.last_updated),
              groups: groupNorm(c.groups)
            });
          }
          out.chapters = chapters;
        } else {
          out[k] = norm(src[k]);
        }
      }
      return JSON.stringify(out);
    },
    isSeriesDirty() {
      // After a successful save postSaveSeries resets both dirty and
      // originalSeries, so the series is clean by definition.
      if (!this.dirty) return false;
      if (!this.originalSeries) return true;
      return this.seriesFingerprint(this.selectedSeries) !== this.seriesFingerprint(this.originalSeries);
    },
    // ChapterManager emits "dirty" when e.g. an imported title actually
    // changed a chapter, so the series becomes dirty.
    markSeriesDirty() {
      this.dirty = true;
    },
    async discardSeries() {
      if (this.isSeriesDirty()) {
        const ok = await this.$confirm({
          title: 'Discard changes?',
          content: 'All unsaved edits to this series will be lost.',
          positiveText: 'Discard',
          negativeText: 'Keep editing',
          type: 'warning'
        });
        if (!ok) return;
        if (this.draftSync) this.draftSync.discard().catch(() => {});
      }
      this.page = SERIES_MANAGER_PAGE;
      // Keep dirty=true for a new (unsaved) series: it has no original to
      // diff against, so it must stay "dirty" until saved or discarded.
      if (this.originalSeries !== null) this.dirty = false;
    },
    openStorage(prefix = 'manga/', seriesName = '') {
      this.storagePrefix = prefix;
      this.storageSeries = typeof seriesName === 'string' ? seriesName : '';
      this.page = STORAGE_PAGE;
    },
    closeStorage() {
      this.page = this.storageSeries && this.fileName === this.storageSeries ? CHAPTER_MANAGER_PAGE : SERIES_MANAGER_PAGE;
    },
    // Upload-and-assign and cloud file assignment run through Import, so every
    // entry point shares detection, destinations, checks and publishing.
    assignFromStorage(preset) {
      if (preset.cover) return this.setCoverFromStorage(preset.cover);
      this.importPreset = preset;
      this.importKey++;
      this.resumeOperationId = '';
      this.page = IMPORT_PAGE;
    },
    // Sets a stored image as the cover of a series as an unsaved edit (kept as a
    // draft), reviewed and published with the series' own Save.
    async setCoverFromStorage({ target, path }) {
      if (this.fileName !== target || this.page !== CHAPTER_MANAGER_PAGE) await this.goToSeries(target);
      if (this.fileName !== target || !this.selectedSeries) return;
      this.selectedSeries.cover = gatewayUrl(path);
      this.markSeriesDirty();
      this.queueDraft();
      this.$message.success('Cover set; save the series to publish it');
    },
    closeImport() {
      this.importPreset = null;
      this.page = SERIES_MANAGER_PAGE;
    },
    // Commits imported or migrated series files together; nothing is reported as
    // saved unless the push succeeded.
    async applySeriesFiles(files, message, done = () => {}) {
      if (!files.length) return done(true);
      this.loadingStatus = 'Publishing ' + files.length + ' series';
      this.loading = true;
      try {
        await GitHubUtils.writeSeriesFiles(files, message, this.username, this.pat, this.fs, this.email);
        for (const f of files) {
          const previous = this.series.find(s => s.name === f.name);
          const embeds = [DiscordWebhook.buildSummaryEmbed(Series.fromJson(f.json), 'save')];
          for (const entry of this.computeSeriesDiff(previous && previous.data, f.json)) {
            embeds.push(DiscordWebhook.buildEntryEmbed(entry.title, entry.diff, 0x5e6ad2, f.json));
          }
          this.rememberSavedSeries(f.name, f.json);
          this.notifyDiscord(f.name, previous && previous.data, f.json, embeds, { bulk: files.length > 1 });
        }
        this.$message.success('Published ' + files.length + ' series');
        await done(true);
        this.page = SERIES_MANAGER_PAGE;
      } catch (e) {
        console.error(e);
        this.$message.error((e && e.remoteChanged ? 'The repository changed on GitHub; reload and run the import again. ' : 'Publishing failed: ') + (e && e.message ? e.message : ''));
        await done(false, e && e.message ? e.message : 'unknown error');
      } finally {
        this.loading = false;
        this.loadingStatus = '';
      }
    },
    async saveSeries(name, series) {
      this.loadingStatus = 'Saving ' + name;
      this.loading = true;
      try {
        await GitHubUtils.addSeries(name, series, this.username, this.pat, this.fs, this.email);
        this.postSaveSeries(name, series);
        this.loading = false;
        this.loadingStatus = '';
      } catch (e) {
        console.error(e);
        this.loading = false;
        this.loadingStatus = '';
        if (e && e.remoteChanged) {
          const ok = await this.$confirm({
            title: 'Repository changed on GitHub',
            content: e.message + ' Force-push your changes to overwrite the remote copy?',
            positiveText: 'Force push',
            negativeText: 'Cancel',
            type: 'warning'
          });
          if (!ok) {
            this.$message.warning('Nothing was pushed. Reload the page to pick up the remote changes.');
            return;
          }
          await this.forcePush(() => {
            this.postSaveSeries(name, series);
          }, 'Saved ' + name + ' with a force push!');
          return;
        }
        this.$message.error('Error saving series: ' + (e && e.message ? e.message : 'unknown error'));
      }
    },
    rememberSavedSeries(name, series) {
      // Store a detached copy: the editor keeps mutating `selectedSeries`,
      // and the list must not show edits that were never saved.
      const snapshot = Series.fromJson(structuredClone(series));
      const existing = this.series.find(s => s.name === name);
      if (existing) {
        existing.data = snapshot;
      } else {
        this.series.push({ name: name, data: snapshot });
      }
    },
    computeSeriesDiff(oldSeries, newSeries) {
      // Discord renders plain text/Markdown, not HTML, so HTML-escaping here only
      // leaks entities like &#39; into the message. Keep values verbatim.
      const esc = (v) => String(v == null ? '' : v);
      if (!oldSeries) {
        // New series: one entry listing all chapters.
        const chapters = Object.keys(newSeries.chapters || {});
        const lines = ['+ New series'];
        chapters.slice(0, 20).forEach(k => { lines.push('+ Chapter ' + esc(k)); });
        if (chapters.length > 20) lines.push('+ ... and ' + (chapters.length - 20) + ' more');
        return [{ title: 'New series', diff: lines.join('\n') }];
      }
      const entries = [];
      const oldChapters = oldSeries.chapters || {};
      const newChapters = newSeries.chapters || {};
      const oldKeys = Object.keys(oldChapters);
      const newKeys = Object.keys(newChapters);

      // Added chapters
      const added = newKeys.filter(k => !Object.prototype.hasOwnProperty.call(oldChapters, k));
      if (added.length > 0) {
        entries.push({ title: 'Added chapters', diff: added.map(k => '+ Chapter ' + esc(k)).join('\n') });
      }

      // Removed chapters
      const removed = oldKeys.filter(k => !Object.prototype.hasOwnProperty.call(newChapters, k));
      if (removed.length > 0) {
        entries.push({ title: 'Removed chapters', diff: removed.map(k => '- Chapter ' + esc(k)).join('\n') });
      }

      // Changed chapters
      newKeys.filter(k => Object.prototype.hasOwnProperty.call(oldChapters, k)).forEach(k => {
        const o = oldChapters[k];
        const n = newChapters[k];
        const changes = [];
        if (o.title !== n.title) {
          changes.push('- title: "' + esc(o.title || '') + '"');
          changes.push('+ title: "' + esc(n.title || '') + '"');
        }
        if (o.volume !== n.volume) {
          changes.push('- volume: "' + esc(o.volume || '') + '"');
          changes.push('+ volume: "' + esc(n.volume || '') + '"');
        }
        if (o.last_updated !== n.last_updated) {
          changes.push('- date: ' + esc(o.last_updated || ''));
          changes.push('+ date: ' + esc(n.last_updated || ''));
        }
        const oldPages = Array.isArray(o.groups) ? o.groups : (o.groups ? Object.values(o.groups).flat() : []);
        const newPages = Array.isArray(n.groups) ? n.groups : (n.groups ? Object.values(n.groups).flat() : []);
        // Treat empty/blank (and null/undefined) page entries as "no page" so
        // that chapters with no images don't produce spurious page diffs like
        // "1 -> 1 (+1 page, -1 page)".
        const isBlankPage = (p) => {
          if (p === null || p === undefined) return true;
          if (typeof p !== 'string') return false;
          const s = p.trim().toLowerCase();
          return s === '' || s === 'null' || s === 'undefined';
        };
        const oldReal = [...new Set(oldPages.filter(p => !isBlankPage(p)).map(String))];
        const newReal = [...new Set(newPages.filter(p => !isBlankPage(p)).map(String))];
        const oldSet = new Set(oldReal);
        const newSet = new Set(newReal);
        const addedCount = newReal.filter(p => !oldSet.has(p)).length;
        const removedCount = oldReal.filter(p => !newSet.has(p)).length;
        const pagesChanged = oldReal.length !== newReal.length || addedCount > 0 || removedCount > 0;
        if (pagesChanged) {
          const parts = [];
          if (addedCount > 0) parts.push('+' + addedCount + ' page' + (addedCount === 1 ? '' : 's'));
          if (removedCount > 0) parts.push('-' + removedCount + ' page' + (removedCount === 1 ? '' : 's'));
          changes.push('- pages: ' + oldReal.length);
          changes.push('+ pages: ' + newReal.length + (parts.length > 0 ? ' (' + parts.join(', ') + ')' : ''));
        }
        if (changes.length > 0) {
          entries.push({ title: 'Chapter ' + esc(k), diff: changes.join('\n') });
        }
      });

      // Metadata
      const metaFields = ['title', 'artist', 'author', 'cover', 'description'];
      const metaChanges = [];
      metaFields.forEach(f => {
        if (oldSeries[f] !== newSeries[f]) {
          metaChanges.push('- ' + f + ': "' + esc(oldSeries[f] || '') + '"');
          metaChanges.push('+ ' + f + ': "' + esc(newSeries[f] || '') + '"');
        }
      });
      if (metaChanges.length > 0) {
        entries.push({ title: 'Metadata', diff: metaChanges.join('\n') });
      }

      return entries.length > 0 ? entries : null;
    },
    // The commit already exists locally; retrying with force overwrites the
    // remote branch so the session is not stuck behind a rejected push.
    forcePush(onSuccess, successMessage) {
      this.loadingStatus = 'Force pushing';
      this.loading = true;
      return GitHubUtils.pushForce(this.fs, this.username, this.pat).then(() => {
        this.loading = false;
        this.loadingStatus = '';
        if (onSuccess) {
          try {
            onSuccess();
            this.$message.success(successMessage);
            return;
          } catch (e) {
            console.error(e);
            this.$message.error('Post-push step failed: ' + (e && e.message ? e.message : 'unknown error'));
            return;
          }
        }
        this.$message.success(successMessage);
      }).catch(err => {
        console.error(err);
        this.loading = false;
        this.loadingStatus = '';
        this.$message.error('Force push failed: ' + (err && err.message ? err.message : 'unknown error'));
      });
    },
    // Only called after a successful push. Respects per-event preferences and
    // passes a content key so the same publish is never announced twice.
    notifyDiscord(name, previous, current, embeds, { bulk = false } = {}) {
      if (!this.discordWebhook || !embeds.length) return;
      const event = shouldNotify(classifyChange(previous || null, current || null), discordPrefs(account.settings), { bulk });
      if (!event) return;
      const dedupeKey = `publish:${hashJson(name)}:${previous ? hashJson(previous) : "new"}:${current ? hashJson(current) : "deleted"}`;
      // Publication already succeeded; a failed notification is reported, never rolled back.
      DiscordWebhook.sendAll(this.discordWebhook, embeds, { event, dedupeKey }).catch(err => {
        console.error('Discord webhook failed:', err && err.message);
        this.$message.warning('Published, but the Discord notification failed: ' + ((err && err.message) || 'unknown error'));
      });
    },
    postSaveSeries(name, series) {
      const previousSeries = this.originalSeries;
      const diffEntries = this.computeSeriesDiff(this.originalSeries, series);
      try {
        this.rememberSavedSeries(name, series);
      } catch (e) {
        console.error('rememberSavedSeries failed:', e);
      }
      this.originalSeries = structuredClone(series);
      this.dirty = false;
      // The draft is only removed once the push has succeeded.
      if (this.draftSync && this.draftSync.fileName === name) this.draftSync.discard().catch(err => console.error('Draft cleanup failed:', err));
      const embeds = [];
      if (diffEntries) {
        diffEntries.forEach(entry => {
          embeds.push(DiscordWebhook.buildEntryEmbed(entry.title, entry.diff, 0x5e6ad2, series));
        });
      }
      // Always include a summary embed with counts.
      embeds.unshift(DiscordWebhook.buildSummaryEmbed(series, 'save'));
      this.notifyDiscord(name, previousSeries, series, embeds);
    },
    goToChapter(key, chapter) {
      this.chapterKey = key;
      this.saveChapterScroll();
      // Edit a detached copy so "Discard" really discards.
      this.chapter = chapter
        ? new Chapter(
          chapter.title,
          chapter.volume,
          chapter.last_updated,
          structuredClone(chapter.groups || {})
        )
        : null;
      this.page = CHAPTER_EDITOR_PAGE;
      // Opening a chapter for editing does not, by itself, change the series;
      // dirty is raised when an edit is actually saved (see saveChapter).
    },
    discardChapter() {
      this.restoredWorking = null;
      this.chapterWorking = null;
      this.page = CHAPTER_MANAGER_PAGE;
      this.restoreChapterScroll();
      // Preserve the series-level dirty flag: discarding an unsaved
      // chapter edit must not clear unsaved changes made elsewhere.
    },
    saveChapter(key, chapter) {
      this.restoredWorking = null;
      this.chapterWorking = null;
      this.selectedSeries.chapters[key] = chapter;
      // A chapter edit leaves the series with unsaved changes.
      this.dirty = true;
      this.page = CHAPTER_MANAGER_PAGE;
      this.restoreChapterScroll();
    },
    // Remember where the chapter table was when opening the editor: the list
    // is recreated on every page switch, so the document otherwise restarts
    // at the top and the user loses their place in a long table.
    saveChapterScroll() {
      this.chapterScroll = {
        x: window.scrollX,
        y: window.scrollY,
        tableTop: this.chapterTableTop()
      };
    },
    restoreChapterScroll() {
      let saved = this.chapterScroll;
      this.chapterScroll = null;
      if (!saved) {
        return;
      }
      this.$nextTick(() => {
        const currentTop = this.chapterTableTop();
        let top = saved.tableTop === null || currentTop === null ? 0 : currentTop - saved.tableTop;
        window.scrollTo(saved.x, Math.max(0, Math.min(saved.y + top, this.maxScrollY())));
      });
    },
    chapterTableTop() {
      const table = this.$refs.manager && this.$refs.manager.$el
          ? this.$refs.manager.$el.querySelector('.table-wrap')
          : null;
      return table ? table.getBoundingClientRect().top + window.scrollY : null;
    },
    maxScrollY() {
      const doc = document.documentElement;
      return Math.max(0, (doc.scrollHeight || 0) - window.innerHeight);
    },
    onBeforeUnload(event) {
      if (this.draftSync) this.draftSync.flush();
      if (this.dirty) {
        event.preventDefault();
        // Modern browsers only need preventDefault(); avoid the deprecated returnValue.
      }
    },
    onKeydown(event) {
      if (this.loading && event.key === 'Escape') {
        this.dismissLoader();
      }
    },
    displayLoader(msg) {
      this.loading = true;
      this.loadingStatus = msg;
    },
    finishLoader() {
      this.loading = false;
      this.loadingStatus = '';
    },
    dismissLoader() {
      this.loading = false;
      this.loadingStatus = '';
      this.$message.warning('Operation cancelled.');
    }
  },
  mounted() {
    if (process.env.NODE_ENV === 'development') {
      document.title = 'facaccimo (dev)';
    }
    window.addEventListener('beforeunload', this.onBeforeUnload);
    window.addEventListener('keydown', this.onKeydown);
    CorsProxy.isAvailable().then(value => {
      if (!value) {
        this.$dialog.warning({
          title: 'CORS proxy not available',
          content: 'The CORS proxy at ' + CorsProxy.getProxyUrl() + ' is not reachable. Start it with "npm run proxy" and reload the page.',
          positiveText: 'OK',
        });
      } else if (process.env.NODE_ENV === 'development') {
        this.$message.success('CORS proxy is available');
      }
    });
  },
  beforeUnmount() {
    window.removeEventListener('beforeunload', this.onBeforeUnload);
    window.removeEventListener('keydown', this.onKeydown);
  },

  watch: {
    selectedSeries: { deep: true, handler() { this.queueDraft(); } },
    chapter: { deep: true, handler() { this.queueDraft(); } },
    page() {
      this.$nextTick(() => {
        const el = document.querySelector('.page-title');
        if (el) {
          el.setAttribute('tabindex', '-1');
          try { el.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
        }
      });
    }
  },
  data: function () {
    return {
      mode: deploymentMode,
      storagePrefix: 'manga/',
      storageSeries: '',
      importPreset: null,
      importKey: 0,
      IMPORT_PAGE,
      STORAGE_PAGE,
      MAINTENANCE_PAGE,
      RECOVERY_PAGE,
      resumeOperationId: '',
      chapterWorking: null,
      restoredWorking: null,
      draftStatus: '',
      draftError: '',
      HOME_PAGE: HOME_PAGE,
      SERIES_MANAGER_PAGE: SERIES_MANAGER_PAGE,
      CHAPTER_MANAGER_PAGE: CHAPTER_MANAGER_PAGE,
      CHAPTER_EDITOR_PAGE: CHAPTER_EDITOR_PAGE,
      page: 'home',
      appName: APP_NAME,
      email: '',
      discordWebhook: '',
      pat: '',
      username: '',
      repoName: '',
      fileName: '',
      chapterKey: '',
      chapter: null,
      chapterScroll: null,
      dirty: false,
      seriesOpening: false,
      cloneInProgress: false,
      parsingData: false,
      parsingPromise: null,
      loading: false,
      loadingStatus: '',
      fs: null,
      series: [],
      selectedSeries: null,
      originalSeries: null,
    }
  }
}
</script>

<style>
  .spinner {
    display: inline-block;
    width: 16px;
    height: 16px;
    border: 2px solid var(--hair);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
    vertical-align: middle;
    margin-right: 8px;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) {
    .spinner { animation: none; }
  }
  .loading-overlay {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background: rgba(6, 7, 8, .72);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1000;
  }
  .loading-overlay .card { text-align: center; }
  .loading-dismiss {
    margin-top: 12px;
    background: var(--surface-2);
    border: 1px solid var(--hair);
    color: var(--ink);
    border-radius: 7px;
    padding: 6px 14px;
    cursor: pointer;
    font-size: 13px;
  }
  .loading-dismiss:hover { background: var(--surface-3); }
</style>
<style scoped>
  .cloud-nav { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; padding: 8px 24px; }
  .draft-status { font-size: 12px; color: var(--ink-3); margin-left: auto; }
  .draft-status.failed, .draft-status.conflict { color: var(--danger, #e5484d); }
  .draft-status.unsaved, .draft-status.saving { color: var(--warning, #d4a72c); }
</style>
