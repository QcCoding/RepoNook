import { useEffect, useState } from 'react';
import { api, asError } from '../lib/api';
import { previewType } from '../lib/file-preview';

export function ImagePreview({ repository, file, alt }: { repository: string; file: string; alt: string }) {
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    let url = '';
    setSource(''); setError('');
    void api.filePreview(repository, file).then((bytes) => {
      if (!active) return;
      url = URL.createObjectURL(new Blob([bytes], { type: previewType(file) }));
      setSource(url);
    }).catch((reason: unknown) => { if (active) setError(asError(reason).message); });
    return () => { active = false; if (url) URL.revokeObjectURL(url); };
  }, [repository, file]);
  if (error) return <span className="panel-hint" role="status">{alt} · {error}</span>;
  if (!source) return <span className="panel-hint" role="status">正在读取图片…</span>;
  return <img src={source} alt={alt} onError={() => setError('无法解码图片')} />;
}
