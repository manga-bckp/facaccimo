<template>
  <section class="discord" aria-labelledby="ds-title">
    <h4 id="ds-title">Discord notifications</h4>
    <p v-if="status === null" class="help">Checking…</p>
    <template v-else>
      <p v-if="status.configured">Webhook configured (ID {{ status.webhookId }}). The URL is kept in Secret Manager and is never shown again.</p>
      <p v-else class="help">No webhook configured.</p>
      <div class="field">
        <label class="label" for="ds-url">{{ status.configured ? 'Replace webhook URL' : 'Webhook URL' }}</label>
        <input id="ds-url" class="input" v-model.trim="url" type="password" autocomplete="off" placeholder="https://discord.com/api/webhooks/…">
      </div>
      <button class="btn-primary" :disabled="busy || !url" @click="save">{{ status.configured ? 'Replace' : 'Save' }}</button>
      <template v-if="status.configured">
        <button class="btn-cancel" :disabled="busy" @click="test">Send test message</button>
        <button class="btn-danger" :disabled="busy" @click="remove">Remove webhook</button>
      </template>
      <p v-if="note" class="help" role="status">{{ note }}</p>

      <fieldset class="events" :disabled="!status.configured">
        <legend>Send notifications for</legend>
        <label><input type="checkbox" v-model="prefs.enabled"> All notifications</label>
        <label v-for="(label, key) in labels" :key="key"><input type="checkbox" v-model="prefs.events[key]" :disabled="!prefs.enabled"> {{ label }}</label>
        <p class="help">Only successful publishes are announced: failed uploads, dry runs, unpublished drafts and failed commits never send anything.</p>
      </fieldset>
    </template>
  </section>
</template>

<script>
import { cloudRequest } from '@/cloud/api';
import { account, updateSettings } from '@/cloud/settings';
import { EVENT_LABELS, discordPrefs } from '@/cloud/discordEvents';

export default {
  name: 'DiscordSettings',
  emits: ['changed'],
  data() {
    return { status: null, url: '', busy: false, note: '', labels: EVENT_LABELS, prefs: discordPrefs(account.settings) };
  },
  watch: {
    prefs: {
      deep: true,
      handler(v) {
        updateSettings({ discord: { enabled: v.enabled, events: { ...v.events } } });
      },
    },
  },
  mounted() {
    this.refresh();
  },
  methods: {
    async refresh() {
      this.status = await cloudRequest('/api/discord/status').catch(() => ({ configured: false }));
    },
    async run(fn, done) {
      this.busy = true;
      this.note = '';
      try {
        await fn();
        this.note = done;
      } catch (e) {
        this.note = e.message;
      } finally {
        this.busy = false;
      }
    },
    save() {
      return this.run(async () => {
        this.status = await cloudRequest('/api/discord/webhook', { method: 'PUT', body: { url: this.url } });
        this.url = '';
        this.$emit('changed', true);
      }, 'Webhook saved.');
    },
    test() {
      return this.run(async () => {
        const r = await cloudRequest('/api/discord/test', { method: 'POST' });
        if (!r.ok) throw new Error('Discord did not accept the test message: ' + r.error);
      }, 'Test message delivered.');
    },
    async remove() {
      if (!(await this.$confirm({ title: 'Remove the Discord webhook?', content: 'Notifications stop until you add a webhook again.', positiveText: 'Remove', type: 'warning' }))) return;
      await this.run(async () => {
        this.status = await cloudRequest('/api/discord/webhook', { method: 'DELETE' });
        this.$emit('changed', false);
      }, 'Webhook removed.');
    },
  },
};
</script>

<style scoped>
.discord { margin-top: 24px; border-top: 1px solid var(--hair, #333); padding-top: 12px; }
.events { border: 0; padding: 0; margin-top: 12px; display: flex; flex-direction: column; gap: 4px; }
</style>
