import { expect, it } from 'vitest';
import { fitLayout } from './workspace-layout';
import { defaultPreferences } from './preferences';

it('reserves space for editors at minimum window size, without changing the saved layout', () => {
  const prefs = { ...defaultPreferences, leftWidth: 360, rightWidth: 560, outputHeight: 500 };
  const layout = fitLayout(1050, 680, prefs, {});
  expect(1050 - layout.leftWidth - layout.rightWidth - 8).toBeGreaterThanOrEqual(540);
  expect(layout.outputHeight).toBeLessThanOrEqual(170);
  expect(fitLayout(1800, 1150, prefs, {})).toMatchObject({ leftWidth: 360, rightWidth: 560, outputHeight: 500 });
  expect(fitLayout(1050, 680, prefs, { hideLeft: true, hideRight: true })).toMatchObject({ leftWidth: 0, rightWidth: 0 });
});
