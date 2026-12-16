import type { Preferences } from '../types';
import { readOpenDefaults } from './file-preview';
import { defaultShortcuts, readShortcuts } from './shortcuts';

const KEY = 'reponook.preferences.v1';
export const defaultPreferences: Preferences = {
  projects: {}, pinned: [], openDefaults: {},
  recent: [], lastRepositoryPath: null, theme: 'dark', leftWidth: 232, rightWidth: 360, outputHeight: 240, showOutput: true,
  fontSize: 13, compactChanges: true, collapsedSections: { remote: true }, collapsedBranches: {}, collapsedFiles: {},
  conflictLayout: 'mixed',
  shortcuts: defaultShortcuts,
};

export function readPreferences(): Preferences {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (!value || typeof value !== 'object') return { ...defaultPreferences };
    const saved = value as Partial<Preferences>;
    const recent = Array.isArray(saved.recent) ? saved.recent.filter((item) => item && typeof item.path === 'string' && typeof item.name === 'string').slice(0, 20)
      .map((item) => ({ ...item, path: restorePath(item.path) })) : [];
    return {
      ...defaultPreferences,
      projects: projectSettings(saved.projects),
      openDefaults: readOpenDefaults(saved.openDefaults),
      pinned: strings(saved.pinned),
      recent,
      lastRepositoryPath: typeof saved.lastRepositoryPath === 'string' && saved.lastRepositoryPath
        ? restorePath(saved.lastRepositoryPath) : saved.lastRepositoryPath === undefined ? recent[0]?.path ?? null : null,
      theme: saved.theme === 'light' ? 'light' : 'dark',
      fontSize: clamp(saved.fontSize, 11, 16, 13),
      leftWidth: clamp(saved.leftWidth, 180, 360, 232), rightWidth: clamp(saved.rightWidth, 260, 560, 360),
      outputHeight: clamp(saved.outputHeight, 90, 500, 240), showOutput: saved.showOutput !== false,
      compactChanges: saved.compactChanges !== false,
      conflictLayout: saved.conflictLayout === 'columns' || saved.conflictLayout === 'stacked' ? saved.conflictLayout : 'mixed',
      collapsedSections: { ...defaultPreferences.collapsedSections, ...booleanRecord(saved.collapsedSections) }, collapsedBranches: booleanRecord(saved.collapsedBranches),
      collapsedFiles: booleanRecord(saved.collapsedFiles),
      shortcuts: readShortcuts(saved.shortcuts),
    };
  } catch { return { ...defaultPreferences }; }
}

function strings(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, 100) : [];
}

function projectSettings(raw: Preferences['projects'] | undefined): Preferences['projects'] {
  if (!raw || typeof raw !== 'object') return {};
  return Object.fromEntries(Object.entries(raw).filter(([, v]) => v && typeof v === 'object').map(([path, v]) => [path, {
    remote: typeof v.remote === 'string' ? v.remote : undefined,
    favoriteBranches: strings(v.favoriteBranches), recentBranches: strings(v.recentBranches),
    leftWidth: clamp(v.leftWidth, 180, 360, 232), rightWidth: clamp(v.rightWidth, 260, 560, 360),
    outputHeight: clamp(v.outputHeight, 90, 500, 240),
    hideLeft: v.hideLeft === true, hideRight: v.hideRight === true, hideBottom: v.hideBottom === true,
  }]));
}

function restorePath(path: string): string {
  return /^UNC\\[^\\]+\\[^\\]+/.test(path) ? `\\\\${path.slice(4)}` : path;
}

function booleanRecord(value: unknown): Record<string, boolean> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter(([, collapsed]) => typeof collapsed === 'boolean')) : {};
}

export function clamp(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

export function savePreferences(value: Preferences) {
  try { localStorage.setItem(KEY, JSON.stringify(value)); }
  catch { /* Preferences are optional; repository operations remain available. */ }
}
