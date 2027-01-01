import { lex } from '../javascript-tokens.ts';
import type { Comment, Token } from '../javascript-tokens.ts';

export interface ModuleImport {
  module: string;
  line: number;
  names: Map<string, string>;
  namespaces: Set<string>;
}

export interface Range {
  start: number;
  end: number;
}

export interface Code {
  length: number;
  word: (index: number) => string | undefined;
  literal: (index: number) => string | undefined;
  hidesLettersInEscapes: (index: number) => boolean;
  isName: (index: number) => boolean;
  isProperty: (index: number) => boolean;
  receiver: (member: number) => number | undefined;
  chainStart: (member: number) => number;
  callOpen: (callee: number) => number | undefined;
  line: (index: number) => number;
  lineAt: (offset: number) => number;
  closing: (open: number) => number;
  opening: (close: number) => number | undefined;
  enclosing: (index: number) => number | undefined;
  callArguments: (open: number) => Array<Range>;
  definition: (name: string, use: number) => Range | undefined;
  declaredFunction: (name: string) => number | undefined;
  returns: (name: string, use: number) => Array<Range>;
  loaders: () => Set<string>;
  imports: () => Array<ModuleImport>;
  importedName: (local: string) => string;
  isReadAsText: (start: number, end: number) => boolean;
  endlessAt: number | undefined;
  spend: (steps: number) => boolean;
  isExhausted: () => boolean;
}

interface Literal {
  value: string;
  hidesLetters: boolean;
}

interface Definition {
  at: number;
  start: number | undefined;
  range?: Range;
}

interface Definitions {
  inScope: Map<string, Map<number, Array<Definition>>>;
  anywhere: Map<string, Array<Definition>>;
}

const OPENERS = new Set(['(', '[', '{']);
const CLOSERS = new Set([')', ']', '}']);
const DECLARATIONS = new Set(['const', 'let', 'var']);
const NO_VALUE_FOLLOWS = new Set([';', 'of', 'in', ...DECLARATIONS]);
const ANNOTATION_TOKENS = 30;
const CLAUSE_TOKENS = 400;
const STEPS_PER_TOKEN = 8;
const FEWEST_STEPS = 10_000;

const ESCAPE =
  /\\(x[\da-fA-F]{2}|u[\da-fA-F]{4}|u\{[\da-fA-F]{1,6}\}|[0-7]{1,3}|\r\n|[\s\S])/g;
const NUMERIC_ESCAPE = /^(?:[xu]\{?([\da-fA-F]{2,6})\}?|([0-7]{1,3}))$/;
const ESCAPED_CHARACTERS: Record<string, string> = {
  n: '\n',
  t: '\t',
  r: '\r',
  b: '\b',
  f: '\f',
  v: '\v',
  '\n': '',
  '\r': '',
  '\r\n': '',
  '\u2028': '',
  '\u2029': '',
};
const PLAIN_CHARACTER = /^[A-Za-z_./]$/;

