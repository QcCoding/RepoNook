import { changeText, editorView, selectText } from './lib/editor-test-utils';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EditorView } from '@codemirror/view';
import { redo, undo } from '@codemirror/commands';
import type { DirectoryEntry, FileStatus, HistoryPage, Repository as RepositoryState, TerminalEvent } from './types';

type Repository = RepositoryState & { history: HistoryPage };

const mocks = vi.hoisted(() => ({
  onWindowFocusChanged: vi.fn(), detectGit: vi.fn(), repository: vi.fn(), history: vi.fn(), diff: vi.fn(), commitFiles: vi.fn(), tags: vi.fn(),
  settings: vi.fn(), saveSettings: vi.fn(), conflict: vi.fn(), saveConflict: vi.fn(), stageConflict: vi.fn(), openExternalEditor: vi.fn(),
  reflog: vi.fn(), worktrees: vi.fn(), searchHistory: vi.fn(), cancelGitTask: vi.fn(),
  init: vi.fn(), clone: vi.fn(), stage: vi.fn(), commit: vi.fn(), branch: vi.fn(), sync: vi.fn(), chooseDirectory: vi.fn(), reveal: vi.fn(),
  operation: vi.fn(), compare: vi.fn(), compareFile: vi.fn(), stashDiff: vi.fn(), related: vi.fn(), currentBranchContainsCommit: vi.fn(), previewBranchDeletion: vi.fn(),
  previewDiscard: vi.fn(), discard: vi.fn(), applyDiffHunk: vi.fn(),
  lineAnnotations: vi.fn(), lineHistory: vi.fn(),
  checkCopyFiles: vi.fn(), copyFiles: vi.fn(),
  openInFileManager: vi.fn(), renameEntry: vi.fn(), deleteEntry: vi.fn(),
  fileApplications: vi.fn(), extensionApplications: vi.fn(), openWithApplication: vi.fn(), chooseExecutable: vi.fn(), readHexPage: vi.fn(), filePreview: vi.fn(),
  directory: vi.fn(), directoryChildren: vi.fn(), searchDirectory: vi.fn(), commitSync: vi.fn(), changedFiles: vi.fn(), readFile: vi.fn(), saveFile: vi.fn(), fileHistory: vi.fn(), blame: vi.fn(), previewIgnore: vi.fn(), ignore: vi.fn(),
  remoteBranches: vi.fn(), fetchRemoteBranch: vi.fn(), checkoutBranch: vi.fn(), createTrackingBranch: vi.fn(),
  startTerminal: vi.fn(), writeTerminal: vi.fn(), resizeTerminal: vi.fn(), closeTerminal: vi.fn(), terminalPaths: vi.fn(), terminalCompletions: vi.fn(),
  saveRemote: vi.fn(), removeRemote: vi.fn(), credential: vi.fn(), saveCredential: vi.fn(), removeCredential: vi.fn(),
}));
vi.mock('@xterm/xterm', () => ({ Terminal: class {
  cols = 80; rows = 12; options = {}; loadAddon() {} open() {} write() {} writeln() {} focus() {} dispose() {}
  onData() { return { dispose() {} }; }
  parser = { registerCsiHandler() { return { dispose() {} }; } };
  attachCustomKeyEventHandler() {} onWriteParsed() { return { dispose() {} }; }
} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ isMaximized: async () => false, onResized: async () => () => {}, minimize: vi.fn(), toggleMaximize: vi.fn(), close: vi.fn() }) }));
vi.mock('./lib/api', () => ({
  desktop: true, api: mocks,
  asError: (error: { message?: string; details?: string }) => ({ message: error.message ?? String(error), details: error.details ?? '' }),
}));
import App from './App';
import { directoryChildrenCache, remoteBranchCache } from './lib/secondary-cache';

const path = 'D:/Code/sample-project';
const stageTask = expect.objectContaining({ id: expect.any(String), onOutput: expect.any(Function) });
async function refocusWindow() {
  await act(async () => {
    const onFocusChanged = mocks.onWindowFocusChanged.mock.lastCall![0];
    onFocusChanged(false);
    onFocusChanged(true);
  });
  // The UI paints changed files before the next task requests repository metadata.
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}
function snapshot(staged = false, target = path): Repository {
  const file: FileStatus = { path: 'notes.txt', originalPath: null, indexStatus: staged ? 'A' : '?', worktreeStatus: staged ? ' ' : '?', staged, unstaged: false, untracked: !staged, conflicted: false };
  return {
    path: target, name: target === path ? 'sample-project' : 'cloned-project', branch: 'reponook-test', detached: false, hasHead: true, head: 'abcdef123456789',
    upstream: '', ahead: 0, behind: 0, files: [file], branches: [{ name: 'reponook-test', current: true, remote: false, upstream: '', hash: 'abcdef1' }],
    history: { commits: [{ hash: 'abcdef123456789', parents: [], author: 'Test', email: 'test@example.invalid', date: '2026-11-15T08:00:00+08:00', subject: 'initial commit', refs: ['HEAD -> reponook-test'] }], hasMore: false }, remotes: [], merging: false, operation: null, headMessage: 'initial commit\n\nfull message', stashes: [],
  };
}

it('opens a directory line history entry in the commit inspector and locates its historical diff without losing the document draft', async () => {
  const user = userEvent.setup();
  mocks.directory.mockResolvedValue([directoryEntry('notes.txt')]);
  mocks.readFile.mockResolvedValue({ path: 'notes.txt', content: 'one\ntarget\nthree', binary: false, truncated: false });
  const commit = { ...snapshot().history.commits[0], hash: 'c'.repeat(40), subject: '修改目标行' };
  mocks.lineAnnotations.mockResolvedValue([{ line: 2, hash: commit.hash, author: commit.author, email: commit.email, time: 1794700800, summary: commit.subject,
    originalLine: 5, originalPath: 'old-notes.txt', content: 'target' }]);
  mocks.lineHistory.mockResolvedValue({ entries: [{ commit, message: '修改目标行\n\n完整原因', path: 'old-notes.txt', originalPath: null, line: 5, side: 'right', patch: '@@ -5 +5 @@\n-old\n+target' }], hasMore: false, incomplete: false });
  mocks.diff.mockResolvedValue({ path: 'old-notes.txt', content: '@@ -1,6 +1,6 @@\n a\n b\n c\n d\n-old\n+target\n f\n', binary: false, truncated: false });
  mocks.commitFiles.mockResolvedValue([{ path: 'old-notes.txt', originalPath: null, status: 'M' }]);
  render(<App />); await open(user);
  await user.click(screen.getByRole('tab', { name: '目录' }));
  await user.click(await within(screen.getByRole('tree', { name: '仓库目录树' })).findByText('notes.txt'));
  const editor = await screen.findByRole('textbox', { name: '编辑文件内容' });
  changeText(editor, 'draft\ntarget\nthree');
  selectText(editor, 8);
  await waitFor(() => expect(screen.getByRole('button', { name: '第 2 行提交历史' }).getAttribute('title')).toContain('修改目标行'));
  await user.click(screen.getByRole('button', { name: '第 2 行提交历史' }));
  await user.click(await screen.findByRole('button', { name: '查看此次变更' }));
  expect(await screen.findByRole('tabpanel', { name: '提交变更' })).toBeTruthy();
  await waitFor(() => expect(document.querySelector('.line-history-target')?.textContent).toContain('target'));
  expect(mocks.diff).toHaveBeenLastCalledWith(path, expect.objectContaining({ path: 'old-notes.txt', commit: commit.hash, targetLine: 5 }));
  expect(screen.queryByRole('dialog')).toBeNull();
  const fileTab = screen.getAllByRole('tab').find(tab => tab.textContent?.includes('notes.txt') && !tab.textContent.includes('old-notes'))!;
  await user.click(fileTab);
  expect(editorView(editor).state.doc.toString()).toBe('draft\ntarget\nthree');
});

function directoryEntry(name: string, patch: Partial<DirectoryEntry> = {}): DirectoryEntry {
  return { path: name, name, directory: false, expandable: false, ignored: false, tracked: true, committed: true, status: '', canCompare: false, canIgnore: true, ...patch };
}

beforeEach(() => {
  directoryChildrenCache.clear(); remoteBranchCache.clear();
  localStorage.clear(); vi.resetAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  mocks.startTerminal.mockResolvedValue({ shell: 'PowerShell' });
  mocks.writeTerminal.mockResolvedValue(undefined);
  mocks.resizeTerminal.mockResolvedValue(undefined);
  mocks.closeTerminal.mockResolvedValue(undefined);
  mocks.terminalPaths.mockResolvedValue([]);
  mocks.terminalCompletions.mockResolvedValue({ branches: snapshot().branches, tags: [], remotes: [], scripts: [] });
  mocks.remoteBranches.mockResolvedValue([]);
  mocks.fetchRemoteBranch.mockResolvedValue({ message: '已获取', stdout: '', stderr: '' });
  mocks.checkoutBranch.mockResolvedValue({ kind: 'complete', result: { message: '已切换', stdout: '', stderr: '' } });
  mocks.createTrackingBranch.mockResolvedValue({ message: '已创建', stdout: '', stderr: '' });
  mocks.saveFile.mockResolvedValue({ message: '已保存', stdout: '', stderr: '' });
  mocks.onWindowFocusChanged.mockResolvedValue(() => {});
  mocks.detectGit.mockResolvedValue('git version test');
  mocks.settings.mockResolvedValue({ gitPath: '', userName: '', userEmail: '', editorPath: '' });
  mocks.repository.mockResolvedValue(snapshot());
  mocks.chooseDirectory.mockResolvedValue(path);
  mocks.commitFiles.mockResolvedValue([]);
  mocks.diff.mockResolvedValue({ path: 'notes.txt', content: '+hello', binary: false, truncated: false });
  mocks.history.mockImplementation(async () => {
    const repository: Repository = await mocks.repository.mock.results.at(-1)?.value;
    return repository.history;
  });
  mocks.directory.mockResolvedValue([]);
  mocks.checkCopyFiles.mockResolvedValue(undefined);
  mocks.copyFiles.mockResolvedValue(undefined);
  mocks.openInFileManager.mockResolvedValue(undefined);
  mocks.renameEntry.mockResolvedValue({ message: '已重命名', stdout: '', stderr: '' });
  mocks.deleteEntry.mockResolvedValue({ message: '已移入回收站', stdout: '', stderr: '' });
  mocks.searchDirectory.mockResolvedValue({ entries: [], incomplete: false });
  mocks.commitSync.mockResolvedValue({ incoming: [], outgoing: [] });
  mocks.directoryChildren.mockImplementation(async (path: string, directory: string) => {
    const entries: DirectoryEntry[] = await mocks.directory(path);
    return entries.filter(entry => entry.path.substring(0, entry.path.lastIndexOf('/')) === directory);
  });
  mocks.changedFiles.mockResolvedValue(snapshot().files);
  mocks.readFile.mockResolvedValue({ path: 'notes.txt', content: 'file content\n', binary: false, truncated: false });
  mocks.fileApplications.mockResolvedValue([]);
  mocks.extensionApplications.mockResolvedValue([]);
  mocks.openWithApplication.mockResolvedValue(undefined);
  mocks.fileHistory.mockResolvedValue(snapshot().history);
  mocks.lineAnnotations.mockResolvedValue([]);
  mocks.lineHistory.mockResolvedValue({ entries: [], hasMore: false, incomplete: false });
  mocks.blame.mockResolvedValue({ path: 'notes.txt', lines: [{ line: 1, hash: 'abcdef123456789', author: 'Test', time: 1794700800, summary: 'initial commit', content: 'original line' }] });
  mocks.previewIgnore.mockResolvedValue({ path: 'notes.txt', directory: false, trackedPaths: ['notes.txt'], fingerprint: 'checked' });
  mocks.ignore.mockResolvedValue({ message: '已忽略，磁盘文件保留', stdout: '', stderr: '' });
  mocks.operation.mockResolvedValue({ message: '操作完成', stdout: '', stderr: '' });
  mocks.currentBranchContainsCommit.mockResolvedValue(false);
  mocks.stage.mockResolvedValue({ message: '暂存完成', stdout: '', stderr: '' });
  mocks.applyDiffHunk.mockResolvedValue({ message: '已处理变更块', stdout: '', stderr: '' });
  mocks.previewDiscard.mockImplementation(async (_path: string, files: string[]) => files.map((file) => ({ path: file, untracked: true, fingerprint: 'snapshot' })));
  mocks.discard.mockResolvedValue({ message: '已撤销', stdout: '', stderr: '' });
  mocks.sync.mockResolvedValue({ message: '推送完成', stdout: '', stderr: '' });
  mocks.saveRemote.mockResolvedValue({ message: '远程库配置已保存', stdout: '', stderr: '' });
  mocks.removeRemote.mockResolvedValue({ message: '远程库已移除', stdout: '', stderr: '' });
  mocks.credential.mockResolvedValue({ supported: true, saved: false, username: '' });
  mocks.saveCredential.mockResolvedValue({ message: '凭据已保存到系统凭据库', stdout: '', stderr: '' });
  mocks.removeCredential.mockResolvedValue({ message: '凭据已移除', stdout: '', stderr: '' });
});

