import DiscordWebhook from '@/DiscordWebhook';

describe('DiscordWebhook', () => {
  describe('buildEntryEmbed', () => {
    it('builds embed with diff, color, timestamp, and optional thumbnail', () => {
      const embed = DiscordWebhook.buildEntryEmbed('Chapter 1', '+added', 123, { cover: 'http://img/cover.png' });
      expect(embed.title).toBe('Chapter 1');
      expect(embed.color).toBe(123);
      expect(embed.description).toContain('```diff');
      expect(embed.description).toContain('+added');
      expect(embed.thumbnail).toEqual({ url: 'http://img/cover.png' });
      expect(typeof embed.timestamp).toBe('string');
    });
    it('truncates long title/diff and escapes ```', () => {
      const longDiff = '```bad```';
      const embed = DiscordWebhook.buildEntryEmbed('t'.repeat(300), longDiff, undefined, null);
      expect(embed.title.length).toBe(256);
      expect(embed.description).not.toContain('```bad```');
      expect(embed.thumbnail).toBeUndefined();
    });
  });

  describe('buildSummaryEmbed', () => {
    it('builds summary for save', () => {
      const series = { title: 'S', cover: 'c.jpg', chapters: { '1': { volume: '1' }, '2': { volume: '1' }, '3': { volume: '2' } } };
      const embed = DiscordWebhook.buildSummaryEmbed(series, 'save');
      expect(embed.title).toBe('S');
      expect(embed.color).toBe(0x5e6ad2);
      expect(embed.fields).toEqual(expect.arrayContaining([
        { name: 'Chapters', value: '3', inline: true },
        { name: 'Volumes', value: '2', inline: true },
        { name: 'Action', value: 'Saved', inline: true }
      ]));
    });
    it('builds summary for delete', () => {
      const embed = DiscordWebhook.buildSummaryEmbed({ name: 'N' }, 'delete');
      expect(embed.color).toBe(0xa94438);
      expect(embed.title).toBe('N');
    });
  });

  describe('send', () => {
    const OLD_FETCH = global.fetch;
    afterEach(() => {
      global.fetch = OLD_FETCH;
      jest.useRealTimers();
      jest.restoreAllMocks();
    });

    it('returns false for invalid webhook url', async () => {
      const res = await DiscordWebhook.send('https://example.com/hook', {});
      expect(res).toBe(false);
    });

    it('sends and returns true on ok', async () => {
      global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 204 });
      const res = await DiscordWebhook.send('https://discord.com/api/webhooks/123/abc', { content: 'hi' });
      expect(res).toBe(true);
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('retries on 429 with retry_after then succeeds', async () => {
      global.fetch = jest.fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          json: async () => ({ retry_after: 0.01 })
        })
        .mockResolvedValueOnce({ ok: true, status: 204 });
      const res = await DiscordWebhook.send('https://discord.com/api/webhooks/123/abc', { content: 'hi' }, 1);
      expect(res).toBe(true);
      expect(global.fetch).toHaveBeenCalledTimes(2);
    });

    it('returns false on non-ok after no retry', async () => {
      global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
      const res = await DiscordWebhook.send('https://discord.com/api/webhooks/123/abc', { content: 'hi' }, 0);
      expect(res).toBe(false);
    });

    it('returns false on network error', async () => {
      global.fetch = jest.fn().mockRejectedValue(new Error('net fail'));
      const res = await DiscordWebhook.send('https://discord.com/api/webhooks/123/abc', { content: 'hi' });
      expect(res).toBe(false);
    });
  });

  describe('sendAll', () => {
    const OLD_FETCH = global.fetch;
    afterEach(() => {
      global.fetch = OLD_FETCH;
    });
    it('sends batches', async () => {
      global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 204 });
      const embeds = [DiscordWebhook.buildEntryEmbed('A', 'diff', 1, null)];
      await DiscordWebhook.sendAll('https://discord.com/api/webhooks/123/abc', embeds);
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
    it('clamps oversized embeds, splits at 10 embeds and reports undelivered messages', async () => {
      global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 204 });
      const embeds = Array.from({ length: 12 }, (_, i) => ({ title: 'T'.repeat(300), description: i ? 'd' : 'x'.repeat(5000) }));
      await DiscordWebhook.sendAll('https://discord.com/api/webhooks/123/abc', embeds);
      const sent = global.fetch.mock.calls.map((c) => JSON.parse(c[1].body).embeds);
      expect(sent.every((m) => m.length <= 10)).toBe(true);
      expect(sent.flat()).toHaveLength(12);
      expect(sent.flat().every((e) => e.title.length <= 256 && e.description.length <= 4096)).toBe(true);
      global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 400 });
      await expect(DiscordWebhook.sendAll('https://discord.com/api/webhooks/123/abc', embeds.slice(0, 1))).rejects.toThrow(/not delivered/);
    });
  });
});
