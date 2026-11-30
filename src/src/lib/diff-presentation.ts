import { createLowlight } from 'lowlight';
import type { Element, Root, Text } from 'hast';
import type { LanguageFn } from 'highlight.js';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import rust from 'highlight.js/lib/languages/rust';
import csharp from 'highlight.js/lib/languages/csharp';
import xml from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import yaml from 'highlight.js/lib/languages/yaml';
import bash from 'highlight.js/lib/languages/bash';
import powershell from 'highlight.js/lib/languages/powershell';
import python from 'highlight.js/lib/languages/python';
import go from 'highlight.js/lib/languages/go';
import java from 'highlight.js/lib/languages/java';
import cpp from 'highlight.js/lib/languages/cpp';
import sql from 'highlight.js/lib/languages/sql';
import ini from 'highlight.js/lib/languages/ini';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import makefile from 'highlight.js/lib/languages/makefile';
import cmake from 'highlight.js/lib/languages/cmake';
import dos from 'highlight.js/lib/languages/dos';
import scss from 'highlight.js/lib/languages/scss';
import less from 'highlight.js/lib/languages/less';
import graphql from 'highlight.js/lib/languages/graphql';
import kotlin from 'highlight.js/lib/languages/kotlin';
import php from 'highlight.js/lib/languages/php';
import ruby from 'highlight.js/lib/languages/ruby';
import swift from 'highlight.js/lib/languages/swift';
import dart from 'highlight.js/lib/languages/dart';
import { diffChars } from 'diff';
import type { DisplayDiffSection } from './display';
import { dotenv, gitattributes, gitignore } from './repository-syntax';
import { componentSyntax } from './component-syntax';

export interface CodeSpan { text: string; className: string }
export interface PresentedRow { left: CodeSpan[]; right: CodeSpan[] }
export interface PresentedSection { language: string; rows: PresentedRow[] }
type Range = { start: number; end: number };
const maxSyntaxLineLength = 20000;
const longLineEdgeLength = 1024;

