import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { CHARACTERS_PER_TOKEN } from '../context-cost.ts';
import { warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import { ancestors } from '../paths.ts';
import { contextFilesIn } from '../pi-files.ts';
import type { PiFile } from '../pi-files.ts';
import { brokenLinks, isPlaceholder, markdownLinks, prose } from './links.ts';
import { lineAt } from './source-range.ts';

const LARGE_TOKENS = 5000;
const GENERATED_FOLDERS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  'coverage',
]);
const SENTENCE_BREAK =
  /(?<!\b(?:e\.g|i\.e))[.!?](?=\s)|^#[^\n]*\n|\n[ \t\r]*(?:\n|[-*+] |\d+[.)] |\|)/m;
const CREATE_WORD = /\b(?:create|add|new)\b/i;

export function checkInstructions({ path, root }: PiFile): Array<Finding> {
  const source = readFileSync(path, 'utf8');
  const text = prose(source);
  const dir = dirname(path);
  const repository = ancestors(dir).find((ancestor) =>
    existsSync(join(ancestor, '.git')),
  );
  const bases = [
    dir,
    dirname(realpathSync(path)),
    ...(basename(dir) === '.pi' ? [dirname(dir)] : []),
    ...(repository ? [repository] : []),
  ];
  const winner = hidingFile(path, source);
  return [
    ...(winner
      ? [
          warning(
            'instructions-hidden',
            path,
            `pi reads ${basename(winner)} from this folder instead, so it never loads this file; merge the two or make one a link to the other`,
          ),
        ]
      : [...checkSize(path, source), ...checkSystemPrompt(path)]),
    ...brokenLinks(path, source, markdownLinks(text), bases, warning),
    ...(root.scope === 'user' ? [] : missingPaths(path, source, text, bases)),
  ];
}

function hidingFile(path: string, source: string): string | undefined {
  if (!basename(path).startsWith('CLAUDE.')) {
    return undefined;
  }
  const { dev, ino } = statSync(path);
  return contextFilesIn(dirname(path)).find((other) => {
    const stats = statSync(other);
    if (
      !basename(other).startsWith('AGENTS.') ||
      basename(other) === 'AGENTS.override.md' ||
      (stats.dev === dev && stats.ino === ino)
    ) {
      return false;
    }
    const content = readFileSync(other, 'utf8');
    return !(
      content.trim() === source.trim() ||
      pointsTo(source, basename(other)) ||
      pointsTo(content, basename(path))
    );
  });
}

function pointsTo(content: string, name: string): boolean {
  const text = content.replaceAll(/^#.*$/gm, '').trim();
  return text.length <= 200 && text.includes(name);
}

function checkSize(path: string, source: string): Array<Finding> {
  const tokens = Math.ceil(source.length / CHARACTERS_PER_TOKEN);
  return tokens > LARGE_TOKENS
    ? [
        warning(
          'instructions-size',
          path,
          `about ${tokens.toLocaleString('en')} tokens, which pi sends with every request; keep what the model always needs and link to the rest`,
        ),
      ]
    : [];
}

function checkSystemPrompt(path: string): Array<Finding> {
  return basename(path) === 'SYSTEM.md'
    ? [
        warning(
          'instructions-replace-prompt',
          path,
          "replaces pi's own system prompt, including its tool list and rules; use APPEND_SYSTEM.md to only add instructions",
        ),
      ]
    : [];
}

function missingPaths(
  path: string,
  source: string,
  text: string,
  bases: Array<string>,
): Array<Finding> {
  const spans = text.matchAll(/`([\w@+./-]+?)(?::\d+(?:-\d+)?)?`/g);
  return [...spans].flatMap((match) => {
    const [, target = ''] = match;
    return isMissingPath(target, bases) && !isToBeCreated(text, match.index)
      ? [
          warning(
            'missing-path',
            path,
            `names the missing path ${target}, so the model looks for it in vain; update or remove it`,
            { line: lineAt(source, match.index) },
          ),
        ]
      : [];
  });
}

function isToBeCreated(text: string, offset: number): boolean {
  const sentence = text.slice(0, offset).split(SENTENCE_BREAK).at(-1) ?? '';
  return CREATE_WORD.test(sentence);
}

function isMissingPath(target: string, bases: Array<string>): boolean {
  const segments = target.split('/');
  const first = segments.findIndex(
    (segment) => segment !== '.' && segment !== '..',
  );
  const folder = segments[first] ?? '';
  if (
    segments.length < 2 ||
    !folder ||
    segments.some((segment) => GENERATED_FOLDERS.has(segment)) ||
    isPlaceholder(target) ||
    !/\/$|\.[a-z][a-z0-9]{0,7}$/i.test(target)
  ) {
    return false;
  }
  const start = segments.slice(0, first + 1).join('/');
  return (
    first < segments.length - 1 &&
    bases.some((base) => existsSync(join(base, start))) &&
    !bases.some((base) => existsSync(join(base, target)))
  );
}
