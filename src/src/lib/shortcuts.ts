import { createContext } from 'react';

export const shortcutActions = {
  openRepository: ['打开仓库', 'Mod+O'],
  quickOpen: ['快速打开文件', 'Mod+P'],
  commandPalette: ['命令面板', 'Mod+Shift+P'],
  refresh: ['刷新仓库', 'Mod+R'],
  submit: ['提交更改', 'Mod+Enter'],
  openTerminal: ['打开命令行', 'Mod+Backquote'],
  saveFile: ['保存当前文件', 'Mod+S'],
  find: ['查找文本', 'Mod+F'],
  replace: ['替换文本', 'Mod+H'],
  previousDiff: ['上一处差异', 'Shift+F8'],
  nextDiff: ['下一处差异', 'F8'],
  selectChanges: ['全选当前组变更', 'Mod+A'],
  childCommit: ['转到子提交', 'Alt+PageUp'],
  parentCommit: ['转到父提交', 'Alt+PageDown'],
  terminalSuggestions: ['显示命令候选', 'Ctrl+Space'],
  terminalPrevious: ['上一条命令或候选', 'ArrowUp'],
  terminalNext: ['下一条命令或候选', 'ArrowDown'],
  terminalAccept: ['接受命令补全', 'Tab'],
  terminalAcceptPrediction: ['接受行尾预测', 'ArrowRight'],
  terminalDismiss: ['关闭命令候选', 'Escape'],
  terminalExecute: ['执行命令或发送回复', 'Enter'],
  terminalInterrupt: ['中止当前命令', 'Ctrl+C'],
} as const;

export type ShortcutAction = keyof typeof shortcutActions;
export type Shortcuts = Record<ShortcutAction, string>;
export const shortcutIds = Object.keys(shortcutActions) as ShortcutAction[];
export const defaultShortcuts = Object.fromEntries(shortcutIds.map((id) => [id, shortcutActions[id][1]])) as Shortcuts;
export const ShortcutContext = createContext(defaultShortcuts);

type KeyEvent = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'defaultPrevented'> & { isComposing?: boolean };
const modifiers = ['Ctrl', 'Cmd', 'Alt', 'Shift'];
const keyboardKey = /^(?:[\p{L}\p{N}\p{P}\p{S}]|F(?:[1-9]|1\d|2[0-4])|Arrow(?:Up|Down|Left|Right)|Enter|Space|Backquote|PageUp|PageDown|Home|End|Insert|Delete|Backspace)$/u;
const functionKey = /^F\d+$/;
const terminalKey = /^(?:Arrow(?:Up|Down|Left|Right)|Enter|PageUp|PageDown|Home|End)$/;

function eventKey(event: KeyEvent) {
  if (event.key === '`' || event.code === 'Backquote' && !event.shiftKey) return 'Backquote';
  if (event.key === ' ' || !event.key && event.code === 'Space') return 'Space';
  if (event.key === '+') return 'Plus';
  return event.key.length === 1 ? event.key.toUpperCase() : event.key;
}

function eventModifiers(event: KeyEvent) {
  return modifiers.filter((_, index) => [event.ctrlKey, event.metaKey, event.altKey, event.shiftKey][index]);
}

function validShortcut(id: ShortcutAction, key: string, keys: string[]) {
  return (keyboardKey.test(key) || key === 'Plus') &&
    (keys.some((modifier) => modifier !== 'Shift') || functionKey.test(key) ||
      (id.startsWith('terminal') && !keys.length && terminalKey.test(key)));
}

export function captureShortcut(id: ShortcutAction, event: KeyEvent) {
  const key = eventKey(event);
  const keys = eventModifiers(event);
  if (event.isComposing || !validShortcut(id, key, keys)) return null;
  return [...keys, key].join('+');
}

function concreteBindings(binding: string) {
  return binding.startsWith('Mod+') ? [binding.replace('Mod', 'Ctrl'), binding.replace('Mod', 'Cmd')] : [binding];
}

export function matchesShortcut(event: KeyEvent, binding: string) {
  if (event.defaultPrevented || event.isComposing) return false;
  return concreteBindings(binding).includes([...eventModifiers(event), eventKey(event)].join('+'));
}

export function shortcutConflict(shortcuts: Shortcuts, id: ShortcutAction) {
  const bindings = concreteBindings(shortcuts[id]);
  return shortcutIds.find((other) => other !== id && concreteBindings(shortcuts[other]).some((binding) => bindings.includes(binding)));
}

export function readShortcuts(saved: unknown): Shortcuts {
  const result = { ...defaultShortcuts };
  if (!saved || typeof saved !== 'object') return result;
  for (const id of shortcutIds) {
    const value = (saved as Partial<Shortcuts>)[id];
    if (typeof value !== 'string') continue;
    const parts = value.split('+');
    const key = parts.pop()!;
    if (value === defaultShortcuts[id] || (parts.join('+') === modifiers.filter((modifier) => parts.includes(modifier)).join('+') &&
      validShortcut(id, key, parts))) {
      result[id] = value;
    }
  }
  // Migrate new actions without overwriting an existing custom binding.
  for (const id of ['find', 'replace'] as const) {
    if (Object.hasOwn(saved, id) || !shortcutConflict(result, id)) continue;
    const key = id === 'find' ? 'F' : 'H';
    const candidates = [`Ctrl+Shift+${key}`, `Ctrl+Alt+${key}`, ...Array.from({ length: 24 }, (_, index) => `F${index + 1}`)];
    result[id] = candidates.find(binding => !shortcutConflict({ ...result, [id]: binding }, id))!;
  }
  return shortcutIds.some((id) => shortcutConflict(result, id)) ? { ...defaultShortcuts } : result;
}

export function formatShortcut(binding: string) {
  const labels: Record<string, string> = {
    Mod: 'Ctrl / Cmd', Backquote: '`', Plus: '+', Space: '空格', Escape: 'Esc',
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  };
  return binding.split('+').map((part) => labels[part] ?? part).join(' + ');
}
