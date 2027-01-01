import { createReadStream, readdirSync, realpathSync, statSync } from 'node:fs';
import type { Dirent } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseSessionLine, turnTracker } from '../session-mining.ts';
import type { SessionRecord, UserMessage } from '../session-mining.ts';

export interface SessionRequest {
  sessionDir: string;
  defaultRoot: string;
  cwd: string | undefined;
  since: number;
}

export interface SavedMessages {
  messages: Array<UserMessage>;
  brokenLines: number;
  unreadableFiles: number;
}

export async function readSessionFiles({
  sessionDir,
  defaultRoot,
  cwd,
  since,
}: SessionRequest): Promise<SavedMessages> {
  const saved: SavedMessages = {
    messages: [],
    brokenLines: 0,
    unreadableFiles: 0,
  };
  const isWanted = folderMatcher(cwd);
  const isGroupedByFolder =
    sessionDir === defaultRoot || dirname(sessionDir) === defaultRoot;
  const root = isGroupedByFolder ? defaultRoot : sessionDir;
  const folders = [
    root,
    ...(isGroupedByFolder
      ? entriesIn(root)
          .filter((entry) => !entry.isFile())
          .map(({ name }) => join(root, name))
      : []),
  ];
  const files = folders
    .flatMap((folder) =>
      entriesIn(folder)
        .filter(({ name }) => name.endsWith('.jsonl'))
        .map(({ name }) => join(folder, name)),
    )
    .toSorted((one, other) => basename(one).localeCompare(basename(other)));
  for (const path of files) {
    try {
      await readSession(path, since, isWanted, saved);
    } catch {
      saved.unreadableFiles += 1;
    }
  }
  return saved;
}

async function readSession(
  path: string,
  since: number,
  isWanted: (cwd: string) => boolean,
  saved: SavedMessages,
): Promise<void> {
  const stats = statSync(path);
  if (!stats.isFile() || stats.mtimeMs < since) {
    return;
  }
  let header: Extract<SessionRecord, { type: 'session' }> | undefined;
  const followsAssistant = turnTracker();
  for await (const line of linesOf(path)) {
    if (line.trim() === '') {
      continue;
    }
    const record = parseSessionLine(line);
    if (!header) {
      if (record?.type !== 'session') {
        throw new Error('not a session file');
      }
      header = record;
      if (!isWanted(header.cwd)) {
        return;
      }
      continue;
    }
    if (record?.type !== 'entry') {
      saved.brokenLines += 1;
      continue;
    }
    const isAfterAssistant = followsAssistant(record);
    const time = Date.parse(record.timestamp);
    if (record.typedText !== undefined && record.id && time >= since) {
      saved.messages.push({
        key: `${record.id} ${record.timestamp}`,
        session: path,
        cwd: header.cwd,
        time,
        text: record.typedText,
        followsAssistant: isAfterAssistant,
      });
    }
  }
  if (!header) {
    throw new Error('not a session file');
  }
}

async function* linesOf(path: string): AsyncGenerator<string, void> {
  let pending: Array<string> = [];
  for await (const chunk of createReadStream(path, 'utf8')) {
    const [first = '', ...rest] = String(chunk).split('\n');
    pending.push(first);
    if (rest.length === 0) {
      continue;
    }
    const last = rest.pop() ?? '';
    yield pending.join('');
    yield* rest;
    pending = [last];
  }
  yield pending.join('');
}

function folderMatcher(cwd: string | undefined): (other: string) => boolean {
  if (cwd === undefined) {
    return () => true;
  }
  const wanted = realPath(cwd);
  return (other) => other === cwd || realPath(other) === wanted;
}

function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function entriesIn(folder: string): Array<Dirent> {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}
