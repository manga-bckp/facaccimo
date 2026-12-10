<template>
  <div class="mapper">
    <div class="toolbar">
      <label class="label" :for="'dm-sel-' + doc.id">Pages</label>
      <input :id="'dm-sel-' + doc.id" class="input" v-model.trim="selection" placeholder="e.g. 1-20, !13 (empty = all)" @keyup.enter="applySelection">
      <button class="btn-cancel" @click="applySelection">Apply</button>
      <span class="help">{{ included }} of {{ doc.pageCount }} pages · {{ segments.length }} chapter(s)</span>
    </div>
    <p v-if="error" class="help is-danger" role="alert">{{ error }}</p>

    <div v-for="(seg, si) in segments" :key="si" class="segment">
      <div class="seg-head">
        <b>Chapter {{ si + 1 }}</b>
        <label>Number <input class="input narrow" type="number" step="any" v-model.number="m.segments[si].number"></label>
        <label>Volume <input class="input narrow" v-model.trim="m.segments[si].volume"></label>
        <label>Title <input class="input" v-model.trim="m.segments[si].title"></label>
        <label>Group <input class="input" v-model.trim="m.segments[si].group"></label>
        <button v-if="si > 0" class="btn-cancel" @click="unsplit(si)">Join with previous</button>
      </div>
      <ol class="grid">
        <li v-for="item in seg" :key="item.page" :class="{ off: isExcluded(item.page) }" :ref="observe" :data-page="item.page">
          <img v-if="thumbs[item.page]" :src="thumbs[item.page]" :alt="'Page ' + item.page" loading="lazy">
          <span v-else class="ph">{{ failed[item.page] ? 'preview failed' : '…' }}</span>
          <span class="meta">p.{{ item.page }}<template v-if="info(item.page)"> · {{ info(item.page) }}</template></span>
          <span class="actions">
            <button :aria-label="'Move page ' + item.page + ' earlier'" :disabled="item.pos === 0" @click="move(item.pos, -1)">←</button>
            <button :aria-label="'Move page ' + item.page + ' later'" :disabled="item.pos === m.order.length - 1" @click="move(item.pos, 1)">→</button>
            <button @click="toggle(item.page)">{{ isExcluded(item.page) ? 'Include' : 'Exclude' }}</button>
            <button v-if="item.pos < m.order.length - 1" @click="split(item.pos + 1)" :title="'Start a new chapter after page ' + item.page">Split after</button>
            <button @click="$emit('cover', 'doc:' + doc.id + '/' + item.page)">Cover</button>
          </span>
        </li>
      </ol>
    </div>
    <div class="footer">
      <button class="btn-primary" @click="save">Use this mapping</button>
      <button class="btn-cancel" @click="reset">Reset</button>
      <button class="btn-cancel" @click="$emit('close')">Cancel</button>
    </div>
  </div>
</template>

<script>
import { documentPagePreview } from '@/cloud/api';
import { defaultMapping, parseSelection, segmentPages, validateMapping } from '@/collection/pageMapping';

const MAX_PARALLEL = 4;

