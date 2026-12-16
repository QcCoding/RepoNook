const imageTypes: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', ico: 'image/x-icon', svg: 'image/svg+xml',
};

export function fileExtension(file: string) {
  const name = file.split(/[/\\]/).at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot).toLowerCase() : '';
}

export function normalizeExtension(input: string) {
  const suffix = input.trim().replace(/^\./, '').toLowerCase();
  return suffix && !/[.\s\p{Cc}\\/:"*?<>|]/u.test(suffix) ? '.' + suffix : '';
}

export function previewType(file: string) {
  return extensionPreviewType(fileExtension(file));
}

export function extensionPreviewType(ext: string) {
  const extension = ext.slice(1).toLowerCase();
  if (extension === 'pdf') return 'application/pdf';
  if (extension === 'md' || extension === 'markdown' || extension === 'mdx') return 'text/markdown';
  return Object.hasOwn(imageTypes, extension) ? imageTypes[extension] : '';
}

export type FileView = 'editor' | 'preview' | 'hex';
export interface FileApplication { id: string; name: string; icon: string | null }
export type ExternalApplication = { kind: 'system'; id: string; name: string } | { kind: 'custom'; path: string };
export type OpenMethod = FileView | ExternalApplication;

export function defaultFileView(file: string): FileView {
  return defaultExtensionView(fileExtension(file));
}

export function defaultExtensionView(extension: string): FileView {
  const type = extensionPreviewType(extension);
  return type && extension.toLowerCase() !== '.mdx' && type !== 'image/svg+xml' ? 'preview' : 'editor';
}

export function openMethodName(method: OpenMethod) {
  if (typeof method === 'string') return { editor: '编辑器', preview: '预览', hex: 'HEX' }[method];
  return method.kind === 'system' ? method.name : method.path.split(/[/\\]/).at(-1) || method.path;
}

export function readOpenDefaults(raw: unknown): Record<string, OpenMethod> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const defaults: Record<string, OpenMethod> = {};
  for (const [key, value] of Object.entries(raw)) {
    const ext = fileExtension('file' + key);
    if (!ext || key.toLowerCase() !== ext) continue;
    if (value === 'editor' || value === 'hex' || value === 'preview' && extensionPreviewType(ext)) {
      defaults[ext] = value;
    } else if (value?.kind === 'system' && typeof value.id === 'string' && value.id && typeof value.name === 'string' && value.name) {
      defaults[ext] = { kind: 'system', id: value.id, name: value.name };
    } else if (value?.kind === 'custom' && typeof value.path === 'string' && value.path) {
      defaults[ext] = { kind: 'custom', path: value.path };
    }
  }
  return defaults;
}
