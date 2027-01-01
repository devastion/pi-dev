export interface Token {
  kind: 'string' | 'word' | 'symbol' | 'regexp';
  text: string;
  start: number;
  end: number;
}

export interface Comment {
  start: number;
  end: number;
  startsLine: boolean;
}

export interface Lexed {
  tokens: Array<Token>;
  comments: Array<Comment>;
  endlessAt: number | undefined;
}

type Quote = "'" | '"';

const TOKEN =
  /(?<space>\s+)|(?<comment>(?<=^\uFEFF?)#![^\n\r\u2028\u2029]*|\/\/[^\n\r\u2028\u2029]*|\/\*[\s\S]*?(?:\*\/|$))|(?<word>[\p{ID_Continue}$]+)|(?<symbol>[\s\S])/uy;
const STRING_BODY: Record<Quote, RegExp> = {
  "'": /'[^'\\\n]*(?:\\[\s\S][^'\\\n]*)*/y,
  '"': /"[^"\\\n]*(?:\\[\s\S][^"\\\n]*)*/y,
};
const TEMPLATE_TEXT = /(?:\\[\s\S]|\$(?!\{)|[^`\\$])*(?:`|\$\{)?/y;
const REGEXP = /\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/y;
const LINE_TERMINATORS = new Set(['\n', '\r', '\u2028', '\u2029']);
const BEFORE_REGEXP = new Set(
  'await case default delete do else in instanceof new of return throw typeof void yield'.split(
    ' ',
  ),
);
const CONTROL_KEYWORDS = new Set(['if', 'while', 'for', 'with']);

export function tokenize(source: string): Array<Token> {
  return lex(source).tokens;
}

export function lex(source: string): Lexed {
  const tokens: Array<Token> = [];
  const comments: Array<Comment> = [];
  const openBraces: Array<number> = [];
  const openParentheses: Array<boolean> = [];
  const unclosedUntil: Record<Quote, number> = { "'": 0, '"': 0 };
  let controlClose: Token | undefined;
  let closesRegExp: ((slash: number) => boolean) | undefined;
  let endlessAt: number | undefined;
  let lineHasCode = false;
  let position = 0;

  const match = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = position;
    const found = pattern.exec(source);
    position = found ? pattern.lastIndex : position;
    return found;
  };
  const add = (
    kind: Token['kind'],
    text: string,
    start: number,
    end = position,
  ): void => {
    tokens.push({ kind, text, start, end });
    lineHasCode = true;
  };
  const readTemplate = (): { text: string; ending: '`' | '${' | '' } => {
    const start = position;
    const chunk = match(TEMPLATE_TEXT)?.[0] ?? '';
    if (chunk.endsWith('${')) {
      openBraces.push(0);
      return { text: chunk.slice(0, -2), ending: '${' };
    }
    if (chunk.endsWith('`')) {
      return { text: chunk.slice(0, -1), ending: '`' };
    }
    endlessAt ??= start - 1;
    return { text: chunk, ending: '' };
  };
  const readString = (quote: Quote): boolean => {
    if (position < unclosedUntil[quote]) {
      return false;
    }
    const start = position;
    match(STRING_BODY[quote]);
    if (source[position] !== quote) {
      unclosedUntil[quote] = position;
      position = start;
      return false;
    }
    position += 1;
    add('string', source.slice(start + 1, position - 1), start);
    return true;
  };
  const readRegExp = (): boolean => {
    const next = source[position + 1];
    if (next === '*' || next === '/' || !allowsRegExp()) {
      return false;
    }
    closesRegExp ??= regExpClosers(source);
    const start = position;
    if (!closesRegExp(position) || !match(REGEXP)) {
      return false;
    }
    add('regexp', source.slice(start, position), start);
    return true;
  };
  const allowsRegExp = (): boolean => {
    const previous = tokens.at(-1);
    const before = tokens.at(-2);
    if (!previous || previous === controlClose) {
      return true;
    }
    if (previous.kind === 'string' || previous.kind === 'regexp') {
      return false;
    }
    if (previous.kind === 'word') {
      const isProperty = before?.text === '.' && tokens.at(-3)?.text !== '.';
      return !isProperty && BEFORE_REGEXP.has(previous.text);
    }
    switch (previous.text) {
      case ')':
      case ']':
        return false;
      case '}':
        return source[position + 1] !== '>';
      case '<':
        return previous.end !== position;
      case '+':
      case '-':
        return !(
          before?.text === previous.text && before.end === previous.start
        );
      case '!':
        return !(
          before?.end === previous.start &&
          (before.kind === 'word'
            ? !BEFORE_REGEXP.has(before.text)
            : before.text === ')' || before.text === ']')
        );
      default:
        return true;
    }
  };
  const opensControl = (): boolean => {
    const previous = tokens.at(-1);
    const isAwaited =
      previous?.text === 'await' && tokens.at(-2)?.text === 'for';
    const keyword = isAwaited ? 'for' : (previous?.text ?? '');
    return (
      previous?.kind === 'word' &&
      CONTROL_KEYWORDS.has(keyword) &&
      tokens.at(isAwaited ? -3 : -2)?.text !== '.'
    );
  };
  const readSymbol = (symbol: string, start: number): void => {
    const depth = openBraces.at(-1);
    if (depth !== undefined && (symbol === '{' || symbol === '}')) {
      openBraces[openBraces.length - 1] = depth + (symbol === '{' ? 1 : -1);
    }
    const isControlOpen = symbol === '(' && opensControl();
    add('symbol', symbol, start);
    if (symbol === '(') {
      openParentheses.push(isControlOpen);
    } else if (symbol === ')' && openParentheses.pop()) {
      controlClose = tokens.at(-1);
    }
  };
  const readToken = (): void => {
    const start = position;
    const { space, comment, word, symbol } = match(TOKEN)?.groups ?? {};
    if (space !== undefined) {
      lineHasCode &&= !space.includes('\n');
    } else if (comment !== undefined) {
      comments.push({ start, end: position, startsLine: !lineHasCode });
      lineHasCode = true;
      if (
        comment.startsWith('/*') &&
        (comment.length < 4 || !comment.endsWith('*/'))
      ) {
        endlessAt ??= start;
      }
    } else if (word !== undefined) {
      add('word', word, start);
    } else if (symbol !== undefined) {
      readSymbol(symbol, start);
    }
  };

  while (position < source.length) {
    const start = position;
    const char = source[position];
    if (char === '`') {
      position += 1;
      const { text, ending } = readTemplate();
      if (ending === '${') {
        add('symbol', '(', start);
      } else {
        add('string', text, start);
      }
    } else if (char === '}' && openBraces.at(-1) === 0) {
      position += 1;
      openBraces.pop();
      const { text, ending } = readTemplate();
      const end = position - ending.length;
      if (text) {
        add('symbol', '+', start, start + 1);
        add('string', text, start + 1, end);
      }
      if (ending === '`') {
        add('symbol', ')', end);
      } else if (ending === '${') {
        add('symbol', '+', text ? end : start);
      }
    } else if ((char === "'" || char === '"') && readString(char)) {
      continue;
    } else if (char !== '/' || !readRegExp()) {
      readToken();
    }
  }
  if (openBraces.length > 0) {
    endlessAt ??= source.length - 1;
  }
  return { tokens, comments, endlessAt };
}

function regExpClosers(source: string): (slash: number) => boolean {
  const outside = new Uint8Array(source.length + 2);
  const inClass = new Uint8Array(source.length + 2);
  for (let index = source.length - 1; index >= 0; index -= 1) {
    const char = source[index] ?? '';
    if (char === '\n') {
      continue;
    }
    if (char === '\\') {
      if (!LINE_TERMINATORS.has(source[index + 1] ?? '')) {
        outside[index] = outside[index + 2] ?? 0;
        inClass[index] = inClass[index + 2] ?? 0;
      }
      continue;
    }
    const after = outside[index + 1] ?? 0;
    const classAfter = inClass[index + 1] ?? 0;
    if (char === '/') {
      outside[index] = 1;
    } else {
      outside[index] = char === '[' ? classAfter : after;
    }
    inClass[index] = char === ']' ? after : classAfter;
  }
  return (slash) => outside[slash + 1] === 1;
}