describe('file trees and directory review', () => {

  it('sets multiple file defaults without opening a repository, then applies them to matching files', async () => {
    const user = userEvent.setup();
    const app = { id: 'reader', name: '文档阅读器', icon: null };
    mocks.extensionApplications.mockImplementation(async ext => ext === '.txt' ? [app] : []);
    mocks.chooseExecutable.mockResolvedValue('D:\\Tools\\Open Image.exe');
    render(<App />);
    await user.click(screen.getByRole('button', { name: '文件' }));
    await user.click(screen.getByRole('button', { name: '默认打开方式' }));
    const dialog = within(screen.getByRole('dialog', { name: '默认打开方式' }));
    expect(mocks.extensionApplications).toHaveBeenCalledTimes(1);
    expect(mocks.extensionApplications).toHaveBeenCalledWith('.txt');
    expect(dialog.getByRole<HTMLInputElement>('radio', { name: '编辑器' }).checked).toBe(true);
    await user.click(await dialog.findByRole('radio', { name: '文档阅读器' }));
    const filter = (value: string) => fireEvent.change(dialog.getByRole('textbox', { name: '搜索文件格式' }), { target: { value } });
    filter('.MD');
    expect(dialog.getByRole<HTMLInputElement>('radio', { name: '预览' }).checked).toBe(true);
    await user.click(dialog.getByRole('radio', { name: '编辑器' }));
    filter('PNG');
    expect(dialog.getByRole<HTMLInputElement>('radio', { name: '预览' }).checked).toBe(true);
    await user.click(dialog.getByRole('button', { name: '自定义打开应用…' }));
    filter('bin');
    await user.click(dialog.getByRole('radio', { name: 'HEX' }));
    expect(mocks.repository).not.toHaveBeenCalled();
    expect(mocks.fileApplications).not.toHaveBeenCalled();
    expect(mocks.openWithApplication).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: '确定保存' }));
    const system = { kind: 'system', id: app.id, name: app.name };
    expect(JSON.parse(localStorage.getItem('reponook.preferences.v1')!).openDefaults).toEqual({
      '.txt': system, '.md': 'editor', '.png': { kind: 'custom', path: 'D:\\Tools\\Open Image.exe' }, '.bin': 'hex',
    });
    await open(user);
    fireEvent.contextMenu(within(screen.getByRole('tree', { name: '更改目录树' })).getByText('notes.txt'));
    await user.click(screen.getByRole('menuitem', { name: '打开' }));
    expect(mocks.openWithApplication).toHaveBeenCalledWith(path, 'notes.txt', system);
  });

  it('adds suffixes without a repository, keeps an explicit editor choice and uses the saved application after restart', async () => {
    const user = userEvent.setup();
    const app = { id: 'drawing.viewer', name: '图纸查看器', icon: null };
    const program = 'D:\\Tools\\Reader.exe';
    mocks.extensionApplications.mockImplementation(async ext => ext === '.sketch' ? [app] : []);
    mocks.chooseExecutable.mockResolvedValue(program);
    const first = render(<App />);
    await user.click(screen.getByRole('button', { name: '文件' }));
    await user.click(screen.getByRole('button', { name: '默认打开方式' }));
    const dialog = within(screen.getByRole('dialog', { name: '默认打开方式' }));
    const input = dialog.getByRole('textbox', { name: '文件后缀' });
    const add = async (value: string) => {
      fireEvent.change(input, { target: { value } });
      await user.click(dialog.getByRole('button', { name: '添加后缀' }));
    };
    fireEvent.change(dialog.getByRole('textbox', { name: '搜索文件格式' }), { target: { value: 'no-matches' } });
    await add(' .SkEtCh ');
    expect(dialog.getByRole('button', { name: '.sketch 自定义' }).getAttribute('aria-pressed')).toBe('true');
    expect(mocks.extensionApplications).toHaveBeenLastCalledWith('.sketch');
    expect(dialog.getByRole<HTMLInputElement>('radio', { name: '预览' }).disabled).toBe(true);
    await user.click(await dialog.findByRole('radio', { name: app.name }));
    await add('sample');
    await user.click(dialog.getByRole('radio', { name: 'HEX' }));
    await user.click(dialog.getByRole('radio', { name: '编辑器' }));
    await add('rawdata');
    await user.click(dialog.getByRole('radio', { name: 'HEX' }));
    await add('tracefile');
    await user.click(dialog.getByRole('button', { name: '自定义打开应用…' }));
    await user.type(input, 'SKETCH{Enter}');
    expect(dialog.getAllByRole('button', { name: '.sketch 自定义' })).toHaveLength(1);
    expect((await dialog.findByRole<HTMLInputElement>('radio', { name: app.name })).checked).toBe(true);
    await user.click(dialog.getByRole('button', { name: '确定保存' }));
    const method = { kind: 'system', id: app.id, name: app.name };
    expect(JSON.parse(localStorage.getItem('reponook.preferences.v1')!).openDefaults).toEqual({
      '.sketch': method, '.sample': 'editor', '.rawdata': 'hex', '.tracefile': { kind: 'custom', path: program },
    });
    expect(mocks.openWithApplication).not.toHaveBeenCalled();
    first.unmount();
    mocks.directory.mockResolvedValue([directoryEntry('drawing.SKETCH')]);
    render(<App />); await open(user);
    await user.click(screen.getByRole('tab', { name: '目录' }));
    await user.click(await screen.findByText('drawing.SKETCH'));
    expect(mocks.openWithApplication).toHaveBeenCalledWith(path, 'drawing.SKETCH', method);
  });

  it('validates suffixes, locates built-ins and only applies additions and removals on save', async () => {
    const user = userEvent.setup();
    const saved = { '.nook': 'hex', '.markdown': 'editor' };
    localStorage.setItem('reponook.preferences.v1', JSON.stringify({ openDefaults: saved }));
    render(<App />);
    for (const action of ['取消', '确定保存']) {
      await user.click(screen.getByRole('button', { name: '文件' }));
      await user.click(screen.getByRole('button', { name: '默认打开方式' }));
      const dialog = within(screen.getByRole('dialog', { name: '默认打开方式' }));
      const input = dialog.getByRole('textbox', { name: '文件后缀' });
      const enter = (value: string) => fireEvent.change(input, { target: { value } });
      enter('folder/invalid.txt');
      expect(dialog.getByRole('alert').textContent).toContain('单个后缀');
      expect(dialog.getByRole<HTMLButtonElement>('button', { name: '添加后缀' }).disabled).toBe(true);
      enter('MARKDOWN');
      await user.click(dialog.getByRole('button', { name: '定位后缀' }));
      expect(dialog.queryByRole('alert')).toBeNull();
      expect(dialog.queryByRole('button', { name: '移除后缀' })).toBeNull();
      expect(dialog.getByRole<HTMLInputElement>('radio', { name: '编辑器' }).checked).toBe(true);
      await user.click(dialog.getByRole('button', { name: '恢复默认' }));
      expect(dialog.getByRole<HTMLInputElement>('radio', { name: '预览' }).checked).toBe(true);
      await user.click(dialog.getByRole('button', { name: '.nook 自定义' }));
      await user.click(dialog.getByRole('button', { name: '移除后缀' }));
      expect(dialog.queryByRole('button', { name: '.nook 自定义' })).toBeNull();
      enter('.NEW');
      await user.click(dialog.getByRole('button', { name: '添加后缀' }));
      await user.click(dialog.getByRole('button', { name: action }));
      expect(JSON.parse(localStorage.getItem('reponook.preferences.v1')!).openDefaults).toEqual(action === '取消' ? saved : { '.new': 'editor' });
    }
  });

  it('resets the method of a custom extension without removing the format, and supports cancellation', async () => {
    const user = userEvent.setup();
    const saved = { '.nook': 'hex', '.pdf': 'editor' };
    localStorage.setItem('reponook.preferences.v1', JSON.stringify({ openDefaults: saved }));
    mocks.extensionApplications.mockRejectedValue(new Error('系统应用查询失败'));
    render(<App />);
    for (const action of ['取消', '确定保存']) {
      await user.click(screen.getByRole('button', { name: '文件' }));
      await user.click(screen.getByRole('button', { name: '默认打开方式' }));
      const dialog = within(screen.getByRole('dialog', { name: '默认打开方式' }));
      const input = dialog.getByRole('textbox', { name: '搜索文件格式' });
      fireEvent.change(input, { target: { value: 'no-such-format' } });
      expect(dialog.queryByRole('radio')).toBeNull();
      fireEvent.change(input, { target: { value: '.NOOK' } });
      expect(await dialog.findByText('系统应用查询失败')).toBeTruthy();
      expect(dialog.getByRole<HTMLInputElement>('radio', { name: 'HEX' }).checked).toBe(true);
      await user.click(dialog.getByRole('button', { name: '恢复默认' }));
      expect(dialog.getByRole<HTMLInputElement>('radio', { name: '编辑器' }).checked).toBe(true);
      expect(dialog.queryByRole('button', { name: '恢复默认' })).toBeNull();
      expect(dialog.getByRole('button', { name: '移除后缀' })).toBeTruthy();
      await user.click(dialog.getByRole('button', { name: action }));
      expect(JSON.parse(localStorage.getItem('reponook.preferences.v1')!).openDefaults).toEqual(action === '取消' ? saved : { '.nook': 'editor', '.pdf': 'editor' });
    }
  });

  it('uses one application list, persists the choice across restarts and applies it to quick open and changes', async () => {
    const user = userEvent.setup();
    const application = { id: 'sample.viewer', name: 'Sample Viewer', icon: 'data:image/png;base64,AA==' };
    const method = { kind: 'system', id: application.id, name: application.name };
    mocks.fileApplications.mockResolvedValue([application]);
    mocks.directory.mockResolvedValue([directoryEntry('README.TXT'), directoryEntry('other.ts')]);
    const first = render(<App />); await open(user);
    await user.click(screen.getByRole('tab', { name: '目录' }));
    fireEvent.contextMenu(await screen.findByText('README.TXT'));
    await user.click(screen.getByRole('menuitem', { name: '文件操作' }));
    await user.click(screen.getByRole('menuitem', { name: '打开方式' }));
    const options = within(screen.getByRole('radiogroup', { name: '选择打开方式' }));
    const app = await options.findByRole('radio', { name: 'Sample Viewer' });
    expect(options.getAllByRole('radio').map(input => input.getAttribute('aria-label'))).toEqual(['编辑器', '预览', 'HEX', 'Sample Viewer']);
    expect(options.getByRole<HTMLInputElement>('radio', { name: '编辑器' }).checked).toBe(true);
    expect(options.getByRole<HTMLInputElement>('radio', { name: '预览' }).disabled).toBe(true);
    expect(mocks.fileApplications).toHaveBeenCalledWith(path, 'README.TXT');
    await user.click(app);
    await user.click(screen.getByRole('button', { name: '设为默认并打开' }));
    expect(mocks.openWithApplication).toHaveBeenLastCalledWith(path, 'README.TXT', method);
    expect(localStorage.getItem('reponook.preferences.v1')).not.toContain(application.icon);
    await user.click(screen.getByText('other.ts'));
    await waitFor(() => expect(mocks.readFile).toHaveBeenCalledWith(path, 'other.ts'));
    first.unmount();

    render(<App />);
    const changed = await screen.findByRole('tree', { name: '更改目录树' });
    fireEvent.contextMenu(within(changed).getByText('notes.txt'));
    await user.click(screen.getByRole('menuitem', { name: '打开' }));
    expect(mocks.openWithApplication).toHaveBeenLastCalledWith(path, 'notes.txt', method);
    mocks.searchDirectory.mockResolvedValue({ entries: [directoryEntry('quick.Txt')], incomplete: false });
    await user.keyboard('{Control>}p{/Control}');
    await user.click(await screen.findByText('quick.Txt'));
    expect(mocks.openWithApplication).toHaveBeenLastCalledWith(path, 'quick.Txt', method);
    expect(mocks.openWithApplication).toHaveBeenCalledTimes(3);
  });

  it('opens HEX once without replacing a custom default, handles a missing app and restores the original mode', async () => {
    const user = userEvent.setup();
    const custom = { kind: 'custom', path: 'C:\\Tools\\My Viewer.exe' };
    mocks.chooseExecutable.mockResolvedValueOnce(null).mockResolvedValueOnce(custom.path);
    mocks.readHexPage.mockResolvedValueOnce({ size: 4097, offset: 0, bytes: [0, 255, 65, ...new Array(4093).fill(32)] })
      .mockResolvedValueOnce({ size: 4097, offset: 4096, bytes: [171] });
    render(<App />); await open(user);
    const row = within(screen.getByRole('tree', { name: '更改目录树' })).getByText('notes.txt');
    fireEvent.contextMenu(row);
    await user.click(screen.getByRole('menuitem', { name: '打开方式' }));
    const choose = screen.getByRole('button', { name: '自定义打开应用…' });
    await user.click(choose);
    expect(mocks.openWithApplication).not.toHaveBeenCalled();
    await user.click(choose);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'My Viewer.exe' }).checked).toBe(true);
    await user.click(screen.getByRole('button', { name: '设为默认并打开' }));
    expect(mocks.openWithApplication).toHaveBeenCalledWith(path, 'notes.txt', custom);
    fireEvent.contextMenu(row);
    await user.click(screen.getByRole('menuitem', { name: '打开方式' }));
    await user.click(screen.getByRole('radio', { name: 'HEX' }));
    await user.click(screen.getByRole('button', { name: '仅本次' }));
    const hex = await screen.findByLabelText('十六进制内容');
    expect(hex.textContent).toContain('00 FF 41');
    expect(hex.textContent).toContain('..A');
    await user.click(screen.getByRole('button', { name: '下一页' }));
    expect(await screen.findByText('00001000')).toBeTruthy();
    expect(mocks.readHexPage).toHaveBeenLastCalledWith(path, 'notes.txt', 4096);
    expect(mocks.readFile).not.toHaveBeenCalled();
    mocks.openWithApplication.mockRejectedValueOnce(new Error('应用已卸载'));
    fireEvent.contextMenu(row);
    await user.click(screen.getByRole('menuitem', { name: '打开' }));
    expect(mocks.openWithApplication).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole('alert')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '恢复默认' }));
    await user.click(screen.getByRole('button', { name: '仅本次' }));
    await screen.findByRole('textbox', { name: '编辑文件内容' });
    expect(JSON.parse(localStorage.getItem('reponook.preferences.v1')!).openDefaults).toEqual({});
  });

  it('restores image preview after a HEX override and refuses to save a failed external launch', async () => {
    const user = userEvent.setup();
    const NativeURL = URL;
    vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = () => 'blob:test'; static revokeObjectURL = vi.fn(); });
    mocks.filePreview.mockResolvedValue(new Uint8Array([1, 2]).buffer);
    mocks.directory.mockResolvedValue([directoryEntry('logo.PNG')]);
    mocks.fileApplications.mockResolvedValue([{ id: 'system.viewer', name: 'Viewer', icon: null }]);
    mocks.openWithApplication.mockRejectedValueOnce(new Error('无法用所选应用打开文件'));
    mocks.readHexPage.mockResolvedValue({ size: 2, offset: 0, bytes: [1, 2] });
    render(<App />); await open(user);
    await user.click(screen.getByRole('tab', { name: '目录' }));
    const row = await within(screen.getByRole('tree', { name: '仓库目录树' })).findByText('logo.PNG');
    await user.click(row);
    await screen.findByRole('img', { name: 'logo.PNG' });
    await user.click(screen.getByRole('button', { name: '打开方式' }));
    expect(screen.getByRole<HTMLInputElement>('radio', { name: '预览' }).checked).toBe(true);
    await user.click(screen.getByRole('radio', { name: 'HEX' }));
    await user.click(screen.getByRole('button', { name: '设为默认并打开' }));
    await screen.findByLabelText('十六进制内容');
    await user.click(screen.getByRole('button', { name: '打开方式' }));
    await user.click(await screen.findByRole('radio', { name: 'Viewer' }));
    await user.click(screen.getByRole('button', { name: '设为默认并打开' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', '无法用所选应用打开文件');
    expect(JSON.parse(localStorage.getItem('reponook.preferences.v1')!).openDefaults).toEqual({ '.png': 'hex' });
    await user.click(screen.getByRole('button', { name: '恢复默认' }));
    await user.keyboard('{Escape}');
    await user.click(row);
    expect(await screen.findByRole('img', { name: 'logo.PNG' })).toBeTruthy();
    expect(mocks.readFile).not.toHaveBeenCalled();
  });

  it('keeps a Markdown draft when choosing preview and applies that default to other Markdown files', async () => {
    const user = userEvent.setup();
    localStorage.setItem('reponook.preferences.v1', JSON.stringify({ openDefaults: { '.md': 'editor' } }));
    mocks.directory.mockResolvedValue([directoryEntry('one.md'), directoryEntry('two.MD')]);
    mocks.readFile.mockResolvedValue({ content: '# On disk', binary: false, truncated: false });
    render(<App />); await open(user);
    await user.click(screen.getByRole('tab', { name: '目录' }));
    const tree = within(screen.getByRole('tree', { name: '仓库目录树' }));
    await user.click(await tree.findByText('one.md'));
    const editor = await screen.findByRole('textbox', { name: '编辑文件内容' });
    changeText(editor, '# Unsaved');
    await user.click(screen.getByRole('button', { name: '打开方式' }));
    await user.click(screen.getByRole('radio', { name: '预览' }));
    await user.click(screen.getByRole('button', { name: '设为默认并打开' }));
    expect(await screen.findByRole('heading', { name: 'Unsaved' })).toBeTruthy();
    await user.click(tree.getByText('two.MD'));
    expect(await screen.findByRole('heading', { name: 'On disk' })).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: /one.md/ }));
    await user.click(screen.getByRole('button', { name: '源码' }));
    expect(editorView(editor).state.doc.toString()).toBe('# Unsaved');
    expect(mocks.saveFile).not.toHaveBeenCalled();
  });

  it('opens working and staged files through the document viewer and preserves draft protection', async () => {
    const user = userEvent.setup(); const data = snapshot(true);
    data.files[0].unstaged = true; data.files[0].worktreeStatus = 'M';
    data.files.push({ ...data.files[0], path: 'other.txt' });
    mocks.repository.mockResolvedValue(data);
    render(<App />); await open(user);
    for (const name of ['更改目录树', '暂存目录树']) {
      fireEvent.contextMenu(within(screen.getByRole('tree', { name })).getByText('notes.txt'));
      await user.click(screen.getByRole('menuitem', { name: '打开' }));
      await screen.findByRole('textbox', { name: '编辑文件内容' });
      expect(mocks.readFile).toHaveBeenCalledWith(path, 'notes.txt');
      expect(await screen.findByRole('button', { name: '第 1 行提交历史' })).toBeTruthy();
      expect(mocks.lineAnnotations).toHaveBeenCalledWith(path, 'notes.txt', 'file content\n');
    }
    expect(mocks.diff).not.toHaveBeenCalled();
    const editor = screen.getByRole('textbox', { name: '编辑文件内容' });
    changeText(editor, 'draft');
    fireEvent.contextMenu(within(screen.getByRole('tree', { name: '更改目录树' })).getByText('other.txt'));
    await user.click(screen.getByRole('menuitem', { name: '打开' }));
    await waitFor(() => expect(mocks.readFile).toHaveBeenCalledWith(path, 'other.txt'));
    await user.click(screen.getByRole('tab', { name: /notes.txt/ }));
    expect(screen.getByRole('textbox', { name: '编辑文件内容' })).toBe(editor);
    expect(editorView(editor).state.doc.toString()).toBe('draft');
    await user.click(screen.getAllByRole('button', { name: '关闭文件内容或批注标签' })[0]);
    expect(await screen.findByRole('button', { name: '确定放弃' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(editorView(editor).state.doc.toString()).toBe('draft');
  });

  it('uses the repository picker and opens a file by fuzzy path with Ctrl+P', async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(screen.queryByRole('button', { name: '资源管理器打开仓库' })).toBeNull();
    expect(screen.queryByRole('button', { name: '初始化仓库' })).toBeNull();
    expect(screen.queryByText('输入仓库路径')).toBeNull();
    await user.click(screen.getByRole('button', { name: '文件' }));
    expect(screen.queryByText('快速打开文件')).toBeNull();
    expect(screen.queryByText('输入仓库路径')).toBeNull();
    await user.keyboard('{Escape}');
    await user.keyboard('{Control>}o{/Control}');
    await screen.findByRole('button', { name: /initial commit/ });
    mocks.searchDirectory.mockResolvedValue({ entries: [directoryEntry('notes.txt')], incomplete: false });
    await user.keyboard('{Control>}p{/Control}');
    const picker = await screen.findByRole('dialog', { name: '快速打开文件' });
    await within(picker).findByText('notes.txt');
    await user.type(within(picker).getByRole('textbox'), 'ntxt{Enter}');
    await waitFor(() => expect(mocks.readFile).toHaveBeenCalledWith(path, 'notes.txt'));
    expect(mocks.chooseDirectory).toHaveBeenCalledTimes(1);
  });

  it('shows both sync directions in the graph and clears them after synchronization', async () => {
    const user = userEvent.setup(); const data = snapshot();
    const local = data.history.commits[0];
    const incoming = { ...local, hash: 'ccccccccccccccc', subject: 'remote change', refs: [] };
    data.history.commits.push(incoming, { ...local, hash: 'bbbbbbbbbbbbbbb', subject: 'already pushed' });
    data.upstream = 'origin/reponook-test';
    data.branches[0].upstream = data.upstream;
    data.branches.push({ name: data.upstream, remote: true, current: false, upstream: '', hash: 'remote-before' });
    mocks.repository.mockResolvedValue(data);
    mocks.commitSync.mockResolvedValue({ outgoing: [local.hash], incoming: [incoming.hash] });
    render(<App />); await open(user);
    const up = await screen.findByLabelText('待推送');
    const down = screen.getByLabelText('待拉取');
    expect(up.closest('[data-hash]')?.getAttribute('data-hash')).toBe(local.hash);
    expect(down.closest('[data-hash]')?.getAttribute('data-hash')).toBe(incoming.hash);
    expect(up.closest('.commit-graph-cell')?.querySelector('.lucide-arrow-up')).toBeTruthy();
    expect(down.closest('.commit-graph-cell')?.querySelector('.lucide-arrow-down')).toBeTruthy();
    expect(document.querySelectorAll('.commit-sync')).toHaveLength(2);
    expect(mocks.commitSync).toHaveBeenCalledWith(path, 'refs/heads/reponook-test');
    mocks.commitSync.mockResolvedValue({ incoming: [], outgoing: [] });
    mocks.repository.mockResolvedValue({ ...data, branches: data.branches.map(branch => branch.remote ? { ...branch, hash: 'remote-after' } : branch) });
    await refocusWindow();
    await waitFor(() => expect(mocks.commitSync).toHaveBeenCalledTimes(2));
    expect(screen.queryByLabelText('待推送')).toBeNull();
    expect(screen.queryByLabelText('待拉取')).toBeNull();
  });

  it('updates previously loaded pages when only the selected branch upstream moves', async () => {
    const user = userEvent.setup(); const data = snapshot();
    const local = data.history.commits[0];
    const base = { ...local, hash: 'base', subject: 'shared ancestor' };
    const incoming = { ...local, hash: 'new-tip', subject: 'new remote change' };
    data.branches.push(
      { name: 'topic', current: false, remote: false, upstream: 'origin/topic', upstreamRef: 'refs/remotes/origin/topic', hash: 'local' },
      { name: 'origin/topic', current: false, remote: true, upstream: '', hash: 'base' },
    );
    mocks.repository.mockResolvedValue(data);
    let commits = [local, base];
    mocks.history.mockImplementation(async (_path, skip) => ({ commits: commits.slice(skip, skip + 1), hasMore: skip + 1 < commits.length }));
    render(<App />); await open(user);
    await user.click(screen.getByRole('button', { name: '本地分支 topic' }));
    await user.click(await screen.findByRole('button', { name: '加载更多提交' }));
    await user.click(await screen.findByText(base.subject));
    commits = [local, incoming, base];
    mocks.repository.mockResolvedValue({ ...data, branches: data.branches.map(b => b.remote ? { ...b, hash: incoming.hash } : b) });
    mocks.commitSync.mockResolvedValue({ incoming: [incoming.hash], outgoing: [local.hash] });
    await refocusWindow();
    const down = await screen.findByLabelText('待拉取');
    expect(down.closest('[data-hash]')?.getAttribute('data-hash')).toBe(incoming.hash);
    expect(mocks.commitSync).toHaveBeenLastCalledWith(path, 'refs/heads/topic');
    expect(screen.getByText(base.subject).closest('button')?.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByText(local.subject)).toHaveLength(1);
  });

  it('requests arrows on an unpublished branch and ignores a late result from the previous branch', async () => {
    const user = userEvent.setup(); const data = snapshot();
    const base = data.history.commits[0];
    const merged = { ...base, hash: 'merged', subject: 'from another branch' };
    const merge = { ...base, hash: 'merge', subject: 'merge another branch' };
    data.branches.push({ name: 'feature', current: false, remote: false, upstream: '', hash: merge.hash });
    mocks.repository.mockResolvedValue(data);
    mocks.history.mockImplementation(async (_path, _skip, revision) => revision === 'refs/heads/feature'
      ? { commits: [merge, merged, base], hasMore: false } : data.history);
    let finish!: (result: { incoming: string[]; outgoing: string[] }) => void;
    mocks.commitSync.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValue({ outgoing: [merge.hash, merged.hash], incoming: [] });
    render(<App />); await open(user);
    await user.click(screen.getByRole('button', { name: '本地分支 feature' }));
    await screen.findByText(merge.subject);
    expect(mocks.commitSync).toHaveBeenLastCalledWith(path, 'refs/heads/feature');
    await act(async () => finish({ incoming: [base.hash], outgoing: [] }));
    expect(screen.queryByLabelText('待拉取')).toBeNull();
    expect(screen.getAllByLabelText('待推送').map(el => el.closest('[data-hash]')?.getAttribute('data-hash')))
      .toEqual([merge.hash, merged.hash]);
  });

  it('searches the inspected commit, highlights the opened result and clears search when changing commits', async () => {
    const { presentDiff } = await import('./lib/diff-presentation');
    vi.stubGlobal('Worker', class {
      onmessage: ((event: { data: ReturnType<typeof presentDiff> }) => void) | null = null;
      postMessage(sections: Parameters<typeof presentDiff>[0]) { queueMicrotask(() => this.onmessage?.({ data: presentDiff(sections) })); }
      terminate() { this.onmessage = null; }
    });
    const user = userEvent.setup(); const data = snapshot();
    data.history.commits.push({ ...data.history.commits[0], hash: 'bbbbbbbbbbbbbbb', subject: 'older commit' });
    mocks.repository.mockResolvedValue(data);
    mocks.commitFiles.mockResolvedValue([{ path: 'match.ts', originalPath: null, status: 'M' }, { path: 'other.txt', originalPath: null, status: 'A' }]);
    mocks.diff.mockImplementation(async (_repository: string, file: { path: string }) => ({ path: file.path, binary: false, truncated: false,
      content: file.path === 'match.ts' ? '@@ -1 +1 @@\n-const value = "old";\n+const value = "new";\n' : '@@ -0,0 +1 @@\n+unrelated\n' }));
    const { container } = render(<App />);
    await user.click(screen.getByRole('button', { name: /打开本地仓库/ }));
    fireEvent.contextMenu(await screen.findByRole('button', { name: /initial commit/ }));
    await user.click(screen.getByRole('menuitem', { name: '查看提交详情' }));
    await screen.findByRole('tree', { name: '提交文件目录树' });
    fireEvent.change(screen.getByRole('textbox', { name: '搜索当前提交变更内容' }), { target: { value: 'value = "new' } });
    await user.click(await screen.findByTitle('match.ts'));
    expect(screen.queryByTitle('other.txt')).toBeNull();
    await waitFor(() => expect(Array.from(container.querySelectorAll('.diff-search-match')).map((span) => span.textContent).join('')).toBe('value = "new'));
    await user.click(screen.getByRole('button', { name: '清空提交变更搜索' }));
    expect(screen.getByTitle('other.txt')).toBeTruthy();
    expect(container.querySelector('.diff-search-match')).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索当前提交变更内容' }), { target: { value: 'old' } });
    await user.click(screen.getByRole('tab', { name: '提交历史' }));
    fireEvent.contextMenu(screen.getByRole('button', { name: /older commit/ }));
    await user.click(screen.getByRole('menuitem', { name: '查看提交详情' }));
    expect((screen.getByRole('textbox', { name: '搜索当前提交变更内容' }) as HTMLInputElement).value).toBe('');
    expect(await screen.findByTitle('other.txt')).toBeTruthy();
  });
  it('opens and closes the commit changes tab and shares the compact tree setting across changes', async () => {
    const user = userEvent.setup(); const data = snapshot();
    data.history.commits.push({ ...data.history.commits[0], hash: 'bbbbbbbbbbbbbbb', subject: 'older commit' });
    data.files = [{ ...data.files[0], path: 'src/deep/a.txt', indexStatus: 'A', worktreeStatus: 'M', staged: true, unstaged: true, untracked: false }];
    mocks.repository.mockResolvedValue(data);
    mocks.commitFiles.mockResolvedValue([{ path: 'src/deep/a.txt', status: 'M', originalPath: null }]);
    render(<App />); await user.click(screen.getByRole('button', { name: /打开本地仓库/ }));
    const working = await screen.findByRole('tree', { name: '更改目录树' });
    const staged = screen.getByRole('tree', { name: '暂存目录树' });
    expect(screen.queryByRole('tab', { name: '提交变更' })).toBeNull();
    expect(mocks.commitFiles).not.toHaveBeenCalled();
    expect(within(working).getByRole('button', { name: '文件夹 src/deep' }).textContent).toBe('src/deep');
    await user.click(screen.getByRole('button', { name: '合并单链目录' }));
    expect(within(working).getByRole('button', { name: '文件夹 src' })).toBeTruthy();
    expect(within(staged).getByRole('button', { name: '文件夹 src' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '合并单链目录' }));
    await user.click(within(working).getByRole('button', { name: '文件夹 src/deep' }));
    expect(within(working).queryByRole('button', { name: '暂存 src/deep/a.txt' })).toBeNull();
    expect(within(staged).getByRole('button', { name: '取消暂存 src/deep/a.txt' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /initial commit/ }));
    expect(screen.queryByRole('tab', { name: '提交变更' })).toBeNull();
    expect(mocks.commitFiles).not.toHaveBeenCalled();
    fireEvent.contextMenu(screen.getByRole('button', { name: /initial commit/ }));
    expect(screen.queryByRole('tab', { name: '提交变更' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: '比较' })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: '查看提交详情' }));
    const right = screen.getByRole('tablist', { name: '右侧面板' });
    expect(within(right).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['提交变更', 'Git 变更', '目录']);
    const history = await within(screen.getByRole('tabpanel', { name: '提交变更' })).findByRole('tree', { name: '提交文件目录树' });
    expect(within(history).getByRole('button', { name: '文件夹 src/deep' }).textContent).toBe('src/deep');
    await user.click(screen.getByRole('button', { name: /older commit/ }));
    expect(mocks.commitFiles).toHaveBeenCalledTimes(1);
    await user.click(within(history).getByTitle('src/deep/a.txt'));
    await waitFor(() => expect(mocks.diff).toHaveBeenCalledWith(path, { path: 'src/deep/a.txt', staged: false, commit: data.history.commits[0].hash }));
    expect(JSON.parse(localStorage.getItem('reponook.preferences.v1')!).collapsedFiles[`${path}:working:src/deep`]).toBe(true);
    await user.click(screen.getByRole('button', { name: '关闭提交变更标签' }));
    expect(screen.queryByRole('tab', { name: '提交变更' })).toBeNull();
    expect(screen.getByRole('tab', { name: 'Git 变更' }).getAttribute('aria-selected')).toBe('true');
    await user.click(screen.getByRole('tab', { name: '提交历史' }));
    await user.click(screen.getByRole('button', { name: /initial commit/ }));
    expect(screen.queryByRole('tab', { name: '提交变更' })).toBeNull();
    fireEvent.contextMenu(screen.getByRole('button', { name: /initial commit/ }));
    await user.click(screen.getByRole('menuitem', { name: '查看提交详情' }));
    expect(await screen.findByRole('tree', { name: '提交文件目录树' })).toBeTruthy();
  });

  it('keeps file history menus separate and compares only the file with highlighted differences', async () => {
    const { presentDiff } = await import('./lib/diff-presentation');
    vi.stubGlobal('Worker', class {
      onmessage: ((event: { data: ReturnType<typeof presentDiff> }) => void) | null = null;
      postMessage(sections: Parameters<typeof presentDiff>[0]) {
        queueMicrotask(() => this.onmessage?.({ data: presentDiff(sections) }));
      }
      terminate() { this.onmessage = null; }
    });
    const user = userEvent.setup(); const data = snapshot();
    data.history.commits[0].parents = ['bbbbbbbbbbbbbbb'];
    data.history.commits.push({ ...data.history.commits[0], hash: 'bbbbbbbbbbbbbbb', parents: [], subject: 'base commit' });
    mocks.repository.mockResolvedValue(data);
    mocks.fileHistory.mockResolvedValue(data.history);
    mocks.directory.mockResolvedValue([directoryEntry('notes.txt')]);
    const fileDiff = { path: 'notes.txt', content: 'diff --git a/notes.txt b/notes.txt\n--- a/notes.txt\n+++ b/notes.txt\n@@ -1 +1 @@\n-old value\n+new value\n', binary: false, truncated: false };
    mocks.compareFile.mockResolvedValue(fileDiff);
    mocks.compare.mockResolvedValue(fileDiff);
    render(<App />); await open(user); await user.click(screen.getByRole('tab', { name: '目录' }));
    fireEvent.contextMenu(await within(screen.getByRole('tree', { name: '仓库目录树' })).findByText('notes.txt'));
    await user.click(screen.getByRole('menuitem', { name: '查看历史记录' }));
    await waitFor(() => expect(mocks.fileHistory).toHaveBeenCalledWith(path, 'notes.txt', false, 0));
    const newer = await screen.findByRole('button', { name: /initial commit/ });
    const older = screen.getByRole('button', { name: /base commit/ });
    expect(screen.queryByText('关系图')).toBeNull();
    expect(document.querySelector('.commit-graph')).toBeNull();
    await user.click(newer); await user.keyboard('{Control>}'); await user.click(older); await user.keyboard('{/Control}');
    expect(screen.queryByRole('tab', { name: '提交变更' })).toBeNull();
    fireEvent.contextMenu(older);
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['查看提交详情', '比较', '比较提交']);
    expect(mocks.commitFiles).not.toHaveBeenCalled();
    expect(mocks.currentBranchContainsCommit).not.toHaveBeenCalled();
    await user.click(screen.getByRole('menuitem', { name: '比较' }));
    expect((screen.getByRole('combobox', { name: '起始提交' }) as HTMLSelectElement).value).toBe('bbbbbbbbbbbbbbb');
    await user.click(screen.getByRole('button', { name: '确定比较' }));
    await waitFor(() => expect(mocks.compareFile).toHaveBeenCalledWith(path, 'bbbbbbbbbbbbbbb', 'abcdef123456789', 'notes.txt'));
    await waitFor(() => expect(document.querySelector('.diff-word-add')?.textContent).toBe('new'));
    expect(document.querySelector('.diff-word-remove')?.textContent).toBe('old');
    expect(document.querySelectorAll('.diff-file')).toHaveLength(1);
    expect(mocks.compare).not.toHaveBeenCalled();
    await user.click(screen.getByRole('tab', { name: '提交历史' }));
    fireEvent.contextMenu(screen.getByRole('button', { name: /initial commit/ }));
    await user.click(screen.getByRole('menuitem', { name: '比较提交' }));
    await user.click(screen.getByRole('button', { name: '确定比较' }));
    await waitFor(() => expect(mocks.compare).toHaveBeenCalledWith(path, 'bbbbbbbbbbbbbbb', 'abcdef123456789'));
    await user.click(screen.getByRole('tab', { name: '提交历史' }));
    fireEvent.contextMenu(screen.getByRole('button', { name: /initial commit/ }));
    await user.click(screen.getByRole('menuitem', { name: '查看提交详情' }));
    expect(await screen.findByRole('tab', { name: '提交变更' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '本地分支 reponook-test' }));
    fireEvent.contextMenu(await screen.findByRole('button', { name: /initial commit/ }));
    expect(screen.getByText('关系图')).toBeTruthy();
    expect(document.querySelector('.commit-graph')).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: '新建分支' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: '比较' })).toBeNull();
  });

  it('keeps folder history actions without the file-only comparison', async () => {
    const user = userEvent.setup();
    mocks.directory.mockResolvedValue([directoryEntry('folder', { directory: true, expandable: true })]);
    render(<App />); await open(user); await user.click(screen.getByRole('tab', { name: '目录' }));
    fireEvent.contextMenu(await within(screen.getByRole('tree', { name: '仓库目录树' })).findByText('folder'));
    await user.click(screen.getByRole('menuitem', { name: '查看历史记录' }));
    await waitFor(() => expect(mocks.fileHistory).toHaveBeenCalledWith(path, 'folder', true, 0));
    fireEvent.contextMenu(await screen.findByRole('button', { name: /initial commit/ }));
    expect(screen.getByRole('menuitem', { name: '比较提交' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: '新建分支' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: '比较' })).toBeNull();
  });

  it.each(['working', 'staged', 'renamed', 'untracked', 'added'] as const)('offers history from %s Git changes', async (kind) => {
    const user = userEvent.setup(); const data = snapshot();
    data.files = [{ ...data.files[0], untracked: kind === 'untracked', unstaged: kind === 'working', staged: ['staged', 'renamed', 'added'].includes(kind),
      indexStatus: kind === 'renamed' ? 'R' : kind === 'added' ? 'A' : kind === 'staged' ? 'M' : ' ', worktreeStatus: 'M', originalPath: kind === 'renamed' ? 'old.txt' : null }];
    mocks.repository.mockResolvedValue(data);
    render(<App />); await user.click(screen.getByRole('button', { name: /打开本地仓库/ }));
    await screen.findByRole('button', { name: /initial commit/ });
    fireEvent.contextMenu(document.querySelector('.change-row')!);
    const entry = screen.getByRole('menuitem', { name: '查看历史记录' }) as HTMLButtonElement;
    expect(entry.disabled).toBe(kind === 'untracked' || kind === 'added');
    if (entry.disabled) return;
    await user.click(entry);
    await waitFor(() => expect(mocks.fileHistory).toHaveBeenCalledWith(path, kind === 'renamed' ? 'old.txt' : 'notes.txt', false, 0));
    fireEvent.contextMenu(await screen.findByRole('button', { name: /initial commit/ }));
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['查看提交详情', '比较', '比较提交']);
    expect((screen.getByRole('menuitem', { name: '比较' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('tab', { name: '提交变更' })).toBeNull();
  });

  it('disables comparison for other states and opens eligible files against HEAD without hunk staging', async () => {
    const user = userEvent.setup();
    const entries = [directoryEntry('clean.txt'), directoryEntry('modified.txt', { status: 'M', canCompare: true }), directoryEntry('new.txt', { status: 'A', tracked: false, committed: false, canCompare: true }), directoryEntry('renamed.txt', { status: 'R' }), directoryEntry('ignored.txt', { ignored: true, tracked: false, committed: false, canIgnore: false }), directoryEntry('folder', { directory: true, expandable: true })];
    const data = snapshot();
    data.files.push(
      { ...data.files[0], path: 'modified.txt', untracked: false, unstaged: true, worktreeStatus: 'M' },
      { ...data.files[0], path: 'new.txt' },
      { ...data.files[0], path: 'renamed.txt', originalPath: 'original.txt', untracked: false, staged: true, indexStatus: 'R' },
    );
    mocks.repository.mockResolvedValue(data);
    mocks.directory.mockResolvedValue(entries);
    mocks.diff.mockResolvedValue({ path: 'modified.txt', content: '@@ -1 +1 @@\n-head\n+working\n', binary: false, truncated: false });
    render(<App />); await open(user); await user.click(screen.getByRole('tab', { name: '目录' }));
    const tree = await screen.findByRole('tree', { name: '仓库目录树' });
    await within(tree).findByText('clean.txt');
    expect(within(tree).getByText('ignored.txt').nextElementSibling?.textContent).toBe('已忽略');
    for (const entry of entries) {
      fireEvent.contextMenu(within(tree).getByText(entry.name));
      expect((screen.getByRole('menuitem', { name: '与未修改版本比较' }) as HTMLButtonElement).disabled).toBe(!entry.canCompare);
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    }
    fireEvent.contextMenu(within(tree).getByText('modified.txt'));
    await user.click(screen.getByRole('menuitem', { name: '与未修改版本比较' }));
    await waitFor(() => expect(mocks.diff).toHaveBeenCalledWith(path, { path: 'modified.txt', staged: false, baseline: 'head' }));
    expect(screen.getByLabelText('旧版本').textContent).toContain('head');
    expect(screen.getByLabelText('新版本').textContent).toContain('working');
    expect(screen.queryByRole('button', { name: /暂存第/ })).toBeNull();
  });

  it('reads only expanded directory levels and refreshes collapsed descendants when reopened', async () => {
    const user = userEvent.setup();
    const folder = directoryEntry('src', { directory: true, expandable: true });
    mocks.directory.mockResolvedValue([folder, directoryEntry('old.txt', { path: 'src/old.txt' })]);
    render(<App />); await open(user); await user.click(screen.getByRole('tab', { name: '目录' }));
    await user.click(await screen.findByText('src'));
    expect(await screen.findByText('old.txt')).toBeTruthy();
    await user.click(screen.getByText('src'));
    expect(mocks.directoryChildren.mock.calls).toEqual([[path, ''], [path, 'src']]);
    mocks.directory.mockResolvedValue([folder, directoryEntry('a.txt', { path: 'src/a.txt' })]);
    mocks.repository.mockResolvedValue(snapshot(true));
    await refocusWindow();
    await waitFor(() => expect(mocks.repository).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mocks.directoryChildren).toHaveBeenCalledTimes(3));
    expect(mocks.directoryChildren.mock.calls[2]).toEqual([path, '']);
    await user.keyboard('{Control>}r{/Control}');
    await waitFor(() => expect(mocks.directoryChildren).toHaveBeenCalledTimes(4));
    expect(mocks.directoryChildren.mock.calls[3]).toEqual([path, '']);
    await user.click(screen.getByText('src'));
    await user.click(await screen.findByText('a.txt')); await screen.findByRole('textbox', { name: '编辑文件内容' });
    expect(screen.queryByText('old.txt')).toBeNull();
    expect(mocks.directoryChildren.mock.calls[4]).toEqual([path, 'src']);
    expect(mocks.readFile).toHaveBeenCalledWith(path, 'src/a.txt');
    fireEvent.contextMenu(screen.getByRole('tree', { name: '仓库目录树' }).querySelector('.directory-entry[title="src/a.txt"]')!);
    await user.click(screen.getByRole('menuitem', { name: '查看历史记录' }));
    await waitFor(() => expect(mocks.fileHistory).toHaveBeenCalledWith(path, 'src/a.txt', false, 0));
    expect(screen.getByTitle('文件历史：src/a.txt')).toBeTruthy();
    expect(mocks.branch).not.toHaveBeenCalled();
  });

  it('marks directory changes and edits a highlighted file while preserving CRLF', async () => {
    const user = userEvent.setup();
    const data = snapshot();
    data.files.push({ ...data.files[0], path: 'main.ts', untracked: false, unstaged: true, worktreeStatus: 'M' });
    mocks.repository.mockResolvedValue(data);
    mocks.directory.mockResolvedValue([directoryEntry('main.ts')]);
    mocks.readFile.mockResolvedValue({ path: 'main.ts', content: 'const answer = 1;\r\n', binary: false, truncated: false });
    mocks.saveFile.mockImplementationOnce(async (_repo, file, _expected, content) => {
      mocks.readFile.mockResolvedValue({ path: file, content, binary: false, truncated: false });
      return { message: '已保存', stdout: '', stderr: '' };
    });
    render(<App />); await open(user); await user.click(screen.getByRole('tab', { name: '目录' }));
    const tree = screen.getByRole('tree', { name: '仓库目录树' });
    const file = await within(tree).findByText('main.ts');
    expect(file.classList.contains('status-M')).toBe(true);
    await user.click(file);
    expect((await screen.findByText('const')).classList.contains('hljs-keyword')).toBe(true);
    const editor = screen.getByRole('textbox', { name: '编辑文件内容' });
    expect(screen.queryByRole('button', { name: /^(编辑|预览)$/ })).toBeNull();
    changeText(editor, 'const answer = 2;\n');
    await user.keyboard('{Control>}s{/Control}');
    await waitFor(() => expect(mocks.saveFile).toHaveBeenCalledWith(path, 'main.ts', 'const answer = 1;\r\n', 'const answer = 2;\r\n'));
    expect(screen.getByRole('textbox', { name: '编辑文件内容' })).toBe(editor);
    expect(editorView(editor).state.doc.toString()).toBe('const answer = 2;\n');
  });

  it('restores a saved file selection, scroll and undo stack after switching files and isolates Ctrl+Enter', async () => {
    const user = userEvent.setup();
    // CodeMirror applies its pending scroll snapshot once the viewport has height.
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('cm-scroller') ? 30 : 0;
    });
    const files: Record<string, string> = { 'notes.txt': 'first\r\nsecond\r\nlast', 'other.txt': 'other' };
    mocks.directory.mockResolvedValue(Object.keys(files).map(file => directoryEntry(file)));
    mocks.readFile.mockImplementation(async (_repo, file) => ({ path: file, content: files[file], binary: false, truncated: false }));
    mocks.saveFile.mockImplementation(async (_repo, file, _expected, content) => {
      files[file] = content;
      return { message: '已保存', stdout: '', stderr: '' };
    });
    render(<App />); await open(user);
    await user.type(screen.getByRole('textbox', { name: '提交信息' }), 'pending commit');
    await user.click(screen.getByRole('tab', { name: '目录' }));
    const tree = within(screen.getByRole('tree', { name: '仓库目录树' }));
    await user.click(await tree.findByText('notes.txt'));
    const editor = await screen.findByRole('textbox', { name: '编辑文件内容' });
    selectText(editor, 8);
    fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
    expect(mocks.commit).not.toHaveBeenCalled();
    expect(editorView(editor).state.doc.toString()).toBe('first\nsecond\n\nlast');
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    await waitFor(() => expect(mocks.saveFile).toHaveBeenCalledWith(path, 'notes.txt', 'first\r\nsecond\r\nlast', 'first\r\nsecond\r\n\r\nlast'));
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('tab', { name: 'notes.txt' }).disabled).toBe(false));
    selectText(editor, 10, 7);
    editorView(editor).scrollDOM.scrollTop = 12;
    await user.click(tree.getByText('other.txt'));
    await screen.findByText('other', { selector: '.cm-line' });
    expect(editor.isConnected).toBe(false);
    await user.click(screen.getByRole('tab', { name: 'notes.txt' }));
    const restored = await screen.findByRole('textbox', { name: '编辑文件内容' });
    const view = editorView(restored);
    expect(view.state.selection.main).toMatchObject({ anchor: 10, head: 7 });
    await waitFor(() => expect(view.scrollDOM.scrollTop).toBe(12));
    fireEvent.keyDown(restored, { key: 'z', ctrlKey: true });
    expect(view.state.doc.toString()).toBe('first\nsecond\nlast');
    expect(screen.getByRole('tab', { name: 'notes.txt •' })).toBeTruthy();
    fireEvent.keyDown(restored, { key: 'y', ctrlKey: true });
    expect(view.state.doc.toString()).toBe('first\nsecond\n\nlast');
    expect(screen.getByRole('tab', { name: 'notes.txt' })).toBeTruthy();
    expect(mocks.saveFile).toHaveBeenCalledTimes(1);
  });

  it.each(['README.md', 'README.MarkDown'])('previews %s by default and toggles source without executing raw HTML', async file => {
    const user = userEvent.setup();
    mocks.directory.mockResolvedValue([directoryEntry(file)]);
    mocks.readFile.mockResolvedValue({ path: file, content: '# Project title\n\n<script>hidden marker</script>', binary: false, truncated: false });
    render(<App />); await open(user); await user.click(screen.getByRole('tab', { name: '目录' }));
    await user.click(await within(screen.getByRole('tree', { name: '仓库目录树' })).findByText(file));
    expect(await screen.findByRole('heading', { name: 'Project title' }, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: '编辑文件内容' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '源码' }));
    const editor = await screen.findByRole('textbox', { name: '编辑文件内容' });
    changeText(editor, '# Draft title\n\n<script>hidden marker</script>');
    await user.click(await screen.findByRole('button', { name: '预览' }));
    expect(await screen.findByRole('heading', { name: 'Draft title' })).toBeTruthy();
    expect(screen.queryByText('hidden marker', { ignore: '[hidden] *' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '源码' }));
    expect(screen.queryByRole('heading', { name: 'Draft title' })).toBeNull();
    expect(screen.getByRole('textbox', { name: '编辑文件内容' })).toBe(editor);
    expect(mocks.saveFile).not.toHaveBeenCalled();
  });

  it('keeps the directory menu open across an unchanged automatic snapshot refresh', async () => {
    const user = userEvent.setup();
    mocks.repository.mockImplementation(async () => snapshot());
    mocks.directory.mockResolvedValue([directoryEntry('notes.txt')]);
    render(<App />); await open(user); await user.click(screen.getByRole('tab', { name: '目录' }));
    const tree = await screen.findByRole('tree', { name: '仓库目录树' }); await within(tree).findByText('notes.txt');
    fireEvent.contextMenu(within(tree).getByText('notes.txt'));
    const reads = mocks.repository.mock.calls.length;
    await refocusWindow();
    await waitFor(() => expect(mocks.repository.mock.calls.length).toBeGreaterThan(reads));
    await waitFor(() => expect(screen.queryByText('正在读取目录…')).toBeNull());
    expect(screen.getByRole('menuitem', { name: '查看历史记录' })).toBeTruthy();
  });

  it('confirms ignore scope, supports cancellation and keeps a failed stale action reviewable', async () => {
    const user = userEvent.setup(); mocks.directory.mockResolvedValue([directoryEntry('notes.txt')]);
    render(<App />); await open(user); await user.click(screen.getByRole('tab', { name: '目录' }));
    const tree = await screen.findByRole('tree', { name: '仓库目录树' }); await within(tree).findByText('notes.txt');
    fireEvent.contextMenu(within(tree).getByText('notes.txt')); await user.click(screen.getByRole('menuitem', { name: '忽略和取消跟踪项目' }));
    const first = await screen.findByRole('dialog'); expect(first.textContent).toContain('磁盘文件保留');
    await user.click(within(first).getByRole('button', { name: '取消' })); expect(mocks.ignore).not.toHaveBeenCalled();
    fireEvent.contextMenu(within(tree).getByText('notes.txt')); await user.click(screen.getByRole('menuitem', { name: '忽略和取消跟踪项目' }));
    const second = await screen.findByRole('dialog');
    expect(mocks.repository).toHaveBeenCalledTimes(1);
    mocks.ignore.mockRejectedValueOnce({ message: '.gitignore 已变化，请重新确认' });
    await user.click(within(second).getByRole('button', { name: '确定忽略' }));
    expect((await screen.findByRole('alert')).textContent).toContain('.gitignore 已变化，请重新确认');
    expect(within(second).queryByRole('alert')).toBeNull();
    expect(mocks.repository).toHaveBeenCalledTimes(2);
    expect(mocks.ignore).toHaveBeenCalledWith(path, { path: 'notes.txt', directory: false, trackedPaths: ['notes.txt'], fingerprint: 'checked' });
  });

  it('shows blame authors and opens the selected originating commit', async () => {
    const user = userEvent.setup(); mocks.directory.mockResolvedValue([directoryEntry('notes.txt')]);
    render(<App />); await open(user); await user.click(screen.getByRole('tab', { name: '目录' }));
    const tree = await screen.findByRole('tree', { name: '仓库目录树' }); await within(tree).findByText('notes.txt');
    fireEvent.contextMenu(within(tree).getByText('notes.txt')); await user.click(screen.getByRole('menuitem', { name: '批注（Git Blame）' }));
    await screen.findByText('original line'); expect(mocks.blame).toHaveBeenCalledWith(path, 'notes.txt');
    await user.click(document.querySelector<HTMLButtonElement>('.blame-origin')!);
    await waitFor(() => expect(mocks.history).toHaveBeenCalledWith(path, 0, 'abcdef123456789', false));
  });

  it.each(['file', 'blame'] as const)('updates %s on activation while retaining its DOM and scroll position', async (mode) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const user = userEvent.setup();
      mocks.directory.mockResolvedValue([directoryEntry('notes.txt')]);
      render(<App />); await open(user); await user.click(screen.getByRole('tab', { name: '目录' }));
      const tree = screen.getByRole('tree', { name: '仓库目录树' });
      const entry = await within(tree).findByText('notes.txt');
      const openEntry = async () => {
        if (mode === 'file') { await user.click(entry); return; }
        fireEvent.contextMenu(entry);
        await user.click(screen.getByRole('menuitem', { name: '批注（Git Blame）' }));
      };
      await openEntry();
      const read = mode === 'file' ? mocks.readFile : mocks.blame;
      const original = mode === 'file' ? 'file content' : 'original line';
      const lookup = mode === 'file' ? { selector: '.cm-line' } : {};
      const line = await screen.findByText(original, lookup);
      const scroll = line.closest(mode === 'file' ? '.cm-scroller' : '.document-content')!;
      scroll.scrollTop = 120;
      mocks.repository.mockResolvedValue(snapshot(true));
      const repositoryReads = mocks.repository.mock.calls.length;
      await act(async () => { vi.advanceTimersByTime(60000); });
      expect(mocks.repository).toHaveBeenCalledTimes(repositoryReads);
      await act(async () => { fireEvent.focus(window); mocks.onWindowFocusChanged.mock.lastCall![0](true); });
      expect(mocks.repository).toHaveBeenCalledTimes(repositoryReads);
      await refocusWindow();
      await waitFor(() => expect(mocks.repository).toHaveBeenCalledTimes(repositoryReads + 1));
      await user.click(screen.getByRole('tab', { name: '提交历史' }));
      await user.click(screen.getByRole('tab', { name: /notes\.txt/ }));
      expect(read).toHaveBeenCalledTimes(2);
      expect(screen.getByText(original, lookup)).toBe(line);
      expect(scroll.scrollTop).toBe(120);

      mocks.readFile.mockResolvedValue({ path: 'notes.txt', content: 'updated', binary: false, truncated: false });
      mocks.blame.mockResolvedValue({ path: 'notes.txt', lines: [{ line: 1, hash: '0000000', content: 'updated' }] });
      await refocusWindow();
      await screen.findByText('updated', lookup);
      expect(read).toHaveBeenCalledTimes(3);
      if (mode === 'file') expect(editorView(screen.getByRole('textbox', { name: '编辑文件内容' })).scrollDOM).toBe(scroll);
      expect(scroll.scrollTop).toBe(120);
    } finally { vi.useRealTimers(); }
  });

  it('ignores a late directory reply after switching repositories', async () => {
    const user = userEvent.setup(); let resolveOld!: (value: DirectoryEntry[]) => void;
    mocks.directory.mockImplementation((target: string) => target === path ? new Promise<DirectoryEntry[]>((resolve) => { resolveOld = resolve; }) : Promise.resolve([directoryEntry('new-repo.txt')]));
    render(<App />); await open(user); await user.click(screen.getByRole('tab', { name: '目录' }));
    await waitFor(() => expect(mocks.directory).toHaveBeenCalledWith(path));
    const other = 'D:/Code/other'; mocks.chooseDirectory.mockResolvedValue(other); mocks.repository.mockResolvedValue(snapshot(false, other));
    await user.keyboard('{Control>}o{/Control}'); await screen.findByText('new-repo.txt');
    resolveOld([directoryEntry('old-repo.txt')]);
    await waitFor(() => expect(screen.queryByText('old-repo.txt')).toBeNull());
    expect(mocks.readFile).not.toHaveBeenCalled();
  });
});