export function readCodeTokens(source: string): Code {
  const { tokens, comments, endlessAt } = lex(source);
  const lineStarts = [...source.matchAll(/\n/g)].map(({ index }) => index);
  const word = (index: number): string | undefined => {
    const token = tokens[index];
    return token?.kind === 'string' ? undefined : token?.text;
  };
  const isTemplateHead = (token: Token | undefined): boolean =>
    token?.text === '(' && source[token.start] === '`';
  const literals = new Map<number, Literal>();
  const readLiteral = (index: number): Literal | undefined => {
    const token = tokens[index];
    if (!token || (token.kind !== 'string' && !isTemplateHead(token))) {
      return undefined;
    }
    let literal = literals.get(index);
    if (!literal) {
      literal = decodeEscapes(
        token.kind === 'string'
          ? token.text
          : source.slice(token.start + 1, token.end - 2),
      );
      literals.set(index, literal);
    }
    return literal;
  };
  const isProperty = (index: number): boolean =>
    word(index - 1) === '.' && word(index - 2) !== '.';
  const receiver = (member: number): number | undefined => {
    if (!isProperty(member)) {
      return undefined;
    }
    return word(member - 2) === '?' ? member - 3 : member - 2;
  };
  let chainStarts: Int32Array | undefined;
  const readChainStarts = (): Int32Array => {
    const starts = new Int32Array(tokens.length);
    for (let index = 0; index < tokens.length; index += 1) {
      const above = receiver(index);
      starts[index] =
        above !== undefined && tokens[above]?.kind === 'word'
          ? (starts[above] ?? above)
          : index;
    }
    return starts;
  };
  const chainStart = (member: number): number =>
    (chainStarts ??= readChainStarts())[member] ?? member;
  const callOpen = (callee: number): number | undefined => {
    if (word(callee + 1) === '(') {
      return callee + 1;
    }
    return word(callee + 1) === '?' &&
      word(callee + 2) === '.' &&
      word(callee + 3) === '('
      ? callee + 3
      : undefined;
  };
  const lineAt = (offset: number): number =>
    countBefore(lineStarts, offset, (start) => start) + 1;
  const line = (index: number): number => lineAt(tokens[index]?.start ?? 0);
  const { closers, openers, enclosers, braces } = matchBrackets(
    tokens.length,
    word,
  );
  const closing = (open: number): number => closers.get(open) ?? tokens.length;
  let stepsLeft = STEPS_PER_TOKEN * tokens.length + FEWEST_STEPS;
  const spend = (steps: number): boolean => {
    stepsLeft -= steps;
    return stepsLeft >= 0;
  };
  const callArguments = (open: number): Array<Range> => {
    const end = closing(open);
    const ranges: Array<Range> = [];
    let start = open + 1;
    for (let index = start; index <= end && spend(1); index += 1) {
      if (index === end || word(index) === ',') {
        if (index > start) {
          ranges.push({ start, end: index });
        }
        start = index + 1;
      } else if (OPENERS.has(word(index) ?? '')) {
        index = closing(index);
      }
    }
    return ranges;
  };
  const expressionEnd = (start: number): number => {
    let index = start;
    for (; index < tokens.length && spend(1); index += 1) {
      const text = word(index) ?? '';
      const previous = tokens[index - 1];
      const startsStatement =
        index > start &&
        tokens[index]?.kind === 'word' &&
        (DECLARATIONS.has(text) ||
          ((previous?.kind !== 'symbol' || previous.text === ')') &&
            !['new', 'await'].includes(previous?.text ?? '')));
      if (text === ';' || text === ',' || CLOSERS.has(text)) {
        break;
      }
      if (startsStatement) {
        break;
      }
      if (OPENERS.has(text)) {
        index = closing(index);
      }
    }
    return index;
  };
  const assignedValue = (declaration: number): number | undefined => {
    const last = declaration + ANNOTATION_TOKENS;
    for (let index = declaration + 2; index < last; index += 1) {
      const text = word(index) ?? '';
      if (text === '=') {
        return index + 1;
      }
      if (NO_VALUE_FOLLOWS.has(text)) {
        break;
      }
      if (OPENERS.has(text)) {
        index = closing(index);
      }
    }
    return undefined;
  };
  const isAssignment = (index: number): boolean =>
    tokens[index]?.kind === 'word' &&
    word(index + 1) === '=' &&
    !['=', '>'].includes(word(index + 2) ?? '') &&
    ([';', '{', '}', ')'].includes(word(index - 1) ?? ';') ||
      line(index - 1) < line(index));
  const declaringScope = (
    scopes: Map<number, Array<Definition>>,
    index: number,
  ): Array<Definition> | undefined => {
    for (let scope = braces[index] ?? -1; spend(1);) {
      const found = scopes.get(scope);
      if (found || scope === -1) {
        return found;
      }
      scope = braces[scope] ?? -1;
    }
    return undefined;
  };
  const declarationScope = (declaration: number): number => {
    const open = enclosers[declaration] ?? -1;
    const body = closing(open) + 1;
    const isLoopHead =
      word(open) === '(' && word(open - 1) === 'for' && word(body) === '{';
    return isLoopHead ? body : (braces[declaration] ?? -1);
  };
  let definitions: Definitions | undefined;
  const readDefinitions = (): Definitions => {
    const inScope: Definitions['inScope'] = new Map();
    const anywhere: Definitions['anywhere'] = new Map();
    for (let index = 0; index < tokens.length; index += 1) {
      const text = word(index) ?? '';
      const name = word(index + 1);
      if (DECLARATIONS.has(text) && name) {
        const definition = { at: index, start: assignedValue(index) };
        const scopes =
          inScope.get(name) ?? new Map<number, Array<Definition>>();
        const scope = declarationScope(index);
        scopes.set(scope, appended(scopes.get(scope), definition));
        inScope.set(name, scopes);
        anywhere.set(name, appended(anywhere.get(name), definition));
        continue;
      }
      const scopes = inScope.get(text);
      if (scopes && isAssignment(index)) {
        declaringScope(scopes, index)?.push({ at: index, start: index + 2 });
      }
    }
    return { inScope, anywhere };
  };
  const value = (found: Array<Definition>, use: number): Range | undefined => {
    const before = countBefore(found, use, ({ at }) => at);
    const nearest = found[Math.max(before - 1, 0)];
    if (nearest?.start === undefined) {
      return undefined;
    }
    nearest.range ??= {
      start: nearest.start,
      end: expressionEnd(nearest.start),
    };
    return nearest.range;
  };
  const definition = (name: string, use: number): Range | undefined => {
    const { inScope, anywhere } = (definitions ??= readDefinitions());
    const scopes = inScope.get(name);
    if (!scopes) {
      return undefined;
    }
    for (let scope = braces[use] ?? -1; spend(1); scope = braces[scope] ?? -1) {
      const found = scopes.get(scope);
      if (found) {
        return value(found, use);
      }
      if (scope === -1) {
        return value(anywhere.get(name) ?? [], use);
      }
    }
    return undefined;
  };
  let functions: Map<string, number> | undefined;
  const declaredFunction = (name: string): number | undefined => {
    if (!functions) {
      functions = new Map();
      for (let index = 0; index < tokens.length; index += 1) {
        const declared = word(index + 1);
        if (word(index) === 'function' && declared) {
          functions.set(declared, index);
        }
      }
    }
    return functions.get(name);
  };
  const functionBody = (start: number): number | undefined => {
    const at = word(start) === 'async' ? start + 1 : start;
    if (word(at) === 'function') {
      const open = nextAfter(at + 1, (index) => word(index) === '(');
      return open === undefined
        ? undefined
        : nextAfter(closing(open) + 1, (index) => word(index) === '{');
    }
    const isListed = word(at) === '(';
    const afterParameters = (isListed ? closing(at) : at) + 1;
    const arrow = nextAfter(
      afterParameters,
      (index) => word(index) === '=' && word(index + 1) === '>',
    );
    return arrow !== undefined && (isListed || arrow === afterParameters)
      ? arrow + 2
      : undefined;
  };
  const returns = (name: string, use: number): Array<Range> => {
    const start = declaredFunction(name) ?? definition(name, use)?.start;
    const body = start === undefined ? undefined : functionBody(start);
    if (body === undefined) {
      return [];
    }
    if (word(body) !== '{') {
      return [{ start: body, end: expressionEnd(body) }];
    }
    const found: Array<Range> = [];
    const end = Math.min(closing(body), tokens.length);
    for (let index = body + 1; index < end && spend(1); index += 1) {
      if (word(index) === 'return' && !isProperty(index)) {
        found.push({ start: index + 1, end: expressionEnd(index + 1) });
      }
    }
    return found;
  };
  const isReadAsText = (offset: number, end: number): boolean => {
    const token =
      tokens[countBefore(tokens, offset + 1, ({ start }) => start) - 1];
    if (token && offset < token.end) {
      return (
        token.start === offset &&
        end <= token.end &&
        (token.kind === 'string' || isTemplateHead(token))
      );
    }
    const comment: Comment | undefined =
      comments[countBefore(comments, offset + 1, ({ start }) => start) - 1];
    return comment !== undefined && offset < comment.end && comment.startsLine;
  };

  let loaders: Set<string> | undefined;
  let aliases: Map<string, string> | undefined;
  let imports: Array<ModuleImport> | undefined;
  const importedName = (local: string): string => {
    aliases ??= new Map(code.imports().flatMap(({ names }) => [...names]));
    return aliases.get(local) ?? local;
  };
  const code: Code = {
    length: tokens.length,
    word,
    literal: (index) => readLiteral(index)?.value,
    hidesLettersInEscapes: (index) => readLiteral(index)?.hidesLetters ?? false,
    isName: (index) => tokens[index]?.kind === 'word',
    isProperty,
    receiver,
    chainStart,
    callOpen,
    line,
    lineAt,
    closing,
    opening: (close) => openers.get(close),
    enclosing: (index) => {
      const open = enclosers[index] ?? -1;
      return open === -1 ? undefined : open;
    },
    callArguments,
    definition,
    declaredFunction,
    returns,
    loaders: () => (loaders ??= requireNames(code)),
    imports: () => (imports ??= readImports(code)),
    importedName,
    isReadAsText,
    endlessAt,
    spend,
    isExhausted: () => stepsLeft < 0,
  };
  return code;
}

