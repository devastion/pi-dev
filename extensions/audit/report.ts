import { ACCESS_GROUPS } from './access.ts';
import type { Access, Host } from './access.ts';
import type { Dependency, PublishedVersion } from './registry.ts';
import type { Resources } from './resources.ts';
import { clean } from './text.ts';

const LISTED = 30;
const KINDS_PER_GROUP = 60;
const PLACES_PER_KIND = 8;
const SCRIPT_CHARACTERS = 200;
const DOUBT_CHARACTERS = 600;

export interface Fact extends Omit<Access, 'line'> {
  file: string;
  line?: number;
}

export interface Published {
  version: PublishedVersion;
  weeklyDownloads: number | undefined;
}

export interface AuditReport {
  name: string | undefined;
  version: string | undefined;
  license: string | undefined;
  origin: Array<string>;
  published: Published | undefined;
  installScripts: Array<[string, string]>;
  installDoubts: Array<string>;
  dependencies: Array<Dependency>;
  resources: Resources;
  unread: Array<string>;
  tools: Array<string>;
  commands: Array<string>;
  facts: Array<Fact>;
  hosts: Array<Host & { file: string }>;
  notes: Array<string>;
}

export function describeAudit(report: AuditReport): string {
  return [
    ...packageLines(report),
    ...installScriptLines(report.installScripts, report.installDoubts),
    ...dependencyLines(report.dependencies),
    ...resourceLines(report),
    '',
    ...accessLines(report),
    ...report.notes.map((note) => clean(note, SCRIPT_CHARACTERS)),
    'A clean report is not proof of safety: reading the source misses computed names, generated or encoded code, what dependencies do and what skills tell the model to run.',
  ].join('\n');
}

function packageLines({
  name,
  version,
  license,
  origin,
  published,
}: AuditReport): Array<string> {
  const identity = [name, version].filter((part) => part !== undefined);
  return [
    `Package: ${clean(identity.join(' ') || 'without a name')}, license ${clean(license ?? 'not stated')}`,
    ...(published ? publishedLines(published) : []),
    ...origin.map((line) => clean(line, SCRIPT_CHARACTERS)),
  ];
}

function publishedLines({
  version: { published, maintainers, hasProvenance, deprecated },
  weeklyDownloads,
}: Published): Array<string> {
  return [
    [
      `Published: ${clean(published ?? 'date unknown')}`,
      `maintainers: ${maintainers === undefined ? 'unknown' : String(maintainers)}`,
      `weekly downloads: ${weeklyDownloads === undefined ? 'unknown' : String(weeklyDownloads)}`,
      `provenance: ${hasProvenance ? 'listed by the registry, not verified here' : 'none'}`,
    ].join('; '),
    ...(deprecated
      ? [`Deprecated: ${clean(deprecated, SCRIPT_CHARACTERS)}`]
      : []),
  ];
}

function installScriptLines(
  scripts: Array<[string, string]>,
  doubts: Array<string>,
): Array<string> {
  const none =
    doubts.length > 0
      ? 'Install scripts: none found, but not all that can run is known'
      : 'Install scripts: none';
  return [
    ...(scripts.length === 0
      ? [none]
      : [
          'Install scripts, which can run when it is installed:',
          ...capped(
            scripts.map(
              ([name, command]) =>
                `  ${clean(name)}: ${clean(command, SCRIPT_CHARACTERS)}`,
            ),
            LISTED,
          ),
        ]),
    ...doubts.map((doubt) => `  not known: ${clean(doubt, DOUBT_CHARACTERS)}`),
  ];
}

function dependencyLines(dependencies: Array<Dependency>): Array<string> {
  if (dependencies.length === 0) {
    return ['Direct dependencies: none'];
  }
  const marks = {
    yes: ' (has an install script)',
    no: '',
    unknown: ' (not known whether it has an install script)',
  };
  const ordered = dependencies.toSorted(
    (a, b) => rank(a.installScript) - rank(b.installScript),
  );
  return [
    `Direct dependencies: ${String(dependencies.length)}`,
    ...capped(
      ordered.map(
        ({ name, range, installScript }) =>
          `  ${clean(name)} ${clean(range)}${marks[installScript]}`,
      ),
      LISTED,
    ),
  ];
}

