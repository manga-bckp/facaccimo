<template>
  <div class="section">
    <div class="column">
      <div class="card">
        <div class="card-content">
          <div class="content">
            <p v-if="!auth.ready">Checking your sign-in…</p>
            <template v-else-if="!auth.user">
              <p>Sign in with your Google account to manage your library. Your GitHub token, settings and
                drafts are stored with that account, so you only set them up once.</p>
              <button class="btn-primary" :disabled="busy" @click="login">Sign in with Google</button>
            </template>
            <p v-else-if="!auth.authorized && auth.error" class="help is-danger">
              {{ auth.user.email }} is not allowed to manage this library ({{ auth.error }}).
            </p>
            <p v-else-if="!auth.authorized">Checking access…</p>

            <template v-else>
              <p v-if="status === null">Restoring your GitHub connection…</p>

              <template v-else-if="!status.saved || !status.valid || editingToken">
                <p v-if="status.saved && !status.valid" class="help is-danger">
                  The saved GitHub token for {{ status.username }} no longer works: {{ status.error }}
                </p>
                <p v-if="legacy" class="notice">
                  A token saved by an older version is still in this browser.
                  <button class="btn-primary" :disabled="busy" @click="migrateLegacy">Move it to my account</button>
                </p>
                <p>Enter your GitHub username and a
                  <a href="https://github.com/settings/tokens/new?scopes=repo,user:email&description=facaccimo"
                     target="_blank" rel="noopener noreferrer">Personal Access Token</a> (scopes: repo, user:email).
                  It is validated with GitHub and kept in Secret Manager; it is never sent back to the browser.</p>
                <div class="field">
                  <label class="label" for="cc-user">Username</label>
                  <input id="cc-user" class="input" v-model.trim="username" autocomplete="username">
                </div>
                <div class="field">
                  <label class="label" for="cc-pat">Personal Access Token</label>
                  <input id="cc-pat" class="input" type="password" v-model.trim="pat" autocomplete="off">
                </div>
                <p v-if="error" class="help is-danger">{{ error }}</p>
                <button class="btn-primary" :disabled="busy || !username || !pat" @click="saveToken">Save token</button>
                <button v-if="editingToken" class="btn-cancel" @click="editingToken = false">Cancel</button>
              </template>

              <template v-else>
                <p>Connected to GitHub as <b>{{ status.login }}</b>.
                  <a href="#" @click.prevent="editingToken = true">Replace token</a> ·
                  <a href="#" @click.prevent="removeToken">Remove token</a></p>
                <div class="field">
                  <label class="label">Repository</label>
                  <RepoList :username="status.username" pat="server" @repo-selected="onRepoSelected"/>
                </div>
                <p v-if="repo">Selected: <b>{{ repo }}</b></p>
                <p v-if="error" class="help is-danger">{{ error }}</p>
                <button class="btn-primary" :disabled="busy || !repo" @click="open">Open repository</button>
                <DiscordSettings/>
              </template>
            </template>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import RepoList from '@/components/RepoList';
import DiscordSettings from '@/components/DiscordSettings';
import { authState, signIn } from '@/cloud/auth';
import { cloudRequest } from '@/cloud/api';
import { account, loadSettings, updateSettings, flushSettings } from '@/cloud/settings';
import { SERVER_WEBHOOK } from '@/DiscordWebhook';

export default {
  name: 'CloudConnect',
  components: { RepoList, DiscordSettings },
  emits: ['finished'],
  data() {
    return {
      auth: authState,
      status: null,
      editingToken: false,
      username: '',
      pat: '',
      repo: '',
      error: '',
      busy: false,
      legacy: !!(window.localStorage && window.localStorage.getItem('pat')),
    };
  },
  watch: {
    'auth.authorized': {
      immediate: true,
      handler(ok) {
        if (ok) this.restore();
      },
    },
  },
  methods: {
    async login() {
      this.busy = true;
      try {
        await signIn();
      } catch (e) {
        if (e && e.code !== 'auth/popup-closed-by-user') this.$message.error('Sign-in failed: ' + (e.message || e));
      } finally {
        this.busy = false;
      }
    },
    // After sign-in, reconnect automatically when a working token and a repository are saved.
    async restore() {
      this.error = '';
      const [status] = await Promise.all([
        cloudRequest('/api/github/status').catch((e) => ({ saved: false, error: e.message })),
        account.loaded ? null : loadSettings(),
      ]);
      this.status = status;
      const gh = account.settings.github || {};
      this.username = gh.username || status.username || '';
      this.repo = gh.repo || '';
      if (status.saved && status.valid && this.repo && !this.restoredOnce) {
        this.restoredOnce = true;
        this.open();
      }
    },
    async saveToken() {
      this.busy = true;
      this.error = '';
      try {
        this.status = await cloudRequest('/api/github/credential', {
          method: 'PUT',
          body: { username: this.username, pat: this.pat },
        });
        this.pat = '';
        this.editingToken = false;
        updateSettings({ github: { username: this.status.username } });
        return true;
      } catch (e) {
        this.error = e.message;
        return false;
      } finally {
        this.busy = false;
      }
    },
    // Moves credentials from old localStorage into the account; local copies are
    // only removed after the server has validated and stored them.
    async migrateLegacy() {
      const ls = window.localStorage;
      this.username = ls.getItem('username') || this.username;
      this.pat = ls.getItem('pat') || '';
      if (!(await this.saveToken())) return;
      const webhook = ls.getItem('discordWebhook');
      if (webhook) {
        try {
          await cloudRequest('/api/discord/webhook', { method: 'PUT', body: { url: webhook } });
          ls.removeItem('discordWebhook');
        } catch (e) {
          this.$message.warning('Discord webhook was not migrated: ' + e.message);
        }
      }
      const repo = ls.getItem('repo');
      if (repo) {
        this.repo = repo;
        updateSettings({ github: { repo } });
      }
      ls.removeItem('pat');
      this.legacy = false;
      this.$message.success('Your token now lives in your account; it was removed from this browser.');
    },
    async removeToken() {
      const ok = await this.$confirm({
        title: 'Remove GitHub token?',
        content: 'Facaccimo will no longer be able to read or publish your repositories until you add a token again.',
        positiveText: 'Remove',
      });
      if (!ok) return;
      this.status = await cloudRequest('/api/github/credential', { method: 'DELETE' });
    },
    onRepoSelected(option) {
      this.repo = option.full_name;
      updateSettings({ github: { repo: this.repo } });
    },
    async open() {
      this.busy = true;
      try {
        await flushSettings();
        const [{ email }, discord] = await Promise.all([
          cloudRequest('/api/github/email').catch(() => ({ email: '' })),
          cloudRequest('/api/discord/status').catch(() => ({ configured: false })),
        ]);
        this.$emit('finished', {
          pat: 'server',
          username: this.status.username,
          repoName: this.repo,
          email: (account.settings.github && account.settings.github.email) || email || '',
          discordWebhook: discord.configured ? SERVER_WEBHOOK : '',
        });
      } finally {
        this.busy = false;
      }
    },
  },
};
</script>