describe('workspace interactions', () => {
  it('preserves both normal and amendment drafts across mode changes', async () => {
    const user = userEvent.setup();
    render(<App />); await open(user);
    const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '提交信息' });
    const toggle = screen.getByRole('checkbox', { name: '修改最近一次提交' });
    fireEvent.change(field, { target: { value: 'normal' } });
    await user.click(toggle);
    expect(field.value).toBe('initial commit\n\nfull message');
    fireEvent.change(field, { target: { value: 'amended' } });
    await user.click(toggle);
    expect(field.value).toBe('normal');
    await user.click(toggle);
    expect(field.value).toBe('amended');
  });

  it('rejects shortcut commits with a dirty document in scope even while the history is visible', async () => {
    const user = userEvent.setup();
    render(<App />); await open(user);
    fireEvent.contextMenu(within(screen.getByRole('tree', { name: '更改目录树' })).getByText('notes.txt'));
    await user.click(screen.getByRole('menuitem', { name: '打开' }));
    const field = await screen.findByRole('textbox', { name: '编辑文件内容' });
    changeText(field, 'not saved');
    await user.click(screen.getByRole('tab', { name: '提交历史' }));
    await user.type(screen.getByRole('textbox', { name: '提交信息' }), 'subject');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(mocks.commit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('未保存');
    expect(screen.getByRole('textbox', { name: '编辑文件内容' })).toBe(field);
  });
  it('saves only the active file or diff draft from the File menu', async () => {
    const user = userEvent.setup();
    mocks.directory.mockResolvedValue([directoryEntry('other.txt')]);
    mocks.diff.mockResolvedValue({ path: 'notes.txt', content: '@@ -1 +1 @@\n-old\n+new\n', worktree: 'new\n', truncated: false, binary: false });
    render(<App />); await open(user);
    const saveMenu = async () => {
      await user.click(screen.getByRole('button', { name: '文件' }));
      return screen.getByRole<HTMLButtonElement>('button', { name: /保存当前文件/ });
    };
    const changes = screen.getByRole('tree', { name: '更改目录树' });
    await user.click(within(changes).getByText('notes.txt'));
    const input = await screen.findByRole('textbox', { name: '编辑当前内容' });
    const view = EditorView.findFromDOM(input.closest<HTMLElement>('.cm-editor')!)!;
    act(() => view.dispatch({ changes: { from: 0, to: 3, insert: 'diff draft' } }));
    await user.click(screen.getByRole('tab', { name: '目录' }));
    await user.click(await within(screen.getByRole('tree', { name: '仓库目录树' })).findByText('other.txt'));
    const documentEditor = await screen.findByRole('textbox', { name: '编辑文件内容' });
    changeText(documentEditor, 'document draft\n');
    expect(screen.queryByRole('button', { name: '保存' })).toBeNull();
    expect(within(screen.getByRole('region', { name: '文件内容' })).queryByText('未保存')).toBeNull();
    await user.click(screen.getByRole('tab', { name: '提交历史' }));
    expect((await saveMenu()).disabled).toBe(true);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('tab', { name: /other.txt/ }));
    await user.click(await saveMenu());
    expect(mocks.saveFile.mock.calls.map((args) => args.slice(0, 4))).toEqual([[path, 'other.txt', 'file content\n', 'document draft\n']]);
    await user.click(screen.getByRole('tab', { name: /notes.txt/ }));
    await user.click(await saveMenu());
    expect(mocks.saveFile).toHaveBeenCalledTimes(2);
    expect(mocks.saveFile).toHaveBeenLastCalledWith(path, 'notes.txt', 'new\n', 'diff draft\n');
    expect((await saveMenu()).disabled).toBe(true);
  });

  it('offers a native copy for directory entries and copies Windows paths as plain text', async () => {
    const user = userEvent.setup();
    await navigator.clipboard.writeText('before');
    const folder = directoryEntry('文档', { directory: true, expandable: true });
    const file = directoryEntry('新 文件 #1.txt', { path: '文档/新 文件 #1.txt' });
    mocks.directory.mockResolvedValue([folder, file]);
    render(<App />); await open(user);
    await user.click(screen.getByRole('tab', { name: '目录' }));
    const tree = within(screen.getByRole('tree', { name: '仓库目录树' }));
    const row = await tree.findByText(folder.name);
    fireEvent.contextMenu(row);
    await user.hover(screen.getByRole('menuitem', { name: '文件操作' }));
    const submenu = within(screen.getByRole('menu', { name: '文件操作' }));
    expect(submenu.getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      '打开方式', '复制文件', '复制相对路径', '复制绝对路径', '在文件管理器打开', '重命名', '删除',
    ]);
    await user.click(screen.getByRole('menuitem', { name: '复制文件' }));
    expect(mocks.copyFiles).toHaveBeenCalledWith(path, [folder.path]);
    await user.click(row);
    const child = await tree.findByText(file.name);
    const copy = async (name: string) => {
      fireEvent.contextMenu(child);
      await user.click(screen.getByRole('menuitem', { name: '文件操作' }));
      await user.click(screen.getByRole('menuitem', { name }));
    };
    await copy('复制文件');
    expect(mocks.copyFiles).toHaveBeenLastCalledWith(path, [file.path]);
    expect(await navigator.clipboard.readText()).toBe('before');
    await copy('复制相对路径');
    expect(await navigator.clipboard.readText()).toBe('文档\\新 文件 #1.txt');
    await copy('复制绝对路径');
    expect(await navigator.clipboard.readText()).toBe('D:\\Code\\sample-project\\文档\\新 文件 #1.txt');
    expect(mocks.copyFiles).toHaveBeenCalledTimes(2);
    expect(mocks.readFile).not.toHaveBeenCalled();
  });

  async function directoryAction(user: ReturnType<typeof userEvent.setup>, name: string, action: string) {
    const tree = within(screen.getByRole('tree', { name: '仓库目录树' }));
    fireEvent.contextMenu(await tree.findByText(name));
    await user.click(screen.getByRole('menuitem', { name: '文件操作' }));
    await user.click(within(screen.getByRole('menu', { name: '文件操作' })).getByRole('menuitem', { name: action }));
  }

  it('opens files and folders in the file manager and offers folder applications without file defaults', async () => {
    const user = userEvent.setup();
    const folder = directoryEntry('docs.md', { directory: true, expandable: true });
    mocks.directory.mockResolvedValue([folder, directoryEntry('readme.md')]);
    render(<App />); await open(user);
    await user.click(screen.getByRole('tab', { name: '目录' }));
    await directoryAction(user, 'readme.md', '在文件管理器打开');
    expect(mocks.openInFileManager).toHaveBeenLastCalledWith(path, 'readme.md');
    await directoryAction(user, folder.name, '在文件管理器打开');
    expect(mocks.openInFileManager).toHaveBeenLastCalledWith(path, folder.path);
    await directoryAction(user, folder.name, '打开方式');
    const dialog = within(screen.getByRole('dialog', { name: '打开方式' }));
    expect(dialog.getByRole<HTMLInputElement>('radio', { name: '文件管理器' }).checked).toBe(true);
    expect(dialog.queryByRole('radio', { name: '预览' })).toBeNull();
    expect(dialog.queryByText('设为默认并打开')).toBeNull();
    mocks.chooseExecutable.mockResolvedValue('D:/Apps/Code.exe');
    await user.click(dialog.getByRole('button', { name: /自定义打开应用/ }));
    await user.click(dialog.getByRole('button', { name: '仅本次' }));
    expect(mocks.openWithApplication).toHaveBeenCalledWith(path, folder.path, { kind: 'custom', path: 'D:/Apps/Code.exe' });
    expect(mocks.readFile).not.toHaveBeenCalled();
  });

  it('keeps a failed rename editable, then updates the directory and open file after a successful rename', async () => {
    const user = userEvent.setup();
    mocks.directory.mockResolvedValue([directoryEntry('draft.txt', { ignored: true, canIgnore: false })]);
    mocks.renameEntry.mockRejectedValueOnce({ message: '已存在同名文件或文件夹' });
    render(<App />); await open(user);
    await user.click(screen.getByRole('tab', { name: '目录' }));
    const tree = within(screen.getByRole('tree', { name: '仓库目录树' }));
    await user.click(await tree.findByText('draft.txt'));
    await screen.findByRole('textbox', { name: '编辑文件内容' });
    await directoryAction(user, 'draft.txt', '重命名');
    const dialog = within(screen.getByRole('dialog', { name: '重命名' }));
    const input = dialog.getByRole<HTMLInputElement>('textbox', { name: '新名称' });
    expect(input.value.slice(input.selectionStart!, input.selectionEnd!)).toBe('draft');
    fireEvent.change(input, { target: { value: '../outside.txt' } });
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: '确定重命名' }).disabled).toBe(true);
    fireEvent.change(input, { target: { value: 'taken.txt' } });
    await user.click(dialog.getByRole('button', { name: '确定重命名' }));
    await within(screen.getByRole('region', { name: '错误通知' })).findByText('已存在同名文件或文件夹');
    expect(input.value).toBe('taken.txt');
    expect(screen.getByRole('tab', { name: 'draft.txt' })).toBeTruthy();
    mocks.directory.mockResolvedValue([directoryEntry('final.txt')]);
    await user.click(input);
    fireEvent.change(input, { target: { value: 'final.txt' } });
    await user.keyboard('{Enter}');
    expect(mocks.renameEntry).toHaveBeenLastCalledWith(path, 'draft.txt', false, 'final.txt');
    expect(await tree.findByText('final.txt')).toBeTruthy();
    expect(await screen.findByRole('tab', { name: 'final.txt' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.stage).not.toHaveBeenCalled();
  });

  it('renames an expanded folder with its open documents and requires confirmation before deleting it', async () => {
    const user = userEvent.setup();
    const folder = (name: string) => [directoryEntry(name, { directory: true, expandable: true }),
      directoryEntry('child.txt', { path: name + '/child.txt' })];
    mocks.directory.mockResolvedValue(folder('docs'));
    render(<App />); await open(user);
    await user.click(screen.getByRole('tab', { name: '目录' }));
    const tree = within(screen.getByRole('tree', { name: '仓库目录树' }));
    await user.click(await tree.findByText('docs'));
    await user.click(await tree.findByText('child.txt'));
    await screen.findByRole('textbox', { name: '编辑文件内容' });
    await directoryAction(user, 'docs', '重命名');
    mocks.directory.mockResolvedValue(folder('new.docs'));
    fireEvent.change(screen.getByRole('textbox', { name: '新名称' }), { target: { value: 'new.docs' } });
    await user.click(screen.getByRole('button', { name: '确定重命名' }));
    expect(mocks.renameEntry).toHaveBeenCalledWith(path, 'docs', true, 'new.docs');
    await tree.findByText('new.docs');
    await tree.findByText('child.txt');
    expect(await screen.findByTitle('文件 · new.docs/child.txt')).toBeTruthy();
    await directoryAction(user, 'new.docs', '删除');
    const dialog = within(screen.getByRole('dialog', { name: '删除文件夹' }));
    expect(dialog.getByText(/new.docs.*所有内容.*回收站/)).toBeTruthy();
    expect(mocks.deleteEntry).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: '取消' }));
    expect(mocks.deleteEntry).not.toHaveBeenCalled();
    await directoryAction(user, 'new.docs', '删除');
    mocks.deleteEntry.mockRejectedValueOnce({ message: '无法移入回收站' });
    await user.click(screen.getByRole('button', { name: '确定删除' }));
    await within(screen.getByRole('region', { name: '错误通知' })).findByText('无法移入回收站');
    expect(screen.getByTitle('文件 · new.docs/child.txt')).toBeTruthy();
    mocks.directory.mockResolvedValue([]);
    await user.click(screen.getByRole('button', { name: '确定删除' }));
    expect(mocks.deleteEntry).toHaveBeenCalledTimes(2);
    expect(mocks.deleteEntry).toHaveBeenLastCalledWith(path, 'new.docs', true);
    await waitFor(() => expect(tree.queryByText('new.docs')).toBeNull());
    expect(screen.queryByRole('tab', { name: 'child.txt' })).toBeNull();
  });

  it('protects unsaved edits in a folder and confirms deletion of an unrelated file with a similar name', async () => {
    const user = userEvent.setup();
    mocks.directory.mockResolvedValue([directoryEntry('src', { directory: true, expandable: true }),
      directoryEntry('child.txt', { path: 'src/child.txt' }), directoryEntry('src.txt')]);
    render(<App />); await open(user);
    await user.click(screen.getByRole('tab', { name: '目录' }));
    const tree = within(screen.getByRole('tree', { name: '仓库目录树' }));
    await user.click(await tree.findByText('src'));
    await user.click(await tree.findByText('child.txt'));
    const editor = await screen.findByRole('textbox', { name: '编辑文件内容' });
    changeText(editor, 'draft');
    await directoryAction(user, 'src', '删除');
    expect(await within(screen.getByRole('region', { name: '错误通知' })).findByText(/有未保存的编辑，请先保存/)).toBeTruthy();
    await directoryAction(user, 'child.txt', '重命名');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.renameEntry).not.toHaveBeenCalled();
    await directoryAction(user, 'src.txt', '删除');
    expect(mocks.deleteEntry).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole('dialog', { name: '删除文件' })).getByRole('button', { name: '确定删除' }));
    expect(mocks.deleteEntry).toHaveBeenCalledExactlyOnceWith(path, 'src.txt', false);
    expect(editorView(editor).state.doc.toString()).toBe('draft');
  });

  it('copies all selected working files and only the current path of a staged rename', async () => {
    const user = userEvent.setup();
    const data = snapshot(false, '/work/repo/');
    const renamed = { ...data.files[0], path: 'src/file #1.txt', originalPath: 'old.txt', indexStatus: 'R',
      worktreeStatus: 'M', untracked: false, staged: true, unstaged: true };
    data.files.push(renamed, { ...data.files[0], path: 'unselected' });
    mocks.repository.mockResolvedValue(data);
    render(<App />); await open(user);
    const working = within(screen.getByRole('tree', { name: '更改目录树' }));
    const staged = within(screen.getByRole('tree', { name: '暂存目录树' }));
    await user.click(working.getByText('notes.txt'));
    await user.keyboard('{Control>}'); await user.click(working.getByText('file #1.txt')); await user.keyboard('{/Control}');
    const copy = async (row: HTMLElement, name: string) => {
      fireEvent.contextMenu(row);
      expect(screen.queryByRole('menuitem', { name: '文件操作' })).toBeNull();
      await user.click(screen.getByRole('menuitem', { name: '复制' }));
      await user.click(screen.getByRole('menuitem', { name }));
    };
    await copy(working.getByText('notes.txt'), '复制文件');
    expect(mocks.copyFiles).toHaveBeenCalledWith(data.path, ['notes.txt', renamed.path]);
    await copy(working.getByText('file #1.txt'), '完整路径');
    expect(await navigator.clipboard.readText()).toBe('/work/repo/notes.txt\n/work/repo/src/file #1.txt');
    await copy(staged.getByText('file #1.txt'), '复制文件');
    expect(mocks.copyFiles).toHaveBeenLastCalledWith(data.path, [renamed.path]);
    expect(mocks.stage).not.toHaveBeenCalled();
  });

  it('keeps paths available for missing files and ignores the previous menu check', async () => {
    const user = userEvent.setup();
    const data = snapshot();
    data.files.push({ ...data.files[0], path: 'gone.txt', worktreeStatus: 'D', unstaged: true, untracked: false });
    mocks.repository.mockResolvedValue(data);
    let finish!: () => void;
    mocks.checkCopyFiles.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }))
      .mockRejectedValue(new Error('文件或文件夹不存在或不可访问'));
    render(<App />); await open(user);
    const tree = within(screen.getByRole('tree', { name: '更改目录树' }));
    fireEvent.contextMenu(tree.getByText('notes.txt'));
    fireEvent.contextMenu(tree.getByText('gone.txt'));
    await user.click(screen.getByRole('menuitem', { name: '复制' }));
    await act(async () => finish());
    const item = screen.getByRole<HTMLButtonElement>('menuitem', { name: '复制文件' });
    expect(item.disabled).toBe(true);
    expect(item.title).toContain('不存在');
    expect(screen.getByRole<HTMLButtonElement>('menuitem', { name: '完整路径' }).disabled).toBe(false);
    await user.click(screen.getByRole('menuitem', { name: '相对路径' }));
    expect(await navigator.clipboard.readText()).toBe('gone.txt');
    expect(mocks.copyFiles).not.toHaveBeenCalled();
  });

  it('reports native clipboard failures instead of falling back to path text', async () => {
    const user = userEvent.setup();
    await navigator.clipboard.writeText('before');
    mocks.copyFiles.mockRejectedValueOnce(new Error('无法将文件复制到系统剪贴板'));
    render(<App />); await open(user);
    fireEvent.contextMenu(within(screen.getByRole('tree', { name: '更改目录树' })).getByText('notes.txt'));
    await user.click(screen.getByRole('menuitem', { name: '复制' }));
    await user.click(screen.getByRole('menuitem', { name: '复制文件' }));
    expect((await screen.findByRole('alert')).textContent).toContain('无法将文件复制到系统剪贴板');
    expect(await navigator.clipboard.readText()).toBe('before');
  });

  it('copies the open repository root from the repository menu', async () => {
    const user = userEvent.setup();
    const target = 'D:/Code/仓库 with spaces';
    mocks.chooseDirectory.mockResolvedValue(target);
    mocks.repository.mockResolvedValue(snapshot(false, target));
    render(<App />);
    const nav = within(screen.getByRole('navigation', { name: '主菜单' }));
    expect(nav.getAllByRole('button').map((item) => item.textContent)).toEqual(['文件', '仓库', '视图', '帮助']);
    await user.click(nav.getByRole('button', { name: '仓库' }));
    expect(nav.getByRole<HTMLButtonElement>('button', { name: '复制仓库路径' }).disabled).toBe(true);
    await open(user);
    await user.click(nav.getByRole('button', { name: '仓库' }));
    await user.click(nav.getByRole('button', { name: '复制仓库路径' }));
    expect(await navigator.clipboard.readText()).toBe(target);
  });

  it('edits the working side by default and refreshes only on Ctrl+S', async () => {
    const user = userEvent.setup();
    const content = '@@ -1 +1 @@\n-old content\n+file content\n';
    const diff = { path: 'notes.txt', content, worktree: 'file content\n', binary: false, truncated: false };
    mocks.diff.mockResolvedValue(diff);
    mocks.saveFile.mockImplementation(async () => {
      mocks.diff.mockResolvedValue({ ...diff, content: content.replace('+file content', '+saved worktree'), worktree: 'saved worktree\n' });
      return { message: '已保存', stdout: '', stderr: '' };
    });
    render(<App />); await user.click(screen.getByRole('button', { name: /打开本地仓库/ }));
    const working = await screen.findByRole('tree', { name: '更改目录树' });
    await user.click(within(working).getByText('notes.txt'));
    const editor = await screen.findByRole('textbox', { name: '编辑当前内容' });
    const view = EditorView.findFromDOM(editor.closest<HTMLElement>('.cm-editor')!)!;
    expect(view.state.doc.toString()).toBe('file content\n');
    expect(screen.getByText('old content').closest('[contenteditable]')).toBeNull();
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'saved worktree\n' } }));
    expect(screen.getByText('未保存')).toBeTruthy();
    expect((screen.getByRole('button', { name: '暂存第 1 个变更块' }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.saveFile).not.toHaveBeenCalled();
    expect(mocks.diff).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: '保存' })).toBeNull();
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    expect(mocks.saveFile).toHaveBeenCalledWith(path, 'notes.txt', 'file content\n', 'saved worktree\n');
    await waitFor(() => expect(mocks.diff).toHaveBeenCalledTimes(2));
    expect(mocks.diff).toHaveBeenLastCalledWith(path, expect.objectContaining({ staged: false, path: 'notes.txt' }));
    expect(screen.getByRole('textbox', { name: '编辑当前内容' })).toBe(editor);
    expect(mocks.stage).not.toHaveBeenCalled();
    const row = within(working).getByText('notes.txt').closest('button')!;
    await waitFor(() => expect((row as HTMLButtonElement).disabled).toBe(false));
    act(() => view.dispatch({ changes: { from: 0, insert: 'discard this ' } }));
    await user.click(row);
    await user.click(await screen.findByRole('button', { name: '确定放弃' }));
    const reopened = await screen.findByRole('textbox', { name: '编辑当前内容' });
    expect(EditorView.findFromDOM(reopened.closest<HTMLElement>('.cm-editor')!)?.state.doc.toString()).toBe('saved worktree\n');
    expect(mocks.saveFile).toHaveBeenCalledTimes(1);
  });

  it('asks how to switch with pending files and submits the selected checkout strategy', async () => {
    const user = userEvent.setup();
    const data = snapshot();
    data.branches.push({ name: 'topic', current: false, remote: false, upstream: '', hash: 'bbbbbbb' });
    mocks.repository.mockResolvedValue(data);
    mocks.checkoutBranch.mockResolvedValueOnce({ kind: 'confirm', fingerprint: 'verified', files: ['notes.txt'], overlaps: ['notes.txt'] });
    render(<App />); await open(user);
    await user.dblClick(screen.getByRole('button', { name: '本地分支 topic' }));
    const dialog = await screen.findByRole('dialog', { name: "签出 'topic'" });
    expect(within(dialog).getByText('notes.txt')).toBeTruthy();
    await user.click(within(dialog).getByRole('radio', { name: /储藏更改/ }));
    await user.click(within(dialog).getByRole('button', { name: '确定签出' }));
    await waitFor(() => expect(mocks.checkoutBranch).toHaveBeenLastCalledWith(path, { name: 'topic', strategy: 'stash', fingerprint: 'verified' }));
  });

  it('commits unstaged files directly and keeps the draft if a hook rejects it', async () => {
    const user = userEvent.setup();
    localStorage.setItem('reponook.preferences.v1', JSON.stringify({
      projects: { [path]: { stagedOnly: true, template: 'legacy template' } },
    }));
    mocks.commit.mockRejectedValue({ message: 'Hook rejected', details: 'pre-commit' });
    render(<App />); await open(user);
    expect(screen.getByText('将提交全部更改，包含未跟踪文件。')).toBeTruthy();
    await user.type(screen.getByRole('textbox', { name: '提交信息' }), 'direct commit{Enter}{Enter}body');
    await user.click(screen.getByRole('button', { name: '提交全部更改' }));
    await screen.findByText('Hook rejected');
    expect(mocks.commit).toHaveBeenCalledWith(path, 'direct commit\n\nbody', false, ['notes.txt'], expect.objectContaining({ id: expect.any(String) }));
    expect(mocks.stage).not.toHaveBeenCalled();
    expect((screen.getByRole('textbox', { name: '提交信息' }) as HTMLTextAreaElement).value).toBe('direct commit\n\nbody');
  });

  it('fills the full HEAD message and clears edited text when amend is unchecked', async () => {
    const user = userEvent.setup(); render(<App />); await open(user);
    const amend = screen.getByRole('checkbox', { name: '修改最近一次提交' });
    await user.click(amend);
    const input = screen.getByRole('textbox', { name: '提交信息' }) as HTMLTextAreaElement;
    expect(input.value).toBe('initial commit\n\nfull message');
    await user.type(input, ' edited'); await user.click(amend);
    expect(input.value).toBe(''); expect(mocks.commit).not.toHaveBeenCalled();
  });

  it('persists section collapse and supports keyboard resizing the changes panel', async () => {
    vi.stubGlobal('innerWidth', 1480);
    const user = userEvent.setup(); render(<App />); await open(user);
    await user.click(screen.getByRole('button', { name: '更改 1' }));
    expect(screen.queryByRole('button', { name: '暂存 notes.txt' })).toBeNull();
    expect(screen.getByRole('button', { name: '更改 1' }).getAttribute('aria-expanded')).toBe('false');
    const splitter = screen.getByRole('separator', { name: '调整更改面板宽度' });
    fireEvent.keyDown(splitter, { key: 'ArrowLeft' });
    await waitFor(() => expect(JSON.parse(localStorage.getItem('reponook.preferences.v1')!).collapsedSections.working).toBe(true));
    expect(JSON.parse(localStorage.getItem('reponook.preferences.v1')!).rightWidth).toBeGreaterThan(360);
    vi.unstubAllGlobals();
  });

  it('browses slash-separated branches without checking out and offers different branch menus', async () => {
    const user = userEvent.setup(); const data = snapshot();
    data.branches.push({ name: 'feature/auth/login', remote: false, current: false, upstream: 'origin/feature/auth', hash: 'bbbbbbb' }, { name: 'origin/feature/auth', remote: true, current: false, upstream: '', hash: 'ccccccc' });
    data.remotes = [{ name: 'origin', url: 'https://example.invalid/repo.git', pushUrl: 'https://example.invalid/repo.git', fetchUrls: ['https://example.invalid/repo.git'], pushUrls: ['https://example.invalid/repo.git'] }];
    mocks.repository.mockResolvedValue(data);
    mocks.remoteBranches.mockResolvedValueOnce([{ remote: 'origin', name: 'feature/auth', hash: 'ccccccc' }]);
    mocks.operation.mockImplementationOnce(async () => {
      mocks.repository.mockResolvedValue({ ...data, branches: data.branches.filter((branch) => !branch.remote) });
      return { message: '已删除', stdout: '', stderr: '' };
    });
    render(<App />); await open(user);
    fireEvent.contextMenu(screen.getByRole('button', { name: '分支组 feature' }));
    expect(screen.queryByRole('menu')).toBeNull();
    await user.click(screen.getByRole('button', { name: '分支组 feature' }));
    expect(screen.queryByRole('button', { name: '本地分支 feature/auth/login' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '分支组 feature' }));
    const local = screen.getByRole('button', { name: '本地分支 feature/auth/login' });
    await user.click(local);
    await waitFor(() => expect(mocks.history).toHaveBeenCalledWith(path, 0, 'refs/heads/feature/auth/login', false));
    expect(mocks.branch).not.toHaveBeenCalled();
    expect(document.querySelector('.changes-branch')?.textContent).toContain('reponook-test');
    fireEvent.contextMenu(local, { clientX: 50, clientY: 100 });
    expect(screen.getByRole('menuitem', { name: '重命名' })).toBeDefined();
    expect(screen.queryByRole('menuitem', { name: '删除远程分支' })).toBeNull();
    fireEvent.pointerDown(document.body);
    await user.click(screen.getByRole('button', { name: /^远程分支 \d/ }));
    await waitFor(() => expect(mocks.remoteBranches).toHaveBeenCalledTimes(1));
    fireEvent.contextMenu(within(screen.getByRole('tree', { name: '远程分支树' })).getByRole('button', { name: '分支组 origin/feature' }));
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.contextMenu(screen.getByRole('button', { name: '远程分支 origin/feature/auth' }));
    const remove = screen.getByRole('menuitem', { name: '删除' });
    expect(screen.queryByRole('menuitem', { name: '重命名' })).toBeNull();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['签出', '新建本地分支', '删除']);
    await user.click(remove);
    await user.click(screen.getByRole('button', { name: '确定删除' }));
    await waitFor(() => expect(mocks.operation).toHaveBeenCalledWith(path, { kind: 'deleteRemoteBranch', name: 'origin/feature/auth' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '远程分支 origin/feature/auth' })).toBeNull());
    await waitFor(() => expect(mocks.remoteBranches).toHaveBeenCalledTimes(2));
  });

  it('ignores a late history response after selecting another branch', async () => {
    const user = userEvent.setup(); const data = snapshot();
    data.branches.push({ name: 'other', remote: false, current: false, upstream: '', hash: 'bbbbbbb' });
    let finish: (value: Repository['history']) => void = () => {};
    const pending = new Promise<Repository['history']>((resolve) => { finish = resolve; });
    mocks.repository.mockResolvedValue(data);
    mocks.history.mockImplementation((_path, _skip, revision) => revision === 'refs/heads/other' ? pending : Promise.resolve(data.history));
    render(<App />); await open(user);
    await user.click(screen.getByRole('button', { name: '本地分支 other' }));
    await user.click(screen.getByRole('button', { name: '本地分支 reponook-test' }));
    await waitFor(() => expect(document.querySelector('.history-row')?.textContent).toContain('initial commit'));
    finish({ commits: [{ ...data.history.commits[0], hash: 'bbbbbbbbbbbbbbb', subject: 'stale other history' }], hasMore: false });
    await waitFor(() => expect(screen.queryByText('stale other history')).toBeNull());
    expect(mocks.branch).not.toHaveBeenCalled();
  });

  it('suppresses the browser context menu and confirms the exact hard-reset target', async () => {
    const user = userEvent.setup(); render(<App />); await open(user);
    expect(fireEvent.contextMenu(document.body)).toBe(false);
    fireEvent.contextMenu(document.querySelector('.history-row')!, { clientX: 100, clientY: 120 });
    await user.click(screen.getByRole('menuitem', { name: '重置' }));
    expect(screen.getAllByRole('menuitem').filter((item) => item.textContent?.includes('--')).length).toBe(2);
    await user.click(screen.getByRole('menuitem', { name: '删除更改（--hard）' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('abcdef123456789');
    expect(mocks.operation).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: '确定重置' }));
    await waitFor(() => expect(mocks.operation).toHaveBeenCalledWith(path, { kind: 'reset', commit: 'abcdef123456789', mode: 'hard', expectedBranch: 'reponook-test', expectedHead: 'abcdef123456789' }));
  });

  it('keeps reset options unavailable while a Git operation is in progress', async () => {
    const user = userEvent.setup(); const data = snapshot(); data.operation = 'merge';
    mocks.repository.mockResolvedValue(data);
    render(<App />); await open(user);
    fireEvent.contextMenu(document.querySelector('.history-row')!);
    const reset = screen.getByRole('menuitem', { name: '重置' });
    expect((reset as HTMLButtonElement).disabled).toBe(true);
    await user.hover(reset.parentElement!);
    expect(screen.queryByRole('menuitem', { name: '删除更改（--hard）' })).toBeNull();
    expect(mocks.operation).not.toHaveBeenCalled();
  });

  it('limits reset and revert to current branch history, including when a commit is shared', async () => {
    const user = userEvent.setup(); const data = snapshot();
    const [head] = data.history.commits;
    const base = { ...head, hash: 'bbbbbbbbbbbbbbb', subject: 'shared base', refs: [] };
    const topic = { ...head, hash: 'ccccccccccccccc', subject: 'other branch commit', refs: ['topic'] };
    data.branches.push({ name: 'topic', current: false, remote: false, upstream: '', hash: 'ccccccc' });
    data.history.commits.push(base);
    mocks.repository.mockResolvedValue(data);
    mocks.history.mockImplementation(async (_path, _skip, revision) => revision === 'refs/heads/topic'
      ? { commits: [topic, base], hasMore: false } : data.history);
    mocks.currentBranchContainsCommit.mockImplementation(async (_path, _branch, _head, hash) => hash === base.hash);
    render(<App />); await open(user);
    const disabled = (name: string) => (screen.getByRole('menuitem', { name }) as HTMLButtonElement).disabled;
    await user.click(screen.getByRole('button', { name: '本地分支 topic' }));
    fireEvent.contextMenu(await screen.findByText(topic.subject));
    expect(disabled('重置')).toBe(true);
    expect(disabled('还原')).toBe(true);
    expect(disabled('挑拣')).toBe(false);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: '本地分支 reponook-test' }));
    fireEvent.contextMenu(await screen.findByText(base.subject));
    await waitFor(() => expect(disabled('重置')).toBe(false));
    expect(disabled('还原')).toBe(false);
    expect(mocks.currentBranchContainsCommit).toHaveBeenCalledWith(path, data.branch, data.head, base.hash);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: '本地分支 topic' }));
    fireEvent.contextMenu(await screen.findByText(base.subject));
    expect(disabled('重置')).toBe(true);
    expect(disabled('还原')).toBe(true);
    expect(mocks.currentBranchContainsCommit).toHaveBeenCalledTimes(1);
  });

  it('shows upstream counts beside the matching local branches only', async () => {
    const user = userEvent.setup(); const data = snapshot();
    Object.assign(data.branches[0], { upstream: 'origin/main', sync: { ahead: 4, behind: 2 } });
    data.branches.push(
      { name: 'topic', current: false, remote: false, upstream: 'origin/topic', hash: 'bbbbbbb', sync: { ahead: 0, behind: 1 } },
      { name: 'outgoing', current: false, remote: false, upstream: 'origin/outgoing', hash: 'ddddddd', sync: { ahead: 1, behind: 0 } },
      { name: 'synced', current: false, remote: false, upstream: 'origin/synced', hash: 'eeeeeee', sync: { ahead: 0, behind: 0 } },
      { name: 'no-upstream', current: false, remote: false, upstream: '', hash: 'ccccccc' },
    );
    mocks.repository.mockResolvedValue(data);
    render(<App />); await open(user);
    expect(within(screen.getByRole('button', { name: '本地分支 reponook-test' })).getByTitle('落后 2 个提交，领先 4 个提交')).toBeDefined();
    expect(within(screen.getByRole('button', { name: '本地分支 topic' })).getByTitle('落后 1 个提交，领先 0 个提交')).toBeDefined();
    expect(within(screen.getByRole('button', { name: '本地分支 outgoing' })).getByTitle('落后 0 个提交，领先 1 个提交')).toBeDefined();
    expect(screen.getByRole('button', { name: '本地分支 synced' }).textContent).toBe('synced');
    expect(within(screen.getByRole('button', { name: '本地分支 no-upstream' })).queryByTitle(/落后/)).toBeNull();
    expect(document.querySelector('.main-toolbar .sync-counter')).toBeNull();
  });

  it('creates a branch at the selected revision without repeating repository or revision metadata', async () => {
    const user = userEvent.setup();
    const data = snapshot();
    data.branches.push({ name: 'topic', current: false, remote: false, upstream: '', hash: 'bbbbbbb' });
    mocks.repository.mockResolvedValue(data);
    render(<App />); await open(user);
    fireEvent.contextMenu(screen.getByRole('button', { name: '本地分支 topic' }));
    await user.click(screen.getByRole('menuitem', { name: '基于此分支新建分支' }));
    const dialog = await screen.findByRole('dialog', { name: '新建分支' });
    expect(dialog.textContent).not.toContain(data.name);
    expect(dialog.textContent).not.toContain('bbbbbbb');
    await user.type(within(dialog).getByRole('textbox', { name: '分支名称' }), 'topic-next');
    await user.click(within(dialog).getByRole('button', { name: '确定新建' }));
    await waitFor(() => expect(mocks.operation).toHaveBeenCalledWith(path, { kind: 'createBranch', commit: 'bbbbbbb', name: 'topic-next', checkout: false }));
  });

  it.each([true, false])('confirms deletion using the branch merge status (%s)', async (merged) => {
    const user = userEvent.setup(); const data = snapshot();
    data.branches.push({ name: 'topic', current: false, remote: false, upstream: '', hash: 'bbbbbbb' });
    mocks.repository.mockResolvedValue(data);
    mocks.previewBranchDeletion.mockResolvedValue({ tip: 'bbbbbbbbbbbbbbb', merged });
    mocks.operation.mockImplementationOnce(async () => {
      mocks.repository.mockResolvedValue(snapshot());
      return { message: '已删除', stdout: '', stderr: '' };
    });
    render(<App />); await open(user);
    fireEvent.contextMenu(screen.getByRole('button', { name: '本地分支 reponook-test' }));
    expect((screen.getByRole('menuitem', { name: '删除' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('menuitem', { name: '推送' }).disabled).toBe(true);
    await user.keyboard('{Escape}');
    const topic = screen.getByRole('button', { name: '本地分支 topic' });
    await user.click(topic);
    await screen.findByRole('button', { name: /initial commit/ });
    fireEvent.contextMenu(topic);
    await user.click(screen.getByRole('menuitem', { name: '删除' }));
    const dialog = await screen.findByRole('dialog', { name: '删除本地分支' });
    expect(dialog.textContent).not.toContain(data.name);
    expect(dialog.textContent).toContain('topic');
    expect(dialog.textContent).toContain(merged ? '已合入当前分支' : '可能无法找回');
    expect(mocks.operation).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: '确定删除' }));
    expect(mocks.operation).toHaveBeenCalledWith(path, { kind: 'deleteLocalBranch', name: 'topic', expectedTip: 'bbbbbbbbbbbbbbb', allowUnmerged: !merged });
    await waitFor(() => expect(screen.queryByRole('button', { name: '本地分支 topic' })).toBeNull());
    expect(screen.getByRole('treeitem', { selected: true }).textContent).toContain('reponook-test');
    expect(mocks.history.mock.calls.map((args) => args[2])).toEqual(['refs/heads/reponook-test', 'refs/heads/topic', 'refs/heads/reponook-test']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('returns to the current branch after deleting the browsed branch, ignoring old pagination failures', async () => {
    const user = userEvent.setup(); const data = snapshot();
    data.branches.push({ name: 'topic', current: false, remote: false, upstream: '', hash: 'bbbbbbb' });
    mocks.repository.mockResolvedValue(data);
    let rejectPage: (reason: unknown) => void = () => {};
    mocks.history.mockImplementation(async (_path, skip, revision) => {
      if (revision !== 'refs/heads/topic') return data.history;
      if (skip === 0) return { ...data.history, hasMore: true };
      return new Promise<HistoryPage>((_, reject) => { rejectPage = reject; });
    });
    mocks.previewBranchDeletion.mockResolvedValue({ tip: 'bbbbbbb', merged: true });
    mocks.operation.mockImplementationOnce(async () => {
      mocks.repository.mockResolvedValue(snapshot());
      return { message: '已删除', stdout: '', stderr: '' };
    });
    render(<App />); await open(user);
    await user.click(screen.getByRole('button', { name: '本地分支 topic' }));
    await user.click(await screen.findByRole('button', { name: '加载更多提交' }));
    fireEvent.contextMenu(screen.getByRole('button', { name: '本地分支 topic' }));
    await user.click(screen.getByRole('menuitem', { name: '删除' }));
    await user.click(within(await screen.findByRole('dialog', { name: '删除本地分支' })).getByRole('button', { name: '确定删除' }));
    expect(mocks.operation).toHaveBeenCalledWith(path, { kind: 'deleteLocalBranch', name: 'topic', expectedTip: 'bbbbbbb', allowUnmerged: false });
    await waitFor(() => expect(screen.getByRole('treeitem', { selected: true }).textContent).toContain('reponook-test'));
    await act(async () => rejectPage({ message: '提交或分支已不存在，请刷新' }));
    expect(mocks.history.mock.calls.map((args) => [args[1], args[2]])).toEqual([
      [0, 'refs/heads/reponook-test'], [0, 'refs/heads/topic'], [1, 'refs/heads/topic'], [0, 'refs/heads/reponook-test'],
    ]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('compares a pair selected with Ctrl and displays the result', async () => {
    const user = userEvent.setup(); const data = snapshot(); data.files = [];
    data.history.commits[0].parents = ['bbbbbbbbbbbbbbb'];
    data.history.commits.push({ ...data.history.commits[0], hash: 'bbbbbbbbbbbbbbb', parents: [], subject: 'base commit', refs: [] });
    mocks.repository.mockResolvedValue(data); mocks.compare.mockResolvedValue({ path: 'compare', content: 'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\ndiff --git a/second.txt b/second.txt\n--- a/second.txt\n+++ b/second.txt\n@@ -1 +1 @@\n-before\n+after\n', binary: false, truncated: false });
    render(<App />); await user.click(screen.getByRole('button', { name: /打开本地仓库/ })); await screen.findByRole('button', { name: /base commit/ });
    const rows = document.querySelectorAll('.history-row');
    await user.click(rows[0]); await user.keyboard('{Control>}'); await user.click(rows[1]); await user.keyboard('{/Control}');
    fireEvent.contextMenu(rows[1]);
    await user.click(screen.getByRole('menuitem', { name: '比较提交' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确定比较' }));
    await waitFor(() => expect(mocks.compare).toHaveBeenCalledWith(path, 'bbbbbbbbbbbbbbb', 'abcdef123456789'));
    await screen.findByText('new');
    expect(mocks.repository).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('.diff-file')).toHaveLength(2);
    const second = screen.getByRole('region', { name: '文件差异 second.txt' });
    expect(within(second).getByLabelText('旧版本').textContent).toContain('before');
    expect(within(second).getByLabelText('新版本').textContent).toContain('after');
    expect(screen.queryByRole('button', { name: /暂存第/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: '关闭比较或储藏标签' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('tab', { name: '提交历史' }).getAttribute('aria-selected')).toBe('true');
  });

  it('enables squash for a selected HEAD suffix and submits its explicit range and message', async () => {
    const user = userEvent.setup(); const data = snapshot(); data.files = [];
    data.history.commits[0].parents = ['bbbbbbbbbbbbbbb'];
    data.history.commits.push({ ...data.history.commits[0], hash: 'bbbbbbbbbbbbbbb', parents: [], subject: 'base commit', refs: [] }); mocks.repository.mockResolvedValue(data);
    render(<App />); await user.click(screen.getByRole('button', { name: /打开本地仓库/ })); await screen.findByRole('button', { name: /base commit/ });
    const rows = document.querySelectorAll('.history-row'); await user.click(rows[0]); await user.keyboard('{Shift>}'); await user.click(rows[1]); await user.keyboard('{/Shift}');
    fireEvent.contextMenu(rows[0]); await user.click(screen.getByRole('menuitem', { name: 'Squash 提交' }));
    const input = screen.getByRole('textbox', { name: '合并后的提交信息' }); await user.clear(input); await user.type(input, 'squashed changes');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确定压缩' }));
    await waitFor(() => expect(mocks.operation).toHaveBeenCalledWith(path, { kind: 'squash', commits: ['abcdef123456789', 'bbbbbbbbbbbbbbb'], message: 'squashed changes', expectedBranch: 'reponook-test', expectedHead: 'abcdef123456789' }));
  });

  it('creates a stash including untracked files and keeps a failed pop visible', async () => {
    const user = userEvent.setup(); const data = snapshot(); data.stashes = [{ reference: 'stash@{0}', hash: 'ddddddddddddddd', message: 'stash test', date: '2026-11-15T08:00:00Z' }]; mocks.repository.mockResolvedValue(data);
    render(<App />); await open(user); await user.click(screen.getByRole('button', { name: '储藏更改' }));
    await user.type(screen.getByRole('textbox', { name: '储藏说明（可选）' }), 'save edits');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确定储藏' }));
    await waitFor(() => expect(mocks.operation).toHaveBeenCalledWith(path, { kind: 'stashCreate', message: 'save edits', includeUntracked: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    mocks.operation.mockRejectedValue({ message: '储藏冲突', details: 'conflict' });
    fireEvent.contextMenu(screen.getByRole('button', { name: 'stash test stash@{0}' }));
    await user.click(screen.getByRole('menuitem', { name: '弹出储藏' })); await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确定弹出' }));
    await screen.findByText('储藏冲突'); expect(screen.getByRole('button', { name: 'stash test stash@{0}' })).toBeDefined();
    expect(screen.getByRole('dialog')).toBeDefined();
  });
});
describe('background activation updates', () => {
  it('publishes changed files and the active diff before slow metadata, without reading hidden directories', async () => {
    const user = userEvent.setup();
    mocks.diff.mockResolvedValue({ path: 'notes.txt', content: '@@ -1 +1 @@\n-old\n+before activation\n', binary: false, truncated: false });
    render(<App />); await open(user);
    await user.click(screen.getByLabelText('更改文件').querySelector('.change-file')!);
    await screen.findByText('before activation');
    let finish!: (value: Repository) => void;
    mocks.repository.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const updated = { ...snapshot(), files: [...snapshot().files, { ...snapshot().files[0], path: 'external.txt' }] };
    mocks.changedFiles.mockResolvedValue(updated.files);
    mocks.diff.mockResolvedValue({ path: 'notes.txt', content: '@@ -1 +1 @@\n-old\n+after activation\n', binary: false, truncated: false });
    await refocusWindow();
    expect(await screen.findByText('after activation')).toBeTruthy();
    expect(screen.getByRole('button', { name: '暂存 external.txt' })).toBeTruthy();
    expect(mocks.changedFiles.mock.invocationCallOrder[0]).toBeLessThan(mocks.repository.mock.invocationCallOrder[1]);
    expect(mocks.diff.mock.invocationCallOrder[1]).toBeLessThan(mocks.repository.mock.invocationCallOrder[1]);
    expect(mocks.directoryChildren).not.toHaveBeenCalled();
    expect(mocks.directory).not.toHaveBeenCalled();
    expect(screen.queryByText('正在加载…')).toBeNull();
    await act(async () => finish(updated));
  });

  it('keeps history, diffs and staging usable during slow directory and remote reads', async () => {
    const user = userEvent.setup(); const data = withRemotes();
    mocks.repository.mockResolvedValue(data);
    let finishDirectory!: (value: DirectoryEntry[]) => void;
    let finishRemote!: (value: []) => void;
    mocks.directoryChildren.mockImplementationOnce(() => new Promise(resolve => { finishDirectory = resolve; }));
    mocks.remoteBranches.mockImplementationOnce(() => new Promise(resolve => { finishRemote = resolve; }));
    render(<App />); await open(user);
    await user.click(screen.getByRole('button', { name: '远程分支 0' }));
    await user.click(screen.getByRole('tab', { name: '目录' }));
    await waitFor(() => expect(mocks.directoryChildren).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.remoteBranches).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: '本地分支 reponook-test' }));
    expect(screen.getByRole('button', { name: /initial commit/ })).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: 'Git 变更' }));
    await user.click(screen.getByLabelText('更改文件').querySelector('.change-file')!);
    await waitFor(() => expect(mocks.diff).toHaveBeenCalled());
    await user.click(screen.getByRole('button', { name: '暂存 notes.txt' }));
    await waitFor(() => expect(mocks.stage).toHaveBeenCalledWith(path, ['notes.txt'], false, stageTask));
    await act(async () => { finishDirectory([]); finishRemote([]); });
  });

  it('retains cached remote branches during a failed background requery', async () => {
    const user = userEvent.setup(); const data = withRemotes(); data.remotes = [data.remotes[1]];
    mocks.repository.mockResolvedValue(data);
    mocks.remoteBranches.mockResolvedValue([{ remote: 'origin', name: 'cached', hash: 'abc' }]);
    render(<App />); await open(user);
    await user.click(screen.getByRole('button', { name: '远程分支 0' }));
    const row = await screen.findByRole('button', { name: '远程分支 origin/cached' });
    let fail!: (reason: unknown) => void;
    mocks.remoteBranches.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    await user.click(screen.getByRole('button', { name: '重新查询远程分支' }));
    await waitFor(() => expect(mocks.remoteBranches).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: '远程分支 origin/cached' })).toBe(row);
    await act(async () => fail({ message: 'offline' }));
    expect((await screen.findByRole('alert')).textContent).toContain('offline');
    expect(screen.getByRole('button', { name: '远程分支 origin/cached' })).toBe(row);
  });

  it('updates directory entries even when Git status is unchanged and keeps commit drafts', async () => {
    const user = userEvent.setup();
    mocks.directory.mockResolvedValue([directoryEntry('notes.txt')]);
    render(<App />); await open(user);
    await user.type(screen.getByRole('textbox', { name: '提交信息' }), 'keep my message');
    await user.click(screen.getByRole('tab', { name: '目录' }));
    const tree = screen.getByRole('tree', { name: '仓库目录树' });
    const row = await within(tree).findByText('notes.txt');
    mocks.directory.mockResolvedValue([directoryEntry('notes.txt'), directoryEntry('ignored.log', { ignored: true })]);
    await refocusWindow();
    await waitFor(() => expect(mocks.directoryChildren).toHaveBeenCalledTimes(2));
    expect((await within(tree).findByText('ignored.log')).nextElementSibling?.textContent).toBe('已忽略');
    await user.click(screen.getByRole('button', { name: '目录搜索设置' }));
    await user.click(screen.getByRole('checkbox', { name: '显示已忽略项' }));
    expect(within(tree).queryByText('ignored.log')).toBeNull();
    expect(within(tree).getByText('notes.txt')).toBe(row);
    expect((screen.getByLabelText('提交信息') as HTMLTextAreaElement).value).toBe('keep my message');
  });

  it('keeps edits made while a file update is pending and retains the draft on read failure', async () => {
    const user = userEvent.setup(); mocks.directory.mockResolvedValue([directoryEntry('notes.txt')]);
    render(<App />); await open(user); await user.click(screen.getByRole('tab', { name: '目录' }));
    await user.click(await within(screen.getByRole('tree', { name: '仓库目录树' })).findByText('notes.txt'));
    const editor = await screen.findByRole('textbox', { name: '编辑文件内容' });
    let finish!: (value: unknown) => void;
    mocks.readFile.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await refocusWindow();
    changeText(editor, 'my unsaved draft');
    await act(async () => finish({ path: 'notes.txt', content: 'external edit', binary: false, truncated: false }));
    expect(editorView(editor).state.doc.toString()).toBe('my unsaved draft');
    expect(screen.getByText(/文件已在外部变化/)).toBeTruthy();
    mocks.readFile.mockRejectedValueOnce({ message: 'file removed externally' });
    await refocusWindow();
    expect(screen.getByText(/file removed externally/)).toBeTruthy();
    expect(screen.getByRole('textbox', { name: '编辑文件内容' })).toBe(editor);
    expect(editorView(editor).state.doc.toString()).toBe('my unsaved draft');
    expect(mocks.saveFile).not.toHaveBeenCalled();
  });

  it('keeps an editable diff draft when the same modified file changes externally', async () => {
    const user = userEvent.setup();
    const initial = { path: 'notes.txt', content: '@@ -1 +1 @@\n-old\n+current\n', worktree: 'current\n', binary: false, truncated: false };
    mocks.diff.mockResolvedValue(initial);
    render(<App />); await open(user); await user.click(screen.getByLabelText('更改文件').querySelector('.change-file')!);
    const editor = await screen.findByRole('textbox', { name: '编辑当前内容' });
    const view = EditorView.findFromDOM(editor.closest<HTMLElement>('.cm-editor')!)!;
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'unsaved\n' } }));
    mocks.diff.mockResolvedValue({ ...initial, content: '@@ -1 +1 @@\n-old\n+external\n', worktree: 'external\n' });
    await refocusWindow();
    expect(screen.getByText(/文件已在外部变化/)).toBeTruthy();
    expect(screen.getByRole('textbox', { name: '编辑当前内容' })).toBe(editor);
    expect(view.state.doc.toString()).toBe('unsaved\n');
  });

  it('keeps loaded history, selection and scroll while a new HEAD is being read', async () => {
    const user = userEvent.setup(); const data = snapshot();
    const older = { ...data.history.commits[0], hash: 'older', subject: 'older commit' };
    mocks.history.mockImplementation(async (_path, skip) => ({ commits: [skip ? older : data.history.commits[0]], hasMore: !skip }));
    render(<App />); await open(user); await user.click(screen.getByRole('button', { name: '加载更多提交' }));
    const row = await screen.findByRole('button', { name: /older commit/ });
    await user.click(row);
    const list = document.querySelector('.history-list')!; list.scrollTop = 90;
    let finish!: (value: HistoryPage) => void;
    mocks.history.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    mocks.repository.mockResolvedValue({ ...data, head: 'new-head', branches: data.branches.map(branch => ({ ...branch, hash: 'new-head' })) });
    await refocusWindow();
    expect(screen.getByRole('button', { name: /older commit/ })).toBe(row);
    expect(screen.queryByText('正在加载…')).toBeNull();
    await act(async () => finish({ commits: [{ ...older, hash: 'new-head', subject: 'new commit' }, data.history.commits[0]], hasMore: true }));
    await screen.findByRole('button', { name: /new commit/ });
    expect(screen.getByRole('button', { name: /older commit/ })).toBe(row);
    expect(row.getAttribute('aria-pressed')).toBe('true');
    expect(list.scrollTop).toBe(90);
    mocks.history.mockRejectedValueOnce({ message: 'temporary history error' });
    await refocusWindow();
    expect(screen.getByRole('button', { name: /older commit/ })).toBe(row);
    expect(screen.getByText(/temporary history error/)).toBeTruthy();
  });

  it('coalesces activation requests while a repository read is in flight', async () => {
    const user = userEvent.setup(); render(<App />); await open(user);
    let finish!: (value: Repository) => void;
    mocks.repository.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await refocusWindow(); await refocusWindow(); await refocusWindow();
    expect(mocks.repository).toHaveBeenCalledTimes(2);
    await act(async () => finish(snapshot()));
    await waitFor(() => expect(mocks.repository).toHaveBeenCalledTimes(3));
  });

  it('defers activation checks until a Git operation completes', async () => {
    const user = userEvent.setup(); render(<App />); await open(user);
    let finish!: (value: unknown) => void;
    mocks.stage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await user.click(screen.getByRole('button', { name: '暂存 notes.txt' }));
    await refocusWindow(); await refocusWindow();
    expect(mocks.repository).toHaveBeenCalledTimes(1);
    await act(async () => finish({ message: 'staged', stdout: '', stderr: '' }));
    await waitFor(() => expect(mocks.repository).toHaveBeenCalledTimes(3));
  });

  it('defers activation checks until a terminal command finishes', async () => {
    const user = userEvent.setup(); render(<App />); await open(user);
    await user.click(screen.getByRole('button', { name: '命令行' }));
    await waitFor(() => expect(mocks.startTerminal).toHaveBeenCalledTimes(1));
    const receive = mocks.startTerminal.mock.calls[0][4];
    await act(async () => receive({ kind: 'ready', cwd: path }));
    await act(async () => receive({ kind: 'busy' }));
    await refocusWindow();
    expect(mocks.repository).toHaveBeenCalledTimes(1);
    await act(async () => receive({ kind: 'ready', cwd: path }));
    await waitFor(() => expect(mocks.repository).toHaveBeenCalledTimes(2));
  });

  it('defers an activation result if a Git operation started while the read was pending', async () => {
    const user = userEvent.setup(); render(<App />); await open(user);
    let finishRead!: (value: Repository) => void;
    let finishStage!: (value: unknown) => void;
    mocks.repository.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
    await refocusWindow();
    mocks.stage.mockImplementationOnce(() => new Promise(resolve => { finishStage = resolve; }));
    await user.click(screen.getByRole('button', { name: '暂存 notes.txt' }));
    await act(async () => finishRead({ ...snapshot(), branch: 'stale-branch' }));
    expect(screen.queryByText('stale-branch')).toBeNull();
    expect(mocks.repository).toHaveBeenCalledTimes(2);
    await act(async () => finishStage({ message: 'staged', stdout: '', stderr: '' }));
    await waitFor(() => expect(mocks.repository).toHaveBeenCalledTimes(4));
  });

  it('updates a clean conflict in place and protects subsequent manual edits', async () => {
    const user = userEvent.setup(); const data = snapshot(); data.operation = 'merge';
    data.files = [{ ...data.files[0], indexStatus: 'U', worktreeStatus: 'U', conflicted: true, untracked: false }];
    const conflict = { base: 'base', ours: 'ours', theirs: 'theirs', result: 'original', fingerprint: 'one' };
    mocks.repository.mockResolvedValue(data); mocks.conflict.mockResolvedValue(conflict);
    render(<App />); await open(user); await user.click(within(screen.getByLabelText('未合并文件')).getByText('notes.txt'));
    const editor = await screen.findByRole('textbox', { name: '合并结果' });
    const view = EditorView.findFromDOM(editor.closest<HTMLElement>('.cm-editor')!)!;
    mocks.conflict.mockResolvedValue({ ...conflict, result: 'external', fingerprint: 'two' });
    await refocusWindow();
    expect(screen.getByRole('textbox', { name: '合并结果' })).toBe(editor);
    await waitFor(() => expect(view.state.doc.toString()).toBe('external'));
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'manual' } }));
    mocks.conflict.mockResolvedValue({ ...conflict, result: 'another external edit', fingerprint: 'three' });
    await refocusWindow();
    expect(view.state.doc.toString()).toBe('manual');
    expect(screen.getByText(/冲突文件已在外部变化/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '接受合并' }).disabled).toBe(true);
  });

  it.each(['本地标签', '工作树管理', 'Reflog 恢复'])('updates the open %s list without closing its dialog', async title => {
    const user = userEvent.setup(); mocks.tags.mockResolvedValue([]); mocks.worktrees.mockResolvedValue([]); mocks.reflog.mockResolvedValue([]);
    render(<App />); await open(user); await user.click(screen.getByRole('button', { name: '仓库' }));
    await user.click(screen.getByRole('button', { name: title }));
    const dialog = await screen.findByRole('dialog', { name: title });
    mocks.tags.mockResolvedValue([{ name: 'external-tag', hash: 'abcdef1', commit: true }]);
    mocks.worktrees.mockResolvedValue([{ path: 'D:/external-tree', head: 'abcdef1', branch: 'external-branch', dirty: false }]);
    mocks.reflog.mockResolvedValue([{ hash: 'abcdef1', date: '2026-12-10', action: 'external-reflog', subject: 'external commit' }]);
    await refocusWindow();
    expect(screen.getByRole('dialog', { name: title })).toBe(dialog);
    await waitFor(() => expect(dialog.textContent).toContain(title === '本地标签' ? 'external-tag' : title === '工作树管理' ? 'D:/external-tree' : 'external-reflog'));
  });

  it('does not query remote servers on activation even when remote configuration changes', async () => {
    const user = userEvent.setup(); const data = snapshot();
    data.remotes = [{ name: 'origin', url: 'old', pushUrl: 'old', fetchUrls: ['old'], pushUrls: ['old'] }];
    mocks.repository.mockResolvedValue(data);
    render(<App />); await open(user); await user.click(screen.getByRole('button', { name: '远程分支 0' }));
    await waitFor(() => expect(mocks.remoteBranches).toHaveBeenCalledTimes(1));
    mocks.repository.mockResolvedValue({ ...data, remotes: [{ ...data.remotes[0], url: 'new', fetchUrls: ['new'] }] });
    await refocusWindow();
    expect(mocks.remoteBranches).toHaveBeenCalledTimes(1);
    expect(mocks.fetchRemoteBranch).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '重新查询远程分支' }).disabled).toBe(false);
  });

  it('updates file history search without clearing the query or showing the relationship graph', async () => {
    const user = userEvent.setup(); mocks.directory.mockResolvedValue([directoryEntry('notes.txt')]);
    mocks.searchHistory.mockResolvedValue(snapshot().history);
    render(<App />); await open(user); await user.click(screen.getByRole('tab', { name: '目录' }));
    fireEvent.contextMenu(await within(screen.getByRole('tree', { name: '仓库目录树' })).findByText('notes.txt'));
    await user.click(screen.getByRole('menuitem', { name: '查看历史记录' }));
    const search = screen.getByRole<HTMLInputElement>('textbox', { name: '搜索提交历史' });
    await user.type(search, 'initial');
    await screen.findByRole('button', { name: /initial commit/ });
    await waitFor(() => expect(mocks.searchHistory).toHaveBeenCalledTimes(1));
    mocks.searchHistory.mockResolvedValue({ commits: [{ ...snapshot().history.commits[0], hash: 'new', subject: 'initial update' }], hasMore: false });
    await refocusWindow();
    await screen.findByRole('button', { name: /initial update/ });
    expect(search.value).toBe('initial');
    expect(mocks.searchHistory).toHaveBeenLastCalledWith(path, expect.objectContaining({ query: 'initial', file: { path: 'notes.txt', directory: false } }));
    expect(screen.queryByText('关系图')).toBeNull();
  });

  it('keeps the current worktree creation form while updating its list', async () => {
    const user = userEvent.setup(); mocks.worktrees.mockResolvedValue([]);
    render(<App />); await open(user); await user.click(screen.getByRole('button', { name: '仓库' }));
    await user.click(screen.getByRole('button', { name: '工作树管理' }));
    await user.click(screen.getByRole('button', { name: '从当前 HEAD 新建' }));
    const name = screen.getByRole<HTMLInputElement>('textbox', { name: '新分支名称' });
    const directory = screen.getByRole<HTMLInputElement>('textbox', { name: '工作树目录' });
    await user.type(name, 'draft-branch'); await user.type(directory, 'D:/draft-tree');
    await refocusWindow();
    expect(screen.getByRole('textbox', { name: '新分支名称' })).toBe(name);
    expect(name.value).toBe('draft-branch'); expect(directory.value).toBe('D:/draft-tree');
  });
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /打开本地仓库/ }));
  await screen.findByRole('button', { name: '暂存 notes.txt' });
  await screen.findByRole('button', { name: /initial commit/ });
}

