import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { error, warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import type { PiFile, PiRoot } from '../pi-files.ts';
import type { AgentRunner } from './agent.ts';
import { readFrontmatter } from './frontmatter.ts';

export function checkAcrossFiles(
  roots: Array<PiRoot>,
  files: Array<PiFile>,
  runner: AgentRunner,
): Array<Finding> {
  return [
    ...roots.flatMap(({ dir }) => looseSkillFolders(join(dir, 'skills'))),
    ...agentsWithoutRunner(files, runner),
    ...nameCollisions(files),
  ];
}

function agentsWithoutRunner(
  files: Array<PiFile>,
  runner: AgentRunner,
): Array<Finding> {
  const agent = files.find(
    ({ kind, root }) => kind === 'agent' && root.scope !== 'package',
  );
  return agent && runner === 'none'
    ? [
        error(
          'agent-no-runner',
          dirname(agent.path),
          'no subagent runner is installed, so pi never reads these agents; pi-subagents is one',
        ),
      ]
    : [];
}

function nameCollisions(files: Array<PiFile>): Array<Finding> {
  const firstByName = new Map<string, PiFile>();
  return files.flatMap((file) => {
    const name = resourceName(file);
    if (!name) {
      return [];
    }
    const first = firstByName.get(name);
    if (!first) {
      firstByName.set(name, file);
      return [];
    }
    return [
      warning(
        'name-collision',
        file.path,
        `same ${file.kind} name as ${first.path} (${first.root.scope}); ${file.kind === 'agent' ? 'the runner' : 'pi'} keeps one of them`,
      ),
    ];
  });
}

function resourceName({ kind, path }: PiFile): string | undefined {
  if (kind === 'skill' && basename(path) === 'SKILL.md') {
    return `skill ${basename(dirname(path))}`;
  }
  if (kind === 'agent') {
    return agentName(path);
  }
  return kind === 'prompt' || kind === 'theme'
    ? `${kind} ${basename(path)}`
    : undefined;
}

function agentName(path: string): string | undefined {
  const { name, package: prefix } = readFrontmatter(path);
  if (typeof name !== 'string') {
    return undefined;
  }
  return `agent ${typeof prefix === 'string' ? `${prefix}.` : ''}${name}`;
}

function looseSkillFolders(skillsDir: string): Array<Finding> {
  if (!existsSync(skillsDir)) {
    return [];
  }
  return readdirSync(skillsDir)
    .filter((name) => !name.startsWith('.'))
    .map((name) => join(skillsDir, name))
    .filter(
      (dir) =>
        existsSync(dir) &&
        statSync(dir).isDirectory() &&
        !readdirSync(dir, { recursive: true, encoding: 'utf8' }).some(
          (name) => basename(name) === 'SKILL.md',
        ),
    )
    .map((dir) =>
      error(
        'skill-no-file',
        dir,
        'no SKILL.md, so pi does not load this skill',
      ),
    );
}