const razor: LanguageFn = () => ({
  name: 'Razor', subLanguage: 'xml', contains: [
    { className: 'comment', begin: /@\*/, end: /\*@/ },
    { begin: /@(?:(?:code|functions)\s*)?\{/, end: /\}/, subLanguage: 'csharp', contains: [
      { begin: /\{/, end: /\}/, subLanguage: 'csharp', contains: ['self'] },
    ] },
    { begin: /@\(/, end: /\)/, subLanguage: 'csharp', contains: [
      { begin: /\(/, end: /\)/, subLanguage: 'csharp', contains: ['self'] },
    ] },
    { begin: /@(?=[a-zA-Z_])/, end: /(?=[\s<;{])/, subLanguage: 'csharp' },
  ],
});
const syntax = createLowlight({
  javascript, typescript, rust, csharp, xml, css, json, markdown, yaml, bash, powershell, razor, python, go, java, cpp, sql, ini,
  gitignore, gitattributes, dotenv, dockerfile, makefile, cmake, dos,
  scss, less, graphql, kotlin, php, ruby, swift, dart,
  vue: componentSyntax('Vue'), svelte: componentSyntax('Svelte'),
});
const filenames: Record<string, string> = {
  '.gitignore': 'gitignore', '.gitattributes': 'gitattributes', '.gitmodules': 'ini', '.editorconfig': 'ini',
  dockerfile: 'dockerfile', makefile: 'makefile', 'cmakelists.txt': 'cmake',
  '.bashrc': 'bash', '.bash_profile': 'bash', '.zshrc': 'bash', '.env': 'dotenv', gemfile: 'ruby',
};
const extensions: Record<string, string> = {
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript', rs: 'rust',
  cs: 'csharp', csx: 'csharp', cshtml: 'razor', razor: 'razor',
  csproj: 'xml', props: 'xml', targets: 'xml', resx: 'xml', xaml: 'xml', xml: 'xml',
  html: 'xml', htm: 'xml', css: 'css', json: 'json', jsonc: 'json',
  md: 'markdown', markdown: 'markdown', yml: 'yaml', yaml: 'yaml',
  sh: 'bash', bash: 'bash', zsh: 'bash', ps1: 'powershell', psm1: 'powershell', psd1: 'powershell',
  py: 'python', go: 'go', java: 'java', c: 'cpp', h: 'cpp', cpp: 'cpp', cc: 'cpp', hpp: 'cpp',
  sql: 'sql', ini: 'ini', toml: 'ini', svg: 'xml', mdx: 'markdown',
  cxx: 'cpp', 'c++': 'cpp', hh: 'cpp', hxx: 'cpp', vbproj: 'xml', fsproj: 'xml', slnx: 'xml',
  cmake: 'cmake', bat: 'dos', cmd: 'dos', scss: 'scss', less: 'less', graphql: 'graphql', gql: 'graphql',
  kt: 'kotlin', kts: 'kotlin', php: 'php', rb: 'ruby', swift: 'swift', dart: 'dart',
  vue: 'vue', svelte: 'svelte',
};
export function diffLanguage(path: string): string {
  const file = path.split(/[/\\]/).at(-1)?.toLowerCase() ?? '';
  if (Object.hasOwn(filenames, file)) return filenames[file];
  if (file.startsWith('dockerfile.')) return 'dockerfile';
  if (file.startsWith('.env.')) return 'dotenv';
  const extension = file.slice(file.lastIndexOf('.') + 1);
  return Object.hasOwn(extensions, extension) ? extensions[extension] : 'plaintext';
}

function tokenize(text: string, language: string): CodeSpan[][] {
  const lines: CodeSpan[][] = [[]];
  const append = (value: string, className: string) => {
    value.split('\n').forEach((part, index) => {
      if (index) lines.push([]);
      if (part) lines.at(-1)!.push({ text: part, className });
    });
  };
  if (language === 'plaintext' || text.length > 2 * 1024 * 1024) {
    append(text, ''); return lines;
  }
  // Keep both ends of unusually long lines in the grammar's input. A single embedded
  // asset must not disable the template, script and style around it.
  const omissions = new Map<number, { offset: number; text: string }>();
  const input = text.length <= maxSyntaxLineLength ? text : text.split('\n').map((line, index) => {
    if (line.length <= maxSyntaxLineLength) return line;
    let start = longLineEdgeLength;
    let end = line.length - longLineEdgeLength;
    if (/[\uDC00-\uDFFF]/.test(line[start])) start++;
    if (/[\uDC00-\uDFFF]/.test(line[end])) end--;
    omissions.set(index, { offset: start, text: line.slice(start, end) });
    return line.slice(0, start) + ' ' + line.slice(end);
  }).join('\n');
  const visit = (node: Root | Element | Text, inherited = '') => {
    if (node.type === 'text') { append(node.value, inherited); return; }
    const own = node.type === 'element' ? (node.properties.className as string[] | undefined)?.join(' ') : '';
    const className = [inherited, own].filter(Boolean).join(' ');
    for (const child of node.children) if (child.type === 'element' || child.type === 'text') visit(child, className);
  };
  try { visit(syntax.highlight(language, input)); } catch { return text.split('\n').map((line) => [{ text: line, className: '' }]); }
  for (const [index, omitted] of omissions) {
    let position = 0;
    lines[index] = lines[index].flatMap((span) => {
      const offset = omitted.offset - position;
      position += span.text.length;
      if (offset < 0 || offset >= span.text.length) return [span];
      return [
        { ...span, text: span.text.slice(0, offset) },
        { text: omitted.text, className: '' },
        { ...span, text: span.text.slice(offset + 1) },
      ].filter((part) => part.text.length > 0);
    });
  }
  return lines;
}

export function highlightFile(file: string, text: string) {
  return tokenize(text, diffLanguage(file));
}

export function changedRanges(left: string, right: string): { left: Range[]; right: Range[] } {
  const ranges = { left: [] as Range[], right: [] as Range[] };
  if (left === right) return ranges;
  const changes = left.length + right.length < 20000 ? diffChars(left, right, { timeout: 12, maxEditLength: 2048 }) : undefined;
  if (!changes) return { left: left ? [{ start: 0, end: left.length }] : [], right: right ? [{ start: 0, end: right.length }] : [] };
  let oldOffset = 0; let newOffset = 0;
  for (const part of changes) {
    if (part.removed) ranges.left.push({ start: oldOffset, end: oldOffset + part.value.length });
    if (part.added) ranges.right.push({ start: newOffset, end: newOffset + part.value.length });
    if (!part.added) oldOffset += part.value.length;
    if (!part.removed) newOffset += part.value.length;
  }
  return ranges;
}

function emphasize(tokens: CodeSpan[], ranges: Range[], side: 'left' | 'right'): CodeSpan[] {
  let offset = 0;
  return tokens.flatMap((token) => {
    const start = offset; offset += token.text.length;
    const boundaries = [...new Set([start, offset, ...ranges.flatMap((range) => [range.start, range.end]).filter((value) => value > start && value < offset)])].sort((a, b) => a - b);
    return boundaries.slice(0, -1).map((from, index) => ({
      text: token.text.slice(from - start, boundaries[index + 1] - start),
      className: [token.className, ranges.some((range) => from >= range.start && from < range.end) ? `diff-word-${side === 'left' ? 'remove' : 'add'}` : ''].filter(Boolean).join(' '),
    }));
  });
}

export function presentDiff(sections: DisplayDiffSection[]): PresentedSection[] {
  return sections.map((section) => {
    const language = diffLanguage(section.path);
    const code = (side: 'left' | 'right') => section.rows.filter((row) => row.kind === 'code' && row[side]).map((row) => row[side]!.text.slice(1)).join('\n');
    const leftLines = tokenize(code('left'), language); const rightLines = tokenize(code('right'), language);
    let leftIndex = 0; let rightIndex = 0;
    const rows = section.rows.map((row): PresentedRow => {
      if (row.kind !== 'code') return { left: [], right: [] };
      const left = row.left ? leftLines[leftIndex++] ?? [] : [];
      const right = row.right ? rightLines[rightIndex++] ?? [] : [];
      const changed = row.left?.kind === 'remove' || row.right?.kind === 'add';
      const ranges = changed ? changedRanges(row.left?.text.slice(1) ?? '', row.right?.text.slice(1) ?? '') : { left: [], right: [] };
      return { left: emphasize(left, ranges.left, 'left'), right: emphasize(right, ranges.right, 'right') };
    });
    return { language, rows };
  });
}
