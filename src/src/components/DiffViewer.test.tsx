import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { DiffViewer } from './DiffViewer';
import { EditorView } from '@codemirror/view';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mockResizeObserver() {
  const callbacks: (() => void)[] = [];
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { callbacks.push(callback); }
    observe() {} disconnect() {}
  });
  return () => act(() => callbacks.forEach((callback) => callback()));
}

function mockHorizontalLayout(container: HTMLElement, widths: number[], available: number[]) {
  const viewport = container.querySelector<HTMLElement>('.diff-scroll')!;
  const panes = Array.from(container.querySelectorAll<HTMLElement>('.diff-pane'));
  const bars = Array.from(container.querySelectorAll<HTMLElement>('.diff-horizontal-scrollbar'));
  Object.defineProperties(viewport, {
    clientHeight: { configurable: true, value: 300 },
    clientWidth: { configurable: true, get: () => available[0] + available[1] },
    offsetWidth: { configurable: true, get: () => available[0] + available[1] + 9 },
  });
  panes.forEach((pane, index) => Object.defineProperties(pane, {
    scrollWidth: { configurable: true, get: () => widths[index] },
    clientWidth: { configurable: true, get: () => available[index % 2] },
  }));
  bars.forEach((bar, index) => Object.defineProperties(bar, {
    scrollWidth: { configurable: true, get: () => parseFloat((bar.firstElementChild as HTMLElement).style.width) },
    clientWidth: { configurable: true, get: () => available[index] },
  }));
  return { viewport, panes, bars };
}

