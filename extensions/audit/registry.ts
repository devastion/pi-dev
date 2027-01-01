import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { asObject, isObject, parseJson, toJson } from '../json.ts';
import type { JsonObject, JsonValue } from '../json.ts';
import { lastLines, runTool, TOOL_LIMITS } from '../package-archive.ts';
import { registrySpec, splitSpec } from './source.ts';
import type { RegistrySpec } from './source.ts';
import { clean } from './text.ts';

const VIEW_LIMITS = { ...TOOL_LIMITS, outputCharacters: 64 * 1024 * 1024 };
const PUBLIC_REGISTRY = 'https://registry.npmjs.org/';
const DOWNLOADS_URL = 'https://api.npmjs.org/downloads/point/last-week/';
const DOWNLOADS_MILLISECONDS = 5000;
const DEPENDENCY_LOOKUPS = 50;
const PARALLEL_LOOKUPS = 8;
const INSTALL_FIELDS = ['preinstall', 'install', 'postinstall'];

export interface PublishedVersion {
  name: string;
  version: string;
  license?: string | undefined;
  tarball: string;
  integrity?: string | undefined;
  shasum?: string | undefined;
  published?: string | undefined;
  maintainers?: number | undefined;
  deprecated?: string | undefined;
  hasProvenance: boolean;
  dependencies: Array<[string, string]>;
}

export type IntegrityCheck = 'match' | 'mismatch' | 'unchecked';

export interface Dependency {
  name: string;
  range: string;
  installScript: 'yes' | 'no' | 'unknown';
}

export type DependencyAnswer =
  | { installScript: Dependency['installScript'] }
  | { locked: string };

export async function viewPackage(
  spec: RegistrySpec,
  cwd: string,
): Promise<PublishedVersion> {
  const manifest = await viewVersion(spec, cwd, []);
  const { name, version, license, maintainers, deprecated } = manifest;
  const dist = asObject(manifest.dist);
  const tarball = text(dist.tarball);
  if (typeof name !== 'string' || typeof version !== 'string' || !tarball) {
    throw new Error(
      'npm view did not answer with a name, a version and a tarball',
    );
  }
  return {
    name,
    version,
    license: text(license) ?? text(asObject(license).type),
    tarball,
    integrity: text(dist.integrity),
    shasum: text(dist.shasum),
    published: text(asObject(manifest.time)[version]),
    maintainers: Array.isArray(maintainers) ? maintainers.length : undefined,
    deprecated: text(deprecated),
    hasProvenance: isObject(asObject(dist.attestations).provenance),
    dependencies: Object.entries({
      ...asObject(manifest.dependencies),
      ...asObject(manifest.optionalDependencies),
    }).flatMap(([dependency, range]): Array<[string, string]> =>
      typeof range === 'string' ? [[dependency, range]] : [],
    ),
  };
}

export async function packFromRegistry(
  { name, version }: PublishedVersion,
  destination: string,
): Promise<string | undefined> {
  const spec = registrySpec({ name, version });
  if (!spec) {
    throw new Error('npm view answered with a name that is not a package name');
  }
  const run = await runTool(
    'npm',
    [
      'pack',
      spec,
      '--ignore-scripts',
      '--pack-destination',
      destination,
      '--dry-run=false',
      '--no-update-notifier',
    ],
    destination,
  );
  if (!run.ok && run.stderr.includes('EINTEGRITY')) {
    return undefined;
  }
  const tarball = readdirSync(destination).find((file) =>
    file.endsWith('.tgz'),
  );
  if (!run.ok || !tarball) {
    throw new Error(`npm pack failed:\n${clean(lastLines(run), 600)}`);
  }
  return join(destination, tarball);
}

export function checkIntegrity(
  file: string,
  { integrity, shasum }: Pick<PublishedVersion, 'integrity' | 'shasum'>,
): IntegrityCheck {
  const bytes = readFileSync(file);
  const digest = (algorithm: string, encoding: 'base64' | 'hex'): string =>
    createHash(algorithm).update(bytes).digest(encoding);
  const sha512 = integrity
    ?.split(/\s+/)
    .filter((entry) => entry.startsWith('sha512-'));
  if (sha512 && sha512.length > 0) {
    return sha512.includes(`sha512-${digest('sha512', 'base64')}`)
      ? 'match'
      : 'mismatch';
  }
  if (shasum) {
    return shasum === digest('sha1', 'hex') ? 'match' : 'mismatch';
  }
  return 'unchecked';
}

