<template>
  <div v-if="configured" class="cloud-account" aria-live="polite">
    <span v-if="!state.ready" class="cloud-status">Checking sign-in…</span>
    <template v-else-if="state.user">
      <span class="cloud-status" :class="{ 'cloud-denied': !state.authorized }" :title="state.error">
        {{ state.user.email }}
        <template v-if="checking"> · checking access…</template>
        <template v-else-if="!state.authorized"> · {{ state.error || 'not authorized' }}</template>
      </span>
      <button class="btn-cancel" @click="logout">Sign out</button>
    </template>
    <button v-else class="btn-primary" :disabled="busy" @click="login">Sign in with Google</button>
  </div>
</template>

<script>
import { authState, cloudConfigured, initAuth, signIn, signOut } from '@/cloud/auth';
import { cloudApi } from '@/cloud/api';

export default {
  name: 'CloudAccount',
  data() {
    return { state: authState, configured: cloudConfigured, busy: false, checking: false };
  },
  mounted() {
    initAuth((user) => (user ? this.checkAccess() : null)).catch((e) => {
      authState.ready = true;
      authState.error = 'Sign-in unavailable';
      console.error('Firebase init failed:', e && e.message);
    });
  },
  methods: {
    async checkAccess() {
      this.checking = true;
      try {
        await cloudApi.me();
        authState.authorized = true;
      } catch (e) {
        authState.authorized = false;
        authState.error = e.status === 403 ? 'not authorized' : (e.message || 'backend unavailable');
      } finally {
        this.checking = false;
      }
    },
    async login() {
      this.busy = true;
      try {
        await signIn();
      } catch (e) {
        if (e && e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') {
          this.$message.error('Sign-in failed: ' + (e.message || e));
        }
      } finally {
        this.busy = false;
      }
    },
    async logout() {
      await signOut();
    },
  },
};
</script>

<style scoped>
.cloud-account { display: flex; align-items: center; gap: 8px; margin-left: auto; font-size: 11.5px; }
.cloud-status { color: var(--ink-2); max-width: 40ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cloud-denied { color: var(--danger, #e5484d); }
</style>