describe('full-file diff review', () => {
  it.each([false, true])('reveals only the hovered block actions with editable=%s', (editable) => {
    const content = '@@ -1,5 +1,5 @@\n-old one\n-old two\n+new one\n+new two\n context\n-old last\n-old end\n+new last\n+new end\n';
    const stage = vi.fn(); const discard = vi.fn();
    const { container } = render(<DiffViewer diff={{ path: 'hover.txt', content, binary: false, truncated: false,
      ...(editable ? { worktree: 'new one\nnew two\ncontext\nnew last\nnew end' } : {}) }}
      selection={{ path: 'hover.txt', staged: false }} loading={false} error=""
      onStageHunk={stage} onDiscardHunk={discard} onSave={vi.fn()} onDirty={vi.fn()} />);
    const panes = container.querySelector<HTMLElement>('.diff-panes')!;
    vi.spyOn(panes, 'getBoundingClientRect').mockReturnValue({ top: 100 } as DOMRect);
    const actions = Array.from(container.querySelectorAll('.diff-hunk-actions'));
    const hovered = () => actions.map((action) => action.classList.contains('is-hovered'));
    const first = screen.getByRole('button', { name: '暂存第 1 个变更块' });
    const last = screen.getByRole('button', { name: '撤销第 2 个变更块' });
    expect(first.textContent).toBe('暂存');
    expect(first.title).toBe('暂存');
    expect(last.textContent).toBe('撤销');
    expect(last.title).toBe('撤销');
    expect(hovered()).toEqual([false, false]);
    const right = editable ? screen.getByRole('textbox', { name: '编辑当前内容' }) : screen.getByLabelText('新版本');
    fireEvent.mouseMove(right, { clientY: 128 }); // Second row of the first block.
    expect(hovered()).toEqual([true, false]);
    fireEvent.mouseMove(first, { clientY: 105 });
    expect(hovered()).toEqual([true, false]);
    fireEvent.click(first);
    expect(stage).toHaveBeenCalledWith(0);
    fireEvent.mouseMove(panes, { clientY: 151 }); // Unchanged context row.
    expect(hovered()).toEqual([false, false]);
    fireEvent.mouseMove(screen.getByLabelText('旧版本'), { clientY: 174 });
    expect(hovered()).toEqual([false, true]);
    fireEvent.click(last);
    expect(discard).toHaveBeenCalledWith(1);
    fireEvent.mouseLeave(panes);
    expect(hovered()).toEqual([false, false]);
  });

  it('scrolls either visible bottom bar or code pane together without changing vertical position and adapts to resizing', () => {
    const resize = mockResizeObserver();
    const content = '@@ -1 +1 @@\n-old long line\n+new long line\n';
    const { container } = render(<DiffViewer diff={{ path: 'wide.txt', content, binary: false, truncated: false }} selection={{ path: 'wide.txt', staged: false }} loading={false} error="" />);
    const widths = [1000, 1400]; const available = [300, 300];
    const { viewport, panes, bars } = mockHorizontalLayout(container, widths, available);
    resize();
    const controls = container.querySelector<HTMLElement>('.diff-horizontal-scrollbars')!;
    expect(controls.hidden).toBe(false);
    expect(controls.closest('.diff-scroll')).toBeNull();
    fireEvent.scroll(viewport, { target: { scrollTop: 400 } });
    fireEvent.scroll(bars[0], { target: { scrollLeft: 350 } });
    expect(panes.map((pane) => pane.scrollLeft)).toEqual([350, 550]);
    expect(bars[1].scrollLeft).toBe(550);
    expect(viewport.scrollTop).toBe(400);
    fireEvent.scroll(panes[1], { target: { scrollLeft: 275 } });
    expect(panes[0].scrollLeft).toBe(175);
    expect(bars.map((bar) => bar.scrollLeft)).toEqual([175, 275]);
    widths.splice(0, 2, 800, 1000); available.fill(450);
    resize();
    expect(panes.map((pane) => pane.scrollLeft)).toEqual([87.5, 137.5]);
    expect(bars.map((bar) => bar.scrollLeft)).toEqual([87.5, 137.5]);
    expect(viewport.scrollTop).toBe(400);
    widths[0] = 400; resize();
    fireEvent.scroll(panes[0], { target: { scrollLeft: 0 } });
    expect(panes[1].scrollLeft).toBe(137.5);
    expect(bars[1].scrollLeft).toBe(137.5);
    widths.fill(400); resize();
    expect(controls.hidden).toBe(true);
    expect(panes.map((pane) => pane.scrollLeft)).toEqual([0, 0]);
  });

  it('uses the visible file ranges in a multi-file comparison and keeps each file horizontal position', () => {
    const resize = mockResizeObserver();
    const content = ['one.txt', 'two.txt'].map((path) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`).join('');
    const { container } = render(<DiffViewer diff={{ path: 'compare', content, binary: false, truncated: false }} selection={{ path: 'compare', staged: false }} loading={false} error="" label="提交 / 储藏" />);
    const { viewport, panes, bars } = mockHorizontalLayout(container, [1000, 1200, 700, 900], [300, 300]);
    container.querySelectorAll<HTMLElement>('.diff-file').forEach((file, index) => {
      vi.spyOn(file, 'getBoundingClientRect').mockImplementation(() => ({ top: index * 400 - viewport.scrollTop, bottom: (index + 1) * 400 - viewport.scrollTop }) as DOMRect);
    });
    resize();
    fireEvent.scroll(bars[0], { target: { scrollLeft: 350 } });
    expect(panes.map((pane) => pane.scrollLeft)).toEqual([350, 450, 0, 0]);
    fireEvent.scroll(viewport, { target: { scrollTop: 500 } });
    expect(bars.map((bar) => bar.scrollLeft)).toEqual([0, 0]);
    fireEvent.scroll(bars[1], { target: { scrollLeft: 300 } });
    expect(panes.map((pane) => pane.scrollLeft)).toEqual([350, 450, 200, 300]);
    fireEvent.scroll(viewport, { target: { scrollTop: 0 } });
    expect(bars.map((bar) => bar.scrollLeft)).toEqual([350, 450]);
  });

  it('starts a different file at the top while keeping the same file position during manual reload', () => {
    const diff = { path: 'one.txt', content: '@@ -1 +1 @@\n-old\n+one\n', binary: false, truncated: false };
    const props = { diff, selection: { path: 'one.txt', staged: false }, loading: false, error: '' };
    const { container, rerender } = render(<DiffViewer {...props} />);
    const scroll = container.querySelector('.diff-scroll')!;
    fireEvent.scroll(scroll, { target: { scrollTop: 100 } });
    rerender(<DiffViewer {...props} loading />);
    expect(scroll.scrollTop).toBe(100);
    rerender(<DiffViewer {...props} diff={{ ...diff, content: '@@ -1 +1 @@\n-old\n+updated\n' }} />);
    expect(scroll.scrollTop).toBe(100);
    rerender(<DiffViewer {...props} selection={{ path: 'two.txt', staged: false }} diff={{ ...diff, path: 'two.txt', content: '@@ -1 +1 @@\n-old\n+two\n' }} />);
    expect(scroll.scrollTop).toBe(0);
  });
  it('navigates to offscreen blocks in a large file and exposes the correct hunk actions', () => {
    const count = 2500;
    const header = 'diff --git a/large.txt b/large.txt\n--- a/large.txt\n+++ b/large.txt\n';
    const content = header + `@@ -1,${count} +1,${count} @@\n` + Array.from({ length: count }, (_, index) => index === 1499 ? '-row 1500\n+first change\n' : index === 2399 ? '-row 2400\n+last change\n' : ` row ${index + 1}\n`).join('');
    const patch = header + '@@ -1500 +1500 @@\n-row 1500\n+first change\n@@ -2400 +2400 @@\n-row 2400\n+last change\n';
    const stage = vi.fn(); const discard = vi.fn();
    const { container } = render(<DiffViewer diff={{ path: 'large.txt', content, patch, binary: false, truncated: false }} selection={{ path: 'large.txt', staged: false }} loading={false} error="" onStageHunk={stage} onDiscardHunk={discard} />);
    expect(screen.queryByText(/@@/)).toBeNull();
    expect(screen.queryByText('row 1')).toBeNull();
    expect(screen.getAllByText('row 1497')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '隐藏 1496 行' }));
    expect(screen.getAllByText('row 1')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: '隐藏 1496 行' })).toBeNull();
    expect(container.querySelectorAll('.diff-side-row').length).toBeLessThan(300);
    fireEvent.click(screen.getByRole('button', { name: '下一处差异' }));
    expect(screen.getByText('first change')).toBeTruthy();
    expect(screen.getByText('1 / 2')).toBeTruthy();
    const first = screen.getByRole('button', { name: '暂存第 1 个变更块' });
    fireEvent.mouseEnter(screen.getByText('first change').closest('.diff-side-row')!); fireEvent.click(first);
    expect(stage).toHaveBeenCalledWith(0);
    fireEvent.keyDown(screen.getByRole('region', { name: '文件差异' }), { key: 'F8' });
    expect(screen.getByText('last change')).toBeTruthy();
    expect(screen.getByText('2 / 2')).toBeTruthy();
    const last = screen.getByRole('button', { name: '撤销第 2 个变更块' });
    fireEvent.mouseEnter(screen.getByText('last change').closest('.diff-side-row')!); fireEvent.click(last);
    expect(discard).toHaveBeenCalledWith(1);
    fireEvent.keyDown(screen.getByRole('region', { name: '文件差异' }), { key: 'F8', shiftKey: true });
    expect(screen.getByText('1 / 2')).toBeTruthy();
    expect(screen.getByRole('button', { name: '隐藏 97 行' })).toBeTruthy();
  });

  it('keeps three lines around each change and expands both sides of a dirty working diff', () => {
    const lines = Array.from({ length: 13 }, (_, index) => `line ${index + 1}`);
    const worktree = lines.join('\n');
    const content = '@@ -1,13 +1,13 @@\n' + lines.map((line, index) => index === 1 || index === 11 ? `-old ${index}\n+${line}\n` : ` ${line}\n`).join('');
    const onSave = vi.fn();
    render(<DiffViewer diff={{ path: 'edit.txt', content, worktree, binary: false, truncated: false }} selection={{ path: 'edit.txt', staged: false }}
      loading={false} error="" onSave={onSave} onDirty={vi.fn()} />);
    const left = within(screen.getByLabelText('旧版本'));
    const right = within(screen.getByLabelText('新版本'));
    expect(left.getByText('line 5')).toBeTruthy();
    expect(left.getByText('line 9')).toBeTruthy();
    expect(left.queryByText('line 6')).toBeNull();
    expect(right.queryByText('line 6')).toBeNull();
    const editor = right.getByRole('textbox', { name: '编辑当前内容' });
    const view = EditorView.findFromDOM(editor.closest<HTMLElement>('.cm-editor')!)!;
    expect(view.state.doc.toString()).toBe(worktree);
    act(() => view.dispatch({ changes: { from: 0, to: 0, insert: 'updated ' } }));
    fireEvent.click(left.getByRole('button', { name: '隐藏 3 行' }));
    expect(left.getByText('line 6')).toBeTruthy();
    expect(right.getByText('line 6')).toBeTruthy();
    expect(left.queryByRole('button', { name: '隐藏 3 行' })).toBeNull();
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    expect(onSave).toHaveBeenCalledWith('edit.txt', worktree, `updated ${worktree}`, expect.any(Function));
  });

  it('navigates across file sections and keeps history comparisons read-only', () => {
    const content = ['one.txt', 'two.txt'].map((path) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new ${path}\n`).join('');
    render(<DiffViewer diff={{ path: 'compare', content, binary: false, truncated: false }} selection={{ path: 'compare', staged: false }} loading={false} error="" label="提交 / 储藏" onStageHunk={vi.fn()} onDiscardHunk={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /暂存第|撤销第/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '下一处差异' }));
    fireEvent.click(screen.getByRole('button', { name: '下一处差异' }));
    expect(screen.getByText('2 / 2')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: '文件差异 two.txt' })).getAllByText(/new two.txt/)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '下一处差异' }));
    expect(screen.getByText('1 / 2')).toBeTruthy();
  });

  it('locates a search match in virtual rows, supports removed text and repositions on repeated file clicks', () => {
    const content = '@@ -1,1600 +1,1600 @@\n' + Array.from({ length: 1600 }, (_, index) =>
      `-${index === 1400 ? 'Needle old' : `old ${index}`}\n+${index === 1500 ? 'needle new' : `new ${index}`}\n`).join('');
    const props = { diff: { path: 'large.txt', content, binary: false, truncated: false }, selection: { path: 'large.txt', staged: false, commit: 'abc' }, loading: false, error: '', searchQuery: 'needle' };
    const { container, rerender } = render(<DiffViewer {...props} />);
    const scroll = container.querySelector('.diff-scroll')!;
    expect(scroll.scrollTop).toBe(1398 * 23);
    expect(container.querySelector('.diff-search-match')?.textContent).toBe('Needle');
    expect(container.querySelectorAll('.diff-side-row').length).toBeLessThan(300);
    fireEvent.scroll(scroll, { target: { scrollTop: 0 } });
    expect(container.querySelector('.diff-search-match')).toBeNull();
    rerender(<DiffViewer {...props} selection={{ ...props.selection }} />);
    expect(scroll.scrollTop).toBe(1398 * 23);
    rerender(<DiffViewer {...props} searchQuery="needle new" />);
    expect(scroll.scrollTop).toBe(1498 * 23);
    expect(container.querySelector('.diff-search-match')?.textContent).toBe('needle new');
    rerender(<DiffViewer {...props} searchQuery="" />);
    expect(container.querySelector('.diff-search-match')).toBeNull();
  });
});