export async function weeklyDownloads({
  name,
  tarball,
}: PublishedVersion): Promise<number | undefined> {
  if (!tarball.startsWith(PUBLIC_REGISTRY)) {
    return undefined;
  }
  try {
    const response = await fetch(`${DOWNLOADS_URL}${name}`, {
      signal: AbortSignal.timeout(DOWNLOADS_MILLISECONDS),
    });
    const { downloads } = asObject(toJson(await response.json()));
    return typeof downloads === 'number' ? downloads : undefined;
  } catch {
    return undefined;
  }
}

export async function lookUpDependencies(
  dependencies: Array<[string, string]>,
  cwd: string,
  answers: Map<string, DependencyAnswer>,
): Promise<Array<Dependency>> {
  const answer = async (
    name: string,
    range: string,
    isWithinBudget: boolean,
  ): Promise<Dependency['installScript']> => {
    const known = answers.get(name);
    if (known && 'installScript' in known) {
      return known.installScript;
    }
    if (!isWithinBudget) {
      return 'unknown';
    }
    const declared = await hasInstallScript(name, range, cwd);
    if (!known) {
      return declared;
    }
    const locked = await hasInstallScript(name, known.locked, cwd);
    return locked === declared ? declared : 'unknown';
  };
  const found: Array<Dependency> = [];
  for (let start = 0; start < dependencies.length; start += PARALLEL_LOOKUPS) {
    const batch = dependencies.slice(start, start + PARALLEL_LOOKUPS);
    found.push(
      ...(await Promise.all(
        batch.map(async ([name, range], index) => ({
          name,
          range,
          installScript: await answer(
            name,
            range,
            start + index < DEPENDENCY_LOOKUPS,
          ),
        })),
      )),
    );
  }
  return found;
}

async function hasInstallScript(
  name: string,
  range: string,
  cwd: string,
): Promise<Dependency['installScript']> {
  const spec = range.startsWith('npm:')
    ? splitSpec(range.slice('npm:'.length))
    : { name, version: range || undefined };
  if (!registrySpec(spec)) {
    return 'unknown';
  }
  try {
    const manifest = await viewVersion(spec, cwd, [
      'version',
      'dist-tags',
      'scripts',
      'hasInstallScript',
    ]);
    const scripts = asObject(manifest.scripts);
    return manifest.hasInstallScript === true ||
      INSTALL_FIELDS.some((field) => field in scripts)
      ? 'yes'
      : 'no';
  } catch {
    return 'unknown';
  }
}

async function viewVersion(
  spec: RegistrySpec,
  cwd: string,
  fields: Array<string>,
): Promise<JsonObject> {
  const ask = (asked: RegistrySpec): Promise<JsonValue> =>
    view(registrySpec(asked) ?? asked.name, cwd, fields);
  const answer = await ask(spec);
  if (!Array.isArray(answer)) {
    return asObject(answer);
  }
  const versions = answer.map(asObject);
  const latest = asObject(versions[0]?.['dist-tags']).latest;
  const picked =
    versions.find(({ version }) => version === latest) ?? versions.at(-1);
  const version = text(picked?.version);
  if (!version) {
    throw new Error(`npm has no version for ${clean(spec.name)}`);
  }
  const exact = await ask({ name: spec.name, version });
  if (Array.isArray(exact)) {
    throw new Error(
      `the registry has more than one version that matches ${clean(spec.name)}@${clean(version)}, so audit cannot tell which one npm would install`,
    );
  }
  return asObject(exact);
}

async function view(
  spec: string,
  cwd: string,
  fields: Array<string>,
): Promise<JsonValue> {
  const run = await runTool(
    'npm',
    ['view', spec, ...fields, '--json', '--no-update-notifier'],
    cwd,
    VIEW_LIMITS,
  );
  if (!run.ok || !run.stdout.trim()) {
    throw new Error(
      `npm view ${clean(spec)} failed:\n${clean(lastLines(run), 600) || 'no such version'}`,
    );
  }
  return parseJson(run.stdout);
}

const text = (value: JsonValue | undefined): string | undefined =>
  typeof value === 'string' ? value : undefined;
