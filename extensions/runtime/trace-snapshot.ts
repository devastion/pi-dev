import { SECRET_NAME } from '../import/secrets.ts';
import { isSecretName, withoutSecrets } from './trace-protocol.ts';

const MAX_NODES = 50_000;
const MAX_CHANGES = 6;
const VALUE_CHARACTERS = 60;
const SHOWN_KEYS = 4;
const SHOWN_ITEMS = 3;
const SHOWN_DEPTH = 3;

export type Snapshot =
  | { kind: 'value'; value: unknown }
  | { kind: 'list'; source: object; items: Array<Snapshot> }
  | { kind: 'record'; source: object; entries: Map<string, Snapshot> }
  | { kind: 'other'; source: unknown; name: string };

export function takeSnapshot(value: unknown): Snapshot {
  let left = MAX_NODES;
  const open = new Set<object>();
  const take = (node: unknown): Snapshot => {
    if (typeof node === 'function') {
      return { kind: 'other', source: node, name: 'function' };
    }
    if (typeof node !== 'object' || node === null) {
      return { kind: 'value', value: node };
    }
    if (open.has(node) || left <= 0) {
      return { kind: 'other', source: node, name: 'object' };
    }
    left -= 1;
    open.add(node);
    const snapshot = takeObject(node, take);
    open.delete(node);
    return snapshot;
  };
  return take(value);
}

function takeObject(
  node: object,
  take: (child: unknown) => Snapshot,
): Snapshot {
  if (Array.isArray(node)) {
    return { kind: 'list', source: node, items: node.map(take) };
  }
  const prototype: unknown = Object.getPrototypeOf(node);
  const isPlain = prototype === Object.prototype || prototype === null;
  const descriptors = Object.entries(
    Object.getOwnPropertyDescriptors(node),
  ).flatMap((property) => (property[1].enumerable ? [property] : []));
  if (ArrayBuffer.isView(node) || (!isPlain && descriptors.length === 0)) {
    return { kind: 'other', source: node, name: node.constructor.name };
  }
  return {
    kind: 'record',
    source: node,
    entries: new Map(
      descriptors.map(([key, descriptor]) => [
        key,
        'value' in descriptor
          ? take(descriptor.value)
          : { kind: 'other', source: key, name: 'getter' },
      ]),
    ),
  };
}

export function describeChanges(
  before: Snapshot,
  after: Snapshot,
  path = '',
): Array<string> {
  const changes = diff(before, after, path);
  return changes.length > MAX_CHANGES
    ? [
        ...changes.slice(0, MAX_CHANGES),
        `and ${String(changes.length - MAX_CHANGES)} more`,
      ]
    : changes;
}

function diff(before: Snapshot, after: Snapshot, path: string): Array<string> {
  const name = path || 'event';
  if (isSame(before, after)) {
    return [];
  }
  if (isSecretPath(path)) {
    return [`${name}: [redacted] -> [redacted]`];
  }
  if (before.kind === 'record' && after.kind === 'record') {
    return diffRecords(before.entries, after.entries, path);
  }
  if (before.kind === 'list' && after.kind === 'list') {
    return diffLists(before.items, after.items, name);
  }
  if (
    before.kind === 'value' &&
    after.kind === 'value' &&
    typeof before.value === 'string' &&
    typeof after.value === 'string'
  ) {
    const [old, now] = [before.value, after.value].map(withoutSecrets);
    return [
      old === undefined || now === undefined || old === now
        ? `${name}: [redacted] -> [redacted]`
        : `${name}: ${diffTexts(old, now)}`,
    ];
  }
  return [`${name}: ${describe(before)} -> ${describe(after)}`];
}

function diffRecords(
  before: Map<string, Snapshot>,
  after: Map<string, Snapshot>,
  path: string,
): Array<string> {
  const at = (key: string) => (path ? `${path}.${key}` : key);
  return [
    ...[...after].flatMap(([key, value]) => {
      const old = before.get(key);
      return old
        ? diff(old, value, at(key))
        : [
            `${at(key)}: added ${isSecretPath(at(key)) ? '[redacted]' : describe(value, key)}`,
          ];
    }),
    ...[...before.keys()].flatMap((key) =>
      after.has(key) ? [] : [`${at(key)}: removed`],
    ),
  ];
}

