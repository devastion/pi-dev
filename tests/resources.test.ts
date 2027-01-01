import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  DefaultPackageManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { expect, test } from 'vite-plus/test';
import wordCount from '../skills/pi-extension/assets/tested-extension/index.ts';
import { callTool } from '../skills/pi-extension/assets/tested-extension/pi-session.ts';
import { checkAgent } from '../extensions/checks/agent.ts';
import { checkSkill } from '../extensions/checks/skill.ts';
import { PACKAGE_ROOT } from '../extensions/package-root.ts';

const root = { scope: 'package' as const, dir: PACKAGE_ROOT };
const files = (pattern: string) =>
  globSync(pattern, { cwd: PACKAGE_ROOT }).map((path) =>
    join(PACKAGE_ROOT, path),
  );
const skills = files('skills/*/SKILL.md');
const names = skills.map((path) => dirname(path).split('/').at(-1) ?? '');

test.each(skills)('%s passes our own check', (path) => {
  expect(checkSkill({ kind: 'skill', path, root })).toEqual([]);
});

test.each(files('agents/*.md'))('%s passes our own check', (path) => {
  expect(checkAgent({ kind: 'agent', path, root }, 'other')).toEqual([]);
});

test.each(files('skills/*/{SKILL.md,references/*.md}'))(
  '%s links only to files of other skills that exist',
  (path) => {
    const links = [
      ...readFileSync(path, 'utf8').matchAll(/`((?:\.\.\/)+pi-[^`]+)`/g),
    ].map(([, target = '']) => join(dirname(path), target));

    expect(links.filter((link) => !existsSync(link))).toEqual([]);
  },
);

test.each(files('skills/*/{SKILL.md,references/*.md}'))(
  '%s mentions only skills that exist',
  (path) => {
    const mentioned = [
      ...readFileSync(path, 'utf8').matchAll(/the `(pi-[a-z]+)` skill/g),
    ].map(([, name]) => name);

    expect(names).toEqual(expect.arrayContaining(mentioned));
  },
);

test('pi loads the entry point and every skill, like from any package', async () => {
  const manager = new DefaultPackageManager({
    cwd: PACKAGE_ROOT,
    agentDir: join(PACKAGE_ROOT, 'no-agent-dir'),
    settingsManager: SettingsManager.inMemory(),
  });
  const { extensions, skills: loaded } = await manager.resolveExtensionSources([
    PACKAGE_ROOT,
  ]);

  expect(extensions.map(({ path }) => path)).toEqual([
    join(PACKAGE_ROOT, 'extensions', 'index.ts'),
  ]);
  expect(loaded.map(({ path }) => path).toSorted()).toEqual(skills.toSorted());
});

test('the extension template works', async () => {
  expect(
    await callTool(wordCount, 'word_count', { text: 'one  two\nthree' }),
  ).toEqual({ text: '3 words', isError: false });
});

test.each([
  [
    'does not load',
    () => {
      throw new Error('no config');
    },
  ],
  [
    'has a failing handler',
    (pi: ExtensionAPI) => {
      pi.on('before_agent_start', () => {
        throw new Error('no config');
      });
    },
  ],
])('the template reports an extension that %s', async (_name, extension) => {
  await expect(callTool(extension, 'x', {})).rejects.toThrow('no config');
});
