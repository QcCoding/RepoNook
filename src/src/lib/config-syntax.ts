import { printParseErrorCode, visit } from 'jsonc-parser';
import { SaxesParser } from 'saxes';
import { parse as parseToml, TomlError } from 'smol-toml';
import { parseAllDocuments } from 'yaml';
import { maxSyntaxIssues, type ConfigFormat, type SyntaxIssue } from './config-format';

const jsonMessages: Record<string, string> = {
  InvalidSymbol: '无效的符号', InvalidNumberFormat: '数字格式无效', PropertyNameExpected: '需要用双引号包围的属性名',
  ValueExpected: '缺少值', ColonExpected: '缺少冒号', CommaExpected: '缺少逗号',
  CloseBraceExpected: '缺少右花括号 }', CloseBracketExpected: '缺少右方括号 ]', EndOfFileExpected: '根节点后存在多余内容',
  InvalidCommentToken: 'JSON 不允许注释', UnexpectedEndOfComment: '注释未闭合', UnexpectedEndOfString: '字符串未闭合',
  UnexpectedEndOfNumber: '数字不完整', InvalidUnicode: '无效的 Unicode 转义', InvalidEscapeCharacter: '无效的转义字符',
  InvalidCharacter: '字符串包含无效字符',
};

const yamlMessages: Record<string, string> = {
  BAD_INDENT: '缩进不正确，请检查同级内容是否对齐', TAB_AS_INDENT: '缩进必须使用空格，不能使用制表符',
  DUPLICATE_KEY: '存在重复的键', BAD_DQ_ESCAPE: '双引号字符串中有无效的转义字符',
  BLOCK_AS_IMPLICIT_KEY: '嵌套映射应换行并缩进', BAD_ALIAS: '别名格式错误', BAD_DIRECTIVE: '指令格式错误',
  BAD_SCALAR_START: '值的开头包含无效字符', MULTILINE_IMPLICIT_KEY: '隐式键不能跨行',
  BLOCK_IN_FLOW: '行内列表或映射中不能使用块结构，请检查是否缺少逗号',
};

const tomlMessages: Record<string, string> = {
  'invalid value': '缺少值或值的格式无效', 'unfinished string': '字符串未闭合', 'invalid date': '日期格式无效',
  'illegal character in key': '键名包含无效字符', 'unexpected end of key': '键名不完整',
  'illegal empty bare key': '键名不能为空', 'unfinished table': '内联表缺少右花括号 }',
  'unfinished array': '数组缺少右方括号 ]', 'expected end of table array declaration': '表数组声明缺少结束符 ]]',
  'illegal leading zero': '数字不能有多余的前导零', 'illegal underscore': '数字中的下划线位置不正确',
  'illegal character in numeric literal': '数字包含无效字符', 'unfinished numeric value': '数字不完整',
  'control characters are not allowed in strings': '字符串包含无效的控制字符，请检查引号或换行',
  'unrecognised escape sequence': '无效的转义字符', 'invalid unicode escape': '无效的 Unicode 转义',
  'incomplete key-value: cannot find end of key': '键值对不完整，请检查等号',
  'expected comma or end of structure': '缺少逗号或结束括号',
  'trying to redefine an already defined table or value': '重复定义了表或键',
  'trying to redefine an already defined value': '重复定义了键',
  'each key-value declaration must be followed by an end-of-line': '键值对后需要换行',
};

const xmlMessages: Record<string, string> = {
  'unquoted attribute value.': '属性值需要用引号包围', 'no whitespace between attributes.': '属性之间需要空格',
  'disallowed character in tag name.': '标签名包含无效字符', 'disallowed character in attribute name.': '属性名包含无效字符',
  'malformed comment.': '注释格式错误', 'XML declaration is incomplete.': 'XML 声明不完整',
  'attribute without value.': '属性缺少值', 'undefined entity.': '引用了未定义的实体',
  'documents may contain only one root.': '只能有一个根元素', 'document must contain a root element.': '缺少根元素',
  'unexpected end.': '文档未完整结束', 'text data outside of root node.': '根元素以外存在文本',
};

type Report = (from: number, to: number, message: string) => void;

