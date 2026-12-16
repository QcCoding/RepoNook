import { useEffect, useRef, useState } from 'react';
import { diagnosticCount, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import type { Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { Check, ChevronDown, ChevronUp, CircleAlert } from 'lucide-react';
import { maxSyntaxIssues, type CheckRequest, type CheckResult, type ConfigFormat, type SyntaxIssue } from '../lib/config-format';

function diagnostic(doc: Text, issue: SyntaxIssue): Diagnostic {
  const line = doc.lineAt(issue.from);
  const bom = line.number === 1 && issue.from > 0 && line.text.startsWith('\uFEFF') ? 1 : 0;
  const column = issue.from - line.from + 1 - bom;
  return { ...issue, severity: 'error', message: `第 ${line.number} 行，第 ${column} 列 · ${issue.message}` };
}

export function ConfigDiagnostics({ view, doc, format }: { view: EditorView; doc: Text; format: ConfigFormat }) {
  const worker = useRef<Worker | null>(null);
  const sequence = useRef(0);
  const [result, setResult] = useState<{ doc: Text; errors: Diagnostic[] | null; truncated: boolean }>();
  const [index, setIndex] = useState(0);
  const errors = result?.doc === doc ? result.errors : undefined;

  useEffect(() => () => {
    worker.current?.terminate();
    worker.current = null;
  }, []);
  useEffect(() => {
    if (diagnosticCount(view.state)) view.dispatch(setDiagnostics(view.state, []));
    const id = ++sequence.current;
    const finish = (issues: SyntaxIssue[] | null) => {
      if (sequence.current !== id || view.state.doc !== doc) return;
      const errors = issues?.slice(0, maxSyntaxIssues).map(issue => diagnostic(doc, issue)) ?? null;
      if (errors?.length) view.dispatch(setDiagnostics(view.state, errors));
      setIndex(0);
      setResult({ doc, errors, truncated: (issues?.length ?? 0) > maxSyntaxIssues });
    };
    const timer = window.setTimeout(() => {
      try {
        // A slow parse of an obsolete document must not queue up more checks.
        if (worker.current?.onmessage) {
          worker.current.terminate();
          worker.current = null;
        }
        const service = worker.current ??= new Worker(new URL('../workers/config-syntax.ts', import.meta.url), { type: 'module' });
        service.onmessage = ({ data }: MessageEvent<CheckResult>) => {
          if (data.id !== id) return;
          service.onmessage = null;
          finish(data.issues);
        };
        service.onerror = () => {
          if (worker.current !== service) return;
          service.terminate();
          worker.current = null;
          finish(null);
        };
        service.postMessage({ id, format, text: doc.toString() } satisfies CheckRequest);
      } catch {
        finish(null);
      }
    }, 300);
    return () => { sequence.current++; window.clearTimeout(timer); };
  }, [view, doc, format]);

  const jump = (position: number) => {
    if (!errors?.length || view.state.doc !== doc) return;
    const next = (position + errors.length) % errors.length;
    const { from, to } = errors[next];
    setIndex(next);
    view.dispatch({ selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(from, { y: 'center' }) });
    view.focus();
  };

  return <div className="config-diagnostics">
    <span className="muted">{format}</span>
    {errors === undefined ? <span className="muted">检查中…</span>
      : errors === null ? <span className="muted">语法检查不可用</span>
      : !errors.length ? <span className="syntax-valid"><Check size={14} />语法正常</span>
      : <>
        <button type="button" className="syntax-error" onClick={() => jump(index)} title={errors[index].message}>
          <CircleAlert size={14} /><span className="ellipsis">{errors[index].message}</span>
        </button>
        {errors.length > 1 && <>
          <span className="muted">{index + 1} / {errors.length}{result?.truncated && '+'}</span>
          <button type="button" className="icon-button" title="上一个语法错误" aria-label="上一个语法错误" onClick={() => jump(index - 1)}><ChevronUp size={15} /></button>
          <button type="button" className="icon-button" title="下一个语法错误" aria-label="下一个语法错误" onClick={() => jump(index + 1)}><ChevronDown size={15} /></button>
        </>}
      </>}
  </div>;
}