function nextAfter(
  start: number,
  found: (index: number) => boolean,
): number | undefined {
  for (let index = start; index < start + ANNOTATION_TOKENS; index += 1) {
    if (found(index)) {
      return index;
    }
  }
  return undefined;
}

function decodeEscapes(raw: string): Literal {
  let hidesLetters = false;
  const value = raw.replaceAll(ESCAPE, (whole, body: string) => {
    const [, hexadecimal, octal] = NUMERIC_ESCAPE.exec(body) ?? [];
    if (hexadecimal === undefined && octal === undefined) {
      return ESCAPED_CHARACTERS[body] ?? body;
    }
    const point = Number.parseInt(
      hexadecimal ?? octal ?? '',
      hexadecimal === undefined ? 8 : 16,
    );
    if (point > 0x10_ff_ff) {
      return whole;
    }
    const character = String.fromCodePoint(point);
    hidesLetters ||= PLAIN_CHARACTER.test(character);
    return character;
  });
  return { value, hidesLetters };
}

function appended<Item>(list: Array<Item> | undefined, item: Item) {
  const grown = list ?? [];
  grown.push(item);
  return grown;
}

function countBefore<Item>(
  sorted: Array<Item>,
  limit: number,
  position: (item: Item) => number,
): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const item = sorted[middle];
    if (item !== undefined && position(item) < limit) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

