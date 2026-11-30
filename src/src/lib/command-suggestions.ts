import type { PathCompletion, TerminalCompletionContext } from '../types';

export interface CommandSuggestion { value: string; label: string; description: string; caret: number; kind: 'command' | 'option' | 'reference' | 'remote' | 'path' | 'script' | 'history' }
interface Token { start: number; end: number; value: string }
export interface CompletionTarget { start: number; end: number; prefix: string; words: string[] }
type Definition = readonly [string, string];
const gitCommands: Definition[] = [
  ['status', '查看工作区和暂存区状态'], ['diff', '比较文件或提交差异'], ['log', '查看提交历史'],
  ['add', '暂存文件'], ['restore', '恢复文件或取消暂存'], ['commit', '创建提交'], ['switch', '切换分支'],
  ['checkout', '签出分支、提交或文件'], ['branch', '管理本地和远程分支'], ['merge', '合并分支'],
  ['rebase', '变基提交'], ['fetch', '获取远程更新'], ['pull', '拉取远程更新'], ['push', '推送提交'],
  ['tag', '管理标签'], ['show', '查看提交和对象'], ['stash', '管理储藏'], ['remote', '管理远程'],
  ['reset', '重置提交或索引'], ['revert', '创建反向提交'], ['cherry-pick', '应用指定提交'],
  ['clone', '克隆仓库'], ['init', '初始化仓库'], ['clean', '清理未跟踪文件'], ['worktree', '管理工作树'],
  ['config', '查看或修改 Git 配置'], ['help', '查看命令帮助'],
];
const options: Record<string, Definition[]> = {
  status: [['--short', '简短格式'], ['--branch', '显示分支与跟踪信息'], ['--ignored', '包含忽略项'], ['--untracked-files=all', '显示全部未跟踪文件']],
  diff: [['--cached', '比较暂存区和 HEAD'], ['--staged', '比较暂存区和 HEAD'], ['--stat', '变更统计'], ['--name-only', '仅显示文件名'], ['--word-diff', '按词比较'], ['--ignore-space-at-eol', '忽略行尾空白']],
  log: [['--oneline', '每条提交显示一行'], ['--graph', '显示关系图'], ['--all', '包含所有引用'], ['--decorate', '显示引用名称'], ['--author=', '按作者筛选'], ['--since=', '起始时间'], ['--max-count=', '限制提交数量'], ['--follow', '追踪文件重命名']],
  add: [['--all', '暂存全部更改'], ['--update', '暂存已跟踪文件更改'], ['--patch', '交互选择变更'], ['--dry-run', '预览而不暂存'], ['--force', '允许暂存忽略项']],
  restore: [['--staged', '恢复索引以取消暂存'], ['--worktree', '恢复工作目录'], ['--source', '指定恢复来源'], ['--patch', '交互选择变更']],
  commit: [['-m', '下一参数填写提交信息'], ['--amend', '修订最近提交'], ['--all', '包含已跟踪文件更改'], ['--verbose', '显示暂存差异'], ['--dry-run', '预览提交内容']],
  switch: [['--create', '创建并切换新分支'], ['--track', '根据远程分支建立跟踪'], ['--detach', '分离 HEAD 签出提交']],
  checkout: [['--track', '建立跟踪分支'], ['-b', '创建并签出分支'], ['--detach', '分离 HEAD 签出'], ['--', '后续参数按文件路径处理']],
  branch: [['--all', '列出全部分支'], ['--remotes', '仅远程跟踪分支'], ['--delete', '安全删除分支'], ['--move', '重命名分支'], ['--show-current', '显示当前分支'], ['--set-upstream-to', '设置上游分支']],
  merge: [['--no-ff', '创建合并提交'], ['--ff-only', '只允许快进'], ['--squash', '合并到索引但不提交'], ['--abort', '中止合并'], ['--continue', '继续合并']],
  rebase: [['--interactive', '交互编辑提交'], ['--onto', '指定新的基准'], ['--abort', '中止变基'], ['--continue', '继续变基'], ['--skip', '跳过当前提交']],
  fetch: [['--all', '获取全部远程'], ['--prune', '清理失效远程跟踪引用'], ['--tags', '获取标签'], ['--dry-run', '预览获取']],
  pull: [['--ff-only', '仅允许快进拉取'], ['--rebase', '拉取后变基'], ['--no-rebase', '拉取后合并'], ['--prune', '清理失效远程跟踪引用']],
  push: [['--set-upstream', '设置当前分支上游'], ['--tags', '推送标签'], ['--delete', '删除指定远程引用'], ['--force-with-lease', '核对远程旧值后强制推送'], ['--dry-run', '预览推送']],
  tag: [['--list', '列出标签'], ['--annotate', '创建附注标签'], ['--delete', '删除标签'], ['--sort=', '设置排序字段']],
  show: [['--stat', '显示变更统计'], ['--name-only', '仅文件名'], ['--format=', '提交显示格式']],
  reset: [['--mixed', '重置索引并保留工作目录'], ['--soft', '保留索引和工作目录'], ['--hard', '重置索引和工作目录']],
  revert: [['--no-commit', '应用反向变更但不提交'], ['--continue', '继续操作'], ['--abort', '中止操作']],
  'cherry-pick': [['--no-commit', '应用变更但不提交'], ['--continue', '继续操作'], ['--abort', '中止操作']],
  clean: [['--dry-run', '预览待清理项'], ['-d', '包含目录'], ['--force', '执行清理']],
  stash: [['--include-untracked', '包含未跟踪文件'], ['--staged', '仅暂存内容'], ['-m', '下一参数填写说明']],
  remote: [['--verbose', '显示远程地址']], worktree: [['--detach', '创建分离 HEAD 工作树']],
  clone: [['--branch', '指定分支'], ['--single-branch', '仅克隆一个分支'], ['--depth', '指定克隆深度']],
  init: [['--initial-branch', '设置初始分支名'], ['--bare', '创建裸仓库']],
  config: [['--local', '当前仓库配置'], ['--get', '读取配置'], ['--list', '列出配置']],
};
const nested: Record<string, Definition[]> = {
  stash: [['list', '列出储藏'], ['show', '查看储藏差异'], ['push', '保存更改'], ['apply', '应用并保留储藏'], ['pop', '应用后删除储藏'], ['drop', '删除储藏']],
  remote: [['add', '添加远程'], ['remove', '移除远程'], ['rename', '重命名远程'], ['set-url', '修改远程地址'], ['show', '查看远程信息']],
  worktree: [['list', '列出工作树'], ['add', '创建工作树'], ['remove', '移除工作树'], ['prune', '清理失效记录']],
};
const nestedOptions: Record<string, Definition[]> = {
  'stash push': options.stash, 'stash list': [['--oneline', '每项显示一行'], ['--stat', '显示变更统计']],
  'stash show': [['--patch', '显示完整补丁'], ['--stat', '显示变更统计'], ['--include-untracked', '包含未跟踪文件']],
  'stash apply': [['--index', '尝试同时恢复索引']], 'stash pop': [['--index', '尝试同时恢复索引']],
  'remote add': [['--fetch', '添加后获取远程引用'], ['--track', '跟踪指定分支']],
  'remote set-url': [['--push', '修改推送地址'], ['--add', '追加地址'], ['--delete', '删除匹配地址']],
  'worktree add': [['--detach', '创建分离 HEAD 工作树'], ['-b', '创建新分支']],
  'worktree list': [['--porcelain', '机器可读格式']], 'worktree remove': [['--force', '允许移除有更改的工作树']],
  'worktree prune': [['--dry-run', '预览失效工作树记录']],
};
const systemCommands: Definition[] = [
  ['git', 'Git 版本管理'], ['npm', 'Node.js 包与脚本'], ['dotnet', '.NET 构建和运行'],
  ['Get-ChildItem', '列出当前目录内容'], ['Get-Location', '显示当前目录'], ['Set-Location', '切换目录'],
  ['Get-Content', '读取文本文件'], ['Clear-Host', '清空终端显示'], ['Test-Path', '检查路径'],
  ['Select-String', '搜索文本'], ['Get-Help', '查看 PowerShell 帮助'],
  ['cd', '切换目录'], ['ls', '列出目录'], ['dir', '列出目录'], ['cat', '读取文件'], ['pwd', '当前目录'], ['cls', '清空显示'],
];
const pathCommands = new Set(['cd', 'ls', 'dir', 'cat', 'set-location', 'get-childitem', 'get-content', 'test-path', 'select-string']);
const psPathOptions: Definition[] = [['-LiteralPath', '字面文件路径'], ['-Path', '文件路径或模式']];
const psOptions: Record<string, Definition[]> = {
  'set-location': [...psPathOptions, ['-PassThru', '返回新的目录位置']],
  'get-childitem': [...psPathOptions, ['-Recurse', '递归处理'], ['-Force', '包含隐藏项'], ['-Filter', '按文件名筛选'], ['-File', '仅文件'], ['-Directory', '仅目录']],
  'get-content': [...psPathOptions, ['-Raw', '读取完整内容'], ['-TotalCount', '读取前若干行'], ['-Tail', '读取末尾若干行'], ['-Wait', '等待新增内容'], ['-Encoding', '指定文本编码']],
  'test-path': [...psPathOptions, ['-PathType', '指定 Container 或 Leaf'], ['-IsValid', '仅检查路径语法']],
  'select-string': [...psPathOptions, ['-Pattern', '指定搜索模式'], ['-SimpleMatch', '按普通文本搜索'], ['-CaseSensitive', '区分大小写']],
};
const psAliases: Record<string, string> = { cd: 'set-location', ls: 'get-childitem', dir: 'get-childitem', cat: 'get-content' };