describe('audit fixes through the workbench', () => {
  it('accepts a manually edited merge and retries staging from the saved snapshot', async () => {
    const user = userEvent.setup(); const data = snapshot();
    data.operation = 'merge';
    data.files = [{ ...data.files[0], indexStatus: 'U', worktreeStatus: 'U', conflicted: true, untracked: false }];
    const conflict = { base: 'base', ours: 'local', theirs: 'incoming', result: 'merged draft', fingerprint: 'before' };
    mocks.repository.mockResolvedValue(data);
    mocks.conflict.mockResolvedValue(conflict);
    mocks.saveConflict.mockResolvedValue({ ...conflict, result: 'incoming', fingerprint: 'saved' });
    mocks.stageConflict.mockRejectedValueOnce({ message: '暂存失败', details: '' }).mockImplementation(async () => {
      mocks.repository.mockResolvedValue({ ...data, files: [{ ...data.files[0], conflicted: false, staged: true }] });
      return { message: '已暂存', stdout: '', stderr: '' };
    });
    render(<App />); await open(user);
    await user.click(within(screen.getByLabelText('未合并文件')).getByText('notes.txt'));
    const input = await screen.findByRole('textbox', { name: '合并结果' });
    const editor = EditorView.findFromDOM(input.closest<HTMLElement>('.cm-editor')!)!;
    act(() => editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: 'incoming' } }));
    const accept = screen.getByRole('button', { name: '接受合并' }) as HTMLButtonElement;
    await user.click(accept);
    expect((await screen.findByRole('alert')).textContent).toContain('暂存失败');
    await waitFor(() => expect(accept.disabled).toBe(false));
    expect(mocks.saveConflict).toHaveBeenCalledWith(path, 'notes.txt', 'before', 'incoming');
    expect(editor.state.doc.toString()).toBe('incoming');
    await user.click(accept);
    await waitFor(() => expect(mocks.stageConflict).toHaveBeenCalledTimes(2));
    expect(mocks.stageConflict).toHaveBeenLastCalledWith(path, 'notes.txt', 'saved');
    expect(mocks.saveConflict).toHaveBeenCalledTimes(1);
    await waitFor(() => expect((screen.getByRole('button', { name: '继续操作' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it.each([false, true])('searches history, browses a tag and returns to the checked-out revision (detached: %s)', async (detached) => {
    const user = userEvent.setup(); const data = snapshot();
    if (detached) {
      data.detached = true; data.branch = 'HEAD @ abcdef1';
      data.branches = data.branches.map((branch) => ({ ...branch, current: false }));
    }
    const revision = detached ? 'HEAD' : 'refs/heads/reponook-test';
    mocks.repository.mockResolvedValue(data);
    mocks.tags.mockResolvedValue([{ name: 'v1.0', hash: '1234567', commit: true }]);
    mocks.searchHistory.mockResolvedValue({ commits: [{ ...data.history.commits[0], subject: 'Older commit', hash: '123456789abc' }], hasMore: false });
    render(<App />); await open(user);
    await user.type(screen.getByRole('textbox', { name: '搜索提交历史' }), 'older');
    await screen.findByRole('button', { name: /Older commit/ });
    expect(mocks.searchHistory).toHaveBeenCalledWith(path, expect.objectContaining({ query: 'older', skip: 0, revision }));
    await user.click(screen.getByRole('button', { name: '仓库' }));
    await user.click(screen.getByRole('button', { name: '本地标签' }));
    await user.click(await screen.findByRole('button', { name: /v1.0/ }));
    await waitFor(() => expect(mocks.history).toHaveBeenCalledWith(path, 0, 'refs/tags/v1.0', false));
    await user.click(screen.getByRole('button', { name: '视图' }));
    await user.click(screen.getByRole('button', { name: detached ? '查看当前 HEAD 历史' : '查看当前分支历史' }));
    await waitFor(() => expect(mocks.history).toHaveBeenLastCalledWith(path, 0, revision, false));
    expect(screen.getByRole('tab', { name: '提交历史' }).getAttribute('aria-selected')).toBe('true');
    expect(mocks.checkoutBranch).not.toHaveBeenCalled();
  });

  it('persists font and Git preferences through the settings dialog', async () => {
    const user = userEvent.setup();
    mocks.saveSettings.mockImplementation(async (value) => value);
    render(<App />);
    await user.click(screen.getByRole('button', { name: '文件' }));
    await user.click(screen.getByRole('button', { name: '设置' }));
    await user.type(screen.getByRole('textbox', { name: '默认提交者姓名' }), 'New Author');
    await user.selectOptions(screen.getByRole('combobox', { name: '界面和命令行字号' }), '15');
    await user.click(screen.getByRole('button', { name: '确定保存' }));
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--ui-font-size')).toBe('15px'));
    expect(mocks.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ userName: 'New Author' }));
    expect(JSON.parse(localStorage.getItem('reponook.preferences.v1')!).fontSize).toBe(15);
  });
});

describe('change review and repository isolation', () => {
  it('shows large file staging progress and cancels the active task without dropping the selection', async () => {
    const user = userEvent.setup();
    let reject!: (error: Error) => void;
    mocks.stage.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    mocks.cancelGitTask.mockResolvedValue(undefined);
    render(<App />); await open(user);
    await user.click(screen.getByRole('button', { name: '暂存所有更改' }));
    expect(screen.queryByRole('button', { name: '取消 Git 任务' })).toBeNull();
    const task = mocks.stage.mock.lastCall![3];
    const status = within(screen.getByRole('contentinfo'));
    act(() => task.onOutput('暂存大文件 1/2 · 2112 MiB · sample.zip\n'));
    expect(status.getByText(/2112 MiB · sample.zip/)).toBeTruthy();
    expect(status.getByText(/\d+ 秒/)).toBeTruthy();
    await user.click(status.getByRole('button', { name: '取消 Git 任务' }));
    expect(mocks.cancelGitTask).toHaveBeenCalledWith(task.id);
    expect(status.getByRole<HTMLButtonElement>('button', { name: '正在取消…' }).disabled).toBe(true);
    await act(async () => reject(new Error('已取消暂存')));
    expect(status.queryByText(/sample.zip/)).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '暂存 notes.txt' }).disabled).toBe(false);
  });

  it('applies folder menus to all descendants in the chosen group, including compact and collapsed folders', async () => {
    const user = userEvent.setup(); const data = snapshot();
    const fresh = data.files[0];
    const renamed = { ...fresh, path: 'src/app/name.txt', originalPath: 'old.txt', indexStatus: 'R', worktreeStatus: 'M', untracked: false, staged: true, unstaged: true };
    const nested = { ...fresh, path: 'src/app/deep/new [1].txt' };
    const stagedOnly = { ...fresh, path: 'src/app/index.txt', indexStatus: 'A', worktreeStatus: ' ', untracked: false, staged: true };
    const sibling = { ...fresh, path: 'src-other/outside.txt' };
    data.files = [renamed, nested, stagedOnly, sibling];
    mocks.repository.mockResolvedValue(data);
    render(<App />); await user.click(screen.getByRole('button', { name: /打开本地仓库/ }));
    const working = await screen.findByRole('tree', { name: '更改目录树' });
    const staged = screen.getByRole('tree', { name: '暂存目录树' });
    const folder = within(working).getByRole('button', { name: '文件夹 src/app' });
    await user.click(within(working).getByTitle(sibling.path));
    await user.click(folder);
    fireEvent.contextMenu(folder);
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['复制', '暂存', '储藏', '撤销更改']);
    await user.click(screen.getByRole('menuitem', { name: '复制' }));
    await user.click(screen.getByRole('menuitem', { name: '相对路径' }));
    expect(await navigator.clipboard.readText()).toBe('src\\app\\name.txt\r\nsrc\\app\\deep\\new [1].txt');
    fireEvent.contextMenu(folder);
    await user.click(screen.getByRole('menuitem', { name: '暂存' }));
    expect(mocks.stage).toHaveBeenCalledWith(path, [renamed.path, nested.path], false, stageTask);
    await waitFor(() => expect(within(working).getByTitle(sibling.path).hasAttribute('disabled')).toBe(false));
    fireEvent.contextMenu(folder);
    await user.click(screen.getByRole('menuitem', { name: '撤销更改' }));
    expect(mocks.previewDiscard).toHaveBeenCalledWith(path, [renamed.path, nested.path]);
    const dialog = await screen.findByRole('dialog', { name: '撤销所选更改' });
    expect(within(dialog).getByRole('paragraph').textContent).toBe('是否确实要撤消对这些2项的挂起的更改?');
    expect(dialog.textContent).not.toContain(sibling.path);
    expect(mocks.discard).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: '确定撤销' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.contextMenu(within(staged).getByRole('button', { name: `文件夹 ${path}` }));
    expect(screen.queryByRole('menuitem', { name: '撤销更改' })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: '取消暂存' }));
    expect(mocks.stage).toHaveBeenCalledWith(path, [renamed.path, renamed.originalPath, stagedOnly.path], true);
  });

  it('keeps similarly named sibling folders and unmerged files out of the working directory batch', async () => {
    const user = userEvent.setup(); const data = snapshot();
    const fresh = data.files[0];
    const conflict = { ...fresh, path: 'src/conflict.txt', untracked: false, conflicted: true, indexStatus: 'U', worktreeStatus: 'U' };
    data.files.push(conflict, { ...fresh, path: 'src/new.txt' }, { ...fresh, path: 'src-other/outside.txt' });
    mocks.repository.mockResolvedValue(data);
    render(<App />); await open(user);
    const unmerged = screen.getByRole('tree', { name: '未合并目录树' });
    expect(within(unmerged).getByTitle(conflict.path)).toBeDefined();
    fireEvent.contextMenu(within(unmerged).getByRole('button', { name: '文件夹 src' }));
    expect(screen.getByRole<HTMLButtonElement>('menuitem', { name: '撤销更改' }).disabled).toBe(true);
    const working = screen.getByRole('tree', { name: '更改目录树' });
    expect(within(working).queryByTitle(conflict.path)).toBeNull();
    fireEvent.contextMenu(within(working).getByRole('button', { name: '文件夹 src' }));
    expect(screen.getByRole<HTMLButtonElement>('menuitem', { name: '撤销更改' }).disabled).toBe(false);
    await user.click(screen.getByRole('menuitem', { name: '暂存' }));
    expect(mocks.stage).toHaveBeenCalledWith(path, ['src/new.txt'], false, stageTask);
  });

  it('disables open and history for multiple changes and re-enables them on an unselected tracked file', async () => {
    const user = userEvent.setup(); const data = snapshot();
    data.files = ['notes.txt', 'second.txt', 'third.txt'].map(path => ({
      ...data.files[0], path, untracked: false, unstaged: true, indexStatus: ' ', worktreeStatus: 'M',
    }));
    mocks.repository.mockResolvedValue(data);
    render(<App />); await open(user);
    const tree = within(screen.getByRole('tree', { name: '更改目录树' }));
    await user.click(tree.getByText('notes.txt'));
    await user.keyboard('{Control>}'); await user.click(tree.getByText('second.txt')); await user.keyboard('{/Control}');
    fireEvent.contextMenu(tree.getByText('notes.txt'));
    for (const name of ['打开', '打开方式', '查看历史记录']) {
      const item = screen.getByRole<HTMLButtonElement>('menuitem', { name });
      expect(item.disabled).toBe(true);
      await user.click(item);
    }
    expect(mocks.readFile).not.toHaveBeenCalled();
    expect(mocks.fileHistory).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    fireEvent.contextMenu(tree.getByText('third.txt'));
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['打开', '打开方式', '复制', '查看历史记录', '暂存', '储藏', '撤销更改']);
    for (const name of ['打开', '打开方式', '查看历史记录']) {
      expect(screen.getByRole<HTMLButtonElement>('menuitem', { name }).disabled).toBe(false);
    }
  });

  it('stages Ctrl selections and a Shift range from the file context menu', async () => {
    const user = userEvent.setup(); const data = snapshot();
    data.files.push(...['second.txt', 'third.txt'].map((name) => ({ ...data.files[0], path: name })));
    mocks.repository.mockResolvedValue(data);
    render(<App />); await open(user);
    const rows = () => [...screen.getByLabelText('更改文件').querySelectorAll<HTMLButtonElement>('.change-file')];
    await user.click(rows()[0]); await user.keyboard('{Control>}'); await user.click(rows()[2]); await user.keyboard('{/Control}');
    fireEvent.contextMenu(rows()[2]);
    await user.click(screen.getByRole('menuitem', { name: '暂存' }));
    await waitFor(() => expect(mocks.stage).toHaveBeenCalledWith(path, ['notes.txt', 'third.txt'], false, stageTask));
    await waitFor(() => expect(rows()[0].disabled).toBe(false));
    await user.click(rows()[0]); await user.keyboard('{Shift>}'); await user.click(rows()[2]); await user.keyboard('{/Shift}');
    fireEvent.contextMenu(rows()[1]);
    await user.click(screen.getByRole('menuitem', { name: '暂存' }));
    await waitFor(() => expect(mocks.stage).toHaveBeenLastCalledWith(path, ['notes.txt', 'second.txt', 'third.txt'], false, stageTask));
  });

  it('keeps the discard title, puts only the question in the body and offers no snapshot actions', async () => {
    const user = userEvent.setup();
    render(<App />); await open(user);
    fireEvent.contextMenu(within(screen.getByRole('tree', { name: '更改目录树' })).getByText('notes.txt'));
    expect(screen.queryByRole('menuitem', { name: /快照/ })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: '撤销更改' }));
    const dialog = await screen.findByRole('dialog', { name: '撤销所选更改' });
    expect(within(dialog).getByRole('heading').textContent).toBe('撤销所选更改');
    expect(within(dialog).getByRole('paragraph').textContent).toBe('是否确实要撤消对这些1项的挂起的更改?');
    expect(dialog.textContent).toBe('撤销所选更改是否确实要撤消对这些1项的挂起的更改?取消确定撤销');
    expect(mocks.discard).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: '确定撤销' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.discard).toHaveBeenCalledWith(path, [{ path: 'notes.txt', untracked: true, fingerprint: 'snapshot' }]);
    await user.click(screen.getByRole('button', { name: '仓库' }));
    expect(screen.getByRole('button', { name: /刷新仓库/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /快照/ })).toBeNull();
  });

  it('confirms batch discard, cancels safely and retains the dialog on stale selection failure', async () => {
    const user = userEvent.setup(); const data = snapshot(); data.files.push({ ...data.files[0], path: 'second.txt' });
    mocks.repository.mockResolvedValue(data); render(<App />); await open(user);
    const rows = [...screen.getByLabelText('更改文件').querySelectorAll<HTMLButtonElement>('.change-file')];
    await user.click(rows[0]); await user.keyboard('{Shift>}'); await user.click(rows[1]); await user.keyboard('{/Shift}');
    fireEvent.contextMenu(rows[0]); await user.click(screen.getByRole('menuitem', { name: '撤销更改' }));
    const dialog = await screen.findByRole('dialog', { name: '撤销所选更改' });
    expect(dialog.textContent).toBe('撤销所选更改是否确实要撤消对这些2项的挂起的更改?取消确定撤销');
    expect(mocks.discard).not.toHaveBeenCalled();
    await waitFor(() => expect((within(dialog).getByRole('button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(false));
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(mocks.discard).not.toHaveBeenCalled();
    fireEvent.contextMenu(rows[0]); await user.click(screen.getByRole('menuitem', { name: '撤销更改' }));
    expect(mocks.repository).toHaveBeenCalledTimes(1);
    mocks.discard.mockRejectedValueOnce({ message: '文件或暂存版本已变化，请重新确认撤销' });
    await user.click(await screen.findByRole('button', { name: '确定撤销' }));
    expect((await screen.findByRole('alert')).textContent).toContain('已变化');
    expect(mocks.discard).toHaveBeenCalledWith(path, [
      { path: 'notes.txt', untracked: true, fingerprint: 'snapshot' }, { path: 'second.txt', untracked: true, fingerprint: 'snapshot' },
    ]);
  });

  it('stages one of two hunks and shows the file in both comparisons', async () => {
    const user = userEvent.setup();
    const content = '@@ -1,3 +1,3 @@\n-old\n+first\n unchanged\n-last\n+second\n';
    const diff = { path: 'notes.txt', content, binary: false, truncated: false };
    mocks.diff.mockResolvedValue(diff);
    mocks.applyDiffHunk.mockImplementation(async () => {
      const repo = snapshot(true);
      repo.files[0] = { ...repo.files[0], indexStatus: 'M', worktreeStatus: 'M', unstaged: true };
      mocks.repository.mockResolvedValue(repo);
      mocks.diff.mockImplementation(async (_path, selection) => ({ ...diff,
        content: selection.staged ? '@@ -1,2 +1,2 @@\n old\n-last\n+second\n' : '@@ -1,2 +1,2 @@\n-old\n+first\n second\n',
      }));
      return { message: '已暂存所选变更块', stdout: '', stderr: '' };
    });
    render(<App />); await open(user);
    await user.click(screen.getByLabelText('更改文件').querySelector('.change-file')!);
    const stage = await screen.findByRole('button', { name: '暂存第 2 个变更块' });
    fireEvent.click(stage);
    await waitFor(() => expect(mocks.applyDiffHunk).toHaveBeenCalledWith(path, 'notes.txt', content, 1, 'stage'));
    expect(mocks.stage).not.toHaveBeenCalled();
    const second = await within(screen.getByLabelText('旧版本')).findByText('second');
    expect(second).toBeTruthy();
    expect(mocks.diff).toHaveBeenCalledTimes(2);
    expect(within(screen.getByRole('tree', { name: '更改目录树' })).getByText('notes.txt')).toBeTruthy();
    await user.click(await within(await screen.findByRole('tree', { name: '暂存目录树' })).findByText('notes.txt'));
    expect(await within(screen.getByLabelText('旧版本')).findByText('last')).toBeTruthy();
    expect(within(screen.getByLabelText('新版本')).getByText('second')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: '文件差异' })).queryByRole('button', { name: /暂存第|撤销第/ })).toBeNull();
    expect(screen.queryByRole('textbox', { name: '编辑当前内容' })).toBeNull();
    expect(screen.getAllByRole('tab', { name: 'notes.txt' })).toHaveLength(2);
    await user.click(screen.getAllByRole('button', { name: '关闭差异标签' })[1]);
    expect(screen.getByRole('tab', { name: 'notes.txt' }).getAttribute('aria-selected')).toBe('true');
    await user.click(screen.getByRole('button', { name: '关闭差异标签' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('tab', { name: 'notes.txt' })).toBeNull();
    expect(screen.getByRole('tab', { name: '提交历史' }).getAttribute('aria-selected')).toBe('true');
  });

  it('edits from the staged comparison without unstaging or changing the index', async () => {
    const user = userEvent.setup(); const data = snapshot(true);
    mocks.repository.mockResolvedValue(data);
    mocks.diff.mockResolvedValue({ path: 'notes.txt', content: '@@ -1 +1 @@\n-old\n+staged\n', worktree: 'staged\n', binary: false, truncated: false });
    render(<App />); await user.click(screen.getByRole('button', { name: /打开本地仓库/ }));
    await user.click(await within(await screen.findByRole('tree', { name: '暂存目录树' })).findByText('notes.txt'));
    const editor = await screen.findByRole('textbox', { name: '编辑当前内容' });
    const comparison = screen.getByRole('region', { name: '文件差异' });
    expect(within(comparison).queryByRole('button', { name: /暂存第|撤销第/ })).toBeNull();
    expect(screen.getByRole('button', { name: '取消暂存 notes.txt' })).toBeTruthy();
    const view = EditorView.findFromDOM(editor.closest<HTMLElement>('.cm-editor')!)!;
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'edited\n' } }));
    mocks.diff.mockResolvedValue({ path: 'notes.txt', content: '@@ -1 +1 @@\n-old\n+staged\n', worktree: 'edited\n', binary: false, truncated: false });
    await user.keyboard('{Control>}s{/Control}');
    await waitFor(() => expect(mocks.saveFile).toHaveBeenCalledWith(path, 'notes.txt', 'staged\n', 'edited\n'));
    expect(mocks.stage).not.toHaveBeenCalled();
    expect(mocks.applyDiffHunk).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: '编辑工作区文件' }));
    expect(await screen.findByRole('textbox', { name: '编辑文件内容' })).toBeTruthy();
    expect(mocks.readFile).toHaveBeenCalledWith(path, 'notes.txt');
  });

  it('scopes stash lists, detail tabs, prompts and collapse state to each repository', async () => {
    const user = userEvent.setup(); const first = snapshot(); const otherPath = 'D:/other'; const second = snapshot(false, otherPath);
    first.stashes = [{ reference: 'stash@{0}', hash: 'aaaaaaaaaaaaaaa', message: 'first stash', date: '' }];
    second.stashes = [{ reference: 'stash@{0}', hash: 'bbbbbbbbbbbbbbb', message: 'second stash', date: '' }];
    mocks.repository.mockImplementation(async (target: string) => target === path ? first : second);
    mocks.stashDiff.mockResolvedValue({ path: 'stash', content: 'diff --git a/one.txt b/one.txt\n--- a/one.txt\n+++ b/one.txt\n@@ -1 +1 @@\n-a\n+b\n', binary: false, truncated: false });
    render(<App />); await open(user);
    await user.click(screen.getByRole('button', { name: 'first stash stash@{0}' }));
    await screen.findByRole('tab', { name: 'stash@{0} · first stash' });
    expect(mocks.repository).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: '关闭比较或储藏标签' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'first stash stash@{0}' }));
    await screen.findByRole('tab', { name: 'stash@{0} · first stash' });
    expect(mocks.repository).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: '储藏 1' }));
    mocks.chooseDirectory.mockResolvedValue(otherPath);
    await user.keyboard('{Control>}o{/Control}');
    await screen.findByRole('button', { name: 'second stash stash@{0}' });
    expect(screen.queryByRole('tab', { name: /first stash/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'first stash stash@{0}' })).toBeNull();
    fireEvent.contextMenu(screen.getByRole('button', { name: 'second stash stash@{0}' }));
    await user.click(screen.getByRole('menuitem', { name: '删除储藏' }));
    expect(screen.getByRole('dialog').textContent).toContain('second stash');
    expect(screen.getByRole('dialog').textContent).not.toContain('cloned-project');
    expect(mocks.operation).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确定删除' }));
    await waitFor(() => expect(mocks.operation).toHaveBeenCalledWith(otherPath, { kind: 'stashDrop', hash: 'bbbbbbbbbbbbbbb' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    mocks.chooseDirectory.mockResolvedValue(path);
    await user.keyboard('{Control>}o{/Control}');
    await waitFor(() => expect(screen.getByRole('button', { name: '储藏 1' }).getAttribute('aria-expanded')).toBe('false'));
  });
});

