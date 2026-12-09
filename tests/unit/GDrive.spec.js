import GDrive from '@/GDrive';

describe('GDrive', () => {
  it('isGDriveUrl validates new urls', () => {
    expect(GDrive.isGDriveUrl('https://drive.google.com/file/d/ABC123/view')).toBe(true);
    expect(GDrive.isGDriveUrl('not a url')).toBe(false);
  });

  it('getImgArray builds download urls', () => {
    const urls = GDrive.getImgArray('https://drive.google.com/file/d/ABC/view');
    expect(urls).toEqual(['https://drive.usercontent.google.com/download?id=ABC&export=download']);
  });

  it('isOldGDriveUrl and updateOldUrl', () => {
    const u = 'https://drive.google.com/uc?id=OLD&export=download';
    expect(GDrive.isOldGDriveUrl(u)).toBe(true);
    expect(GDrive.updateOldUrl(u)).toBe('https://drive.usercontent.google.com/download?id=OLD&export=download');
  });

  it('isGDriveUrl rejects empty, blank, and invalid input', () => {
    expect(GDrive.isGDriveUrl('')).toBe(false);
    expect(GDrive.isGDriveUrl('   ')).toBe(false);
    expect(GDrive.isGDriveUrl('https://example.com/file')).toBe(false);
  });

  it('isOldGDriveUrl rejects new format and invalid input', () => {
    expect(GDrive.isOldGDriveUrl('https://drive.google.com/file/d/ABC123/view')).toBe(false);
    expect(GDrive.isOldGDriveUrl('')).toBe(false);
    expect(GDrive.isOldGDriveUrl('not a url')).toBe(false);
  });

  it('getImgArray throws on invalid Google Drive URL (error path)', () => {
    expect(() => GDrive.getImgArray('https://example.com/not-drive')).toThrow('Not a Google Drive file URL');
    expect(GDrive.getImgArray('')).toEqual([]);
  });

  it('updateOldUrl throws on invalid/non-old URL (error path)', () => {
    expect(() => GDrive.updateOldUrl('https://drive.google.com/file/d/ABC/view')).toThrow('Not a Google Drive file URL');
    expect(() => GDrive.updateOldUrl('not a url')).toThrow('Not a Google Drive file URL');
  });

  it('updateOldUrl edge cases: multiple lines, extra params, and blank lines', () => {
    const input = [
      'https://drive.google.com/uc?id=OLD1&export=download',
      '',
      'https://drive.google.com/uc?id=OLD2&export=download&confirm=t',
    ].join('\n');
    expect(GDrive.updateOldUrl(input)).toBe([
      'https://drive.usercontent.google.com/download?id=OLD1&export=download',
      'https://drive.usercontent.google.com/download?id=OLD2&export=download',
    ].join('\n'));
  });

  it('updateOldUrl edge case: blank input returns empty string', () => {
    expect(GDrive.updateOldUrl('')).toBe('');
    expect(GDrive.updateOldUrl(' \n ')).toBe('');
  });
});
