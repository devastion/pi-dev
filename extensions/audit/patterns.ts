import { matchesGlob } from 'node:path';
import { clean } from './text.ts';

const MOST_STARS = 6;
const MOST_BRACES = 4;
const MOST_ENTRIES = 1000;

export class PatternError extends Error {}

export function checkPatterns(entries: Array<string>): void {
  if (entries.length > MOST_ENTRIES) {
    throw new PatternError(
      `the "pi" field lists ${String(entries.length)} entries, more than any real package needs`,
    );
  }
  const costly = entries.find(isCostly);
  if (costly !== undefined) {
    throw new PatternError(
      `the "pi" field has the pattern ${clean(costly)}, which can take forever to match, in pi too`,
    );
  }
}

export const matches = (path: string, pattern: string): boolean =>
  !isCostly(pattern) && matchesGlob(path, pattern);

const isCostly = (pattern: string): boolean =>
  count(pattern, /\*+|[?+@!]\(/g) > MOST_STARS ||
  count(pattern, /\{/g) > MOST_BRACES ||
  /\{[^{}]*\.\.[^{}]*\}/.test(pattern);

const count = (text: string, mark: RegExp): number =>
  text.match(mark)?.length ?? 0;
