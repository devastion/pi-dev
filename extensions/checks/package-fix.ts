import type { Fix } from '../findings.ts';
import { findMember, jsonPositions } from './json-positions.ts';
import type { JsonMember, JsonNode } from './json-positions.ts';

export function moveToPeerDependencies(
  source: string,
  names: Array<string>,
): Fix | undefined {
  const root = jsonPositions(source);
  const dependencies = findMember(root, '/dependencies')?.member;
  const peers = findMember(root, '/peerDependencies')?.member;
  if (!dependencies || (peers && source[peers.value.start] !== '{')) {
    return undefined;
  }
  return {
    description: `move ${names.join(', ')} to peerDependencies with "*"`,
    edits: [
      ...removals(dependencies.value, new Set(names)),
      ...additions(source, names, dependencies, peers),
    ],
  };
}

const peerEntry = (name: string): string => `${JSON.stringify(name)}: "*"`;

function removals(
  { start, end, members }: JsonNode,
  removed: Set<string>,
): Fix['edits'] {
  const lastKept = members.findLastIndex(({ name }) => !removed.has(name));
  const kept = members[lastKept];
  if (!kept) {
    return [{ start: start + 1, end: end - 1, text: '' }];
  }
  const between = members.slice(0, lastKept).flatMap((member, index) => {
    const following = members[index + 1];
    return removed.has(member.name) && following
      ? [{ start: member.keyStart, end: following.keyStart, text: '' }]
      : [];
  });
  const last = members.at(-1);
  return last && last !== kept
    ? [...between, { start: kept.value.end, end: last.value.end, text: '' }]
    : between;
}

function additions(
  source: string,
  names: Array<string>,
  dependencies: JsonMember,
  peers: JsonMember | undefined,
): Fix['edits'] {
  const spaceBefore = ({ keyStart }: JsonMember): string =>
    /\s*$/.exec(source.slice(0, keyStart))?.[0] ?? '';
  const outer = spaceBefore(dependencies) || ' ';
  const first = dependencies.value.members[0];
  const inner = first ? spaceBefore(first) : '';
  const block = names.map((name) => `${inner}${peerEntry(name)}`).join(',');
  if (!peers) {
    const { end } = dependencies.value;
    return [
      {
        start: end,
        end,
        text: `,${outer}"peerDependencies": {${block}${outer}}`,
      },
    ];
  }
  const { start, end, members } = peers.value;
  const last = members.at(-1);
  if (!last) {
    const closing = inner.includes('\n') ? outer : '';
    return [{ start: start + 1, end: end - 1, text: `${block}${closing}` }];
  }
  const listed = members.filter(({ name }) => names.includes(name));
  const missing = names.filter(
    (name) => !members.some((member) => member.name === name),
  );
  const separator = spaceBefore(last) || ' ';
  return [
    ...listed.map(({ value }) => ({
      start: value.start,
      end: value.end,
      text: '"*"',
    })),
    ...(missing.length > 0
      ? [
          {
            start: last.value.end,
            end: last.value.end,
            text: missing
              .map((name) => `,${separator}${peerEntry(name)}`)
              .join(''),
          },
        ]
      : []),
  ];
}
