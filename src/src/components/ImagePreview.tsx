import { useContext, useEffect, useRef, useState } from 'react';
import { LocalUpdateContext, equalBytes } from '../lib/local-updates';
import { api, asError } from '../lib/api';
import { previewType } from '../lib/file-preview';

export function ImagePreview({ repository, file, alt }: { repository: string; file: string; alt: string }) {
  const localRevision = useContext(LocalUpdateContext);
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  const current = useRef({ identity: '', bytes: null as ArrayBuffer | null, url: '' });
  useEffect(() => () => { if (current.current.url) URL.revokeObjectURL(current.current.url); }, []);
  useEffect(() => {
    let active = true;
    const identity = JSON.stringify([repository, file]);
    if (current.current.identity !== identity) { setSource(''); setError(''); }
    void api.filePreview(repository, file).then(async (bytes) => {
      if (!active) return;
      if (current.current.identity === identity && equalBytes(current.current.bytes, bytes)) { setError(''); return; }
      const url = URL.createObjectURL(new Blob([bytes], { type: previewType(file) }));
      try {
        const image = new Image(); image.src = url;
        if (image.decode) await image.decode();
        if (!active) { URL.revokeObjectURL(url); return; }
        const previous = current.current.url;
        current.current = { identity, bytes, url };
        setSource(url); setError('');
        if (previous) URL.revokeObjectURL(previous);
      } catch (error) { URL.revokeObjectURL(url); throw error; }
    }).catch((reason: unknown) => { if (active) setError(asError(reason).message); });
    return () => { active = false; };
  }, [repository, file, localRevision]);
  if (error && !source) return <span className="panel-hint" role="status">{alt} · {error}</span>;
  if (!source) return <span className="panel-hint" role="status">正在读取图片…</span>;
  return <><img src={source} alt={alt} onError={() => setError('无法解码图片')} />{error && <span className="panel-hint" role="status">{error}，当前保留上次读取的图片。</span>}</>;
}
