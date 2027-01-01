import { existsSync, statSync } from 'node:fs';
import { UsageError } from '../commands.ts';
import { resolveUserPath } from '../paths.ts';
import { clean } from './text.ts';

export interface RegistrySpec {
  name: string;
  version?: string | undefined;
}

export interface GitSource {
  url: string;
  ref?: string;
}

export type AuditSource =
  | ({ type: 'npm' } & RegistrySpec)
  | ({ type: 'git' } & GitSource)
  | { type: 'folder'; path: string }
  | { type: 'archive'; path: string };

const PACKAGE_NAME = /^(@[a-z0-9~][\w.~-]*\/)?[a-z0-9~][\w.~-]*$/i;
const ARCHIVE_NAME = /\.(tgz|tar\.gz|tar)$/i;
const VERSION_RANGE = /^[a-z0-9^~<>=*|+ -][\w^~<>=*|.+ -]*$/i;
const GIT_PROTOCOLS = new Set(['https:', 'ssh:', 'git:']);

export function registrySpec({
  name,
  version,
}: RegistrySpec): string | undefined {
  const isName = PACKAGE_NAME.test(name) && !ARCHIVE_NAME.test(name);
  const isVersion =
    version === undefined ||
    (VERSION_RANGE.test(version) && !ARCHIVE_NAME.test(version));
  if (!isName || !isVersion) {
    return undefined;
  }
  return version === undefined ? name : `${name}@${version}`;
}

export function splitSpec(spec: string): RegistrySpec {
  const at = spec.indexOf('@', 1);
  return at < 0
    ? { name: spec }
    : { name: spec.slice(0, at), version: spec.slice(at + 1) };
}

export function parseAuditSource(cwd: string, given: string): AuditSource {
  if (given.startsWith('-')) {
    throw new UsageError(
      `${clean(given)} looks like an option, and audit takes a package`,
    );
  }
  if (given.startsWith('npm:')) {
    return npmSource(given.slice('npm:'.length));
  }
  if (given.startsWith('git:') && !given.startsWith('git://')) {
    return gitShorthand(given.slice('git:'.length));
  }
  if (/^[a-z][a-z0-9+.-]+:/i.test(given) && !given.startsWith('file://')) {
    return gitUrl(given);
  }
  return localSource(cwd, given);
}

function npmSource(spec: string): AuditSource {
  const parsed = splitSpec(spec);
  if (!registrySpec(parsed)) {
    throw new UsageError(
      `${clean(spec)} is not a package name with an optional version from the npm registry`,
    );
  }
  return { type: 'npm', ...parsed };
}

function gitShorthand(rest: string): AuditSource {
  if (rest.includes('://')) {
    return gitUrl(rest);
  }
  const scp = /^([^@/]+)@([^:/]+):([^@#]+)(?:[@#](.+))?$/.exec(rest);
  if (scp) {
    const [, user = '', host = '', path = '', ref] = scp;
    refuseOption(user);
    refuseOption(host);
    return { type: 'git', url: `${user}@${host}:${path}`, ...gitRef(ref) };
  }
  return gitUrl(`https://${rest}`);
}

function gitUrl(given: string): AuditSource {
  const url = URL.canParse(given) ? new URL(given) : undefined;
  if (!url || !GIT_PROTOCOLS.has(url.protocol) || !url.hostname) {
    throw new UsageError(
      `${clean(given)} is not supported: git repositories are cloned from https, ssh and git URLs only`,
    );
  }
  refuseOption(url.hostname);
  refuseOption(url.username);
  const [path = '', ...refParts] = url.pathname.split('@');
  const ref =
    refParts.length > 0
      ? refParts.join('@')
      : decodeURIComponent(url.hash.slice(1));
  url.pathname = path;
  url.hash = '';
  return { type: 'git', url: url.href, ...gitRef(ref) };
}

function gitRef(ref: string | undefined): { ref?: string } {
  if (!ref) {
    return {};
  }
  refuseOption(ref);
  return { ref };
}

function refuseOption(part: string): void {
  if (part.startsWith('-')) {
    throw new UsageError(
      `${clean(part)} looks like an option, so the git source is refused`,
    );
  }
}

function localSource(cwd: string, given: string): AuditSource {
  const path = resolveUserPath(cwd, given);
  if (!existsSync(path)) {
    throw new UsageError(
      `${clean(given)} does not exist. Use npm:<name> for a package from the npm registry.`,
    );
  }
  if (statSync(path).isDirectory()) {
    return { type: 'folder', path };
  }
  if (ARCHIVE_NAME.test(path)) {
    return { type: 'archive', path };
  }
  throw new UsageError(
    'audit takes npm:<name>, a git URL, a package folder or a .tgz',
  );
}