const rank = (installScript: Dependency['installScript']): number =>
  ['yes', 'unknown', 'no'].indexOf(installScript);

function nameList(names: Array<string>): string {
  const shown = [...new Set(names)];
  const rest = shown.length - LISTED;
  return `${shown
    .slice(0, LISTED)
    .map((name) => clean(name))
    .join(', ')}${rest > 0 ? ` and ${String(rest)} more` : ''}`;
}

function resourceLines({
  resources,
  unread,
  tools,
  commands,
}: AuditReport): Array<string> {
  const loaded = Object.entries(resources).flatMap(([kind, paths]) =>
    paths.length > 0
      ? [
          `  ${kind === 'agents' ? 'agents, through pi-subagents' : kind}: ${nameList(paths)}`,
        ]
      : [],
  );
  const registered = Object.entries({ tools, commands }).flatMap(
    ([kind, names]) =>
      names.length > 0 ? [`  ${kind}: ${nameList(names)}`] : [],
  );
  const nothing = unread.length > 0 ? [] : ['Pi would load nothing.'];
  return [
    ...(loaded.length > 0 ? ['Pi would load:', ...loaded] : nothing),
    ...(unread.length > 0
      ? [`Named in package.json but not read: ${nameList(unread)}`]
      : []),
    ...(registered.length > 0
      ? ['Registered under a literal name in the code:', ...registered]
      : []),
  ];
}

function accessLines({ facts, hosts }: AuditReport): Array<string> {
  const all: Array<Fact> = [
    ...facts,
    ...hosts.map(({ host, ...place }) => ({
      ...place,
      group: 'can use the network' as const,
      what: `names the host ${host}`,
    })),
  ];
  if (all.length === 0) {
    return ['No access found in the code.'];
  }
  return [
    'Access found in the code. These are facts to look at, not verdicts.',
    ...ACCESS_GROUPS.flatMap((group) => {
      const lines = kindLines(all.filter((fact) => fact.group === group));
      return lines.length > 0
        ? [`${group}:`, ...capped(lines, KINDS_PER_GROUP)]
        : [];
    }),
    '',
  ];
}

const VARIABLE = /^reads the environment variable (.+)$/;
const SECRET_VARIABLE =
  /key|token|secret|passw|pwd|credential|auth|cookie|private|dsn|(?:url|uri|pat)$/i;

function kindLines(facts: Array<Fact>): Array<string> {
  const isVariable = ({ what }: Fact) => VARIABLE.test(what);
  const isSecret = ({ what }: Fact) =>
    SECRET_VARIABLE.test(VARIABLE.exec(what)?.[1] ?? '');
  const others = facts.flatMap((fact) =>
    isSecret(fact) ? [] : (VARIABLE.exec(fact.what)?.[1] ?? []),
  );
  return [
    ...placeLines(facts.filter((fact) => !isVariable(fact))),
    ...placeLines(facts.filter(isSecret)),
    ...(others.length > 0
      ? [`  reads other environment variables: ${nameList(others)}`]
      : []),
  ];
}

function placeLines(facts: Array<Fact>): Array<string> {
  const kinds = new Map<string, Set<string>>();
  for (const { what, file, line } of facts) {
    const places = kinds.get(what) ?? new Set();
    places.add(
      line === undefined ? clean(file) : `${clean(file)}:${String(line)}`,
    );
    kinds.set(what, places);
  }
  return [...kinds].map(([what, places]) => {
    const rest = places.size - PLACES_PER_KIND;
    const shown = [...places].slice(0, PLACES_PER_KIND).join(', ');
    return `  ${clean(what)}: ${shown}${rest > 0 ? ` and ${String(rest)} more places` : ''}`;
  });
}

function capped(lines: Array<string>, most: number): Array<string> {
  return lines.length > most
    ? [...lines.slice(0, most), `  and ${String(lines.length - most)} more`]
    : lines;
}
