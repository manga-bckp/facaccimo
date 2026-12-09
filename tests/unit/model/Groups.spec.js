import Groups from '@/model/Groups';

describe('Groups', () => {
  it('getProxyGroup / isProxy round-trip', () => {
    const g = Groups.getProxyGroup('g', 'http://example.com/p');
    expect(Groups.isProxy(g)).toBe(true);
    expect(Groups.getGroupName(g)).toBe('g');
    expect(Groups.getPages(g)).toBe('http://example.com/p');
  });

  it('getImagesGroup stores array', () => {
    const g = Groups.getImagesGroup('g', ['a', 'b']);
    expect(Groups.isProxy(g)).toBe(false);
    expect(Groups.getPages(g)).toBe('a\nb');
  });

  it('getImagesGroup accepts newline string', () => {
    const g = Groups.getImagesGroup('g', 'x\ny');
    expect(Groups.getPages(g)).toBe('x\ny');
  });

  it('getGroupName returns empty for null/empty', () => {
    expect(Groups.getGroupName(null)).toBe('');
    expect(Groups.getGroupName({})).toBe('');
  });

  it('isProxy false for empty groups', () => {
    expect(Groups.isProxy({})).toBe(false);
    expect(Groups.isProxy(null)).toBe(false);
  });

  it('getPages empty for missing group', () => {
    expect(Groups.getPages(null)).toBe('');
  });

  it('getGroups dispatches by isProxy flag', () => {
    const proxy = Groups.getGroups('g', 'url', true);
    const imgs = Groups.getGroups('g', ['u'], false);
    expect(Groups.isProxy(proxy)).toBe(true);
    expect(Groups.isProxy(imgs)).toBe(false);
  });

  it('safe key rejects dangerous names', () => {
    const g = Groups.getProxyGroup('__proto__', 'u');
    expect(Object.keys(g).length).toBe(0);
  });

  it('getProxyGroup returns empty null-safe object for dangerous keys', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const g = Groups.getProxyGroup(key, 'http://example.com/p');
      expect(Object.keys(g)).toHaveLength(0);
      expect(Object.getPrototypeOf(g)).toBeNull();
    }
  });

  it('getImagesGroup returns empty null-safe object for dangerous keys', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const g = Groups.getImagesGroup(key, ['a', 'b']);
      expect(Object.keys(g)).toHaveLength(0);
      expect(Object.getPrototypeOf(g)).toBeNull();
    }
  });

  it('getGroups returns empty null-safe object for dangerous keys', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const proxy = Groups.getGroups(key, 'url', true);
      const imgs = Groups.getGroups(key, ['a'], false);
      expect(Object.keys(proxy)).toHaveLength(0);
      expect(Object.getPrototypeOf(proxy)).toBeNull();
      expect(Object.keys(imgs)).toHaveLength(0);
      expect(Object.getPrototypeOf(imgs)).toBeNull();
    }
  });
});
