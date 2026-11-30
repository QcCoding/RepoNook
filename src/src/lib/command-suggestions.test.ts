import { describe, expect, it } from 'vitest';
import { commandSuggestions, pathToken } from './command-suggestions';
import { tracks } from './branches';
import type { Branch, TerminalCompletionContext } from '../types';

const branches: Branch[] = [
  { name: 'work', current: true, remote: false, upstream: 'origin/display-name', upstreamRef: 'refs/remotes/origin/actual-name', hash: '1234567' },
  { name: 'origin/actual-name', current: false, remote: true, upstream: '', hash: '1234567' },
  { name: 'origin/display-name', current: false, remote: true, upstream: '', hash: '1234567' },
  { name: 'origin/untracked', current: false, remote: true, upstream: '', hash: '1234567' },
];
const context: TerminalCompletionContext = { branches, tags: ['v1.0', 'v2.0'], remotes: ['origin', 'backup'], scripts: [{ name: 'dev', command: 'vite --host 127.0.0.1' }, { name: 'build', command: 'tsc -b && vite build' }] };
const suggest = (input: string, history: string[] = []) => commandSuggestions(input, input.length, history, context);

describe('command assistance and tracked branches', () => {
  it('matches the canonical upstream even when local and remote names differ', () => {
    expect(tracks(branches[0], 'origin/actual-name')).toBe(true);
    expect(tracks(branches[0], 'origin/display-name')).toBe(false);
  });
  it('predicts recent commands first, deduplicates them and describes Git options', () => {
    const results = suggest('git d', ['git diff --cached', 'git diff']);
    expect(results[0]).toMatchObject({ value: 'git diff', description: '本次会话历史' });
    expect(results.filter(({ value }) => value === 'git diff')).toHaveLength(1);
    expect(suggest('git pull --f')[0]).toMatchObject({ value: 'git pull --ff-only ', description: '仅允许快进拉取' });
    expect(suggest('', ['git status'])).toEqual([]);
  });
  it('completes branches and quotes special paths as literal PowerShell arguments', () => {
    expect(suggest('git switch w')).toEqual(expect.arrayContaining([expect.objectContaining({ value: 'git switch work ', description: '当前本地分支' })]));
    const command = 'git add src/';
    expect(commandSuggestions(command, command.length, [], context, [{ name: "src/中文 '$x [1].txt", directory: false }])[0].value).toBe("git add 'src/中文 ''$x [1].txt' ");
    expect(pathToken("Get-Content '中文 目")).toEqual({ start: 12, prefix: '中文 目', directories: false });
    expect(pathToken('cd ')).toEqual({ start: 3, prefix: '', directories: true });
    expect(pathToken('git')).toBeNull();
  });
  it('offers all Git subcommands and contextual options without an eight-item cutoff', () => {
    expect(suggest('git ').length).toBeGreaterThan(20);
    expect(suggest('git stash ')).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'apply' })]));
    expect(suggest('git commit --')).toEqual(expect.arrayContaining([expect.objectContaining({ label: '--amend' })]));
    expect(suggest('git commit -m ')).toEqual([]);
    expect(suggest('git stash apply --')).toEqual([expect.objectContaining({ label: '--index' })]);
    expect(suggest('Get-Content -Recurse')).toEqual([]);
  });
  it('uses local/remote refs, tags, remotes and package scripts in their argument positions', () => {
    expect(suggest('git switch origin')).toEqual([]);
    expect(suggest('git switch --track origin')).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'origin/actual-name' })]));
    expect(suggest('git show v')).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'v2.0', kind: 'reference' })]));
    expect(suggest('git push b')[0].value).toBe('git push backup ');
    expect(suggest('git push origin w')[0].value).toBe('git push origin work ');
    expect(suggest('npm run b')[0]).toMatchObject({ value: 'npm run build ', description: 'tsc -b && vite build' });
    expect(pathToken('git switch w')).toBeNull();
    expect(pathToken('git checkout -- src')).toMatchObject({ prefix: 'src' });
    expect(suggest('git restore --source=v')[0].value).toBe('git restore --source=v1.0 ');
    expect(pathToken('git -C ')).toMatchObject({ directories: true });
    expect(pathToken('git switch -c ')).toBeNull();
  });
  it('replaces the entire token at the caret and preserves the command suffix and prior pipeline', () => {
    const input = 'git diff --ca README.md'; const caret = input.indexOf('--ca') + 4;
    expect(commandSuggestions(input, caret, [], context)[0]).toMatchObject({ value: 'git diff --cached README.md', caret: 'git diff --cached'.length });
    const pipeline = 'Get-Location; git sw';
    expect(suggest(pipeline)[0].value).toBe('Get-Location; git switch ');
    const quoted = "git add 'src/中 目.txt' --verbose";
    const position = quoted.indexOf('中') + 1;
    const paths = [{ name: "src/中文 'a'.txt", directory: false }];
    expect(commandSuggestions(quoted, position, [], context, paths)[0].value).toBe("git add 'src/中文 ''a''.txt' --verbose");
  });
  it('keeps directory completion open inside a correctly quoted path and filters files for cd', () => {
    const input = "cd '中文";
    const results = commandSuggestions(input, input.length, [], context, [{ name: '中文 目录/', directory: true }, { name: '中文.txt', directory: false }]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ value: "cd '中文 目录/'", caret: "cd '中文 目录/".length });
    expect(pathToken(results[0].value, results[0].caret)?.prefix).toBe('中文 目录/');
  });
});
