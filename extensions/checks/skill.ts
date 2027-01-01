import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { error, warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import type { JsonValue } from '../json.ts';
import { ancestors } from '../paths.ts';
import type { PiFile, PiRoot } from '../pi-files.ts';
import { checkMarkdown, unknownKeyFindings } from './frontmatter.ts';
import { brokenLinks, markdownLinks, prose } from './links.ts';
import type { PathMention } from './links.ts';

const SKILL_KEYS = new Set([
  'name',
  'description',
  'license',
  'compatibility',
  'metadata',
  'allowed-tools',
  'disable-model-invocation',
]);

export function checkSkill({ path, root }: PiFile): Array<Finding> {
  const isDeclared = basename(path) === 'SKILL.md';
  if (!isDeclared && dirname(path) !== join(root.dir, 'skills')) {
    return checkReference(path, root);
  }
  return checkMarkdown(path, (file) => [
    ...checkDescription(path, file.frontmatter.description),
    ...checkName(path, file.frontmatter.name, isDeclared),
    ...unknownKeyFindings(path, file, SKILL_KEYS),
    ...checkLinks(path, file.source, root, [dirname(path)]),
  ]);
}

function checkReference(path: string, root: PiRoot): Array<Finding> {
  const references = ancestors(dirname(path)).find(
    (dir) =>
      basename(dir) === 'references' &&
      existsSync(join(dirname(dir), 'SKILL.md')),
  );
  return references
    ? checkLinks(path, readFileSync(path, 'utf8'), root, [
        dirname(path),
        dirname(references),
      ])
    : [];
}

function checkDescription(
  path: string,
  description: JsonValue | undefined,
): Array<Finding> {
  if (typeof description !== 'string' || !description.trim()) {
    return [
      error(
        'skill-no-description',
        path,
        'no description, so pi does not load this skill',
      ),
    ];
  }
  return description.length > 1024
    ? [
        error(
          'skill-description-length',
          path,
          `description has ${String(description.length)} characters; the limit is 1024`,
        ),
      ]
    : [];
}

function checkName(
  path: string,
  declared: JsonValue | undefined,
  isDeclared: boolean,
): Array<Finding> {
  const folder = basename(dirname(path));
  const name = typeof declared === 'string' ? declared : folder;
  if (name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    return [
      error(
        'skill-name',
        path,
        `name "${name}" must be at most 64 lowercase letters, digits and single hyphens`,
      ),
    ];
  }
  return isDeclared && name !== folder
    ? [
        warning(
          'skill-folder-name',
          path,
          `name "${name}" differs from its folder "${folder}"; other Agent Skills tools reject that`,
        ),
      ]
    : [];
}

function checkLinks(
  path: string,
  source: string,
  { scope, dir }: PiRoot,
  folders: Array<string>,
): Array<Finding> {
  const text = prose(source);
  const named: Array<PathMention> = [
    ...text.matchAll(/`((?:\.\/)?(?:references|scripts|assets)\/[\w./-]+)`/g),
  ].map((match) => ({ target: match[1] ?? '', offset: match.index }));
  return brokenLinks(
    path,
    source,
    [...markdownLinks(text), ...named].toSorted((a, b) => a.offset - b.offset),
    [...folders, dir, ...(scope === 'package' ? [] : [dirname(dir)])],
    scope === 'user' || scope === 'shared' ? warning : error,
  );
}
