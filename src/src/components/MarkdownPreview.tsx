import { useMemo } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { previewType } from '../lib/file-preview';
import { ImagePreview } from './ImagePreview';

function localImage(file: string, src?: string | Blob) {
  if (typeof src !== 'string' || !src || /^(?:[a-z][a-z0-9+.-]*:|[/\\])/i.test(src)) return '';
  try {
    const base = new URL(file.split('/').map(encodeURIComponent).join('/'), 'https://repository.invalid/');
    const path = decodeURIComponent(new URL(src, base).pathname.slice(1));
    return previewType(path).startsWith('image/') ? path : '';
  } catch {
    return '';
  }
}

export default function MarkdownPreview({ repository, file, content }: { repository: string; file: string; content: string }) {
  const components = useMemo<Components>(() => ({
    img: ({ src, alt }) => {
      const path = localImage(file, src);
      return path ? <ImagePreview repository={repository} file={path} alt={alt ?? path} /> : <span>{alt}</span>;
    },
    a: ({ href, children }) => <span className="markdown-link" title={href}>{children}</span>,
  }), [repository, file]);
  return <div className="document-preview markdown-preview"><Markdown skipHtml remarkPlugins={[remarkGfm]} components={components}>{content}</Markdown></div>;
}
