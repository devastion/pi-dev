import { expect, test } from 'vite-plus/test';
import { lex, tokenize } from '../extensions/javascript-tokens.ts';

const texts = (source: string): Array<string> =>
  tokenize(source).map(({ kind, text }) =>
    kind === 'string' ? `"${text}"` : text,
  );

test('splits words, symbols and strings, and skips comments', () => {
  expect(texts('a.b("c\\"d", \'e\') // f\n/* g */')).toEqual([
    'a',
    '.',
    'b',
    '(',
    String.raw`"c\"d"`,
    ',',
    '"e"',
    ')',
  ]);
});

test('tells where each token stands, quotes included', () => {
  const source = "\uFEFFon('a', `b`)";

  expect(
    tokenize(source).map(({ start, end }) => source.slice(start, end)),
  ).toEqual(['on', '(', "'a'", ',', '`b`', ')']);
});

test('reads the code inside a template, not its text', () => {
  expect(texts('`x "y ${a({ b: `c ${d}` })} e` + f')).toEqual([
    '(',
    'a',
    '(',
    '{',
    'b',
    ':',
    '(',
    'd',
    ')',
    '}',
    ')',
    '+',
    '" e"',
    ')',
    '+',
    'f',
  ]);
});

test('joins the text and the code of a template', () => {
  expect(texts('`${a}/b${c}${d}` / e')).toEqual([
    '(',
    'a',
    '+',
    '"/b"',
    '+',
    'c',
    '+',
    'd',
    ')',
    '/',
    'e',
  ]);
});

test.each([
  ['after a keyword', 'case /"/: x', ['case', '/"/', ':', 'x']],
  ['after an operator', 'a = /[/"]/g; x', ['a', '=', '/[/"]/g', ';', 'x']],
  ['but not a division', 'a / b / x', ['a', '/', 'b', '/', 'x']],
  [
    'after the condition of an if',
    'if (a) /"/; x',
    ['if', '(', 'a', ')', '/"/', ';', 'x'],
  ],
  ['after a block', '{} /"/; x', ['{', '}', '/"/', ';', 'x']],
  ['but not after a call', 'f() / x / y', ['f', '(', ')', '/', 'x', '/', 'y']],
  [
    'but not after an increment',
    'a++ / x / y',
    ['a', '+', '+', '/', 'x', '/', 'y'],
  ],
  ['but not in a closing tag', '</a>/', ['<', '/', 'a', '>', '/']],
])('reads a regular expression %s', (_name, source, expected) => {
  expect(texts(source)).toEqual(expected);
});

test('ends a line comment at a carriage return', () => {
  expect(texts('// a\rb')).toEqual(['b']);
});

test('keeps a quote without a partner as a symbol', () => {
  expect(texts("<p>Don't</p>;\na('b')")).toContain('"b"');
  expect(texts(String.raw`'a\'b`)).toEqual(["'", 'a', '\\', "'", 'b']);
});

test.each([
  ['a template', 'a; `b', 3],
  ['a substitution', 'a; `${b', 6],
  ['a comment', 'a; /* b', 3],
  ['nothing', 'a; /* b */ `c`', undefined],
])('says where %s never ends', (_name, source, endlessAt) => {
  expect(lex(source).endlessAt).toBe(endlessAt);
});
