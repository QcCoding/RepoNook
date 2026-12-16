import { expect, it } from 'vitest';
import { defaultFileView, fileExtension, normalizeExtension, readOpenDefaults } from './file-preview';

it('previews Markdown, PDFs and supported raster images, keeping MDX and SVG editable by default', () => {
  for (const file of ['doc.MDX', 'logo.SVG', 'src/main.ts', 'Makefile', '.png']) {
    expect(defaultFileView(file)).toBe('editor');
  }
  for (const ext of ['md', 'MD', 'markdown', 'MarkDown', 'PDF', 'png', 'Jpg', 'jpeg', 'bmp', 'avif', 'ico', 'webp', 'gif']) {
    expect(defaultFileView('dir/photo.' + ext)).toBe('preview');
  }
  expect(fileExtension('a.b/test.tar.GZ')).toBe('.gz');
  expect(fileExtension('a.b\\.env')).toBe('');
  expect(fileExtension('.gitignore')).toBe('');
  expect(fileExtension('name.')).toBe('');
});

it('normalizes one extension with or without a leading dot and rejects filenames, paths and patterns', () => {
  expect(normalizeExtension(' .AbC ')).toBe('.abc');
  expect(normalizeExtension('7Z')).toBe('.7z');
  expect(normalizeExtension('示例_2-1')).toBe('.示例_2-1');
  expect(normalizeExtension('C++')).toBe('.c++');
  for (const value of ['', ' ', '.', '..foo', 'a/b', 'foo\\bar', '.tar.gz', 'name.txt', '*.ts', '.a b', 'x:y', 'a\0b']) {
    expect(normalizeExtension(value)).toBe('');
  }
});

it('restores known defaults without accepting invalid or unsupported preferences', () => {
  const viewer = { kind: 'system', id: 'sample', name: 'Viewer' };
  const custom = { kind: 'custom', path: '/tmp/Viewer' };
  expect(readOpenDefaults({
    '.tXt': viewer, '.bin': 'hex', '.MD': 'preview', '.ini': custom, '.pdf': 'editor',
    '.txt.exe': 'hex', '.ts': 'preview', '.js': { kind: 'custom', path: 1 }, '.html': 'browser', '': 'hex',
    '.json': { kind: 'system', name: 'missing id' },
  })).toEqual({ '.txt': viewer, '.bin': 'hex', '.md': 'preview', '.ini': custom, '.pdf': 'editor' });
});
