'use strict';

const WEBHOOK_RE = /^https:\/\/(?:(?:ptb|canary)\.)?(?:discord|discordapp)\.com\/api\/webhooks\/(\d{5,25})\/([\w-]{20,200})$/;
const MAX_MESSAGES = 20;

class DiscordError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function embedChars(e) {
  let n = (e.title || '').length + (e.description || '').length;
  n += ((e.footer && e.footer.text) || '').length + ((e.author && e.author.name) || '').length;
  for (const f of e.fields || []) n += (f.name || '').length + (f.value || '').length;
  return n;
}

// Enforces Discord's documented embed limits so a message is never rejected outright.
function validMessage(m) {
  if (!m || typeof m !== 'object') return false;
  const embeds = Array.isArray(m.embeds) ? m.embeds : [];
  if (embeds.length > 10 || (m.content && String(m.content).length > 2000)) return false;
  if (!embeds.length && !m.content) return false;
  let total = 0;
  for (const e of embeds) {
    if ((e.title || '').length > 256 || (e.description || '').length > 4096) return false;
    if ((e.fields || []).length > 25) return false;
    if ((e.fields || []).some((f) => (f.name || '').length > 256 || (f.value || '').length > 1024)) return false;
    total += embedChars(e);
  }
  return total <= 6000;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Holds the webhook URL server-side and sends messages on the client's behalf.
// Failures are reported per message and never thrown back into manga operations.
function createDiscord({ store, fetchImpl = fetch, wait = sleep }) {
  async function post(url, message) {
    for (let attempt = 0; attempt < 4; attempt++) {
      let res;
      try {
        res = await fetchImpl(url + '?wait=true', {
          method: 'POST',
          redirect: 'error',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...message, allowed_mentions: { parse: [] } }),
        });
      } catch (e) {
        if (attempt === 3) return { ok: false, error: 'Network error' };
        await wait(500 * 2 ** attempt);
        continue;
      }
      if (res.ok) return { ok: true };
      if (res.status === 429) {
        const data = await res.json().catch(() => ({}));
        await wait(Math.min(Number(data.retry_after || 1) * 1000, 30000));
        continue;
      }
      if (res.status >= 500 && attempt < 3) {
        await wait(500 * 2 ** attempt);
        continue;
      }
      return { ok: false, error: `Discord answered ${res.status}` };
    }
    return { ok: false, error: 'Rate limited' };
  }

  const routes = [
    ['GET', '/api/discord/status', async () => {
      const saved = await store.read();
      if (!saved || !saved.url) return { configured: false };
      const m = WEBHOOK_RE.exec(saved.url);
      return { configured: true, webhookId: m ? m[1] : null };
    }],
    ['PUT', '/api/discord/webhook', async ({ body }) => {
      const b = await body();
      const url = String(b.url || '').trim();
      if (!WEBHOOK_RE.test(url)) throw new DiscordError(400, 'Not a Discord webhook URL');
      const check = await fetchImpl(url, { redirect: 'error' }).catch(() => null);
      if (!check || !check.ok) throw new DiscordError(400, 'Discord did not accept this webhook');
      await store.write({ url });
      return { configured: true, webhookId: WEBHOOK_RE.exec(url)[1] };
    }],
    ['DELETE', '/api/discord/webhook', async () => {
      await store.clear();
      return { configured: false };
    }],
    ['POST', '/api/discord/send', async ({ body }) => {
      const b = await body();
      const messages = Array.isArray(b.messages) ? b.messages : [];
      if (!messages.length || messages.length > MAX_MESSAGES) throw new DiscordError(400, `Send 1–${MAX_MESSAGES} messages`);
      if (!messages.every(validMessage)) throw new DiscordError(400, 'A message exceeds Discord limits');
      const saved = await store.read();
      if (!saved || !saved.url) throw new DiscordError(412, 'No Discord webhook is configured');
      const results = [];
      for (const m of messages) results.push(await post(saved.url, m));
      return { results, sent: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length };
    }],
  ];

  return { routes };
}

module.exports = { createDiscord, validMessage, WEBHOOK_RE };
