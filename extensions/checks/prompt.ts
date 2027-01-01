import { readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { error, warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import type { ListedPaths } from '../listed-paths.ts';
import type { PiFile } from '../pi-files.ts';
import { checkMarkdown, unknownKeyFindings } from './frontmatter.ts';

const PROMPT_KEYS = new Set(['description', 'argument-hint']);

export function checkPrompt(
  { path, root }: PiFile,
  packageDir: string,
  listed: ListedPaths,
): Array<Finding> {
  return checkMarkdown(path, (file) => {
    const { frontmatter, body } = file;
    const findings = unknownKeyFindings(path, file, PROMPT_KEYS);
    if (
      root.scope !== 'package' &&
      dirname(path) !== join(root.dir, 'prompts') &&
      !listed.files.has(realpathSync(path))
    ) {
      findings.push(
        error(
          'prompt-not-loaded',
          path,
          'pi loads only files directly inside prompts/; move it up or list it in settings',
        ),
      );
    }
    const command = basename(path, '.md');
    if (builtinCommands(packageDir).has(command)) {
      findings.push(
        warning(
          'prompt-hidden',
          path,
          `/${command} is a built-in command and hides this prompt`,
        ),
      );
    }
    if (typeof frontmatter.description !== 'string') {
      findings.push(
        warning(
          'prompt-no-description',
          path,
          'no description, so completion shows the first line',
        ),
      );
    }
    if (
      /\$(?:\d|@|ARGUMENTS)|\$\{[\d@]/.test(body) &&
      !frontmatter['argument-hint']
    ) {
      findings.push(
        warning(
          'prompt-no-argument-hint',
          path,
          'takes arguments but has no argument-hint',
        ),
      );
    }
    return findings;
  });
}

function builtinCommands(packageDir: string): Set<string> {
  const page = readFileSync(
    join(packageDir, 'docs', 'slash-commands.md'),
    'utf8',
  );
  return new Set(
    [...page.matchAll(/^\| `\/([\w-]+)/gm)].map(([, command = '']) => command),
  );
}
