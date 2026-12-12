import { useEffect, useState } from 'react';
import type { Preferences, ProjectPreferences } from '../types';

export function fitLayout(width: number, height: number, prefs: Preferences, project: ProjectPreferences) {
  const left = project.hideLeft ? 0 : project.leftWidth ?? prefs.leftWidth;
  const right = project.hideRight ? 0 : project.rightWidth ?? prefs.rightWidth;
  const minLeft = left ? 180 : 0;
  const minRight = right ? 260 : 0;
  const space = Math.max(minLeft + minRight, width - 548);
  const scale = Math.min(1, (space - minLeft - minRight) / Math.max(1, left + right - minLeft - minRight));
  const leftWidth = Math.floor(minLeft + (left - minLeft) * scale);
  const rightWidth = Math.floor(minRight + (right - minRight) * scale);
  const maxHeight = Math.max(150, Math.min(500, height - 510));
  return { leftWidth, rightWidth, maxLeft: Math.min(360, space - rightWidth), maxRight: Math.min(560, space - leftWidth),
    outputHeight: Math.min(project.outputHeight ?? prefs.outputHeight, maxHeight), maxHeight };
}

export function useWorkspaceLayout(prefs: Preferences, project: ProjectPreferences) {
  const [size, setSize] = useState(() => [window.innerWidth, window.innerHeight]);
  useEffect(() => {
    const resize = () => setSize([window.innerWidth, window.innerHeight]);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  return fitLayout(size[0], size[1], prefs, project);
}
