import { presentDiff } from '../lib/diff-presentation';
import type { DisplayDiffSection } from '../lib/display';

self.onmessage = (event: MessageEvent<DisplayDiffSection[]>) => {
  self.postMessage(presentDiff(event.data));
};
