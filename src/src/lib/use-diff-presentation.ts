import { useEffect, useState } from 'react';
import type { DisplayDiffSection } from './display';
import type { PresentedSection } from './diff-presentation';

export function useDiffPresentation(sections: DisplayDiffSection[]) {
  const [result, setResult] = useState<{ source: DisplayDiffSection[]; value: PresentedSection[] } | null>(null);
  useEffect(() => {
    if (typeof Worker === 'undefined' || !sections.length) return;
    const worker = new Worker(new URL('../workers/diff-presentation.ts', import.meta.url), { type: 'module' });
    let active = true;
    const timer = window.setTimeout(() => worker.terminate(), 10000);
    worker.onmessage = (event: MessageEvent<PresentedSection[]>) => {
      if (active) setResult({ source: sections, value: event.data });
      window.clearTimeout(timer); worker.terminate();
    };
    worker.onerror = () => { window.clearTimeout(timer); worker.terminate(); };
    worker.postMessage(sections);
    return () => { active = false; window.clearTimeout(timer); worker.terminate(); };
  }, [sections]);
  return result?.source === sections ? result.value : [];
}
