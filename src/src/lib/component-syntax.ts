import type { HLJSApi, LanguageFn, Mode } from 'highlight.js';

function templateExpression(hljs: HLJSApi, vue: boolean): Mode {
  // All nested modes skip together so JavaScript receives the original, unbroken expression.
  const escape = { ...hljs.BACKSLASH_ESCAPE, skip: true };
  const literals: Mode[] = [
    { begin: /"/, end: /"/, skip: true, contains: [escape] },
    { begin: /'/, end: /'/, skip: true, contains: [escape] },
    { begin: /\x60/, end: /\x60/, skip: true, contains: [escape] },
    { begin: /\/\*/, end: /\*\//, skip: true },
    { begin: /\/\//, end: /$/, skip: true },
    { begin: /(?<=(?:[({\[=:,;!?&|]|\b(?:if|return|throw))\s*)\/(?![*/])/,
      end: /\/[dgimsuvy]*/, skip: true,
      contains: [escape, { begin: /\[/, end: /\]/, skip: true, contains: [escape] }] },
  ];
  return {
    begin: vue ? /\{\{/ : /\{(?:[#:@][a-z]+\b|\/(?:if|each|await|key|snippet)(?=\s*\}))?/,
    end: vue ? /\}\}/ : /\}/,
    beginScope: 'template-tag', endScope: 'template-tag',
    subLanguage: 'javascript',
    contains: [...literals, { begin: /\{/, end: /\}/, skip: true, contains: ['self', ...literals] }],
  };
}

// Inspect only unquoted parts of an opening tag when selecting its block language.
const attributeText = /(?:[^<>"']|"[^"]*"|'[^']*')*/;

function embeddedBlock(tag: 'script' | 'style', language: string, attributes: Mode[], lang?: RegExp): Mode {
  const name = tag + '(?=[\\s>])';
  const value = lang && `(?:${lang.source})`;
  const hasLang = lang ? `(?=${attributeText.source}\\slang\\s*=\\s*(?:"${value}"|'${value}'|${value}(?=[\\s/>])))` : '';
  return {
    scope: 'tag', begin: [/</, new RegExp(name + hasLang)], beginScope: { 2: 'name' },
    end: />/, contains: attributes,
    starts: { end: new RegExp('(?=</' + tag + '\\s*>)'), subLanguage: language },
  };
}

export function componentSyntax(name: 'Vue' | 'Svelte'): LanguageFn {
  const vue = name === 'Vue';
  return (hljs) => {
    const expression = templateExpression(hljs, vue);
    const attributes: Mode[] = [
      { scope: 'attr', match: /[^\s"'=/>{}]+/ },
      { scope: 'string', begin: /"/, end: /"/, contains: vue ? [] : [expression] },
      { scope: 'string', begin: /'/, end: /'/, contains: vue ? [] : [expression] },
    ];
    if (vue) {
      attributes.unshift({
        match: [/(?:v-|[:@#])[^\s="'/>]+/, /\s*=\s*/], scope: { 1: 'attr' },
        starts: { end: /(?=\s|\/?>)/, contains: [
          { begin: /"/, end: /"/, subLanguage: 'javascript', excludeBegin: true, excludeEnd: true, endsParent: true },
          { begin: /'/, end: /'/, subLanguage: 'javascript', excludeBegin: true, excludeEnd: true, endsParent: true },
        ] },
      });
    } else {
      attributes.unshift(expression);
    }
    const tag = { scope: 'tag', beginScope: { 2: 'name' }, end: /\/?>/, contains: attributes };
    return {
      name, case_insensitive: true, unicodeRegex: true,
      contains: [
        hljs.COMMENT(/<!--/, /-->/),
        // A self-closing script or style has no embedded source.
        { ...tag, begin: [/</, new RegExp(/(?:script|style)(?=[\s/])/.source + '(?=' + attributeText.source + '/>)')] },
        embeddedBlock('script', 'typescript', attributes, /ts|tsx|typescript/),
        embeddedBlock('script', 'javascript', attributes),
        embeddedBlock('style', 'scss', attributes, /scss/),
        embeddedBlock('style', 'less', attributes, /less/),
        embeddedBlock('style', 'css', attributes),
        { ...tag, begin: [/<\/?/, /[\p{L}_][\p{L}\d_.:-]*/u] },
        expression,
        { scope: 'symbol', match: /&(?:[\w]+|#\d+|#x[\da-f]+);/ },
      ],
    };
  };
}