describe('core workbench flow', () => {
  it('stages a real selection and preserves the commit message when the backend rejects a commit', async () => {
    const user = userEvent.setup();
    let staged = false;
    mocks.repository.mockImplementation(async () => snapshot(staged));
    mocks.stage.mockImplementation(async () => { staged = true; return { message: '暂存文件', stdout: '', stderr: '' }; });
    mocks.commit.mockRejectedValue({ message: 'Git 身份未设置', details: 'Please tell me who you are.' });
    render(<App />);
    await open(user);
    await user.click(screen.getByRole('button', { name: '暂存 notes.txt' }));
    await screen.findByRole('button', { name: '取消暂存 notes.txt' });
    expect(mocks.stage).toHaveBeenCalledWith(path, ['notes.txt'], false, stageTask);
    await user.type(screen.getByRole('textbox', { name: '提交信息' }), 'feat: keep my draft');
    await user.click(screen.getByRole('button', { name: '提交暂存更改' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Git 身份未设置'));
    expect((screen.getByRole('textbox', { name: '提交信息' }) as HTMLTextAreaElement).value).toBe('feat: keep my draft');
  });

  it('clears the draft after a successful commit and refreshes the worktree', async () => {
    const user = userEvent.setup();
    let committed = false;
    mocks.repository.mockImplementation(async () => ({ ...snapshot(true), files: committed ? [] : snapshot(true).files }));
    mocks.commit.mockImplementation(async () => { committed = true; return { message: '提交更改', stdout: '[reponook-test] committed', stderr: '' }; });
    render(<App />);
    await user.click(screen.getByRole('button', { name: /打开本地仓库/ }));
    await screen.findByRole('button', { name: '取消暂存 notes.txt' });
    await user.type(screen.getByRole('textbox', { name: '提交信息' }), 'feat: committed');
    await user.click(screen.getByRole('button', { name: '提交暂存更改' }));
    await screen.findByText('0 个更改');
    expect(screen.queryByText('工作区干净')).toBeNull();
    expect(screen.queryByText('没有待提交的更改')).toBeNull();
    expect(screen.queryByTitle('仓库提交偏好')).toBeNull();
    expect(screen.queryByTitle('插入提交模板')).toBeNull();
    expect(screen.queryByTitle('分开编辑标题与正文')).toBeNull();
    expect(screen.queryByLabelText('最近提交信息')).toBeNull();
    expect((screen.getByRole('textbox', { name: '提交信息' }) as HTMLTextAreaElement).value).toBe('');
    expect(mocks.commit).toHaveBeenCalledWith(path, 'feat: committed', false, null, expect.objectContaining({ id: expect.any(String) }));
  });

  it('keeps the newly cloned repository active after the operation finishes', async () => {
    const user = userEvent.setup();
    const clonePath = 'D:/Code/cloned-project';
    mocks.repository.mockImplementation(async (target: string) => snapshot(false, target));
    mocks.clone.mockResolvedValue({ message: '克隆仓库', stdout: '', stderr: '' });
    render(<App />);
    await open(user);
    await user.click(screen.getByRole('button', { name: '文件' }));
    await user.click(screen.getByRole('button', { name: '克隆仓库' }));
    fireEvent.change(screen.getByRole('textbox', { name: '远程地址' }), { target: { value: 'https://example.invalid/repo.git' } });
    fireEvent.change(screen.getByRole('textbox', { name: '仓库目录' }), { target: { value: clonePath } });
    await user.click(screen.getByRole('button', { name: '确定克隆' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.querySelector('.repository-selector')?.textContent).toBe('cloned-project'));
    expect(mocks.repository.mock.calls.at(-1)?.[0]).toBe(clonePath);
  });
});

function withRemotes(): Repository {
  return { ...snapshot(), remotes: ['first', 'origin'].map((name) => {
    const url = `https://example.invalid/${name}.git`;
    return { name, url, pushUrl: url, fetchUrls: [url], pushUrls: [url] };
  }) };
}

describe('remotes, credentials and recent repositories', () => {
  it('sends each branch menu sync only for its own row and disables unavailable actions', async () => {
    const user = userEvent.setup();
    const data = withRemotes();
    const upstream = { upstream: 'origin/main', upstreamRef: 'refs/remotes/origin/main', upstreamRemote: 'origin' };
    data.branches.push({ name: 'feature/topic', remote: false, current: false, hash: 'bbbbbbb', ...upstream });
    data.branches.push({ name: 'occupied', remote: false, current: false, checkedOut: true, hash: 'ccccccc', ...upstream });
    mocks.repository.mockResolvedValue(data);
    render(<App />); await open(user);
    const item = (name: string) => screen.getByRole<HTMLButtonElement>('menuitem', { name });
    fireEvent.contextMenu(screen.getByRole('button', { name: '本地分支 reponook-test' }));
    expect(item('拉取').disabled).toBe(true);
    expect(item('提取').disabled).toBe(true);
    await user.keyboard('{Escape}');
    fireEvent.contextMenu(screen.getByRole('button', { name: '本地分支 occupied' }));
    expect(item('拉取').disabled).toBe(true);
    expect(item('提取').disabled).toBe(false);
    expect(item('删除').disabled).toBe(true);
    await user.keyboard('{Escape}');
    const target = screen.getByRole('combobox', { name: '推送目标' });
    await user.selectOptions(target, 'origin');
    const topic = screen.getByRole('button', { name: '本地分支 feature/topic' });
    for (const [label, op, remote] of [['推送', 'push', 'origin'], ['拉取', 'pull', null], ['提取', 'fetch', null]] as const) {
      fireEvent.contextMenu(topic);
      expect(item(label).disabled).toBe(false);
      await user.click(item(label));
      expect(mocks.sync).toHaveBeenLastCalledWith(path, op, remote, expect.any(Object), 'feature/topic');
      await waitFor(() => expect((target as HTMLSelectElement).disabled).toBe(false));
    }
    expect(mocks.branch).not.toHaveBeenCalled();
    expect(screen.getByRole('treeitem', { selected: true }).textContent).toContain('reponook-test');
  });

  it('restores only the current branch history and expands its branch path', async () => {
    const data = snapshot();
    data.branch = 'release/stable';
    data.branches[0].name = data.branch;
    data.branches.push({ name: 'topic', remote: false, current: false, hash: 'bbbbbbb', upstream: '' });
    localStorage.setItem('reponook.preferences.v1', JSON.stringify({ lastRepositoryPath: path,
      collapsedSections: { local: true }, collapsedBranches: { [`${path}:local:release`]: true } }));
    mocks.repository.mockResolvedValue(data);
    render(<App />);
    await screen.findByRole('button', { name: /initial commit/ });
    const selected = screen.getByRole('treeitem', { selected: true });
    expect(within(selected).getByRole('button', { name: '本地分支 release/stable' })).toBeDefined();
    expect(mocks.history).toHaveBeenCalledExactlyOnceWith(path, 0, 'refs/heads/release/stable', false);
    expect(screen.queryByRole('button', { name: '所有分支' })).toBeNull();
  });

  it('shows a recovered fetch as successful while retaining the cleanup warning and refreshing', async () => {
    const user = userEvent.setup(); const data = withRemotes();
    mocks.repository.mockResolvedValue(data);
    const message = '获取远程更新完成，部分失效引用未清理';
    const warning = "警告：远程 origin 获取完成，部分失效引用因锁冲突未清理。\nerror: could not delete references: cannot lock ref 'refs/remotes/origin/temp/huyu/bijieHis'";
    mocks.sync.mockResolvedValue({ message, stdout: 'main -> origin/main', stderr: warning });
    render(<App />); await open(user);
    const before = mocks.repository.mock.calls.length;
    mocks.repository.mockResolvedValue({ ...data, branches: data.branches.map((branch) => ({ ...branch, upstream: 'origin/main', sync: { ahead: 0, behind: 1 } })) });
    await user.click(screen.getByRole('button', { name: '获取' }));
    await screen.findByText('成功 · 获取远程更新');
    expect(mocks.sync).toHaveBeenCalledExactlyOnceWith(path, 'fetch', null, expect.objectContaining({ id: expect.any(String), onOutput: expect.any(Function) }));
    await waitFor(() => expect(mocks.repository.mock.calls.length).toBeGreaterThan(before));
    await waitFor(() => expect((screen.getByRole('button', { name: '获取' }) as HTMLButtonElement).disabled).toBe(false));
    expect(document.querySelector('.output-content')?.textContent).toContain(message);
    expect(document.querySelector('.output-content')?.textContent).toContain(warning);
    expect(document.querySelector('.output-entry.error')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(within(screen.getByRole('button', { name: '本地分支 reponook-test' })).getByTitle('落后 1 个提交，领先 0 个提交')).toBeDefined();
  });

  it('keeps a failed fetch retry as an error and never displays successful completion', async () => {
    const user = userEvent.setup(); mocks.repository.mockResolvedValue(withRemotes());
    const details = "跳过清理后的获取仍失败：cannot lock ref 'refs/remotes/origin/main'";
    mocks.sync.mockRejectedValue({ message: '获取远程 origin', details });
    render(<App />); await open(user);
    await user.click(screen.getByRole('button', { name: '获取' }));
    await screen.findByRole('alert');
    expect(document.querySelector('.output-entry.error')?.textContent).toContain(details);
    expect(document.querySelector('.output-entry.error strong')?.textContent).toBe('失败 · 获取远程更新');
    expect(screen.queryByText('获取远程更新完成，部分失效引用未清理')).toBeNull();
    await waitFor(() => expect((screen.getByRole('button', { name: '获取' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('defaults to the first remote, sends the selected target, and falls back when it disappears', async () => {
    const user = userEvent.setup(); const data = withRemotes();
    mocks.repository.mockImplementation(async () => ({ ...data, remotes: [...data.remotes] }));
    render(<App />); await open(user);
    const target = screen.getByRole('combobox', { name: '推送目标' }) as HTMLSelectElement;
    expect(target.value).toBe('first');
    await user.click(screen.getByRole('button', { name: '推送' }));
    await waitFor(() => expect(mocks.sync).toHaveBeenCalledWith(path, 'push', 'first', expect.any(Object)));
    expect(await screen.findByText('成功 · 推送提交')).toBeTruthy();
    await waitFor(() => expect((screen.getByRole('button', { name: '推送' }) as HTMLButtonElement).disabled).toBe(false));
    await user.selectOptions(target, 'origin');
    await user.click(screen.getByRole('button', { name: '推送' }));
    await waitFor(() => expect(mocks.sync).toHaveBeenLastCalledWith(path, 'push', 'origin', expect.any(Object)));
    await waitFor(() => expect((screen.getByRole('button', { name: '推送' }) as HTMLButtonElement).disabled).toBe(false));
    data.remotes = [data.remotes[0]];
    await user.click(screen.getByRole('button', { name: '仓库' }));
    await user.click(screen.getByRole('button', { name: /刷新仓库/ }));
    await waitFor(() => expect(target.value).toBe('first'));
  });

  it('removes a dropdown entry persistently while retaining the open repository and discarding legacy favorites', async () => {
    localStorage.setItem('reponook.preferences.v1', JSON.stringify({ favorites: [path] }));
    const user = userEvent.setup(); render(<App />); await open(user);
    expect(screen.queryByRole('button', { name: '最近打开 1' })).toBeNull();
    expect(screen.queryByRole('button', { name: /收藏/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: '选择仓库' }));
    await user.click(screen.getByRole('button', { name: '从最近打开移除 sample-project' }));
    expect(JSON.parse(localStorage.getItem('reponook.preferences.v1')!).recent).toHaveLength(1);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }));
    expect(JSON.parse(localStorage.getItem('reponook.preferences.v1')!).recent).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: '选择仓库' }));
    await user.click(screen.getByRole('button', { name: '从最近打开移除 sample-project' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确定移除' }));
    await waitFor(() => expect(JSON.parse(localStorage.getItem('reponook.preferences.v1')!).recent).toEqual([]));
    expect(JSON.parse(localStorage.getItem('reponook.preferences.v1')!).favorites).toBeUndefined();
    expect(document.querySelector('.repository-selector')?.textContent).toBe('sample-project');
    await user.keyboard('{Control>}r{/Control}');
    expect(screen.queryByRole('button', { name: '从最近打开移除 sample-project' })).toBeNull();
    cleanup(); mocks.repository.mockClear(); render(<StrictMode><App /></StrictMode>);
    await waitFor(() => expect(screen.getByRole('button', { name: '选择仓库' }).textContent).toBe('sample-project'));
    expect(mocks.repository).toHaveBeenCalledExactlyOnceWith(path);
    await user.click(screen.getByRole('button', { name: '选择仓库' }));
    expect(screen.queryByRole('button', { name: '从最近打开移除 sample-project' })).toBeNull();
  });

  it('tries the latest legacy recent repository on startup and recovers when it is unavailable', async () => {
    const missing = 'D:/missing-repository';
    localStorage.setItem('reponook.preferences.v1', JSON.stringify({ recent: [{ path: missing, name: 'missing', openedAt: '' }, { path, name: 'sample-project', openedAt: '' }] }));
    mocks.repository.mockRejectedValueOnce({ message: '仓库路径已失效' });
    const user = userEvent.setup(); render(<App />);
    expect((await screen.findByRole('alert')).textContent).toContain('仓库路径已失效');
    expect(mocks.repository).toHaveBeenCalledExactlyOnceWith(missing);
    await open(user);
    expect(JSON.parse(localStorage.getItem('reponook.preferences.v1')!).lastRepositoryPath).toBe(path);
  });

  it('adds a local remote, displays errors without discarding the form, and confirms removal', async () => {
    const user = userEvent.setup(); render(<App />); await open(user);
    await user.click(screen.getByRole('button', { name: '远程库与凭据' }));
    await user.click(screen.getByRole('button', { name: '添加' }));
    await user.type(screen.getByRole('textbox', { name: '远程名称' }), 'local');
    await user.type(screen.getByRole('textbox', { name: '提取地址' }), 'D:/repos/中文 bare.git');
    mocks.saveRemote.mockRejectedValueOnce({ message: '远程名称已存在' });
    await user.click(screen.getByRole('button', { name: '确定保存' }));
    await waitFor(() => expect(mocks.saveRemote).toHaveBeenCalledWith(path, { originalName: null, name: 'local', url: 'D:/repos/中文 bare.git', pushUrl: '' }));
    await waitFor(() => expect((screen.getByRole('button', { name: '确定保存' }) as HTMLButtonElement).disabled).toBe(false));
    expect((screen.getByRole('textbox', { name: '远程名称' }) as HTMLInputElement).value).toBe('local');
    const data = withRemotes(); mocks.repository.mockResolvedValue(data);
    await user.click(screen.getByRole('button', { name: '确定保存' }));
    await screen.findByRole('table', { name: '远程库列表' });
    await waitFor(() => expect((screen.getByRole('button', { name: '移除' }) as HTMLButtonElement).disabled).toBe(false));
    await user.click(screen.getByRole('button', { name: '移除' }));
    expect(mocks.removeRemote).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '确定移除' }));
    await waitFor(() => expect(mocks.removeRemote).toHaveBeenCalledWith(path, 'first'));
  });

  it('saves, replaces and removes credentials without persisting or returning the secret', async () => {
    const user = userEvent.setup(); mocks.repository.mockResolvedValue(withRemotes());
    render(<App />); await open(user);
    await user.click(screen.getByRole('button', { name: '远程库与凭据' }));
    await user.click(screen.getByRole('button', { name: '凭据' }));
    await user.type(await screen.findByRole('textbox', { name: '用户名' }), 'alice');
    let token = screen.getByLabelText('密码 / 访问令牌') as HTMLInputElement;
    expect(token.type).toBe('password');
    await user.type(token, 'synthetic-token-one');
    mocks.credential.mockResolvedValue({ supported: true, saved: true, username: 'alice' });
    await user.click(screen.getByRole('button', { name: '确定保存' }));
    await waitFor(() => expect(mocks.saveCredential).toHaveBeenCalledWith(path, 'first', false, 'alice', 'synthetic-token-one'));
    await screen.findByText('已保存 · alice');
    token = screen.getByLabelText('密码 / 访问令牌') as HTMLInputElement;
    expect(token.value).toBe('');
    await user.type(token, 'synthetic-token-two');
    await user.click(screen.getByRole('button', { name: '确定保存' }));
    await waitFor(() => expect(mocks.saveCredential).toHaveBeenLastCalledWith(path, 'first', false, 'alice', 'synthetic-token-two'));
    await waitFor(() => expect((screen.getByRole('button', { name: '移除凭据' }) as HTMLButtonElement).disabled).toBe(false));
    mocks.credential.mockResolvedValue({ supported: true, saved: false, username: '' });
    await user.click(screen.getByRole('button', { name: '移除凭据' }));
    expect(mocks.removeCredential).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '确定移除' }));
    await waitFor(() => expect(mocks.removeCredential).toHaveBeenCalledWith(path, 'first', false));
    await screen.findByText('未保存 RepoNook 凭据，将使用现有 Git 凭据助手。');
    expect(mocks.repository).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('reponook.preferences.v1')).not.toContain('synthetic-token');
    expect(document.querySelector('.output-content')?.textContent).not.toContain('synthetic-token');
  });

  it('uses the push address for push credentials and leaves SSH and local paths on system authentication', async () => {
    const user = userEvent.setup(); const data = withRemotes();
    data.remotes[0].pushUrl = 'git@example.invalid:team/repo.git';
    data.remotes[0].pushUrls = [data.remotes[0].pushUrl];
    mocks.repository.mockResolvedValue(data);
    render(<App />); await open(user);
    await user.click(screen.getByRole('button', { name: '远程库与凭据' }));
    await user.click(screen.getByRole('button', { name: '凭据' }));
    await screen.findByRole('textbox', { name: '用户名' });
    mocks.credential.mockResolvedValue({ supported: false, saved: false, username: '' });
    await user.selectOptions(screen.getByRole('combobox', { name: '用于' }), 'push');
    await screen.findByText('SSH 地址使用系统密钥和 SSH Agent；本地仓库路径无需凭据。');
    expect(mocks.credential).toHaveBeenLastCalledWith(path, 'first', true);
    expect(screen.queryByLabelText('密码 / 访问令牌')).toBeNull();
    expect(screen.queryByRole('button', { name: '确定保存' })).toBeNull();
  });
});

it('updates the comparison on activation without clearing existing content or changing scroll position', async () => {
  const user = userEvent.setup();
  mocks.repository.mockImplementation(async () => snapshot());
  const initial = { path: 'notes.txt', content: '@@ -1 +1 @@\n-original\n+snapshot text\n', binary: false, truncated: false };
  mocks.diff.mockResolvedValue(initial);
  render(<App />); await open(user);
  await user.click(screen.getByLabelText('更改文件').querySelector('.change-file')!);
  const code = await screen.findByText('snapshot text');
  const scroll = code.closest('.diff-scroll')!;
  scroll.scrollTop = 120; fireEvent.scroll(scroll);
  const reads = mocks.repository.mock.calls.length;
  expect(screen.queryByRole('button', { name: /刷新仓库|刷新更改|重新加载差异/ })).toBeNull();
  await user.keyboard('{Control>}r{/Control}');
  await waitFor(() => expect(mocks.repository.mock.calls.length).toBeGreaterThan(reads));
  await waitFor(() => expect(mocks.diff).toHaveBeenCalledTimes(2));
  await refocusWindow();
  await waitFor(() => expect(mocks.repository.mock.calls.length).toBeGreaterThan(reads + 1));
  expect(mocks.diff).toHaveBeenCalledTimes(3);
  expect(screen.getByText('snapshot text')).toBe(code);
  expect(code.closest('.diff-scroll')).toBe(scroll);
  expect(scroll.scrollTop).toBe(120);
  let resolve!: (value: typeof initial) => void;
  mocks.diff.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  await refocusWindow();
  expect(screen.getByText('snapshot text')).toBe(code);
  expect(screen.queryByText('正在读取差异…')).toBeNull();
  await act(async () => resolve({ ...initial, content: '@@ -1 +1 @@\n-original\n+explicit refresh\n' }));
  expect(await screen.findByText('explicit refresh')).toBeTruthy();
  expect(screen.getByText('explicit refresh').closest('.diff-scroll')).toBe(scroll);
  expect(scroll.scrollTop).toBe(120);
});

it('retains directory rows while a refresh is pending or fails without a loading-row flash', async () => {
  const user = userEvent.setup();
  mocks.repository.mockImplementation(async () => snapshot());
  mocks.directory.mockResolvedValue([directoryEntry('notes.txt')]);
  render(<App />); await open(user); await user.click(screen.getByRole('tab', { name: '目录' }));
  const tree = screen.getByRole('tree', { name: '仓库目录树' });
  const entry = await within(tree).findByText('notes.txt');
  let reject!: (reason: unknown) => void;
  mocks.directory.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  await user.keyboard('{Control>}r{/Control}');
  await waitFor(() => expect(mocks.directory).toHaveBeenCalledTimes(2));
  expect(within(tree).getByText('notes.txt')).toBe(entry);
  expect(screen.queryByText('正在读取目录…')).toBeNull();
  await act(async () => reject({ message: 'temporary failure' }));
  expect(await screen.findByText('temporary failure')).toBeTruthy();
  expect(within(tree).getByText('notes.txt')).toBe(entry);
});

it('loads directory rows only on demand and reuses them when changing tabs', async () => {
  const user = userEvent.setup();
  let resolve!: (entries: DirectoryEntry[]) => void;
  mocks.directory.mockImplementation(() => new Promise<DirectoryEntry[]>((done) => { resolve = done; }));
  render(<App />); await open(user);
  expect(mocks.directory).not.toHaveBeenCalled();
  expect(screen.getByRole('tab', { name: 'Git 变更' }).getAttribute('aria-selected')).toBe('true');
  await user.click(screen.getByRole('tab', { name: '目录' }));
  const tree = screen.getByRole('tree', { name: '仓库目录树' });
  await waitFor(() => expect(mocks.directory).toHaveBeenCalledWith(path));
  expect(tree.querySelector('.spin')).toBeNull();
  expect(within(tree).queryByRole('status')).toBeNull();
  expect(within(tree).queryByText('此目录为空。')).toBeNull();
  await act(async () => resolve([directoryEntry('preloaded.txt')]));
  const entry = within(tree).getByText('preloaded.txt');
  await user.click(screen.getByRole('tab', { name: 'Git 变更' }));
  expect(screen.queryByRole('tree', { name: '仓库目录树' })).toBeNull();
  await user.click(screen.getByRole('tab', { name: '目录' }));
  expect(within(tree).getByText('preloaded.txt')).toBe(entry);
  expect(mocks.directory).toHaveBeenCalledTimes(1);
});

it('applies shortcuts only after confirmation and persists them across launches', async () => {
  const user = userEvent.setup();
  const openShortcuts = async () => {
    await user.click(screen.getByRole('button', { name: '帮助' }));
    await user.click(screen.getByRole('button', { name: '自定义快捷键' }));
  };
  const openRepositoryShortcut = () => screen.getByRole('button', { name: '修改打开仓库快捷键' });
  const first = render(<App />);
  await openShortcuts();
  await user.click(openRepositoryShortcut());
  await user.keyboard('{Control>}r{/Control}');
  expect(screen.getByRole('alert').textContent).toContain('刷新仓库');
  await user.keyboard('{Alt>}o{/Alt}');
  expect(openRepositoryShortcut().textContent).toBe('Alt + O');
  await user.click(screen.getByRole('button', { name: '关闭对话框' }));
  expect(screen.getByRole('dialog', { name: '放弃快捷键更改？' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '取消' }));
  expect(openRepositoryShortcut().textContent).toBe('Alt + O');
  await user.click(screen.getByRole('button', { name: '关闭对话框' }));
  await user.click(screen.getByRole('button', { name: '确定放弃' }));
  await openShortcuts();
  expect(openRepositoryShortcut().textContent).toBe('Ctrl / Cmd + O');
  await user.click(openRepositoryShortcut());
  await user.keyboard('{Alt>}o{/Alt}');
  await user.click(screen.getByRole('button', { name: '确定' }));
  first.unmount();
  render(<App />);
  await openShortcuts();
  expect(openRepositoryShortcut().textContent).toBe('Alt + O');
  await user.click(screen.getByRole('button', { name: '重置' }));
  expect(openRepositoryShortcut().textContent).toBe('Ctrl / Cmd + O');
  await user.click(screen.getByRole('button', { name: '关闭对话框' }));
  await user.click(screen.getByRole('button', { name: '确定放弃' }));
  await user.click(screen.getByRole('button', { name: '文件' }));
  const menu = within(screen.getByRole('navigation', { name: '主菜单' }));
  expect(menu.getByRole('button', { name: /^打开仓库/ }).querySelector('kbd')?.textContent).toBe('Alt + O');
  await user.keyboard('{Escape}');
  await user.keyboard('{Control>}o{/Control}');
  expect(mocks.chooseDirectory).not.toHaveBeenCalled();
  await user.keyboard('{Alt>}o{/Alt}');
  expect(mocks.chooseDirectory).toHaveBeenCalledOnce();
  await screen.findByRole('tree', { name: '更改目录树' });
});

it('confirms hunk discard, keeps the snapshot on failure and refreshes after success', async () => {
  const user = userEvent.setup();
  const content = '@@ -1 +1 @@\n-old\n+first\n@@ -20 +20 @@\n-last\n+second\n';
  mocks.diff.mockResolvedValue({ path: 'notes.txt', content, binary: false, truncated: false });
  render(<App />); await open(user);
  await user.click(screen.getByLabelText('更改文件').querySelector('.change-file')!);
  const discard = await screen.findByRole('button', { name: '撤销第 2 个变更块' });
  fireEvent.click(discard);
  expect(screen.getByRole('dialog').textContent).toContain('第 2 个变更块');
  await user.click(screen.getByRole('button', { name: '取消' }));
  expect(mocks.applyDiffHunk).not.toHaveBeenCalled();
  fireEvent.click(discard);
  mocks.applyDiffHunk.mockRejectedValueOnce({ message: '差异已变化' });
  await user.click(screen.getByRole('button', { name: '确定撤销' }));
  expect((await screen.findByRole('alert')).textContent).toContain('差异已变化');
  expect(mocks.applyDiffHunk).toHaveBeenCalledWith(path, 'notes.txt', content, 1, 'discard');
  expect(mocks.diff).toHaveBeenCalledTimes(1);
  mocks.diff.mockResolvedValue({ path: 'notes.txt', content: '@@ -1 +1 @@\n-old\n+first\n', binary: false, truncated: false });
  await user.click(screen.getByRole('button', { name: '确定撤销' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(mocks.diff).toHaveBeenCalledTimes(2));
  expect(screen.queryByText('second')).toBeNull();
  expect(screen.getByRole('button', { name: '撤销第 1 个变更块' })).toBeTruthy();
});


describe('repository dropdown, remote search and terminal tabs', () => {
  it('shows refresh progress in the button until the last remote replies', async () => {
    const user = userEvent.setup();
    const data = snapshot();
    data.remotes = ['origin', 'upstream'].map((name) => ({ name, url: name, pushUrl: name, fetchUrls: [name], pushUrls: [name] }));
    mocks.repository.mockResolvedValue(data);
    render(<App />); await open(user);
    const section = within(screen.getByRole('region', { name: '远程分支' }));
    await user.click(section.getByRole('button', { name: '远程分支 0' }));
    const refresh = await section.findByRole<HTMLButtonElement>('button', { name: '重新查询远程分支', busy: false });

    let finish!: () => void;
    mocks.remoteBranches.mockResolvedValueOnce([{ remote: 'origin', name: 'main', hash: '1111111' }])
      .mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve([]); }));
    await user.click(refresh);
    expect(await section.findByRole('button', { name: '远程分支 origin/main' })).toBeTruthy();
    expect(refresh.disabled).toBe(true);
    expect(refresh.querySelector('svg.spin')).toBeTruthy();
    expect(section.queryByRole('status')).toBeNull();
    await act(async () => finish());
    expect(refresh.disabled).toBe(false);
    expect(refresh.querySelector('svg.spin')).toBeNull();
  });

  it('fetches unfetched branch history on click and checks out on double click', async () => {
    const user = userEvent.setup(); const data = snapshot();
    data.branches[0].upstreamRef = 'refs/remotes/origin/main';
    data.branches.push({ name: 'feature/unfetched-local', remote: false, current: false, upstream: '', hash: '4444444' });
    data.branches.push({ name: 'origin/main', remote: true, current: false, upstream: '', hash: '1111111' }, { name: 'origin/cached-only', remote: true, current: false, upstream: '', hash: '2222222' });
    data.remotes = ['origin', 'offline'].map((name) => ({ name, url: name, pushUrl: name, fetchUrls: [name], pushUrls: [name] }));
    mocks.repository.mockResolvedValue(data);
    mocks.remoteBranches.mockImplementation(async (_path: string, remote: string) => {
      if (remote === 'offline') throw { message: '远程不可达' };
      return [{ remote, name: 'main', hash: '1111111' }, { remote, name: 'feature/unfetched', hash: '3333333' }];
    });
    render(<App />); await open(user);
    const remoteSection = screen.getByRole('region', { name: '远程分支' });
    expect(within(remoteSection).getByRole('button', { name: '远程分支 2' }).getAttribute('aria-expanded')).toBe('false');
    expect(mocks.remoteBranches).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '切换分支' })).toBeNull();
    const search = screen.getByRole('textbox', { name: '筛选分支' });
    await user.type(search, 'unfetched');
    expect(await screen.findByText(/远程不可达/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '本地分支 feature/unfetched-local' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '本地分支 reponook-test' })).toBeNull();
    expect(screen.queryByRole('button', { name: '远程分支 origin/main' })).toBeNull();
    const remote = await screen.findByRole('button', { name: '远程分支 origin/feature/unfetched' });
    fireEvent.contextMenu(remote);
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['签出', '新建本地分支', '删除']);
    await user.keyboard('{Escape}');
    expect(mocks.checkoutBranch).not.toHaveBeenCalled();
    expect(mocks.branch).not.toHaveBeenCalled();
    await user.click(remote);
    await waitFor(() => expect(mocks.history).toHaveBeenCalledWith(path, 0, 'refs/remotes/origin/feature/unfetched', false));
    expect(mocks.fetchRemoteBranch).toHaveBeenCalledWith(path, 'origin', 'feature/unfetched');
    expect(mocks.checkoutBranch).not.toHaveBeenCalled();
    fireEvent.contextMenu(remote);
    await user.click(screen.getByRole('menuitem', { name: '新建本地分支' }));
    const field = screen.getByRole('textbox', { name: '本地分支名称' });
    await user.clear(field);
    await user.type(field, 'review-work');
    await user.click(screen.getByRole('button', { name: '确定新建' }));
    await waitFor(() => expect(mocks.createTrackingBranch).toHaveBeenCalledWith(path, 'review-work', 'origin/feature/unfetched'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.checkoutBranch).not.toHaveBeenCalled();
    await user.dblClick(remote);
    await waitFor(() => expect(mocks.checkoutBranch).toHaveBeenCalledWith(path, { name: 'feature/unfetched', upstream: 'origin/feature/unfetched' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.clear(search);
    expect(within(remoteSection).getByRole('button', { name: /^远程分支 \d/ }).getAttribute('aria-expanded')).toBe('false');
    await user.click(within(remoteSection).getByRole('button', { name: /^远程分支 \d/ }));
    expect(await screen.findByRole('button', { name: '远程分支 origin/main' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '远程分支 origin/cached-only' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: '远程分支 origin/feature/unfetched' })).toBeTruthy();
  });

  it('ignores a remote search reply after opening another repository', async () => {
    const user = userEvent.setup(); const data = snapshot();
    data.remotes = [{ name: 'origin', url: 'one', pushUrl: 'one', fetchUrls: ['one'], pushUrls: ['one'] }];
    let resolve!: (value: { remote: string; name: string; hash: string }[]) => void;
    mocks.remoteBranches.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    mocks.repository.mockResolvedValue(data);
    render(<App />); await open(user); await user.click(screen.getByRole('button', { name: '远程分支 0' }));
    await waitFor(() => expect(mocks.remoteBranches).toHaveBeenCalledWith(path, 'origin'));
    mocks.repository.mockResolvedValue(snapshot(false, 'D:/second'));
    mocks.chooseDirectory.mockResolvedValue('D:/second');
    await user.keyboard('{Control>}o{/Control}');
    await act(async () => resolve([{ remote: 'origin', name: 'stale', hash: '1111111' }]));
    expect(screen.queryByRole('button', { name: '远程分支 origin/stale' })).toBeNull();
    expect(document.querySelector('.repository-selector')?.textContent).toBe('cloned-project');
  });

  it('keeps simultaneous terminal sessions isolated and retains the repository lock until all commands finish', async () => {
    const user = userEvent.setup(); render(<App />); await open(user);
    await user.click(screen.getByRole('button', { name: '命令行' }));
    await waitFor(() => expect(mocks.startTerminal).toHaveBeenCalledTimes(1));
    const [, firstId, , , first] = mocks.startTerminal.mock.calls[0];
    await act(async () => first({ kind: 'ready', cwd: `${path}/one` }));
    await user.type(screen.getByRole('combobox', { name: '命令输入' }), 'first-command{Enter}');
    await user.click(screen.getByRole('button', { name: '新建命令行' }));
    await waitFor(() => expect(mocks.startTerminal).toHaveBeenCalledTimes(2));
    const [, secondId, , , second] = mocks.startTerminal.mock.calls[1];
    expect(firstId).not.toBe(secondId);
    await act(async () => second({ kind: 'ready', cwd: `${path}/two` }));
    const stage = screen.getByRole<HTMLButtonElement>('button', { name: '暂存 notes.txt' });
    expect(stage.disabled).toBe(true);
    await user.type(screen.getByRole('combobox', { name: '命令输入' }), 'second-command{Enter}');
    await waitFor(() => expect(mocks.writeTerminal.mock.calls).toEqual([[firstId, 'first-command\r'], [secondId, 'second-command\r']]));
    const tabs = screen.getByRole('tablist', { name: '底部面板标签' });
    expect(within(tabs).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['命令行', '命令行 2', '输出']);
    await user.click(within(tabs).getByRole('tab', { name: '命令行' }));
    expect(screen.getAllByLabelText('当前目录').filter((element) => !element.closest('[hidden]')).map((element) => element.textContent)).toEqual([`${path}/one`]);
    await act(async () => first({ kind: 'ready', cwd: `${path}/one` }));
    expect(stage.disabled).toBe(true);
    await user.click(screen.getByRole('button', { name: '关闭命令行 2标签' }));
    await waitFor(() => expect(stage.disabled).toBe(false));
    expect(mocks.closeTerminal.mock.calls).toEqual([[secondId]]);
    expect(screen.getByLabelText('当前目录').textContent).toBe(`${path}/one`);
  });

  it('keeps the repository snapshot through terminal startup, commands and exit and closes both tabs', async () => {
    const user = userEvent.setup(); render(<App />); await open(user);
    await user.click(screen.getByRole('button', { name: '命令行' }));
    await waitFor(() => expect(mocks.startTerminal).toHaveBeenCalledTimes(1));
    const [repo, id, , , receive] = mocks.startTerminal.mock.calls[0] as [string, string, number, number, (event: TerminalEvent) => void];
    expect(repo).toBe(path);
    await act(async () => receive({ kind: 'ready', cwd: path }));
    const input = screen.getByRole('combobox', { name: '命令输入' });
    await user.type(input, 'git st');
    await user.keyboard('{Tab}');
    expect((input as HTMLInputElement).value).toBe('git status ');
    expect(mocks.writeTerminal).not.toHaveBeenCalled();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(mocks.writeTerminal).toHaveBeenCalledWith(id, 'git status \r'));
    expect(mocks.repository).toHaveBeenCalledTimes(1);
    await act(async () => receive({ kind: 'ready', cwd: path + '/subdir' }));
    expect(await screen.findByText(path + '/subdir')).toBeTruthy();
    expect(mocks.repository).toHaveBeenCalledTimes(1);
    await user.click(input);
    await user.keyboard('{Control>}r{/Control}');
    expect(mocks.repository).toHaveBeenCalledTimes(2);
    expect(mocks.writeTerminal).toHaveBeenCalledTimes(1);
    await act(async () => receive({ kind: 'exit', code: 0 }));
    expect(await screen.findByRole('button', { name: '重新启动' })).toBeTruthy();
    expect(mocks.repository).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole('tab', { name: '输出' }));
    expect(mocks.closeTerminal).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '关闭输出标签' }));
    expect(screen.getByRole('tab', { name: '命令行' }).getAttribute('aria-selected')).toBe('true');
    await user.click(screen.getByRole('button', { name: '关闭命令行标签' }));
    await waitFor(() => expect(mocks.closeTerminal).toHaveBeenCalledWith(id));
    expect(screen.queryByRole('region', { name: '输出与命令行' })).toBeNull();
    expect(screen.queryByRole('separator', { name: '调整输出面板高度' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '命令行' }));
    await waitFor(() => expect(mocks.startTerminal).toHaveBeenCalledTimes(2));
  });

  it('keeps separate sessions when switching repositories and discards late startup after a tab is closed', async () => {
    const user = userEvent.setup(); render(<App />); await open(user);
    await user.click(screen.getByRole('button', { name: '命令行' }));
    await waitFor(() => expect(mocks.startTerminal).toHaveBeenCalledTimes(1));
    const first = mocks.startTerminal.mock.calls[0];
    await act(async () => first[4]({ kind: 'ready', cwd: path }));
    const secondPath = 'D:/second';
    mocks.repository.mockImplementation(async (target: string) => snapshot(false, target));
    mocks.chooseDirectory.mockResolvedValue(secondPath);
    await user.click(screen.getByRole('button', { name: '选择仓库' }));
    await user.click(screen.getByRole('button', { name: '打开其他仓库' }));
    expect(screen.queryByRole('tab', { name: '命令行' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '命令行' }));
    await waitFor(() => expect(mocks.startTerminal).toHaveBeenCalledTimes(2));
    const second = mocks.startTerminal.mock.calls[1];
    expect(second[0]).toBe(secondPath); expect(second[1]).not.toBe(first[1]);
    await act(async () => second[4]({ kind: 'ready', cwd: secondPath }));
    await user.click(screen.getByRole('button', { name: '选择仓库' }));
    await user.click(screen.getByRole('button', { name: '打开仓库 sample-project' }));
    expect(screen.getByRole('tab', { name: '命令行' })).toBeTruthy();
    expect(mocks.startTerminal).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole('button', { name: '关闭命令行标签' }));
    expect(mocks.closeTerminal).toHaveBeenCalledWith(first[1]);
    let resolve!: (value: { shell: string }) => void;
    mocks.startTerminal.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    await user.click(screen.getByRole('button', { name: '命令行' }));
    await waitFor(() => expect(mocks.startTerminal).toHaveBeenCalledTimes(3));
    const lateId = mocks.startTerminal.mock.calls[2][1];
    await user.click(screen.getByRole('button', { name: '关闭命令行标签' }));
    await act(async () => resolve({ shell: 'late shell' }));
    expect(mocks.closeTerminal.mock.calls.filter(([id]) => id === lateId)).toHaveLength(2);
    expect(screen.queryByText('late shell')).toBeNull();
  });
});

