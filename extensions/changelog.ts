import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const RELEVANT_SECTIONS =
  /^(?:Breaking|Changed|Removed|Deprecated|New Features|.*Migration)/;

export function parseVersion(version: string): string | undefined {
  return /^v?(\d+\.\d+\.\d+)$/.exec(version)?.[1];
}

export function changesBetween(
  packageDir: string,
  from: string,
  to: string,
): string {
  return readFileSync(join(packageDir, 'CHANGELOG.md'), 'utf8')
    .split(/^(?=## \[)/m)
    .filter((release) => {
      const version = /^## \[(\d+\.\d+\.\d+)\]/.exec(release)?.[1];
      return (
        version !== undefined &&
        compareVersions(version, from) > 0 &&
        compareVersions(version, to) <= 0
      );
    })
    .map((release) => {
      const [heading = '', ...sections] = release.split(/^### /m);
      return [
        heading.trim(),
        ...sections
          .filter((section) => RELEVANT_SECTIONS.test(section))
          .map((section) => `### ${section.trim()}`),
      ].join('\n\n');
    })
    .join('\n\n');
}

export function compareVersions(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true });
}
