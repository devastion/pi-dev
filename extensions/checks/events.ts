import { readFileSync } from 'node:fs';
import { error, warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import { readHostSupport } from '../host-support.ts';
import { tokenize } from '../javascript-tokens.ts';
import { closest } from './closest.ts';
import { lineAt } from './source-range.ts';

interface Subscription {
  name: string;
  start: number;
  end: number;
}

export function checkEventNames(
  path: string,
  packageDir: string,
): Array<Finding> {
  const source = readFileSync(path, 'utf8');
  const calls = subscriptions(source);
  if (calls.length === 0) {
    return [];
  }
  const { events } = readHostSupport(packageDir);
  return events.size === 0
    ? []
    : calls.flatMap(({ name, start, end }) => {
        if (events.has(name)) {
          return [];
        }
        const line = lineAt(source, start);
        const suggestion = closest(name, events, 2);
        return suggestion
          ? [
              error(
                'unknown-event',
                path,
                `pi has no event "${name}", so this handler never runs; did you mean "${suggestion}"?`,
                {
                  line,
                  fix: {
                    description: `listen to "${suggestion}"`,
                    edits: [{ start, end, text: suggestion }],
                  },
                },
              ),
            ]
          : [
              warning(
                'unknown-event',
                path,
                `pi documents no event "${name}", so this handler may never run; use one from docs/extensions.md`,
                { line },
              ),
            ];
      });
}

function subscriptions(source: string): Array<Subscription> {
  const tokens = tokenize(source);
  const text = (index: number): string => {
    const token = tokens[index];
    return token && token.kind !== 'string' ? token.text : '';
  };
  const declaresPi = tokens.some(
    (_token, index) =>
      text(index) === 'pi' &&
      /^(?:const|let|var|function|import)$/.test(text(index - 1)),
  );
  if (declaresPi) {
    return [];
  }
  return tokens.flatMap(({ kind, text: name, start, end }, index) => {
    const isEventName =
      kind === 'string' &&
      !/[$\\]/.test(name) &&
      text(index - 1) === '(' &&
      text(index - 2) === 'on' &&
      text(index - 3) === '.' &&
      text(index - 4) === 'pi' &&
      text(index - 5) !== '.' &&
      /^[,)]$/.test(text(index + 1));
    return isEventName ? [{ name, start: start + 1, end: end - 1 }] : [];
  });
}