function checkJson(text: string, comments: boolean, report: Report) {
  visit(text, {
    onError(code, offset, length) {
      const name = printParseErrorCode(code);
      if (!comments && (name === 'PropertyNameExpected' || name === 'ValueExpected') && /[}\]]/.test(text[offset])) {
        let prev = offset - 1;
        while (prev >= 0 && /\s/.test(text[prev])) prev--;
        if (text[prev] === ',') return report(prev, prev + 1, 'JSON 不允许尾逗号');
      }
      report(offset, offset + length, jsonMessages[name] ?? 'JSON 语法错误');
    },
  }, { disallowComments: !comments, allowTrailingComma: comments });
}

function checkYaml(text: string, report: Report) {
  // Parse syntax only. Converting to JS would unnecessarily expand aliases.
  for (const doc of parseAllDocuments(text, { prettyErrors: false })) {
    for (const error of doc.errors) {
      let message = yamlMessages[error.code] ?? error.message;
      if (error.message.includes('end with a ]')) message = '列表缺少右方括号 ] 或缩进不正确';
      if (error.message.includes('end with a }')) message = '映射缺少右花括号 } 或缩进不正确';
      if (error.message.startsWith('Missing closing')) message = '缺少结束引号或括号';
      if (error.message.startsWith('Implicit map keys need')) message = '键后缺少冒号，请检查键值对';
      if (error.message.startsWith('Unexpected , in flow')) message = '多余的逗号';
      report(error.pos[0], error.pos[1], message);
    }
  }
}

function checkToml(text: string, report: Report) {
  try {
    parseToml(text, { integersAsBigInt: 'asNeeded' });
  } catch (error) {
    if (!(error instanceof TomlError)) throw error;
    let start = 0;
    for (let i = 1; i < error.line; i++) start = text.indexOf('\n', start) + 1;
    const from = start + error.column - 1;
    const reason = error.message.split('\n', 1)[0].replace(/^Invalid TOML document: /, '');
    const inHeader = reason.startsWith('incomplete key-value') && text.slice(start, from).trimStart().startsWith('[');
    report(from, from + 1, inHeader ? '表头缺少右方括号 ]' : tomlMessages[reason] ?? reason);
  }
}

function checkXml(text: string, report: Report) {
  const parser = new SaxesParser({ xmlns: true });
  // Stop at the first malformed token. A broken tag would otherwise produce
  // misleading errors for each of its parents.
  try {
    parser.write(text).close();
  } catch (error) {
    if (!(error instanceof Error) || !/^\d+:\d+: /.test(error.message)) throw error;
    const reason = error.message.replace(/^\d+:\d+: /, '');
    const end = Math.min(parser.position, text.length);
    let from = Math.max(0, end - 1);
    let message = xmlMessages[reason] ?? reason;
    if (reason === 'unexpected close tag.' || reason.startsWith('unmatched closing tag:')) {
      from = Math.max(0, text.lastIndexOf('</', end - 1));
      message = '结束标签与开始标签不匹配';
    } else if (reason.startsWith('unclosed tag: ')) {
      from = text.length;
      message = '标签 <' + reason.slice('unclosed tag: '.length) + '> 未闭合';
    } else if (reason.startsWith('duplicate attribute: ') || reason.startsWith('unbound namespace prefix: ')) {
      message = reason.startsWith('duplicate') ? '属性重复定义' : '命名空间前缀未声明';
      from = Math.max(0, text.lastIndexOf('<', end - 1));
    }
    report(from, end, message);
  }
}

export function checkConfigSyntax(format: ConfigFormat, source: string): SyntaxIssue[] {
  // CodeMirror keeps the UTF-8 BOM in the saved document. Parsers expect
  // content after it, so translate offsets back before annotating the source.
  const bom = source.startsWith('\uFEFF') ? 1 : 0;
  const text = source.slice(bom);
  const issues: SyntaxIssue[] = [];
  const report: Report = (start, end, message) => {
    // Keep one extra issue to distinguish an exact count from a truncated list.
    if (issues.length > maxSyntaxIssues) return;
    const from = bom + Math.min(text.length, Math.max(0, start));
    const to = Math.max(from, bom + Math.min(text.length, end));
    if (issues.at(-1)?.from !== from) issues.push({ from, to, message });
  };
  switch (format) {
    case 'JSON':
    case 'JSONC': checkJson(text, format === 'JSONC', report); break;
    case 'YAML': checkYaml(text, report); break;
    case 'TOML': checkToml(text, report); break;
    case 'XML': checkXml(text, report); break;
  }
  return issues;
}
