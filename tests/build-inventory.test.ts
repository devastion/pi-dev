import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vite-plus/test';
import { loadCheck } from '../extensions/runtime/load-check.ts';
import type { PiLauncher } from '../extensions/runtime/running-pi.ts';
import { launchers } from './support/launchers.ts';
import { createWorkspace } from './support/workspace.ts';
import type { Workspace } from './support/workspace.ts';

const skill = (name: string) => `---\nname: ${name}\ndescription: x\n---\nx`;
const prompt = '---\ndescription: x\n---\nx';

function setup(): Workspace {
  const workspace = createWorkspace();
  const { write } = workspace;
  write('~/skills/same/SKILL.md', skill('same'));
  write('.pi/skills/same/SKILL.md', skill('same'));
  write('~/skills/off/SKILL.md', skill('off'));
  write('~/prompts/pr.md', prompt);
  write('.pi/prompts/pr.md', prompt);
  write('~/themes/a.json', { name: 'night' });
  write('~/themes/b.json', { name: 'night' });
  write('~/settings.json', {
    skills: ['-skills/off/SKILL.md'],
    packages: ['npm:tools'],
  });
  write('~/npm/node_modules/tools/package.json', { version: '1.0.0' });
  write(
    '~/npm/node_modules/tools/extensions/tool.ts',
    'export default () => 1',
  );
  write('~/agents/r.md', '---\nname: reviewer\ndescription: x\n---\nx');
  write('~/mcp.json', {
    mcpServers: {
      docs: { url: 'https://a' },
      files: { command: 'x' },
      old: { command: 'x', enabled: false },
    },
  });
  write('.pi/mcp.json', { mcpServers: { files: { command: 'y' } } });
  write('~/SYSTEM.md', 'x');
  write('.pi/SYSTEM.md', 'x');
  write('AGENTS.md', 'x');
  write('CLAUDE.md', 'x');
  return workspace;
}

async function inventoryOf(
  { project, agent }: Workspace,
  launcher: PiLauncher,
  projectTrusted = false,
) {
  const { inventory, inventoryError } = await loadCheck([], launcher, {
    inventoryOf: { cwd: project, agentDir: agent, projectTrusted },
  });
  if (!inventory) {
    throw new Error(inventoryError);
  }
  const roots = [
    [project, '<project>'],
    [agent, '<agent>'],
  ];
  const short = (path: string) =>
    roots.reduce((result, [dir = '', name = '']) => {
      return result.replace(dir, name);
    }, path);
  return {
    items: inventory.items.map(
      ({ kind, name, path, scope, status, shadowedBy }) =>
        [
          kind,
          name,
          scope,
          status,
          short(path),
          ...(shadowedBy ? [`by ${short(shadowedBy)}`] : []),
        ].join(' '),
    ),
    missing: inventory.missing,
  };
}

describe.each(launchers)('inventory from %s', (_name, launcher) => {
  test('lists what a trusted project loads, and what loses a name clash', async () => {
    const workspace = setup();
    const { items } = await inventoryOf(workspace, launcher, true);

    expect(items).toEqual(
      expect.arrayContaining([
        'skill same project active <project>/.pi/skills/same/SKILL.md',
        'skill same user shadowed <agent>/skills/same/SKILL.md by <project>/.pi/skills/same/SKILL.md',
        'skill off user disabled <agent>/skills/off/SKILL.md',
        'prompt pr project active <project>/.pi/prompts/pr.md',
        'prompt pr user shadowed <agent>/prompts/pr.md by <project>/.pi/prompts/pr.md',
        'theme night user active <agent>/themes/a.json',
        'theme night user shadowed <agent>/themes/b.json by <agent>/themes/a.json',
        'extension tool package active <agent>/npm/node_modules/tools/extensions/tool.ts',
        'agent reviewer user active <agent>/agents/r.md',
        'mcp-server docs user active <agent>/mcp.json',
        'mcp-server files project active <project>/.pi/mcp.json',
        'mcp-server files user shadowed <agent>/mcp.json by <project>/.pi/mcp.json',
        'mcp-server old user disabled <agent>/mcp.json',
        'instructions SYSTEM.md project active <project>/.pi/SYSTEM.md',
        'instructions SYSTEM.md user shadowed <agent>/SYSTEM.md by <project>/.pi/SYSTEM.md',
        'instructions AGENTS.md project active <project>/AGENTS.md',
      ]),
    );
    expect(items.join('\n')).not.toContain('CLAUDE.md');
  });

  test('marks the files of an undecided project as untrusted', async () => {
    const workspace = setup();

    const { items } = await inventoryOf(workspace, launcher);

    expect(items).toEqual(
      expect.arrayContaining([
        'skill same user active <agent>/skills/same/SKILL.md',
        'skill same project untrusted <project>/.pi/skills/same/SKILL.md',
        'prompt pr project untrusted <project>/.pi/prompts/pr.md',
        'mcp-server files user active <agent>/mcp.json',
        'mcp-server files project untrusted <project>/.pi/mcp.json',
        'instructions SYSTEM.md user active <agent>/SYSTEM.md',
        'instructions SYSTEM.md project untrusted <project>/.pi/SYSTEM.md',
        'instructions AGENTS.md project active <project>/AGENTS.md',
      ]),
    );
  });

  test('reports a package whose installed version is not the declared one', async () => {
    const workspace = createWorkspace();
    const { agent, write } = workspace;
    write('~/settings.json', { packages: ['npm:pinned@2', 'npm:ranged@^1'] });
    write('~/npm/node_modules/pinned/package.json', { version: '1.0.0' });
    write('~/npm/node_modules/ranged/package.json', { version: '1.4.0' });

    const { missing } = await inventoryOf(workspace, launcher);

    expect(missing).toEqual([
      {
        settingsFile: join(agent, 'settings.json'),
        setting: 'packages',
        value: 'npm:pinned@2',
        installedVersion: '1.0.0',
      },
    ]);
  });

  test('reports packages that are not installed and paths that do not exist', async () => {
    const workspace = createWorkspace();
    const { project, agent, write } = workspace;
    write('.pi/settings.json', {
      packages: ['npm:not-installed-thing', '../gone'],
      skills: ['./nope', '!skills/x', 'skills/*'],
    });
    write('~/settings.json', { prompts: ['~/no-prompts'] });

    const { missing } = await inventoryOf(workspace, launcher);

    const settingsFile = join(project, '.pi', 'settings.json');
    expect(missing).toEqual([
      {
        settingsFile: join(agent, 'settings.json'),
        setting: 'prompts',
        value: '~/no-prompts',
      },
      {
        settingsFile,
        setting: 'packages',
        value: 'npm:not-installed-thing',
      },
      { settingsFile, setting: 'packages', value: '../gone' },
      { settingsFile, setting: 'skills', value: './nope' },
    ]);
    expect(join(project, '.pi', 'npm')).not.toSatisfy(existsSync);
  });
});
