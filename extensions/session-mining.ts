import { hasKeyPrefix } from './checks/credentials.ts';
import { isSecretText } from './import/secrets.ts';
import { asObject, parseJson } from './json.ts';
import type { JsonValue } from './json.ts';

export type SessionRecord =
  | { type: 'session'; cwd: string }
  | {
      type: 'entry';
      id: string | undefined;
      parentId: string | undefined;
      timestamp: string;
      role: string | undefined;
      typedText: string | undefined;
    };

export interface UserMessage {
  key: string;
  session: string;
  cwd: string;
  time: number;
  text: string;
  followsAssistant: boolean;
}

export interface CoveredBy {
  templates: (cwd: string) => Array<string>;
  generatedText: Array<string>;
  resources: Array<string>;
  instructions: (cwd: string) => Array<string>;
}

export interface Suggestion {
  kind: 'prompt' | 'instruction';
  count: number;
  sessions: number;
  folders: number;
  last: number;
  excerpt: string;
  name: string | undefined;
}

export interface Mined {
  suggestions: Array<Suggestion>;
  messages: number;
  sessions: number;
}

export interface MiningReport extends Mined {
  scope: string;
  days: number;
  brokenLines: number;
  unreadableFiles: number;
  userInstructionsFile: string;
}

interface Candidate {
  kind: Suggestion['kind'];
  key: string;
  text: string;
  message: UserMessage;
}

const LONGEST_MESSAGE = 400;
const LONGEST_INSTRUCTION = 200;
const LONGEST_EXCERPT = 110;
const FEWEST_SESSIONS = 3;
const MOST_SUGGESTIONS = 10;

const LOOKS_GENERATED =
  /<\/?[a-z][\w:-]*(?:\s[^<>]*)?\/?>|^(?:\[|\/|#{1,6}\s)/i;

const PLACEHOLDERS: Array<[RegExp, string]> = [
  [/```[\s\S]*?```|`[^`]*`/g, ' <quote> '],
  [/\b[a-z][\w+.-]*:\/\/\S+|\bwww\.\S+/g, ' <link> '],
  [
    /"[^"]*"|“[^”]*”|«[^»]*»|(?<![\p{L}\p{N}])'[^']*'(?![\p{L}\p{N}])/gu,
    ' <quote> ',
  ],
  [
    /(?:@|~|\.{1,2})?[\w.~-]*\/[\w./~@-]*|@[\w./-]+|\b[\w-]+(?:\.[\w-]+)*\.(?:ts|tsx|js|jsx|mjs|cjs|json|jsonl|md|nix|py|rs|go|java|kt|rb|sh|yml|yaml|toml|lock|css|html|txt|cpp|sql)\b/g,
    ' <path> ',
  ],
  [/\d+(?:[.,]\d+)*/g, ' <number> '],
];

const FILLER_WORDS = new Set(
  'a again ahead all and can continue do done fine go good great it keep looks lgtm more next nice no now of ok okay one perfect please proceed right so sounds sure thank thanks that the them then this time try well y yes n going on'.split(
    ' ',
  ),
);

const STOP_WORDS = new Set(
  'a all an and any anything are as at avoid be but by can could do does don done for from how i if in instead into is it just like make me my never no not of on or our please prefer remember should so some stop sure that the them then these they this those to use we what when which will with would yet you your again also always must than'.split(
    ' ',
  ),
);

const LEADING_WORDS =
  /^(?:[-*•]\s*)?(?:(?:no|nope|ok|okay|also|and|but|so|hey|again|actually|wait|sorry|please|pls)\b[\s,:!.–—-]*)*/i;

const FROM_NOW_ON = /^(?:from now on|in (?:the )?future)\b[\s,:]*/i;

const INSTRUCTION_STARTS = [
  /^(?:do not|don't|dont|never|always)\s/,
  /^(?:stop \S+ing|avoid)\b/,
  /^(?:make sure|prefer|remember (?:to|not to)|remember,? (?:do not|don't|never|always))\b/,
  /^you (?:should|must) (?:always|never|not)\b/,
  /^use .+(?:\binstead\b|, not |\brather than )/,
  /^instead of .+\buse\b/,
];

const NOT_AN_INSTRUCTION =
  /^(?:(?:do not|don't|dont) (?:know|think|worry|see|understand|mind|care|get|bother|need|have to)\b|never mind\b)/;

const NEGATION = /\b(?:not|never|no|avoid|stop|instead|don't|dont)\b/i;

const SECRET_WORD =
  /(?:password|passwd|passphrase|pwd|secret|token|apikey|api[-_]key|credential)s?$|^(?:\w+[-_])?(?:key|pin)s?$/i;

const NAMED_VALUE =
  /(?:pass(?:word|wd|phrase)|pwd|secret|token|key|credential|\bpin)s?["'`]?\s*(?:=|:|\bis\b|\bwas\b)\s*\S/i;

const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });

export function parseSessionLine(line: string): SessionRecord | undefined {
  let value: JsonValue;
  try {
    value = parseJson(line);
  } catch {
    return undefined;
  }
  const { type, cwd, id, parentId, timestamp, message } = asObject(value);
  if (typeof type !== 'string') {
    return undefined;
  }
  if (type === 'session') {
    return typeof cwd === 'string' ? { type, cwd } : undefined;
  }
  const { role, content } = asObject(type === 'message' ? message : undefined);
  return {
    type: 'entry',
    id: typeof id === 'string' ? id : undefined,
    parentId: typeof parentId === 'string' ? parentId : undefined,
    timestamp: typeof timestamp === 'string' ? timestamp : '',
    role: typeof role === 'string' ? role : undefined,
    typedText: role === 'user' ? typedText(content) : undefined,
  };
}

export function turnTracker(): (
  entry: Extract<SessionRecord, { type: 'entry' }>,
) => boolean {
  const lastTurns = new Map<string, string | undefined>();
  return ({ id, parentId, role }) => {
    const before = parentId === undefined ? undefined : lastTurns.get(parentId);
    if (id !== undefined) {
      const isTurn =
        role === 'user' || role === 'assistant' || role === 'toolResult';
      lastTurns.set(id, isTurn ? role : before);
    }
    return before === 'assistant' || before === 'toolResult';
  };
}

export function mineSessions(
  messages: Array<UserMessage>,
  coveredBy: CoveredBy,
): Mined {
  const generated = generatedTexts(coveredBy);
  const typed = [...firstCopies(messages)].filter(
    (message) => !generated(message),
  );
  const groups = new Map<string, Array<Candidate>>();
  for (const candidate of typed.flatMap(candidatesIn)) {
    const id = `${candidate.kind} ${candidate.key}`;
    const group = groups.get(id);
    if (group) {
      group.push(candidate);
    } else {
      groups.set(id, [candidate]);
    }
  }
  const isCovered = coverage(coveredBy);
  const isSuggested = (group: Array<Candidate>) =>
    sessionsIn(group) >= FEWEST_SESSIONS &&
    !group.some(({ message }) => looksSecret(message.text)) &&
    !isCovered(group);
  const suggestions = [...groups.values()]
    .flatMap((group) => (isSuggested(group) ? [toSuggestion(group)] : []))
    .toSorted(
      (one, other) =>
        other.sessions - one.sessions ||
        other.count - one.count ||
        other.last - one.last,
    )
    .slice(0, MOST_SUGGESTIONS);
  return {
    suggestions,
    messages: typed.length,
    sessions: new Set(typed.map(({ session }) => session)).size,
  };
}

export function describeSuggestions({
  suggestions,
  messages,
  sessions,
  scope,
  days,
  brokenLines,
  unreadableFiles,
  userInstructionsFile,
}: MiningReport): string {
  const skipped = [
    brokenLines > 0 ? counted(brokenLines, 'broken line') : '',
    unreadableFiles > 0 ? counted(unreadableFiles, 'unreadable file') : '',
  ].filter(Boolean);
  return [
    `Saved sessions of ${scope}, last ${String(days)} days: ${counted(messages, 'user message')} in ${counted(sessions, 'session')}.`,
    ...(suggestions.length === 0
      ? [`Nothing came up in three different sessions.`]
      : suggestions.map((suggestion, index) =>
          describeSuggestion(suggestion, index + 1, userInstructionsFile),
        )),
    ...(skipped.length > 0 ? [`Skipped: ${skipped.join(', ')}.`] : []),
    'Pi does not record who wrote a message, so messages sent by extensions can be included. Corrections are recognized in English only. Nothing was sent or written.',
  ].join('\n\n');
}

function describeSuggestion(
  { kind, count, sessions, folders, last, excerpt: text, name }: Suggestion,
  position: number,
  userInstructionsFile: string,
): string {
  const title = kind === 'prompt' ? 'Prompt template' : 'Line for AGENTS.md';
  const next =
    kind === 'prompt'
      ? `/pi-dev new prompt ${name ?? '<name>'}`
      : `add the line to ${folders > 1 ? userInstructionsFile : 'AGENTS.md'}`;
  return [
    `${String(position)}. ${title}: ${counted(count, 'time')} in ${counted(sessions, 'session')}, last ${new Date(last).toISOString().slice(0, 10)}`,
    `   "${text}"`,
    `   Next: ${next}`,
  ].join('\n');
}