function diffLists(
  before: Array<Snapshot>,
  after: Array<Snapshot>,
  name: string,
): Array<string> {
  const left = new Set(before.keys());
  const pairs: Array<[number, number]> = [];
  const added = new Set(after.keys());
  const matchBy = (matches: (a: Snapshot, b: Snapshot) => boolean): void => {
    for (const index of added) {
      const item = after[index];
      const old = [...left].find((candidate) => {
        const other = before[candidate];
        return item && other && matches(other, item);
      });
      if (old !== undefined) {
        pairs.push([old, index]);
        left.delete(old);
        added.delete(index);
      }
    }
  };
  matchBy((a, b) => 'source' in a && 'source' in b && a.source === b.source);
  matchBy(isSame);
  if (left.size === added.size) {
    const rest = [...added];
    for (const [position, old] of [...left].entries()) {
      pairs.push([old, rest[position] ?? 0]);
    }
    left.clear();
    added.clear();
  }
  const changes = pairs.flatMap(([old, index]) => {
    const a = before[old];
    const b = after[index];
    return a && b ? diff(a, b, `${name}[${String(index)}]`) : [];
  });
  const result = [
    ...summarize(name, 'added', after, added),
    ...summarize(name, 'removed', before, left),
    ...changes,
  ];
  return result.length > 0 ? result : [`${name}: reordered`];
}

function summarize(
  name: string,
  what: 'added' | 'removed',
  items: Array<Snapshot>,
  indexes: Set<number>,
): Array<string> {
  const [first] = indexes;
  if (first === undefined) {
    return [];
  }
  const example = describe(items[first]);
  return [
    indexes.size === 1
      ? `${name}: ${what} ${example}`
      : `${name}: ${what} ${String(indexes.size)} items, the first ${example}`,
  ];
}

function diffTexts(before: string, after: string): string {
  if (before !== '' && after.startsWith(before)) {
    return `appended ${quote(after.slice(before.length))}`;
  }
  if (before !== '' && after.endsWith(before)) {
    return `prepended ${quote(after.slice(0, -before.length))}`;
  }
  let shared = 0;
  while (shared < before.length && before[shared] === after[shared]) {
    shared += 1;
  }
  const from = shared > VALUE_CHARACTERS / 2 ? shared - 10 : 0;
  const cut = (text: string) => quote(text.slice(from), from > 0 ? '…' : '');
  return `${cut(before)} -> ${cut(after)}`;
}

function quote(text: string, lead = ''): string {
  const shown = withoutSecrets(text).replaceAll(/\p{Cf}+/gu, ' ');
  if (shown === '[redacted]') {
    return shown;
  }
  return JSON.stringify(
    shown.length > VALUE_CHARACTERS
      ? `${lead}${shown.slice(0, VALUE_CHARACTERS)}…`
      : `${lead}${shown}`,
  );
}

export function describe(
  snapshot: Snapshot | undefined,
  key = '',
  depth = 0,
): string {
  if (!snapshot) {
    return 'undefined';
  }
  if (isSecretName(key)) {
    return '[redacted]';
  }
  if (snapshot.kind === 'other') {
    return snapshot.name;
  }
  if (snapshot.kind === 'value') {
    return typeof snapshot.value === 'string'
      ? quote(snapshot.value)
      : String(snapshot.value);
  }
  if (snapshot.kind === 'list') {
    const { items } = snapshot;
    return depth < SHOWN_DEPTH && items.length <= SHOWN_ITEMS
      ? `[${items.map((item) => describe(item, key, depth + 1)).join(', ')}]`
      : `[${String(items.length)} items]`;
  }
  if (depth >= SHOWN_DEPTH) {
    return '{…}';
  }
  const entries = [...snapshot.entries];
  return `{${[
    ...entries
      .slice(0, SHOWN_KEYS)
      .map(([name, value]) => `${name}: ${describe(value, name, depth + 1)}`),
    ...(entries.length > SHOWN_KEYS ? ['…'] : []),
  ].join(', ')}}`;
}

export function isSame(a: Snapshot, b: Snapshot): boolean {
  if (a.kind === 'value') {
    return b.kind === 'value' && Object.is(a.value, b.value);
  }
  if (a.kind === 'other') {
    return b.kind === 'other' && a.source === b.source;
  }
  if (a.kind === 'list') {
    return (
      b.kind === 'list' &&
      a.items.length === b.items.length &&
      a.items.every((item, index) => {
        const other = b.items[index];
        return other !== undefined && isSame(item, other);
      })
    );
  }
  return (
    b.kind === 'record' &&
    a.entries.size === b.entries.size &&
    [...a.entries].every(([key, value]) => {
      const other = b.entries.get(key);
      return other !== undefined && isSame(value, other);
    })
  );
}

const isSecretPath = (path: string): boolean =>
  isSecretName(lastKey(path)) ||
  (path.startsWith('headers.') && SECRET_NAME.test(path));

const lastKey = (path: string): string =>
  /([^.[\]]+)(?:\[\d+\])*$/.exec(path)?.[1] ?? '';