it('reviews aligned conflict blocks, keeps manual edits, and accepts the complete result', async () => {
  const user = userEvent.setup(); const data = snapshot(); data.operation = 'merge';
  data.files = [{ ...data.files[0], indexStatus: 'U', worktreeStatus: 'U', conflicted: true, untracked: false }];
  const makeBlock = (n: number) => ['<<<<<<<<< HEAD', 'ours' + n, '||||||||| base', 'base' + n, '=========', 'theirs' + n, '>>>>>>>>> topic', ''].join('\r\n');
  const conflict = { markerSize: 9, base: 'base', ours: 'local', theirs: 'incoming', result: makeBlock(1) + 'between\r\n' + makeBlock(2), fingerprint: 'before' };
  mocks.repository.mockResolvedValue(data); mocks.conflict.mockResolvedValue(conflict);
  mocks.saveConflict.mockImplementation(async (_repo, _file, _expected, result) => ({ ...conflict, result, fingerprint: 'saved' }));
  mocks.stageConflict.mockResolvedValue({ message: '已暂存', stdout: '', stderr: '' });
  render(<App />); await open(user); await user.click(within(screen.getByLabelText('未合并文件')).getByText('notes.txt'));
  const input = await screen.findByRole('textbox', { name: '合并结果' });
  const editor = EditorView.findFromDOM(input.closest<HTMLElement>('.cm-editor')!)!;
  const accept = screen.getByRole('button', { name: '接受合并' }) as HTMLButtonElement;
  expect(editor.state.doc.toString()).toBe('base1\r\nbetween\r\nbase2\r\n');
  const baseLines = () => Array.from(input.querySelectorAll('.merge-conflict-line'), line => line.textContent?.trim());
  expect(baseLines()).toEqual(['base1', 'base2']);
  expect(accept.disabled).toBe(false);
  const layout = screen.getByRole('combobox', { name: '合并编辑器布局' });
  expect((layout as HTMLSelectElement).value).toBe('mixed');
  await user.selectOptions(layout, 'columns');
  expect(JSON.parse(localStorage.getItem('reponook.preferences.v1')!).conflictLayout).toBe('columns');
  const incoming = screen.getByRole('region', { name: '传入' });
  expect(within(incoming).getByText('between')).toBeDefined();
  await user.click(screen.getByRole('checkbox', { name: '仅显示冲突' }));
  expect(within(incoming).queryByText('between')).toBeNull();

  await user.click(await screen.findByRole('button', { name: '下一处' }));
  expect(screen.getByText('第 2 处 / 共 2 处')).toBeDefined();
  const chooseCurrent = screen.getByRole('checkbox', { name: '第 2 处采用当前' }) as HTMLInputElement;
  const chooseIncoming = screen.getByRole('checkbox', { name: '第 2 处采用传入' }) as HTMLInputElement;
  await user.click(chooseCurrent);
  expect(editor.state.doc.toString()).toBe('base1\r\nbetween\r\nours2\r\n');
  await user.click(chooseIncoming);
  expect(editor.state.doc.toString()).toBe('base1\r\nbetween\r\nours2\r\ntheirs2\r\n');
  expect(Array.from(input.querySelectorAll('.merge-highlight-line'), line => line.textContent?.trim())).toEqual(['ours2', 'theirs2']);
  expect(baseLines()).toEqual(['base1']);
  await user.click(chooseCurrent);
  expect(chooseCurrent.checked).toBe(false);
  expect(chooseIncoming.checked).toBe(true);
  expect(editor.state.doc.toString()).toBe('base1\r\nbetween\r\ntheirs2\r\n');
  await user.click(chooseIncoming);
  expect(editor.state.doc.toString()).toBe('base1\r\nbetween\r\nbase2\r\n');
  expect(input.querySelector('.merge-highlight-line')).toBeNull();
  expect(baseLines()).toEqual(['base1', 'base2']);
  expect(mocks.saveConflict).not.toHaveBeenCalled();

  act(() => editor.dispatch({ changes: { from: 0, to: 'base1\r\n'.length, insert: 'manual1\r\n' } }));
  const editBetween = editor.state.doc.toString().indexOf('between');
  act(() => editor.dispatch({ changes: { from: editBetween, to: editBetween + 'between'.length, insert: 'auto plus edit' } }));
  expect(Array.from(input.querySelectorAll('.merge-highlight-line'), line => line.textContent?.trim())).toEqual(['manual1', 'auto plus edit']);
  act(() => { undo(editor); });
  expect(editor.state.doc.toString()).toContain('between');
  act(() => { redo(editor); });
  expect(input.querySelectorAll('.merge-highlight-line')).toHaveLength(2);
  await user.click(screen.getByRole('button', { name: '全部采用当前' }));
  expect(editor.state.doc.toString()).toBe('manual1\r\nauto plus edit\r\nours2\r\n');
  expect(chooseCurrent.checked).toBe(true);
  expect(accept.disabled).toBe(false);
  await user.click(accept);
  await waitFor(() => expect(mocks.saveConflict).toHaveBeenCalledWith(path, 'notes.txt', 'before', 'manual1\r\nauto plus edit\r\nours2\r\n'));
  await waitFor(() => expect(mocks.stageConflict).toHaveBeenCalledWith(path, 'notes.txt', 'saved'));
});