const counted = (count: number, noun: string): string =>
  `${String(count)} ${noun}${count === 1 ? '' : 's'}`;

function typedText(content: JsonValue | undefined): string | undefined {
  const blocks =
    typeof content === 'string'
      ? [content]
      : (Array.isArray(content) ? content : []).flatMap((block) => {
          const { type, text } = asObject(block);
          return type === 'text' && typeof text === 'string' ? [text] : [];
        });
  const text = blocks
    .filter((block) => !block.startsWith('<skill name='))
    .join('\n')
    .trim();
  return text === '' ||
    text.length > LONGEST_MESSAGE ||
    LOOKS_GENERATED.test(text)
    ? undefined
    : text;
}

function* firstCopies(
  messages: Array<UserMessage>,
): Generator<UserMessage, void> {
  const seen = new Set<string>();
  for (const message of messages) {
    if (!seen.has(message.key)) {
      seen.add(message.key);
      yield message;
    }
  }
}

function generatedTexts({
  templates,
  generatedText,
}: CoveredBy): (message: UserMessage) => boolean {
  const byFolder = new Map<string, Array<string>>();
  const templatesOf = (cwd: string): Array<string> => {
    const known = byFolder.get(cwd) ?? templates(cwd);
    byFolder.set(cwd, known);
    return known;
  };
  return ({ text, cwd }) =>
    generatedText.some((part) => text.includes(part)) ||
    templatesOf(cwd).some((template) => isExpansionOf(template, text));
}

function isExpansionOf(template: string, text: string): boolean {
  const parts = template
    .split(/\$\{[^}]*\}|\$(?:ARGUMENTS|@|\d+)/)
    .map((part) => part.replaceAll(/\s+/g, ''));
  const typed = text.replaceAll(/\s+/g, '');
  const [first = '', ...rest] = parts;
  const last = rest.pop();
  if (last === undefined) {
    return typed === first;
  }
  if (parts.join('').length < 12 || !typed.startsWith(first)) {
    return false;
  }
  let position = first.length;
  for (const part of rest) {
    const found = typed.indexOf(part, position);
    if (found === -1) {
      return false;
    }
    position = found + part.length;
  }
  return typed.length - last.length >= position && typed.endsWith(last);
}

function candidatesIn(message: UserMessage): Array<Candidate> {
  const sentences = message.text
    .split(/(?<=[.!?。！？])\s+|[\n;]+/)
    .filter((sentence) => wordsOf(sentence).some(isSubstance));
  const instructions = sentences.flatMap((sentence) => {
    const text = instructionIn(sentence);
    return text === undefined ? [] : [text];
  });
  const isOnlyInstructions =
    instructions.length > 0 && instructions.length === sentences.length;
  const corrections =
    message.followsAssistant || isOnlyInstructions
      ? new Map(instructions.map((text) => [normalize(text), text]))
      : new Map<string, string>();
  const key = normalize(message.text);
  return [
    ...[...corrections].map(([instruction, text]) => ({
      kind: 'instruction' as const,
      key: instruction,
      text,
      message,
    })),
    ...(!isOnlyInstructions && isRequest(key)
      ? [{ kind: 'prompt' as const, key, text: message.text, message }]
      : []),
  ];
}

const isSubstance = (word: string): boolean =>
  !FILLER_WORDS.has(word.toLowerCase());

function isRequest(key: string): boolean {
  const words = wordsOf(key.replaceAll(/<\w+>/g, ' '));
  const substantive = words.filter(
    (word) => isSubstance(word) && !STOP_WORDS.has(word),
  );
  return words.length >= 3 && substantive.length >= 2;
}

function instructionIn(sentence: string): string | undefined {
  const opening = sentence.trim().replace(LEADING_WORDS, '');
  const text = opening
    .replace(FROM_NOW_ON, '')
    .replace(/[\s,.!]*(?:\bplease)?[\s.!]*$/i, '');
  const lower = text.toLowerCase().replaceAll('’', "'");
  const isInstruction =
    FROM_NOW_ON.test(opening) ||
    INSTRUCTION_STARTS.some((pattern) => pattern.test(lower));
  return isInstruction &&
    text.length <= LONGEST_INSTRUCTION &&
    !text.endsWith('?') &&
    !NOT_AN_INSTRUCTION.test(lower) &&
    significantWords(text).size > 0
    ? text
    : undefined;
}

