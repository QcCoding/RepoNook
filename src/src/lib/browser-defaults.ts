// Run after application handlers so a reserved browser key can still be assigned
// to an application action. Editing and terminal control keys remain available.
export function isBrowserShortcut(event: KeyboardEvent) {
  const key = event.key.toLowerCase();
  if (['f1', 'f3', 'f5', 'f6', 'f7', 'f10', 'f11', 'f12', 'browserback', 'browserforward', 'browserrefresh', 'browserhome', 'browsersearch', 'browserfavorites'].includes(key)) return true;
  if (event.altKey && !event.ctrlKey && !event.metaKey && ['arrowleft', 'arrowright', 'home', 'd', 'f', 'e'].includes(key)) return true;
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return false;
  if (['r', 'f', 'g', 'p', 's', 'o', 'l', 't', 'n', 'w', 'd', 'e', 'h', 'j', 'u', '+', '=', '-', '_', '0', 'tab', 'pageup', 'pagedown'].includes(key)) return true;
  if (/^[1-9]$/.test(key)) return true;
  return event.shiftKey && ['i', 'c', 'k', 'delete'].includes(key);
}

export function installBrowserDefaultGuards(target: Window = window) {
  const keydown = (event: KeyboardEvent) => { if (isBrowserShortcut(event)) event.preventDefault(); };
  const wheel = (event: WheelEvent) => { if (event.ctrlKey || event.metaKey) event.preventDefault(); };
  target.addEventListener('keydown', keydown);
  target.addEventListener('wheel', wheel, { passive: false });
  return () => { target.removeEventListener('keydown', keydown); target.removeEventListener('wheel', wheel); };
}
