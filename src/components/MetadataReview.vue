<template>
  <div class="modal-overlay" role="dialog" aria-modal="true" aria-label="Review metadata" @keydown.esc="$emit('close')">
    <div class="modal-card wide">
      <header class="modal-card-head">
        <p class="modal-card-title">{{ title }}</p>
      </header>
      <section class="modal-card-body">
        <template v-if="fields">
          <p class="help">Choose each field to import. Filled-in values are only replaced when you tick them; empty provider values are never used.</p>
          <p>
            <button class="btn-cancel" @click="select('missing')">Only missing fields</button>
            <button class="btn-cancel" @click="select('all')">All fields</button>
            <button class="btn-cancel" @click="select('none')">None</button>
          </p>
          <table class="table">
            <thead><tr><th>Use</th><th>Field</th><th>Current</th><th>{{ provider }}</th></tr></thead>
            <tbody>
              <tr v-for="r in fields" :key="r.key" :class="{ same: r.same }">
                <td><input type="checkbox" v-model="r.selected" :disabled="r.same" :aria-label="'Import ' + r.label"></td>
                <td>{{ r.label }}<div v-if="r.replaces && r.selected" class="help warn">replaces current value</div><div v-if="r.same" class="help">already the same</div></td>
                <td class="val">{{ r.current || '—' }}</td>
                <td class="val"><img v-if="r.key === 'cover'" :src="r.value" alt="" class="cover" referrerpolicy="no-referrer">{{ r.key === 'cover' ? '' : r.imported }}</td>
              </tr>
            </tbody>
          </table>
        </template>

        <template v-if="chapters">
          <p class="help">Titles and volumes only: pages and scanlation groups are never changed. Ambiguous matches (several releases with different titles) are not selected until you pick one.</p>
          <p>
            <button class="btn-cancel" @click="selectChapters('missing')">Only missing</button>
            <button class="btn-cancel" @click="selectChapters('all')">All</button>
            <button class="btn-cancel" @click="selectChapters('none')">None</button>
          </p>
          <table class="table">
            <thead><tr><th>Ch.</th><th>Title</th><th>New title</th><th>Volume</th><th>New volume</th></tr></thead>
            <tbody>
              <tr v-for="r in chapters.rows" :key="r.key" :class="{ ambiguous: r.ambiguous }">
                <td>{{ r.key }}</td>
                <td class="val">{{ r.currentTitle || '—' }}</td>
                <td>
                  <label><input type="checkbox" v-model="r.useTitle" :disabled="!r.newTitle" :aria-label="'Use title for chapter ' + r.key"></label>
                  <select v-if="r.titles.length > 1" v-model="r.newTitle" class="input inline">
                    <option v-for="t in r.titles" :key="t" :value="t">{{ t }}</option>
                  </select>
                  <span v-else>{{ r.newTitle || '—' }}</span>
                </td>
                <td>{{ r.currentVolume || '—' }}</td>
                <td>
                  <label><input type="checkbox" v-model="r.useVolume" :disabled="!r.newVolume" :aria-label="'Use volume for chapter ' + r.key"></label>
                  <select v-if="r.volumes.length > 1" v-model="r.newVolume" class="input inline">
                    <option v-for="v in r.volumes" :key="v" :value="v">{{ v }}</option>
                  </select>
                  <span v-else>{{ r.newVolume || '—' }}</span>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-if="chapters.unmatched.length" class="help">Not in this series: chapters {{ chapters.unmatched.slice(0, 30).join(', ') }}{{ chapters.unmatched.length > 30 ? '…' : '' }}.
            <label><input type="checkbox" v-model="addMissing"> Create them as empty chapters</label></p>
        </template>
      </section>
      <footer class="modal-card-foot">
        <button class="btn-cancel" @click="$emit('close')">Cancel</button>
        <button class="btn-primary" @click="apply">Apply selected</button>
      </footer>
    </div>
  </div>
</template>

<script>
export default {
  name: 'MetadataReview',
  props: { title: String, provider: String, fields: Array, chapters: Object },
  emits: ['close', 'apply'],
  data() {
    return { addMissing: false };
  },
  methods: {
    select(mode) {
      for (const r of this.fields) if (!r.same) r.selected = mode === 'all' || (mode === 'missing' && !r.current);
    },
    selectChapters(mode) {
      for (const r of this.chapters.rows) {
        r.useTitle = !!r.newTitle && (mode === 'all' || (mode === 'missing' && !r.currentTitle && !r.ambiguous));
        r.useVolume = !!r.newVolume && (mode === 'all' || (mode === 'missing' && !r.currentVolume && r.volumes.length < 2));
      }
    },
    apply() {
      this.$emit('apply', { addMissing: this.addMissing });
    },
  },
};
</script>

<style scoped>
.modal-overlay { position: fixed; inset: 0; background: rgba(4, 5, 7, .72); display: flex; align-items: center; justify-content: center; z-index: 1000; }
.modal-card { background: var(--surface); border: 1px solid var(--hair); border-radius: 12px; color: var(--ink); width: 94%; max-width: 980px; max-height: 88vh; display: flex; flex-direction: column; }
.modal-card-head, .modal-card-foot { padding: 12px 18px; border-bottom: 1px solid var(--hair); }
.modal-card-foot { border-top: 1px solid var(--hair); border-bottom: 0; display: flex; justify-content: flex-end; gap: 8px; }
.modal-card-body { padding: 14px 18px; overflow: auto; }
.val { max-width: 360px; white-space: pre-wrap; word-break: break-word; font-size: 12.5px; }
.cover { max-height: 120px; }
tr.same { opacity: .55; }
tr.ambiguous { background: rgba(212, 167, 44, .08); }
.warn { color: var(--warning, #d4a72c); }
.inline { display: inline-block; width: auto; max-width: 240px; }
</style>