function normalize(text: string): string {
  let normalized = text.toLowerCase().replaceAll('’', "'");
  for (const [pattern, placeholder] of PLACEHOLDERS) {
    normalized = normalized.replaceAll(pattern, placeholder);
  }
  return normalized
    .replaceAll(/\b(?:don't|dont)\b/g, 'do not')
    .replaceAll(/\bplease\b,?/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .replace(/[\s.!?。！？,;:…]+$/, '')
    .trim();
}

const wordsOf = (text: string): Array<string> =>
  [...segmenter.segment(text)].flatMap(({ segment, isWordLike }) =>
    isWordLike ? [segment] : [],
  );

const significantWords = (text: string): Set<string> =>
  new Set(
    wordsOf(normalize(text).replaceAll(/<\w+>/g, ' '))
      .filter((word) => !STOP_WORDS.has(word))
      .map((word) => (word.length > 3 ? word.replace(/s$/, '') : word)),
  );

function coverage({
  resources,
  instructions,
}: CoveredBy): (group: Array<Candidate>) => boolean {
  const resourceWords = resources.map(significantWords);
  const linesByFolder = new Map<
    string,
    Array<{ words: Set<string>; isNegated: boolean }>
  >();
  const linesIn = (cwd: string) => {
    const known = linesByFolder.get(cwd);
    if (known) {
      return known;
    }
    const lines = instructions(cwd)
      .flatMap((source) => source.split(/\n|(?<=[.!?])\s+/))
      .map((line) => ({
        words: significantWords(line),
        isNegated: NEGATION.test(line),
      }));
    linesByFolder.set(cwd, lines);
    return lines;
  };
  return (group) => {
    const [first] = group;
    if (!first) {
      return false;
    }
    const words = [...significantWords(first.key)];
    if (words.length === 0) {
      return false;
    }
    const includesAll = (known: Set<string>) =>
      words.every((word) => known.has(word));
    const isNegated = NEGATION.test(first.key);
    return (
      (first.kind === 'prompt' && resourceWords.some(includesAll)) ||
      group.every(({ message }) =>
        linesIn(message.cwd).some(
          (line) => line.isNegated === isNegated && includesAll(line.words),
        ),
      )
    );
  };
}

function looksSecret(text: string): boolean {
  const words = text.split(/\s+/);
  const bare = words.map((word) =>
    word.replaceAll(/^[^\p{L}\p{N}$_-]+|[^\p{L}\p{N}=+_-]+$/gu, ''),
  );
  return (
    isSecretText(text) ||
    bare.some((word) => isSecretText(word) || hasKeyPrefix(word)) ||
    NAMED_VALUE.test(text) ||
    bare.some(
      (word, index) =>
        SECRET_WORD.test(word) &&
        (/^\d{4,}\b/.test(bare[index + 1] ?? '') ||
          words
            .slice(Math.max(0, index - 3), index + 4)
            .some((near) => looksLikeValue(near))),
    )
  );
}

const looksLikeValue = (word: string): boolean => {
  const inner = word.replace(/[.,;:!?)]+$/, '');
  return (
    /^["'`].+["'`]$/.test(inner) ||
    /[!@#$%^&*+=~]/.test(inner) ||
    (/\p{L}/u.test(inner) && /\d/.test(inner))
  );
};

const sessionsIn = (group: Array<Candidate>): number =>
  new Set(group.map(({ message }) => message.session)).size;

function toSuggestion(group: Array<Candidate>): Suggestion {
  const latest = group.reduce((one, other) =>
    other.message.time > one.message.time ? other : one,
  );
  const { kind, key, message, text } = latest;
  return {
    kind,
    count: group.length,
    sessions: sessionsIn(group),
    folders: new Set(group.map(({ message: { cwd } }) => cwd)).size,
    last: message.time,
    excerpt: excerptOf(
      kind === 'prompt' ? text : text.charAt(0).toUpperCase() + text.slice(1),
    ),
    name: kind === 'prompt' ? templateName(key) : undefined,
  };
}

function excerptOf(text: string): string {
  const characters = Array.from(
    text
      .replaceAll(/[\p{Cc}\p{Cf}]/gu, ' ')
      .replaceAll(/\s+/g, ' ')
      .trim(),
  );
  return characters.length > LONGEST_EXCERPT
    ? `${characters.slice(0, LONGEST_EXCERPT).join('')}…`
    : characters.join('');
}

function templateName(key: string): string | undefined {
  const words = wordsOf(key.replaceAll(/<\w+>/g, ' '))
    .filter(
      (word) => !STOP_WORDS.has(word) && /^[a-z][a-z0-9]{0,14}$/.test(word),
    )
    .slice(0, 4);
  return words.length > 1 ? words.join('-') : undefined;
}
