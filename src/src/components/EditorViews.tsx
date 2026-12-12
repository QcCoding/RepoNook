import { lazy, Suspense, type ComponentProps } from 'react';
import { LoaderCircle } from 'lucide-react';

const Diff = lazy(() => import('./DiffViewer').then(module => ({ default: module.DiffViewer })));
const Document = lazy(() => import('./DocumentViewer').then(module => ({ default: module.DocumentViewer })));
const Conflict = lazy(() => import('./ConflictEditor').then(module => ({ default: module.ConflictEditor })));
const spinner = <div role="status" className="empty-state"><LoaderCircle className="spin" size={24}/></div>;

export function DiffViewer(props: ComponentProps<typeof Diff>) {
  return <Suspense fallback={props.hidden ? null : spinner}><Diff {...props}/></Suspense>;
}

export function DocumentViewer(props: ComponentProps<typeof Document>) {
  return <Suspense fallback={props.hidden ? null : spinner}><Document {...props}/></Suspense>;
}

export function ConflictEditor(props: ComponentProps<typeof Conflict>) {
  return <Suspense fallback={props.active ? spinner : null}><Conflict {...props}/></Suspense>;
}
