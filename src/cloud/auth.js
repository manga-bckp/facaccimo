import { reactive } from 'vue';

const firebaseConfig = {
  apiKey: process.env.VUE_APP_FIREBASE_API_KEY,
  authDomain: process.env.VUE_APP_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.VUE_APP_FIREBASE_PROJECT_ID,
  appId: process.env.VUE_APP_FIREBASE_APP_ID,
};

export const cloudConfigured = !!(firebaseConfig.apiKey && firebaseConfig.projectId && process.env.VUE_APP_BACKEND_URL);

// 'cloud': Google sign-in required. 'local': explicitly opted-in local/desktop
// mode with browser-held GitHub credentials. 'misconfigured': fail closed.
export function resolveMode(configured = cloudConfigured, localFlag = process.env.VUE_APP_LOCAL_MODE) {
  if (configured) return 'cloud';
  if (localFlag === '1') return 'local';
  return 'misconfigured';
}

export const deploymentMode = resolveMode();

export const authState = reactive({
  ready: !cloudConfigured,
  user: null,
  // Set by the backend: true once /api/me accepted this account.
  authorized: false,
  error: '',
});

let sdk = null;

// The Firebase SDK is only loaded when cloud hosting is configured.
async function load() {
  if (sdk) return sdk;
  const [{ initializeApp }, authMod] = await Promise.all([import('firebase/app'), import('firebase/auth')]);
  const app = initializeApp(firebaseConfig);
  const auth = authMod.getAuth(app);
  await authMod.setPersistence(auth, authMod.browserLocalPersistence);
  sdk = { auth, mod: authMod };
  return sdk;
}

export async function initAuth(onChange) {
  if (!cloudConfigured) return;
  const { auth, mod } = await load();
  mod.onAuthStateChanged(auth, async (user) => {
    authState.user = user ? { uid: user.uid, email: user.email, name: user.displayName } : null;
    authState.authorized = false;
    authState.error = '';
    authState.ready = true;
    if (onChange) await onChange(authState.user);
  });
}

export async function signIn() {
  const { auth, mod } = await load();
  const provider = new mod.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  await mod.signInWithPopup(auth, provider);
}

export async function signOut() {
  if (!sdk) return;
  await sdk.mod.signOut(sdk.auth);
}

export async function idToken(forceRefresh = false) {
  if (!sdk || !sdk.auth.currentUser) throw new Error('Not signed in');
  return sdk.auth.currentUser.getIdToken(forceRefresh);
}