function matchBrackets(
  length: number,
  word: (index: number) => string | undefined,
) {
  const closers = new Map<number, number>();
  const openers = new Map<number, number>();
  const enclosers = new Int32Array(length);
  const braces = new Int32Array(length);
  const open: Array<number> = [];
  const openBraces: Array<number> = [];
  for (let index = 0; index < length; index += 1) {
    const text = word(index) ?? '';
    if (CLOSERS.has(text)) {
      const start = open.pop();
      if (start !== undefined) {
        closers.set(start, index);
        openers.set(index, start);
        if (openBraces.at(-1) === start) {
          openBraces.pop();
        }
      }
    }
    enclosers[index] = open.at(-1) ?? -1;
    braces[index] = openBraces.at(-1) ?? -1;
    if (OPENERS.has(text)) {
      open.push(index);
      if (text === '{') {
        openBraces.push(index);
      }
    }
  }
  return { closers, openers, enclosers, braces };
}

function requireNames(code: Code): Set<string> {
  const factories = new Set(['createRequire']);
  const names = new Set(['require']);
  for (let index = 0; index < code.length; index += 1) {
    const name = code.word(index) ?? '';
    if (name === 'createRequire' && code.word(index + 1) === 'as') {
      factories.add(code.word(index + 2) ?? '');
    }
    if (!factories.has(name) || code.callOpen(index) === undefined) {
      continue;
    }
    const equals = code.chainStart(index) - 1;
    if (code.word(equals) === '=') {
      const annotated = code.word(equals - 2) === ':';
      names.add(code.word(equals - (annotated ? 3 : 1)) ?? '');
    }
  }
  return names;
}

function loadedModule(code: Code, index: number): string | undefined {
  const name = code.word(index) ?? '';
  const open = code.callOpen(index);
  if (open === undefined || code.word(index - 1) === 'typeof') {
    return undefined;
  }
  if (name === 'createRequire') {
    const close = code.closing(open);
    return code.word(close + 1) === '(' ? code.literal(close + 2) : undefined;
  }
  const isLoader =
    name === 'getBuiltinModule' ||
    (name === '_load' && code.isProperty(index)) ||
    (name === 'import' && !code.isProperty(index)) ||
    (code.loaders().has(name) &&
      (!code.isProperty(index) ||
        ['module', 'mainModule'].includes(code.word(index - 2) ?? '')));
  return isLoader ? code.literal(open + 1) : undefined;
}