// Previews and edits a logical page mapping for one indexed document. Only
// visible pages are previewed, at most MAX_PARALLEL at a time; everything is
// cancelled and released when the component closes.
export default {
  name: 'DocumentMapper',
  props: {
    doc: { type: Object, required: true },
    modelValue: { type: Object, default: null },
    chapter: { type: Object, default: () => ({}) },
  },
  emits: ['update:modelValue', 'cover', 'close'],
  data() {
    const m = this.modelValue && this.modelValue.documentId === this.doc.id && this.modelValue.pageCount === this.doc.pageCount
      ? JSON.parse(JSON.stringify(this.modelValue))
      : defaultMapping(this.doc, { number: this.chapter.number ?? null, volume: this.chapter.volume || '', title: this.chapter.title || '', group: this.chapter.group || '' });
    return { m, selection: '', error: '', thumbs: {}, failed: {}, queue: [], active: 0 };
  },
  computed: {
    excludedSet() {
      return new Set(this.m.excluded);
    },
    included() {
      return this.m.order.length - this.m.excluded.length;
    },
    // Pages per segment with their position in the overall order.
    segments() {
      const cuts = [...new Set(this.m.splits)].sort((a, b) => a - b);
      const out = [];
      let start = 0;
      for (const cut of [...cuts, this.m.order.length]) {
        out.push(this.m.order.slice(start, cut).map((page, i) => ({ page, pos: start + i })));
        start = cut;
      }
      return out;
    },
  },
  created() {
    this.controller = new AbortController();
    this.loading = new Set(); // queued or in flight
    this.observer = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((entries) => entries.forEach((e) => e.isIntersecting && this.want(Number(e.target.dataset.page))), { rootMargin: '200px' })
      : null;
  },
  beforeUnmount() {
    this.controller.abort();
    if (this.observer) this.observer.disconnect();
    Object.values(this.thumbs).forEach((u) => URL.revokeObjectURL(u));
  },
  methods: {
    observe(el) {
      if (!el) return;
      if (this.observer) this.observer.observe(el);
      else this.want(Number(el.dataset.page));
    },
    info(page) {
      const p = (this.doc.pages || [])[page - 1];
      return p && p.width ? `${Math.round(p.width)}×${Math.round(p.height)}` : '';
    },
    want(page) {
      if (this.thumbs[page] || this.failed[page] || this.loading.has(page)) return;
      this.loading.add(page);
      this.queue.push(page);
      this.pump();
    },
    pump() {
      while (this.active < MAX_PARALLEL && this.queue.length) {
        const page = this.queue.shift();
        this.active++;
        documentPagePreview(this.doc.id, page, { signal: this.controller.signal })
          .then((blob) => {
            if (!this.controller.signal.aborted) this.thumbs = { ...this.thumbs, [page]: URL.createObjectURL(blob) };
          })
          .catch(() => {
            if (!this.controller.signal.aborted) this.failed = { ...this.failed, [page]: true };
          })
          .finally(() => {
            this.active--;
            if (!this.controller.signal.aborted) this.pump();
          });
      }
    },
    isExcluded(page) {
      return this.excludedSet.has(page);
    },
    toggle(page) {
      this.m.excluded = this.isExcluded(page) ? this.m.excluded.filter((p) => p !== page) : [...this.m.excluded, page];
    },
    applySelection() {
      try {
        const keep = new Set(parseSelection(this.selection, this.doc.pageCount));
        this.m.excluded = this.m.order.filter((p) => !keep.has(p));
        this.error = '';
      } catch (e) {
        this.error = e.message;
      }
    },
    move(pos, delta) {
      const o = [...this.m.order];
      [o[pos], o[pos + delta]] = [o[pos + delta], o[pos]];
      this.m.order = o;
    },
    split(at) {
      if (this.m.splits.includes(at)) return;
      const idx = [...this.m.splits, at].sort((a, b) => a - b).indexOf(at) + 1;
      const prev = this.m.segments[idx - 1] || {};
      this.m.splits = [...this.m.splits, at];
      const next = typeof prev.number === 'number' ? { ...prev, number: prev.number + 1, title: '' } : { ...prev, title: '' };
      this.m.segments.splice(idx, 0, next);
    },
    unsplit(si) {
      const cuts = [...new Set(this.m.splits)].sort((a, b) => a - b);
      this.m.splits = cuts.filter((_, i) => i !== si - 1);
      this.m.segments.splice(si, 1);
    },
    reset() {
      this.m = defaultMapping(this.doc, { number: this.chapter.number ?? null, volume: this.chapter.volume || '', group: this.chapter.group || '' });
      this.selection = '';
    },
    save() {
      try {
        validateMapping(this.m);
        if (!segmentPages(this.m).some((s) => s.length)) throw new Error('Select at least one page');
        this.$emit('update:modelValue', JSON.parse(JSON.stringify(this.m)));
      } catch (e) {
        this.error = e.message;
      }
    },
  },
};
</script>

<style scoped>
.toolbar, .seg-head, .footer { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 8px 0; }
.grid { list-style: none; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 8px; }
.grid li { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
.grid li.off { opacity: 0.35; }
.grid img, .ph { width: 100%; aspect-ratio: 2 / 3; object-fit: contain; background: var(--surface-2, #222); display: flex; align-items: center; justify-content: center; }
.actions { display: flex; flex-wrap: wrap; gap: 2px; }
.actions button { font-size: 11px; padding: 1px 4px; }
.segment { border-top: 1px solid var(--hair, #333); padding-top: 6px; }
.narrow { width: 6em; }
</style>
