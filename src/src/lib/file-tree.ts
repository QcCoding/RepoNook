export interface FileNode<T> { path: string; name: string; children: FileNode<T>[]; file?: T }

export function buildFileTree<T extends { path: string }>(files: T[], compact: boolean, collapsed: Record<string, boolean>): FileNode<T>[] {
  const root: FileNode<T>[] = [];
  const directories = new Map<string, FileNode<T>>();
  for (const file of files) {
    const parts = file.path.split('/');
    let children = root;
    let path = '';
    for (const name of parts.slice(0, -1)) {
      path = path ? `${path}/${name}` : name;
      let node = directories.get(path);
      if (!node) { node = { path, name, children: [] }; directories.set(path, node); children.push(node); }
      children = node.children;
    }
    children.push({ path: file.path, name: parts.at(-1)!, children: [], file });
  }
  const sort = (nodes: FileNode<T>[]): FileNode<T>[] => nodes
    .sort((a, b) => Number(Boolean(a.file)) - Number(Boolean(b.file)) || a.name.localeCompare(b.name))
    .map((node) => {
      let leaf = node;
      let name = node.name;
      while (compact && !collapsed[leaf.path] && leaf.children.length === 1 && !leaf.children[0].file) {
        leaf = leaf.children[0];
        name += `/${leaf.name}`;
      }
      return { ...leaf, name, children: sort(leaf.children) };
    });
  return sort(root);
}

export function visibleTreeFiles<T>(nodes: FileNode<T>[], collapsed: Record<string, boolean>): T[] {
  const collect = (items: FileNode<T>[]): T[] => items.flatMap((node) => node.file ? [node.file] : collapsed[node.path] ? [] : collect(node.children));
  return collapsed[''] ? [] : collect(nodes);
}
