import { changeText, editorView, selectText } from '../lib/editor-test-utils';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CheckRequest, CheckResult } from '../lib/config-format';
import { checkConfigSyntax } from '../lib/config-syntax';
import { FileEditor } from './FileEditor';

class TestWorker {
  requests: CheckRequest[] = [];
  terminate = vi.fn();
  onmessage: ((event: { data: CheckResult }) => void) | null = null;
  onerror!: () => void;
  constructor() { workers.push(this); }
  postMessage(request: CheckRequest) { this.requests.push(request); }
  reply(request = this.requests.at(-1)!) {
    const { id, format, text } = request;
    act(() => this.onmessage?.({ data: { id, issues: checkConfigSyntax(format, text) } }));
  }
}

const workers: TestWorker[] = [];
const editorProps = { file: 'config.json', original: '{\r\n  "a":1\r\n  "b":2 "c":3\r\n}', label: '编辑文件内容',
  busy: false, hidden: false, autoFocus: false, onDirty: vi.fn(), onSave: vi.fn(), onSaved: vi.fn(), saveRef: null };
const advance = (ms = 300) => act(() => { vi.advanceTimersByTime(ms); });
const textbox = () => screen.getByRole('textbox', { name: editorProps.label });
const markers = () => document.querySelectorAll('.cm-lintRange-error, .cm-lintPoint-error');

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('Worker', TestWorker);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.clearAllMocks();
  workers.length = 0;
});

it('shows inline errors without moving the cursor and navigates only on click', () => {
  render(<FileEditor {...editorProps} />);
  const view = editorView(textbox());
  selectText(textbox(), 4);
  advance();
  workers[0].reply();
  expect(view.state.selection.main.head).toBe(4);
  expect(editorProps.onDirty).not.toHaveBeenCalled();
  expect(markers().length).toBeGreaterThanOrEqual(2);
  fireEvent.click(screen.getByText('第 3 行，第 3 列 · 缺少逗号'));
  const selected = () => view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
  expect(selected()).toBe('"b"');
  expect(view.hasFocus).toBe(true);
  fireEvent.click(screen.getByLabelText('下一个语法错误'));
  expect(screen.getByText('第 3 行，第 9 列 · 缺少逗号')).toBeTruthy();
  expect(selected()).toBe('"c"');
  fireEvent.click(screen.getByLabelText('上一个语法错误'));
  expect(selected()).toBe('"b"');
  expect(workers[0].requests).toHaveLength(1);
});

it('clears obsolete marks, rechecks on undo and permits saving invalid text with the original line endings', () => {
  render(<FileEditor {...editorProps} />);
  const editor = textbox();
  const invalid = '{\n  "name": 1';
  changeText(editor, invalid);
  advance();
  workers[0].reply();
  expect(screen.getByText('第 2 行，第 12 列 · 缺少右花括号 }')).toBeTruthy();
  expect(markers()).toHaveLength(1);
  changeText(editor, invalid + '}');
  expect(markers()).toHaveLength(0);
  advance();
  workers[0].reply();
  expect(screen.getByText('语法正常')).toBeTruthy();
  fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
  advance();
  workers[0].reply();
  expect(markers()).toHaveLength(1);
  fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
  expect(editorProps.onSave).toHaveBeenCalledWith(editorProps.file, editorProps.original, '{\r\n  "name": 1', expect.any(Function));
});

it('debounces edits and ignores late results even while the next check is pending', () => {
  render(<FileEditor {...editorProps} />);
  advance();
  const worker = workers[0];
  changeText(textbox(), '{');
  worker.reply();
  expect(markers()).toHaveLength(0);
  advance(200);
  changeText(textbox(), '{}');
  advance(299);
  expect(worker.requests).toHaveLength(1);
  advance(1);
  expect(worker.requests).toHaveLength(2);
  worker.reply(worker.requests[0]);
  expect(screen.getByText('检查中…')).toBeTruthy();
  worker.reply();
  expect(screen.getByText('语法正常')).toBeTruthy();
  expect(markers()).toHaveLength(0);
});

it('cancels a slow check and ignores a BOM when reporting the visible column', () => {
  render(<FileEditor {...editorProps} />);
  advance();
  changeText(textbox(), '\uFEFF{"a":}');
  advance();
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  workers[1].reply();
  workers[0].reply();
  fireEvent.click(screen.getByText('第 1 行，第 6 列 · 缺少值'));
  expect(editorView(textbox()).state.selection.main).toMatchObject({ from: 6, to: 7 });
});

it('limits visible diagnostics on a file with many errors', () => {
  render(<FileEditor {...editorProps} original={'[' + '1 '.repeat(200) + ']'} />);
  advance();
  workers[0].reply();
  expect(screen.getByText('1 / 100+')).toBeTruthy();
  expect(markers()).toHaveLength(100);
});

it('checks only visible configuration files and never treats worker errors as valid syntax', () => {
  const { rerender } = render(<FileEditor {...editorProps} file="readme.txt" />);
  advance();
  rerender(<FileEditor {...editorProps} hidden />);
  advance();
  expect(workers).toHaveLength(0);
  rerender(<FileEditor {...editorProps} />);
  advance();
  act(() => workers[0].onerror());
  expect(screen.getByText('语法检查不可用')).toBeTruthy();
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  changeText(textbox(), '{}');
  advance();
  workers[1].reply();
  expect(screen.getByText('语法正常')).toBeTruthy();
  rerender(<FileEditor {...editorProps} hidden />);
  expect(workers[1].terminate).toHaveBeenCalledOnce();
});
