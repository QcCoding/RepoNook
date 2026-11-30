import { describe, expect, it } from 'vitest';
import { displayDiffSections } from './display';
import { changedRanges, diffLanguage, highlightFile, presentDiff, type CodeSpan } from './diff-presentation';

function present(path: string, old: string[], next: string[]) {
  const content = [`@@ -${old.length ? 1 : 0},${old.length} +${next.length ? 1 : 0},${next.length} @@`, ...old.map((line) => '-' + line), ...next.map((line) => '+' + line), ''].join('\n');
  return presentDiff(displayDiffSections(content, undefined, path))[0];
}

describe('syntax and inline diff presentation', () => {
  it.each([
    ['Program.cs', 'public class App { string Name = "中文"; }', 'hljs-keyword'],
    ['script.csx', 'var value = 123;', 'hljs-number'],
    ['View.razor', '<h1>@Title</h1>\n@code { public string Title = "Hello"; }', 'hljs-keyword'],
    ['Index.cshtml', '<p>@Model.Name</p>\n@{ var title = "中文"; }', 'hljs-keyword'],
    ['App.csproj', '<Project Sdk="Microsoft.NET.Sdk" />', 'hljs-tag'],
    ['MainWindow.xaml', '<Window Title="Hello" />', 'hljs-tag'],
    ['App.tsx', 'const value: string = "text";', 'hljs-keyword'],
    ['App.jsx', 'const view = <div>Hello</div>;', 'hljs-keyword'],
    ['main.rs', 'pub fn main() { let value = 1; }', 'hljs-keyword'],
    ['config.json', '{"value": 1}', 'hljs-number'],
    ['page.html', '<div class="app">Hello</div>', 'hljs-tag'],
    ['app.css', '.app { color: red; }', 'hljs-selector-class'],
    ['readme.md', '# Hello', 'hljs-section'],
    ['app.yaml', 'version: true', 'hljs-literal'],
    ['run.sh', 'echo "Hello"', 'hljs-string'],
    ['run.ps1', 'Get-Content "README.md"', 'hljs-string'],
    ['.gitmodules', '[submodule "工具"]\n\tpath = tools', 'hljs-section'],
    ['.editorconfig', '[*.ts]\nindent_size = 2', 'hljs-attr'],
    ['Dockerfile.dev', 'FROM alpine', 'hljs-keyword'],
    ['Makefile', 'build: main.o\n\t$(CC) -o $@ $<', 'hljs-section'],
    ['CMakeLists.txt', 'add_executable(demo main.cxx)', 'hljs-keyword'],
    ['build.cmd', '@echo off\nif exist build exit /b 0', 'hljs-keyword'],
    ['theme.scss', '$base: 8px;', 'hljs-variable'],
    ['theme.less', '@base: 8px;', 'hljs-variable'],
    ['api.graphql', 'query Viewer { viewer { id } }', 'hljs-keyword'],
    ['build.gradle.kts', 'val version = "1.0"', 'hljs-keyword'],
    ['index.php', '<?php function hello() { return "Hello"; }', 'hljs-keyword'],
    ['Gemfile', 'gem "rake"', 'hljs-string'],
    ['App.swift', 'struct App { let version = 1 }', 'hljs-keyword'],
    ['main.dart', 'class App { final int version = 1; }', 'hljs-keyword'],
  ])('highlights %s and preserves every source character', (path, source, expected) => {
    const file = highlightFile(path, source);
    expect(file.flat().some((span) => span.className.includes(expected))).toBe(true);
    expect(file.map((line) => line.map((span) => span.text).join('')).join('\n')).toBe(source);
    const result = present(path, [], source.split('\n'));
    const tokens = result.rows.flatMap((row) => row.right);
    expect(tokens).toEqual(expect.arrayContaining([expect.objectContaining({ className: expect.stringContaining(expected) })]));
    expect(result.rows.map((row) => row.right.map((token) => token.text).join('')).join('\n')).toBe(source);
  });
  it.each([
    ['gitignore', ['app/.gitignore']], ['gitattributes', ['.gitattributes']],
    ['dotenv', ['.env', 'app\\.env.local', '.env.example', '.env.production.json']],
    ['dockerfile', ['Dockerfile', 'ci\\Dockerfile.DEV', 'Dockerfile.test.sh']],
    ['makefile', ['src/Makefile']], ['cmake', ['CMAKELists.TXT', 'cmake/toolchain.cmake']],
    ['cpp', ['app.cxx', 'app.C++', 'app.hh', 'app.hxx']],
    ['bash', ['.bashrc', '.bash_profile', '.zshrc']], ['xml', ['ui.vbproj', 'app.fsproj', 'app.slnx']],
    ['dos', ['build.bat', 'deploy.cmd']], ['graphql', ['api.gql']], ['kotlin', ['App.kt']],
    ['ruby', ['app.rb', 'app/Gemfile']],
    ['plaintext', ['README.txt', 'cmakelists.txt.bak', 'Dockerfile-dir/readme', 'myDockerfile.dev', '.envrc', 'Gemfile.lock', 'constructor']],
  ] as const)('selects %s by basename or extension', (language, paths) => {
    for (const path of paths) expect(diffLanguage(path), path).toBe(language);
  });
  it('distinguishes ignore negation and escaped globs from attributes and values', () => {
    const ignore = highlightFile('.gitignore', '# builds\n!dist/**/keep?.js\n\\!literal\\*');
    expect(ignore[0][0]).toMatchObject({ text: '# builds', className: 'hljs-comment' });
    expect(ignore[1].filter((span) => span.className.includes('hljs-meta')).map((span) => span.text)).toEqual(['!']);
    expect(ignore[1].filter((span) => span.className.includes('hljs-symbol')).map((span) => span.text)).toEqual(['**', '?']);
    expect(ignore[2].every((span) => span.className === 'hljs-string')).toBe(true);
    const line = highlightFile('.gitattributes', '"a b/*.txt" -text eol=lf !diff')[0];
    expect(line.filter((span) => span.className === 'hljs-attribute').map((span) => span.text)).toEqual(['-text', 'eol', '!diff']);
    expect(line).toContainEqual({ text: '=lf', className: 'hljs-literal' });
  });
  it('keeps dotenv comments out of quoted values and resumes at the next key', () => {
    const source = 'export FIRST="two\nlines # text" # comment\nWORD=don\'t\nEMPTY=\nLAST=1';
    const lines = highlightFile('.env.example', source);
    expect(lines.flat().filter((span) => span.className === 'hljs-comment').map((span) => span.text)).toEqual(['# comment']);
    expect(lines.flat().filter((span) => span.className === 'hljs-variable').map((span) => span.text)).toEqual(['FIRST', 'WORD', 'EMPTY', 'LAST']);
    expect(lines.map((line) => line.map((span) => span.text).join('')).join('\n')).toBe(source);
  });
  it.each(['vue', 'svelte'])('highlights template expressions, scripts and styles on both sides of a .%s diff', (ext) => {
    const template = ext === 'vue'
      ? '<p :title="x + 1">{{ { label: "a\\"}" }.label + 2 }}</p>'
      : '{#if x}<p title={x + 1}>{ { label: "a\\"}" }.label + 2 }</p>{/if}';
    const before = ['<!-- <script lang=ts> -->', '<script data-note=" lang=ts">', 'const x = 1;', '</script>',
      template, '<style>', '.item { width: 1px; }', '</style>'];
    const after = [before[0], '<script setup', " lang = 'ts'>", 'interface Item { id: number }', '</script>',
      template, '<style lang=less>@n: 1px;</style>', '<style lang="scss">$n: 2px;</style>'];
    const path = 'src/App.' + ext;
    const { rows } = present(path, before, after);
    const left = rows.flatMap((row) => row.left);
    const right = rows.flatMap((row) => row.right);
    // Inline change marks can split a single syntax token into several spans.
    const scopedText = (tokens: CodeSpan[], scope: string) => tokens.filter((span) => span.className.includes(scope)).map((span) => span.text).join('');
    expect(scopedText(left, 'javascript hljs-keyword')).toBe('const');
    expect(scopedText(left, 'css hljs-selector-class')).toBe('.item');
    const sourceTokens = highlightFile(path, after.join('\n'));
    for (const tokens of [sourceTokens.flat(), right]) {
      expect(scopedText(tokens, 'typescript hljs-keyword')).toBe('interface');
      expect(scopedText(tokens, 'hljs-name')).toContain('pp');
      expect(scopedText(tokens, 'javascript hljs-number')).toBe('12');
      expect(scopedText(tokens, 'less hljs-variable')).toBe('@n:');
      expect(scopedText(tokens, 'scss hljs-variable')).toBe('$n');
    }
    expect(sourceTokens.map((line) => line.map((span) => span.text).join(''))).toEqual(after);
    expect(rows.filter((row) => row.left.length).map((row) => row.left.map((span) => span.text).join(''))).toEqual(before);
    expect(rows.filter((row) => row.right.length).map((row) => row.right.map((span) => span.text).join(''))).toEqual(after);
  });
  it('resumes template highlighting after a self-closing Vue script', () => {
    const line = highlightFile('App.vue', '<script lang="ts" src="./app.ts" /><p>{{ true }}</p>')[0];
    expect(line).toContainEqual({ text: 'true', className: 'javascript hljs-literal' });
  });
  it('keeps Vue syntax around a long embedded asset in the editor and on both diff sides', () => {
    const markup = '<img src="data:image/png;base64,';
    const asset = markup.padEnd(1023, 'x') + '😀' + 'a'.repeat(21000) + '🌿' + 'b'.repeat(1021) + '">';
    const original = ['<template>', asset, '</template>', '<script lang="ts">', 'const count: number = 1;', '</script>'];
    const edited = [...original];
    edited[4] = 'const count: number = 2;';
    const source = highlightFile('组件.VUE', edited.join('\n'));
    const { rows } = present('组件.VUE', original, edited);
    for (const [lines, expected] of [[source, edited], [rows.map((row) => row.left), original], [rows.map((row) => row.right), edited]] as const) {
      expect(lines.map((line) => line.map((span) => span.text).join(''))).toEqual(expected);
      expect(lines[1].some((span) => span.text === 'img' && span.className.includes('hljs-name'))).toBe(true);
      expect(lines[1].some((span) => /[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/.test(span.text))).toBe(false);
      expect(lines[4].find((span) => span.text === 'const')?.className).toContain('typescript hljs-keyword');
    }
  });
  it('keeps braces in Svelte expression regexes distinct from block endings and division', () => {
    const source = '{#if /[}]/.test(value)}{/abc}/.test(value) ? 7 : 0}{:else}{total / count}{/if}';
    const tokens = highlightFile('App.svelte', source)[0];
    expect(tokens.find((span) => span.text === '7')?.className).toContain('javascript hljs-number');
    expect(tokens.filter((span) => span.className === 'hljs-template-tag').map((span) => span.text))
      .toEqual(['{#if', '}', '{', '}', '{:else', '}', '{', '}', '{/if', '}']);
    expect(tokens.map((span) => span.text).join('')).toBe(source);
  });
  it('tracks multiline syntax separately on both sides, including lines outside the viewport', () => {
    const old = ['/* comment', ...Array.from({ length: 1200 }, (_, index) => ` comment ${index}`), '*/', 'const value = 1;'];
    const next = [...old]; next[next.length - 1] = 'const value = 2;';
    const result = present('sample.ts', old, next);
    expect(result.rows[1100].right.every((token) => token.className.includes('hljs-comment'))).toBe(true);
    const changed = result.rows.at(-1)!;
    expect(changed.left.filter((token) => token.className.includes('diff-word-remove')).map((token) => token.text).join('')).toBe('1');
    expect(changed.right.filter((token) => token.className.includes('diff-word-add')).map((token) => token.text).join('')).toBe('2');
    expect(changed.right.find((token) => token.text === '2')?.className).toContain('hljs-number');
  });
  it('emphasizes multiple changed fragments while preserving Unicode and whitespace', () => {
    const result = present('data.unknown', ['const 名称 = "甲😀";\tvalue = 10;'], ['const 名称 = "乙😀";\tvalue = 20;']);
    expect(diffLanguage('data.unknown')).toBe('plaintext');
    expect(result.rows[0].left.filter((token) => token.className).map((token) => token.text)).toEqual(['甲', '1']);
    expect(result.rows[0].right.filter((token) => token.className).map((token) => token.text)).toEqual(['乙', '2']);
    expect(changedRanges('same', 'same')).toEqual({ left: [], right: [] });
    expect(changedRanges('', 'new').right).toEqual([{ start: 0, end: 3 }]);
  });
  it('handles additions, deletions, empty lines and markup as literal text', () => {
    const lines = ['<script>alert("test")</script>', '', ' 末行\r'];
    const result = present('text.txt', [], lines);
    expect(result.rows.map((row) => row.right.map((token) => token.text).join(''))).toEqual(lines);
    const csharp = ['/* first\r', ' second */\r', 'public string Text = "中文😀";\r', ''];
    expect(present('Windows.cs', [], csharp).rows.map((row) => row.right.map((token) => token.text).join(''))).toEqual(csharp);
    expect(present('text.txt', ['deleted'], []).rows[0].left[0].className).toBe('diff-word-remove');
  });
});