function decode(raw: string): string {
  let value = ''; let quote = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '`' && quote !== "'" && i + 1 < raw.length) { value += raw[++i]; continue; }
    if (c === quote) {
      if (quote === "'" && raw[i + 1] === "'") { value += "'"; i++; } else quote = '';
    } else if (!quote && (c === "'" || c === '"')) quote = c;
    else value += c;
  }
  return value;
}

export function completionTarget(input: string, caret = input.length): CompletionTarget {
  const tokens: Token[] = []; let quote = ''; let start = -1;
  for (let i = 0; i <= input.length; i++) {
    const c = input[i];
    if (c === '`' && quote !== "'" && i + 1 < input.length) { if (start < 0) start = i; i++; continue; }
    if (quote) { if (c === quote) { if (quote === "'" && input[i + 1] === "'") i++; else quote = ''; } continue; }
    if (c === "'" || c === '"') { if (start < 0) start = i; quote = c; continue; }
    if (c === undefined || /[\s;|&]/.test(c)) {
      if (start >= 0) { tokens.push({ start, end: i, value: decode(input.slice(start, i)) }); start = -1; }
      if (c && /[;|&]/.test(c)) tokens.push({ start: i, end: i + 1, value: c });
    } else if (start < 0) start = i;
  }
  if (start >= 0) tokens.push({ start, end: input.length, value: decode(input.slice(start)) });
  const token = tokens.find((item) => item.start <= caret && item.end >= caret && !/^[;|&]$/.test(item.value));
  const before = tokens.filter((item) => item.end <= (token?.start ?? caret));
  let boundary = -1;
  before.forEach((item, index) => { if (/^[;|&]$/.test(item.value)) boundary = index; });
  const target = { start: token?.start ?? caret, end: token?.end ?? caret, prefix: decode(input.slice(token?.start ?? caret, caret)), words: before.slice(boundary + 1).map((item) => item.value) };
  const assignment = target.prefix.match(/^(--[a-zA-Z-]+=)/)?.[0];
  if (assignment) return { ...target, start: target.start + assignment.length, prefix: target.prefix.slice(assignment.length), words: [...target.words, assignment.slice(0, -1)] };
  return target;
}

