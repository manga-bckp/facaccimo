jest.mock('naive-ui', () => {
  const message = { success: jest.fn(), warning: jest.fn(), error: jest.fn() };
  const dialog = {
    info: jest.fn(),
    warning: jest.fn(),
    error: jest.fn(),
    success: jest.fn()
  };
  return {
    createDiscreteApi: () => ({ message, dialog }),
    darkTheme: {},
    NInput: { name: 'NInput', render() { return null; } }
  };
});

import { createDiscreteApi } from 'naive-ui';
import { prompt, promptPair, confirmAction, linkDialog } from '@/ui';

const { message: mockMessage, dialog } = createDiscreteApi();
const mockDialogInfo = dialog.info;
const mockDialogError = dialog.error;
const mockDialogWarning = dialog.warning;
const mockDialogSuccess = dialog.success;

describe('ui', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('prompt', () => {
    it('resolves with trimmed value on positive click', async () => {
      mockDialogInfo.mockImplementation((opts) => {
        mockDialogInfo._last = opts;
        return { destroy: jest.fn() };
      });
      const p = prompt({ title: 'T', defaultValue: ' hi ' });
      const opts = mockDialogInfo._last;
      opts.onPositiveClick();
      await expect(p).resolves.toBe('hi');
    });

    it('resolves null on negative click', async () => {
      mockDialogInfo.mockImplementation((opts) => {
        mockDialogInfo._last = opts;
        return { destroy: jest.fn() };
      });
      const p = prompt({ title: 'T' });
      mockDialogInfo._last.onNegativeClick();
      await expect(p).resolves.toBeNull();
    });

    it('validates required and custom validate', async () => {
      mockDialogInfo.mockImplementation((opts) => {
        mockDialogInfo._last = opts;
        return { destroy: jest.fn() };
      });
      const p = prompt({ title: 'T', required: true });
      const ok = mockDialogInfo._last.onPositiveClick();
      expect(ok).toBe(false);
      mockDialogInfo._last.onNegativeClick();
      await expect(p).resolves.toBeNull();
    });
  });

  describe('promptPair', () => {
    it('resolves null when cancelled', async () => {
      mockDialogInfo.mockImplementation((opts) => {
        mockDialogInfo._last = opts;
        return { destroy: jest.fn() };
      });
      const p = promptPair({ title: 'T', fields: [{ key: 'a', label: 'A' }] });
      mockDialogInfo._last.onNegativeClick();
      await expect(p).resolves.toBeNull();
    });
  });

  describe('confirmAction', () => {
    it('resolves true on positive, false on negative', async () => {
      mockDialogInfo.mockImplementation((opts) => {
        mockDialogInfo._last = opts;
        return {};
      });
      const p1 = confirmAction({ title: 'Sure?' });
      mockDialogInfo._last.onPositiveClick();
      await expect(p1).resolves.toBe(true);

      const p2 = confirmAction({ title: 'Sure?' });
      mockDialogInfo._last.onNegativeClick();
      await expect(p2).resolves.toBe(false);
    });
  });

  describe('linkDialog', () => {
    it('calls dialog.info and resolves null on close', async () => {
      mockDialogInfo.mockImplementation((opts) => {
        mockDialogInfo._last = opts;
        return {};
      });
      const p = linkDialog({ url: 'https://example.com', text: 'link' });
      mockDialogInfo._last.onClose();
      await expect(p).resolves.toBeNull();
    });
  });
});
