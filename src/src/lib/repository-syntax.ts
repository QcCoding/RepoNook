import type { LanguageFn, Mode } from 'highlight.js';

// An escaped glob character is part of the literal path in either Git file.
const globTokens: Mode[] = [
  { match: /\\[^\r\n]/ },
  { scope: 'symbol', match: /\*+|\?|\[(?:\\.|[^\]\\\r\n])+\]/ },
];

export const gitignore: LanguageFn = () => ({
  name: 'Git ignore',
  contains: [
    { scope: 'comment', begin: /^#/, end: /$/ },
    { scope: 'string', begin: /^(?=[^\r\n])/, end: /$/,
      contains: [{ scope: 'meta', match: /^!/ }, ...globTokens] },
  ],
});

export const gitattributes: LanguageFn = () => ({
  name: 'Git attributes',
  contains: [
    { scope: 'comment', begin: /^[ \t]*#/, end: /$/ },
    { scope: 'string', begin: /^[ \t]*"/, end: /"|$/, contains: globTokens },
    { scope: 'string', begin: /^[ \t]*(?=[^\s])/, end: /(?=\s)|$/,
      contains: [{ scope: 'meta', match: /\[attr\]/ }, ...globTokens] },
    { scope: 'attribute', match: /[-!]?[\w.][\w.-]*/ },
    { begin: /=/, end: /(?=\s)|$/, scope: 'literal' },
  ],
});

export const dotenv: LanguageFn = (hljs) => ({
  name: 'dotenv',
  contains: [
    hljs.HASH_COMMENT_MODE,
    { match: [ /^[ \t]*(?:export\b[ \t]+)?/, /[\w.-]+/, /[ \t]*=[ \t]*/ ],
      scope: { 1: 'keyword', 2: 'variable' },
      starts: { end: /(?=#)|$/, contains: [
        { scope: 'string', begin: /"/, end: /"/, contains: [hljs.BACKSLASH_ESCAPE] },
        { scope: 'string', begin: /'/, end: /'/ },
        { scope: 'string', begin: /`/, end: /`/ },
        { scope: 'string', match: /[^#\r\n]+/ },
      ] } },
  ],
});
