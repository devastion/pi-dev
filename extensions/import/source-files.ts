import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { error, warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import { isWithin } from '../paths.ts';
import type { ImportSource } from './plan.ts';
import { secretLine } from './secrets.ts';

export interface SourceFile {
  path: string;
  name: string;
}

export interface SourceListing {
  files: Array<SourceFile>;
  findings: Array<Finding>;
}

const SKIPPED_NAMES = new Set(['.git', '.DS_Store']);
const ENV_FILE = /^\.env(?!\.(?:example|sample|template)$)(?:\.|$)/;

export function childDirectories(dir: string): Array<string> {
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => !name.startsWith('.'))
        .map((name) => join(dir, name))
        .filter((path) =>
          statSync(path, { throwIfNoEntry: false })?.isDirectory(),
        )
        .toSorted()
    : [];
}

export function listSourceFiles(
  source: ImportSource,
  dir: string,
  prefix = '',
  seen = new Set<string>(),
): SourceListing {
  const listing: SourceListing = { files: [], findings: [] };
  if (!existsSync(dir)) {
    return listing;
  }
  const outside = outsideProject(source, dir);
  if (outside) {
    return { files: [], findings: [outside] };
  }
  const real = realpathSync(dir);
  if (seen.has(real)) {
    return listing;
  }
  seen.add(real);
  for (const entry of readdirSync(dir).toSorted()) {
    if (SKIPPED_NAMES.has(entry)) {
      continue;
    }
    const path = join(dir, entry);
    const name = `${prefix}${entry}`;
    const stats = statSync(path, { throwIfNoEntry: false });
    if (!stats) {
      listing.findings.push(
        warning(
          'import-broken-link',
          path,
          'a link to a file that does not exist, so it was left out; fix the link and import again',
        ),
      );
    } else if (stats.isFile() && ENV_FILE.test(entry)) {
      listing.findings.push(
        warning(
          'import-env-file',
          path,
          'can hold credentials, so it was left out; copy it by hand and keep it out of git if the skill needs it',
        ),
      );
    } else if (stats.isDirectory()) {
      const inner = listSourceFiles(source, path, `${name}/`, seen);
      listing.files.push(...inner.files);
      listing.findings.push(...inner.findings);
    } else if (stats.isFile()) {
      const finding = outsideProject(source, path);
      if (finding) {
        listing.findings.push(finding);
      } else {
        listing.files.push({ path, name });
      }
    }
  }
  return listing;
}

export function outsideProject(
  { isUser, from }: ImportSource,
  path: string,
): Finding | undefined {
  return isUser || isWithin(realpathSync(from), realpathSync(path))
    ? undefined
    : warning(
        'import-outside-project',
        path,
        'links to a place outside the project, which could copy private files into it, so it was left out; copy it by hand if you want it',
      );
}

export function credentialFinding(
  path: string,
  text: string,
): Finding | undefined {
  const line = secretLine(text);
  return line === undefined
    ? undefined
    : warning(
        'import-credential',
        path,
        'holds a literal credential, so it was not converted; move the credential to an environment variable and import again',
        { line },
      );
}

export function readSource(
  path: string,
): { text: string } | { finding: Finding } {
  try {
    return { text: readFileSync(path, 'utf8') };
  } catch (error_) {
    const reason = error_ instanceof Error ? error_.message : String(error_);
    return {
      finding: error(
        'import-read-failed',
        path,
        `could not be read, so it was not converted: ${reason}`,
      ),
    };
  }
}
