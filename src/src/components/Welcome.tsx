import { Download, FolderOpen, FolderGit2, Plus } from 'lucide-react';
import logo from '../assets/reponook.svg';
import type { RecentRepository } from '../types';

export function Welcome({ recent, version, disabled, onOpen, onInit, onClone }: {
  recent: RecentRepository[]; version: string; disabled: boolean;
  onOpen: (path?: string) => void; onInit: () => void; onClone: () => void;
}) {
  return <div className="start-page">
    <div className="start-heading"><img width={42} height={42} src={logo} alt="" /><h1>RepoNook</h1><small className="muted">{version}</small></div>
    <div className="start-columns">
      <div><h2>开始</h2>
        <button disabled={disabled} onClick={() => onOpen()}><FolderOpen size={17}/>打开本地仓库</button>
        <button disabled={disabled} onClick={onClone}><Download size={17}/>克隆远程仓库</button>
        <button disabled={disabled} onClick={onInit}><Plus size={17}/>创建 Git 仓库</button>
      </div>
      <div><h2>最近仓库</h2>
        {!recent.length && <p className="muted">暂无最近打开的仓库</p>}
        {recent.map(item => <button key={item.path} disabled={disabled} title={item.path} onClick={() => onOpen(item.path)}>
          <FolderGit2 size={15}/><span className="ellipsis">{item.name}</span><small className="muted ellipsis">{item.path}</small>
        </button>)}
      </div>
    </div>
  </div>;
}