export function quoteArgument(value: string): string {
  return value === '' || /[\s'"`$;|&()\[\]{}<>#@]/.test(value) ? `'${value.replace(/'/g, "''")}'` : value;
}

export function pathToken(input: string, caret = input.length): { start: number; prefix: string; directories: boolean } | null {
  const t = completionTarget(input, caret); const command = t.words[0]?.toLowerCase();
  if (!command || t.prefix.startsWith('-')) return null;
  const previous = t.words.at(-1)?.toLowerCase();
  const gitDirectory = command === 'git' && t.words.length === 2 && t.words[1] === '-C';
  const paths = pathCommands.has(command) || command === 'git' && (t.words.includes('--') || ['add', 'restore', 'diff', 'status', 'clean'].includes(t.words[1]) || gitDirectory) || command === 'npm' && previous === '--prefix';
  if (!paths || t.words.length === 1 && command === 'git') return null;
  if (['--source', '-s', '-m', '--message', '--author', '--filter', '-filter', '-pattern', '-encoding', '-totalcount', '-tail', '-pathtype'].includes(previous ?? '')) return null;
  return { start: t.start, prefix: t.prefix, directories: ['cd', 'set-location'].includes(command) || previous === '--prefix' || gitDirectory };
}

export function commandSuggestions(input: string, caret: number, history: string[], context: TerminalCompletionContext, paths: PathCompletion[] = [], force = false): CommandSuggestion[] {
  if (!input.trim() && !force) return [];
  const t = completionTarget(input, caret); const lower = t.prefix.toLowerCase(); const candidates: CommandSuggestion[] = [];
  const add = (label: string, description: string, kind: CommandSuggestion['kind'], appendSpace = true, literal = false, directory = false) => {
    if (!label.toLowerCase().startsWith(lower)) return;
    const replacement = literal ? quoteArgument(label) : label;
    const space = appendSpace && !/^\s/.test(input.slice(t.end)) ? ' ' : '';
    const value = input.slice(0, t.start) + replacement + space + input.slice(t.end);
    if (value !== input) candidates.push({ value, label, description, kind, caret: t.start + replacement.length + space.length - (directory && replacement.endsWith("'") ? 1 : 0) });
  };
  const definitions = (values: Definition[], kind: CommandSuggestion['kind'] = 'command') => values.forEach(([name, description]) => add(name, description, kind, !name.endsWith('=')));
  if (caret === input.length && input.trim()) for (const value of [...history].reverse()) {
    if (value !== input && value.toLowerCase().startsWith(input.toLowerCase())) candidates.push({ value, label: value, description: '本次会话历史', caret: value.length, kind: 'history' });
  }
  const command = t.words[0]?.toLowerCase();
  if (!t.words.length) definitions(systemCommands);
  else if (command === 'git') {
    const sub = t.words[1];
    if (t.words.length === 1) definitions(lower.startsWith('-') ? [['--version', 'Git 版本'], ['--help', 'Git 帮助'], ['-C', '在指定目录执行']] : gitCommands);
    else {
      const previous = t.words.at(-1)!;
      const isOptionValue = ['-m', '--message', '--author', '--since', '--depth', '-b', '-c', '--create', '--initial-branch'].includes(previous);
      const referenceValue = ['--source', '-s', '--onto', '--set-upstream-to'].includes(previous);
      if (!isOptionValue) {
        const optionDefinitions = nested[sub] && t.words[2] && !t.words[2].startsWith('-') ? nestedOptions[`${sub} ${t.words[2]}`] ?? [] : options[sub] ?? [];
        if (!referenceValue && !t.words.includes('--')) definitions(optionDefinitions, 'option');
        if (nested[sub] && t.words.length === 2) definitions(nested[sub]);
        const remoteCommands = ['fetch', 'pull', 'push'];
        const args = t.words.slice(2).filter((word) => !word.startsWith('-'));
        if (remoteCommands.includes(sub) && !args.length || sub === 'remote' && ['remove', 'rename', 'set-url', 'show'].includes(t.words[2]) && t.words.length === 3) context.remotes.forEach((name) => add(name, '远程仓库', 'remote', true, true));
        const refs = referenceValue || ['switch', 'checkout', 'branch', 'merge', 'rebase', 'reset', 'revert', 'cherry-pick', 'show', 'log', 'tag', 'diff'].includes(sub) || remoteCommands.includes(sub) && args.length > 0;
        if (refs && !t.words.includes('--')) {
          const localOnly = sub === 'switch' && !t.words.includes('--track') && !t.words.includes('--detach');
          const remoteOnly = ['switch', 'checkout'].includes(sub) && t.words.includes('--track');
          for (const branch of context.branches) if ((!localOnly || !branch.remote) && (!remoteOnly || branch.remote)) add(branch.name, branch.current ? '当前本地分支' : branch.remote ? '远程跟踪分支' : '本地分支', 'reference', true, true);
          if (!localOnly) { context.tags.forEach((name) => add(name, 'Git 标签', 'reference', true, true)); add('HEAD', '当前提交', 'reference'); }
        }
      }
    }
  } else if (command === 'npm') {
    if (t.words.length === 1) definitions([['run', '运行项目脚本'], ['install', '安装依赖'], ['test', '运行测试'], ['ci', '按锁文件安装'], ['--prefix', '指定项目目录']]);
    else if (t.words[1] === 'run' && t.words.length === 2) context.scripts.forEach((script) => add(script.name, script.command, 'script', true, true));
    else if (lower.startsWith('-')) definitions([['--', '后续参数传给项目脚本'], ['--silent', '减少 npm 输出'], ['--if-present', '仅在脚本存在时运行']], 'option');
  } else if (command === 'dotnet') {
    if (t.words.length === 1) definitions([['build', '构建 .NET 项目'], ['run', '运行项目'], ['test', '运行测试'], ['restore', '恢复依赖'], ['publish', '发布项目']]);
    else definitions([['--configuration', '指定 Debug 或 Release'], ['--framework', '指定目标框架'], ['--no-restore', '跳过依赖恢复']], 'option');
  } else if (pathCommands.has(command) && (lower.startsWith('-') || !lower)) definitions(psOptions[psAliases[command] ?? command] ?? [], 'option');
  const token = pathToken(input, caret);
  if (token) for (const path of paths) if (!token.directories || path.directory) add(path.name, path.directory ? '目录' : '文件', 'path', !path.directory, true, path.directory);
  const seen = new Set<string>();
  return candidates.filter(({ value }) => { const key = value.trimEnd(); return !seen.has(key) && Boolean(seen.add(key)); });
}
