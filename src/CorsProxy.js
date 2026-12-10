import allowedHosts from '../allowed-hosts.json';
import { deploymentMode, idToken } from '@/cloud/auth';
import { backendUrl } from '@/cloud/api';

// In cloud mode the backend relay (/api/relay) replaces the local proxy; it sends
// no browser headers upstream and allows only provider hosts.
const CLOUD = () => deploymentMode === 'cloud';

async function relayFetch(url, signal) {
    const target = backendUrl + '/api/relay?url=' + encodeURIComponent(url);
    for (let attempt = 0; ; attempt++) {
        const res = await fetch(target, { headers: { Authorization: 'Bearer ' + await idToken(attempt > 0) }, signal });
        if (res.status !== 401 || attempt > 0) return res;
    }
}

export default class CorsProxy {

    static URL = 'http://localhost:3000';
    // A stalled proxy used to hang the caller (and the global loading overlay)
    // forever; every request now gives up after this long.
    static TIMEOUT_MS = 30000;

    static ALLOWED_PROXY_ORIGINS = ['http://localhost:3000', 'http://127.0.0.1:3000'];

    static get(url, headers, options) {
        // Validate and normalize the upstream URL without mutating arbitrary substrings.
        if (typeof url !== 'string') {
            return Promise.reject(new Error('Invalid URL'));
        }
        let normalized = url.trim();
        if (/^https:\/\//i.test(normalized)) {
            normalized = normalized.replace(/^https:\/\//i, '');
        } else if (/^http:\/\//i.test(normalized)) {
            normalized = normalized.replace(/^http:\/\//i, '');
        } else {
            return Promise.reject(new Error('URL must start with http:// or https://'));
        }
        if (!normalized || !/^[^/]+/.test(normalized)) {
            return Promise.reject(new Error('Invalid URL host'));
        }
        const authority = normalized.split('/')[0];
        const hostPart = authority.slice(authority.lastIndexOf('@') + 1);
        let host;
        if (hostPart.startsWith('[')) {
            const endBracket = hostPart.indexOf(']');
            host = (endBracket !== -1 ? hostPart.slice(1, endBracket) : hostPart.slice(1)).toLowerCase();
        } else {
            host = hostPart.split(':')[0].toLowerCase();
        }
        const allowed = allowedHosts;
        if (!allowed.some(h => host === h || host.endsWith('.' + h))) {
            return Promise.reject(new Error('Host not allowed'));
        }
        const timeoutMs = (options && options.timeoutMs) || CorsProxy.TIMEOUT_MS;
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        let timer = null;
        if (controller) {
            timer = setTimeout(() => controller.abort(), timeoutMs);
        }
        // Fallback timeout when AbortController is unavailable.
        let timeoutHandle = null;
        const signal = controller ? controller.signal : undefined;
        const fetchPromise = CLOUD() ? relayFetch(url.trim(), signal) : fetch(CorsProxy.getProxyUrl() + '/' + encodeURIComponent(normalized), {
            headers: headers,
            signal
        });
        const timeoutPromise = controller ? null : new Promise((_, reject) => {
            timeoutHandle = setTimeout(() => reject(new Error('timeout')), timeoutMs);
        });
        const promise = timeoutPromise ? Promise.race([fetchPromise, timeoutPromise]) : fetchPromise;
        return promise.then(response => {
            if (timer) clearTimeout(timer);
            if (timeoutHandle) clearTimeout(timeoutHandle);
            return response;
        }, error => {
            if (timer) clearTimeout(timer);
            if (timeoutHandle) clearTimeout(timeoutHandle);
            if (error && (error.name === 'AbortError' || error.message === 'timeout')) {
                throw new Error(CLOUD() ? 'The backend did not answer within ' + Math.round(timeoutMs / 1000) + 's.'
                    : 'The CORS proxy did not answer within ' + Math.round(timeoutMs / 1000) +
                    's. Is it running at ' + CorsProxy.getProxyUrl() + '?');
            }
            throw error;
        });
    }

    static getProxyUrl() {
        // Allow the proxy URL to be overridden at runtime so the app can be
        // pointed at a (self-hosted or external) CORS proxy in production.
        // Stored under 'corsProxyUrl' in localStorage; falls back to the default.
        // Only origins in ALLOWED_PROXY_ORIGINS are accepted to prevent
        // localStorage-based redirection of proxy traffic.
        try {
            if (typeof window !== 'undefined' && window.localStorage) {
                const stored = window.localStorage.getItem('corsProxyUrl');
                if (stored && /^https?:\/\//.test(stored.trim())) {
                    const normalized = stored.trim().replace(/\/+$/, '');
                    try {
                        const parsed = new URL(normalized);
                        if (CorsProxy.ALLOWED_PROXY_ORIGINS.includes(parsed.origin)) {
                            return normalized;
                        }
                    } catch (e) { /* ignore invalid URL */ }
                }
            }
        } catch (e) { /* ignore */ }
        return CorsProxy.URL;
    }

    static isAvailable() {
        if (CLOUD()) return Promise.resolve(true);
        // Keep the startup check short so a missing proxy does not delay the UI.
        // Probe a lightweight, always-allowlisted host instead of the heavy
        // github.com landing page to avoid false negatives on slow networks.
        return this.get('https://raw.githubusercontent.com/', undefined, { timeoutMs: 5000 })
            .then(() => true)
            .catch(() => false);
    }
}
