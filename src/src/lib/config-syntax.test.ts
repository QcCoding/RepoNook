import { describe, expect, it } from 'vitest';
import { configFormat } from './config-format';
import { checkConfigSyntax as check } from './config-syntax';

it('selects the syntax by file name and recognizes comment-friendly project configuration', () => {
  for (const [path, format] of Object.entries({
    'package.json': 'JSON', 'data.JSONC': 'JSONC', 'tsconfig.json': 'JSONC', 'src/jsconfig.test.json': 'JSONC',
    'D:\\repo\\.vscode\\settings.json': 'JSONC', 'dev.code-workspace': 'JSONC', 'other/settings.json': 'JSON',
    'ci/build.YML': 'YAML', 'compose.yaml': 'YAML', 'Cargo.toml': 'TOML', 'app.XML': 'XML',
    'Project.csproj': 'XML', 'index.html': null, 'app.json.bak': null, 'notes.txt': null,
  })) expect(configFormat(path), path).toBe(format);
});

describe('configuration syntax', () => {
  it('applies strict JSON rules only when comments and trailing commas are disallowed', () => {
    const source = '// 配置\n{"n": [1,],}';
    expect(check('JSONC', source)).toEqual([]);
    expect(check('JSON', source).map(issue => issue.message)).toEqual([
      'JSON 不允许注释', 'JSON 不允许尾逗号', 'JSON 不允许尾逗号',
    ]);
    expect(check('JSONC', '{"n":}')).toEqual([{ from: 5, to: 6, message: '缺少值' }]);
    expect(check('JSON', '{"n":1,}')).toEqual([{ from: 6, to: 7, message: 'JSON 不允许尾逗号' }]);
    expect(check('JSON', '[1,2')).toEqual([{ from: 4, to: 4, message: '缺少右方括号 ]' }]);
  });

  it('uses editor offsets for BOM, Chinese characters, surrogate pairs and multiple errors', () => {
    const source = '\uFEFF{"图标":"😀"\n "b":1 "c":2}';
    expect(check('JSON', source)).toEqual(['"b"', '"c"'].map(token => ({
      from: source.indexOf(token), to: source.indexOf(token) + token.length, message: '缺少逗号',
    })));
    expect(check('JSON', '\uFEFF{"名称":"配置"}')).toEqual([]);
  });

  it('checks every YAML document, locating indentation, duplicate keys and incomplete lists', () => {
    expect(check('YAML', 'a: &a [1, 2]\nb: *a\n---\na: 2')).toEqual([]);
    expect(check('YAML', 'a: 1\na: 2')).toEqual([{ from: 5, to: 6, message: '存在重复的键' }]);
    expect(check('YAML', 'x:\n\tvalue: 4')[0]).toMatchObject({ from: 3, message: expect.stringContaining('制表符') });
    const source = 'a: 1\n---\nb: [1,';
    expect(check('YAML', source)[0]).toMatchObject({ from: source.length, to: source.length });
  });

  it('maps TOML line and column positions back to editor offsets without losing large integers', () => {
    expect(check('TOML', '[demo]\nx = 9223372036854775807')).toEqual([]);
    expect(check('TOML', '[demo]\na = ')).toEqual([{ from: 11, to: 11, message: '缺少值或值的格式无效' }]);
    expect(check('TOML', '[a]\na = 1\na = 2')[0]).toMatchObject({ from: 10, message: expect.stringContaining('重复') });
  });

  it('checks XML namespaces, malformed attributes, closing tags and the end of input', () => {
    expect(check('XML', '\uFEFF<?xml version="1.0"?><a xmlns:t="urn:test"><t:b>内容</t:b></a>')).toEqual([]);
    expect(check('XML', '<a>\n  <b></a>')).toEqual([{ from: 9, to: 13, message: '结束标签与开始标签不匹配' }]);
    expect(check('XML', '<a x=b/>')[0]).toMatchObject({ from: 5, message: '属性值需要用引号包围' });
    expect(check('XML', '<a>')).toEqual([{ from: 3, to: 3, message: '标签 <a> 未闭合' }]);
  });

  it('only accepts empty files for formats allowing empty documents', () => {
    for (const format of ['JSON', 'JSONC', 'XML'] as const) {
      expect(check(format, '')[0]).toMatchObject({ from: 0, to: 0 });
    }
    for (const format of ['YAML', 'TOML'] as const) expect(check(format, '')).toEqual([]);
  });
});
