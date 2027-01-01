import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JsonObject } from '../../extensions/json.ts';

export type Turn =
  | { user: string | Array<string> }
  | { assistant: string }
  | { entry: JsonObject };

let written = 0;

export const daysAgo = (days: number): string =>
  new Date(Date.now() - days * 86_400_000).toISOString();

export function sessionEntries(
  turns: Array<Turn>,
  timestamp = daysAgo(1),
): Array<JsonObject> {
  let parentId: string | null = null;
  return turns.map((turn) => {
    written += 1;
    const id = `e${String(written)}`;
    const entry = {
      ...('entry' in turn ? turn.entry : { type: 'message' }),
      ...('user' in turn
        ? {
            message: {
              role: 'user',
              content:
                typeof turn.user === 'string'
                  ? turn.user
                  : turn.user.map((text) => ({ type: 'text', text })),
            },
          }
        : null),
      ...('assistant' in turn
        ? {
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: turn.assistant }],
            },
          }
        : null),
      id,
      parentId,
      timestamp,
    };
    parentId = id;
    return entry;
  });
}

export function writeSession(
  folder: string,
  cwd: string,
  entries: Array<JsonObject | string>,
): string {
  written += 1;
  mkdirSync(folder, { recursive: true });
  const path = join(
    folder,
    `2026-01-01T00-00-${String(written).padStart(6, '0')}_id.jsonl`,
  );
  const header = { type: 'session', version: 3, id: 'id', cwd };
  writeFileSync(
    path,
    [header, ...entries]
      .map((line) => (typeof line === 'string' ? line : JSON.stringify(line)))
      .join('\n'),
  );
  return path;
}
