import type { SourceRange } from './source-range.ts';

export interface JsonNode extends SourceRange {
  members: Array<JsonMember>;
}

export interface JsonMember {
  name: string;
  keyStart: number;
  keyEnd: number;
  value: JsonNode;
}

const TOKEN = /"(?:\\.|[^"\\])*"|\/\/[^\n]*|[{}[\]:,]|[^\s{}[\]:,"/]+/g;

export function jsonPositions(source: string): JsonNode {
  const tokens = [...source.matchAll(TOKEN)].filter(
    ([text]) => !text.startsWith('//'),
  );
  let next = 0;
  const take = () => {
    const token = tokens[next];
    next += 1;
    const text = token?.[0] ?? '';
    const start = token?.index ?? source.length;
    return { text, start, end: start + text.length };
  };
  const node = (): JsonNode => {
    const opening = take();
    const members: Array<JsonMember> = [];
    if (opening.text !== '{' && opening.text !== '[') {
      return { start: opening.start, end: opening.end, members };
    }
    const closing = opening.text === '{' ? '}' : ']';
    while (next < tokens.length && tokens[next]?.[0] !== closing) {
      if (tokens[next]?.[0] === ',') {
        next += 1;
      } else if (closing === '}') {
        const key = take();
        next += 1;
        members.push({
          name: String(JSON.parse(key.text)),
          keyStart: key.start,
          keyEnd: key.end,
          value: node(),
        });
      } else {
        const value = node();
        members.push({
          name: String(members.length),
          keyStart: value.start,
          keyEnd: value.start,
          value,
        });
      }
    }
    return { start: opening.start, end: take().end, members };
  };
  return node();
}

export function findMember(
  { members }: JsonNode,
  pointer: string,
): { member: JsonMember; siblings: Array<JsonMember> } | undefined {
  for (const member of members) {
    const prefix = `/${member.name}`;
    if (pointer === prefix) {
      return { member, siblings: members };
    }
    const found = pointer.startsWith(`${prefix}/`)
      ? findMember(member.value, pointer.slice(prefix.length))
      : undefined;
    if (found) {
      return found;
    }
  }
  return undefined;
}