function readImports(code: Code): Array<ModuleImport> {
  const found: Array<ModuleImport> = [];
  for (let index = 0; index < code.length; index += 1) {
    const keyword = code.word(index);
    if (keyword === undefined) {
      continue;
    }
    const module = loadedModule(code, index);
    if (module !== undefined) {
      found.push({
        module,
        line: code.line(index),
        ...assignedBindings(code, index),
      });
    } else if (
      (keyword === 'import' || keyword === 'export') &&
      !code.isProperty(index) &&
      code.word(index + 1) !== '('
    ) {
      const statement = staticImport(code, index);
      if (statement) {
        found.push(statement);
      }
    }
  }
  return found;
}

function staticImport(code: Code, keyword: number): ModuleImport | undefined {
  const sideEffect =
    code.word(keyword) === 'import' ? code.literal(keyword + 1) : undefined;
  if (sideEffect !== undefined) {
    return {
      module: sideEffect,
      line: code.line(keyword),
      names: new Map(),
      namespaces: new Set(),
    };
  }
  const isTypeOnly =
    code.word(keyword + 1) === 'type' &&
    !['from', ','].includes(code.word(keyword + 2) ?? '');
  for (
    let index = keyword + 1;
    index < Math.min(code.length, keyword + CLAUSE_TOKENS);
    index += 1
  ) {
    const text = code.word(index);
    const module = code.literal(index + 1);
    if (text === 'from' && module !== undefined) {
      return isTypeOnly
        ? undefined
        : {
            module,
            line: code.line(keyword),
            ...clauseBindings(code, { start: keyword + 1, end: index }),
          };
    }
    if (text === ';' || text === '=' || text === '(') {
      return undefined;
    }
  }
  return undefined;
}

type Bindings = Pick<ModuleImport, 'names' | 'namespaces'>;

function clauseBindings(code: Code, { start, end }: Range): Bindings {
  const names = new Map<string, string>();
  const namespaces = new Set<string>();
  for (let index = start; index < end; index += 1) {
    if (code.word(index) === '{') {
      const close = Math.min(code.closing(index), end);
      for (const [imported, local] of listedNames(code, index, close, 'as')) {
        names.set(local, imported);
      }
      index = close;
    } else if (code.word(index) === '*') {
      namespaces.add(code.word(index + 2) ?? '');
      index += 2;
    } else if (code.isName(index) && code.word(index) !== 'type') {
      namespaces.add(code.word(index) ?? '');
    }
  }
  return { names, namespaces };
}

function assignedBindings(code: Code, call: number): Bindings {
  let index = code.chainStart(call) - 1;
  if (code.word(index) === 'await') {
    index -= 1;
  }
  const names = new Map<string, string>();
  const namespaces = new Set<string>();
  if (code.word(index) !== '=') {
    return { names, namespaces };
  }
  if (code.word(index - 1) !== '}') {
    namespaces.add(code.word(index - 1) ?? '');
    return { names, namespaces };
  }
  const open = code.opening(index - 1);
  if (open !== undefined) {
    for (const [imported, local] of listedNames(code, open, index - 1, ':')) {
      names.set(local, imported);
    }
  }
  return { names, namespaces };
}

export function listedNames(
  code: Code,
  open: number,
  close: number,
  renaming: 'as' | ':',
): Array<[string, string]> {
  const listed: Array<[string, string]> = [];
  let start = open + 1;
  for (let index = start; index <= close; index += 1) {
    if (index !== close && code.word(index) !== ',') {
      if (OPENERS.has(code.word(index) ?? '')) {
        index = Math.min(code.closing(index), close - 1);
      }
      continue;
    }
    const words = Array.from(
      { length: Math.min(index - start, 3) },
      (_, offset) => code.word(start + offset) ?? code.literal(start + offset),
    );
    start = index + 1;
    const [first, second, third] = words;
    if (first === undefined || (first === 'type' && second !== renaming)) {
      continue;
    }
    listed.push([first, second === renaming ? (third ?? first) : first]);
  }
  return listed;
}
