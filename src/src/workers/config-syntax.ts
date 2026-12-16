import type { CheckRequest, CheckResult } from '../lib/config-format';
import { checkConfigSyntax } from '../lib/config-syntax';

self.onmessage = ({ data: { id, format, text } }: MessageEvent<CheckRequest>) => {
  const result: CheckResult = { id, issues: null };
  try {
    result.issues = checkConfigSyntax(format, text);
  } catch {
    // A parser limit or failure must never be presented as a successful check.
  }
  self.postMessage(result);
};
