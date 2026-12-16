export type ConfigFormat = 'JSON' | 'JSONC' | 'YAML' | 'TOML' | 'XML';
export const maxSyntaxIssues = 100;

export function configFormat(path: string): ConfigFormat | null {
  const file = path.replaceAll('\\', '/').toLowerCase();
  if (/\.(jsonc|code-workspace)$/.test(file) || /(?:^|\/)(?:ts|js)config(?:\.[^/]+)?\.json$/.test(file) ||
      /(?:^|\/)\.vscode\/[^/]+\.json$/.test(file)) return 'JSONC';
  if (file.endsWith('.json')) return 'JSON';
  if (/\.ya?ml$/.test(file)) return 'YAML';
  if (file.endsWith('.toml')) return 'TOML';
  if (/\.(xml|xsd|xslt?|svg|csproj|fsproj|vbproj|props|targets|resx|xaml|slnx)$/.test(file)) return 'XML';
  return null;
}

export interface SyntaxIssue {
  from: number;
  to: number;
  message: string;
}

export interface CheckRequest { id: number; format: ConfigFormat; text: string }
export interface CheckResult { id: number; issues: SyntaxIssue[] | null }