it('synchronizes vertical scrolling from each merge pane across different content heights', async () => {
  const user = userEvent.setup(); const data = snapshot(); data.operation = 'merge';
  data.files = [{ ...data.files[0], indexStatus: 'U', worktreeStatus: 'U', conflicted: true, untracked: false }];
  mocks.repository.mockResolvedValue(data);
  mocks.conflict.mockResolvedValue({ base: 'old', ours: 'ours', theirs: 'theirs', result: 'draft', fingerprint: 'before' });
  render(<App />); await open(user); await user.click(within(screen.getByLabelText('未合并文件')).getByText('notes.txt'));
  const input = await screen.findByRole('textbox', { name: '合并结果' });
  const panes = [
    screen.getByRole('region', { name: '传入' }).querySelector<HTMLElement>('.merge-source')!,
    screen.getByRole('region', { name: '当前' }).querySelector<HTMLElement>('.merge-source')!,
    input.closest<HTMLElement>('.cm-scroller')!,
  ];
  const limits = [120, 120, 360];
  panes.forEach((pane, i) => {
    Object.defineProperties(pane, { clientHeight: { value: 100 }, scrollHeight: { value: limits[i] + 100 } });
    pane.scrollLeft = 12 * i;
  });
  const layout = screen.getByRole('combobox', { name: '合并编辑器布局' });
  for (const mode of ['mixed', 'columns', 'stacked']) {
    await user.selectOptions(layout, mode);
    for (const [i, progress] of [0.5, 1, 0].entries()) {
      panes[i].scrollTop = limits[i] * progress;
      fireEvent.scroll(panes[i]);
      expect(panes.map(pane => pane.scrollTop)).toEqual(limits.map(limit => limit * progress));
      expect(panes.map(pane => pane.scrollLeft)).toEqual([0, 12, 24]);
    }
  }
});

