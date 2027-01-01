import { join } from 'node:path';
import { warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import { alreadyLoaded, isLoadedByPi } from './plan.ts';
import type { ImportSource } from './plan.ts';
import { listSourceFiles } from './source-files.ts';

export interface NamedFile {
  path: string;
  name: string;
  findings: Array<Finding>;
}

export function flatMarkdownFiles(
  source: ImportSource,
  folder: string,
  piFolder: string,
): { files: Array<NamedFile>; findings: Array<Finding> } {
  const listing = listSourceFiles(source, join(source.claudeDir, folder));
  const markdown = listing.files.filter(({ name }) => name.endsWith('.md'));
  const findings = [...listing.findings];
  const own = markdown.filter(({ path }) => {
    const isLoaded = isLoadedByPi(path, [join(source.target.dir, piFolder)]);
    if (isLoaded) {
      findings.push(alreadyLoaded(path));
    }
    return !isLoaded;
  });
  const names = own.map(({ name }) => toFileName(name.split('/').at(-1) ?? ''));
  const files = own.map(({ path, name }, index): NamedFile => {
    const short = names[index] ?? '';
    const isShared = names.indexOf(short) !== names.lastIndexOf(short);
    const full = toFileName(name.replaceAll('/', '-'));
    return {
      path,
      name: isShared ? full : short,
      findings:
        isShared && full !== short
          ? [
              warning(
                'import-name-clash',
                path,
                `another file is also called ${short}.md and pi has no subfolder names, so this one is called ${full}; rename it if you want another name`,
              ),
            ]
          : [],
    };
  });
  return { files, findings };
}

const toFileName = (name: string): string =>
  name.replace(/\.md$/, '').replaceAll(/[\s:]+/g, '-');
