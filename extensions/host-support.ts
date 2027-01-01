import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface HostSupport {
  events: Set<string>;
  documents: (type: string, member: string) => boolean;
}

const WRITTEN_AS = new Map([
  ['ExtensionAPI', ['pi']],
  ['ExtensionContext', ['ctx']],
  ['ExtensionCommandContext', ['ctx']],
  ['ExtensionToolContext', ['ctx']],
  ['ReplacedSessionContext', ['ctx']],
  ['ExtensionUIContext', ['ctx', 'ui']],
]);

export function readHostSupport(packageDir: string): HostSupport {
  const path = join(packageDir, 'docs', 'extensions.md');
  const page = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const sections = page.split(/^(?=## )/m);
  const eventSection =
    sections.find((section) => /^## Events\b/.test(section)) ?? '';
  const events = [...eventSection.matchAll(/^#### (.+)$/gm)].flatMap(
    ([, heading = '']) =>
      heading.split(' / ').filter((name) => /^[a-z]+(?:_[a-z]+)*$/.test(name)),
  );
  return {
    events: new Set(events),
    documents: (type, member) => {
      const object = WRITTEN_AS.get(type);
      return (
        object !== undefined &&
        /^\w+$/.test(member) &&
        new RegExp(
          `(?<![\\w.])${[...object, member].join(String.raw`\??\.`)}\\b`,
        ).test(page)
      );
    },
  };
}