it('accepts the common ancestor for unchecked stash conflicts and keeps already merged changes', async () => {
  const user = userEvent.setup(); const data = snapshot();
  data.files = [{ ...data.files[0], indexStatus: 'U', worktreeStatus: 'U', conflicted: true, untracked: false }];
  const block = (ours: string, theirs: string) => `<<<<<<< Updated upstream\r\n${ours}=======\r\n${theirs}>>>>>>> Stashed changes\r\n`;
  const conflict = {
    base: 'start\nold one\nshared\nold two',
    ours: 'start\nours\nshared\n', theirs: 'start\ntheirs\nshared\nnew two',
    result: 'auto-merged\r\nstart\r\n' + block('ours\r\n', 'theirs\r\n') + 'shared\r\n' + block('', 'new two\r\n'),
    fingerprint: 'before',
  };
  mocks.repository.mockResolvedValue(data); mocks.conflict.mockResolvedValue(conflict);
  mocks.saveConflict.mockImplementation(async (_repo, _file, _expected, result) => ({ ...conflict, result, fingerprint: 'saved' }));
  mocks.stageConflict.mockResolvedValue({ message: '已暂存', stdout: '', stderr: '' });
  render(<App />); await open(user); await user.click(within(screen.getByLabelText('未合并文件')).getByText('notes.txt'));
  const input = await screen.findByRole('textbox', { name: '合并结果' });
  const editor = EditorView.findFromDOM(input.closest<HTMLElement>('.cm-editor')!)!;
  const expected = 'auto-merged\r\nstart\r\nold one\r\nshared\r\nold two';
  expect(editor.state.doc.toString()).toBe(expected);
  expect(mocks.saveConflict).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '接受合并' }));
  expect(mocks.saveConflict).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '保留旧版本并暂存' }));
  await waitFor(() => expect(mocks.saveConflict).toHaveBeenCalledWith(path, 'notes.txt', 'before', expected));
  await waitFor(() => expect(mocks.stageConflict).toHaveBeenCalledWith(path, 'notes.txt', 'saved'));
});

it('accepts the missing side of a modify/delete conflict as a deletion', async () => {
  const user = userEvent.setup(); const data = snapshot(); data.operation = 'merge';
  data.files = [{ ...data.files[0], indexStatus: 'U', worktreeStatus: 'D', conflicted: true, untracked: false }];
  const conflict = { base: 'base', ours: 'modified\n', theirs: null, result: 'modified\n', fingerprint: 'before' };
  mocks.repository.mockResolvedValue(data); mocks.conflict.mockResolvedValue(conflict);
  mocks.saveConflict.mockResolvedValue({ ...conflict, result: null, fingerprint: 'saved' });
  mocks.stageConflict.mockResolvedValue({ message: '已暂存', stdout: '', stderr: '' });
  render(<App />); await open(user); await user.click(within(screen.getByLabelText('未合并文件')).getByText('notes.txt'));
  await user.click(await screen.findByRole('button', { name: '采用传入文件' }));
  expect(screen.queryByRole('checkbox', { name: '删除文件' })).toBeNull();
  expect(screen.getByText('接受合并后将删除此文件。')).toBeDefined();
  await user.click(screen.getByRole('button', { name: '接受合并' }));
  await waitFor(() => expect(mocks.saveConflict).toHaveBeenCalledWith(path, 'notes.txt', 'before', null));
  await waitFor(() => expect(mocks.stageConflict).toHaveBeenCalledWith(path, 'notes.txt', 'saved'));
});
