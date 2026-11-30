import type { Branch, Repository } from '../types';

export function tracks(branch: Branch, remoteName: string) {
  return !branch.remote && (branch.upstreamRef ? branch.upstreamRef === `refs/remotes/${remoteName}` : branch.upstream === remoteName);
}

export function remoteBranchName(repository: Repository, branch: Branch, remote?: string) {
  const short = remote && branch.name.startsWith(`${remote}/`) ? branch.name.slice(remote.length + 1) : branch.name;
  const occupied = repository.branches.filter((item) => !item.remote).map((item) => item.name);
  const available = (name: string) => name.toLowerCase() !== 'head' && !name.startsWith('-') && !occupied.some((item) =>
    item === name || item.startsWith(`${name}/`) || name.startsWith(`${item}/`));
  if (available(short)) return short;
  const base = `remote-${branch.name.replaceAll('/', '-')}`;
  let name = base;
  for (let suffix = 2; !available(name); suffix++) name = `${base}-${suffix}`;
  return name;
}
