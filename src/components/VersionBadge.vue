<template>
  <div class="version" :class="{ stale: newer }" role="status">
    <span :title="'Built ' + builtLabel">v{{ info.version }} · {{ info.commit }}</span>
    <template v-if="newer">
      · newer version {{ newer.commit }} is live
      <button class="reload" @click="reload">Reload</button>
    </template>
    <span v-else-if="checked" class="ok" title="This is the version currently deployed"> · latest</span>
  </div>
</template>

<script>
const CHECK_MS = 5 * 60 * 1000;

export function currentBuild(raw = process.env.VUE_APP_BUILD_INFO) {
  try {
    const b = JSON.parse(raw || '{}');
    return { version: b.version || '?', commit: b.commit || 'dev', builtAt: b.builtAt || '' };
  } catch (e) {
    return { version: '?', commit: 'dev', builtAt: '' };
  }
}

export default {
  name: 'VersionBadge',
  props: { fetchImpl: { type: Function, default: (u, o) => fetch(u, o) } },
  data() {
    return { info: currentBuild(), newer: null, checked: false };
  },
  computed: {
    builtLabel() {
      return this.info.builtAt ? new Date(this.info.builtAt).toLocaleString() : 'locally';
    },
  },
  mounted() {
    this.check();
    this.timer = setInterval(this.check, CHECK_MS);
    document.addEventListener('visibilitychange', this.onVisible);
  },
  beforeUnmount() {
    clearInterval(this.timer);
    document.removeEventListener('visibilitychange', this.onVisible);
  },
  methods: {
    onVisible() {
      if (document.visibilityState === 'visible') this.check();
    },
    // Asks the server, bypassing every cache, which build is deployed now.
    async check() {
      if (this.info.commit === 'dev') return;
      try {
        const res = await this.fetchImpl(`version.json?t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) return;
        const live = await res.json();
        this.newer = live.commit && live.commit !== this.info.commit ? live : null;
        this.checked = true;
      } catch (e) { /* offline: keep showing the running version */ }
    },
    reload() {
      window.location.reload();
    },
  },
};
</script>

<style scoped>
.version { position: fixed; right: 8px; bottom: 6px; z-index: 40; font-size: 11px; color: var(--ink-3); background: var(--surface); border: 1px solid var(--hair); border-radius: 6px; padding: 2px 7px; opacity: .85; }
.version.stale { color: var(--ink); border-color: var(--warn); opacity: 1; }
.ok { color: var(--ok); }
.reload { margin-left: 4px; font-size: 11px; padding: 0 6px; border-radius: 4px; border: 1px solid var(--warn); background: transparent; color: inherit; cursor: pointer; }
</style>
