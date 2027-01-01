import { existsSync, readFileSync, renameSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import {
  planTriggerTests,
  runTriggerTests,
} from '../extensions/trigger-tests.ts';
import { launchers } from './support/launchers.ts';
import { startModelServer } from './support/model-server.ts';
import { createWorkspace } from './support/workspace.ts';
import type { Workspace } from './support/workspace.ts';

afterEach(() => vi.unstubAllEnvs());

const MODEL = join(import.meta.dirname, 'fixtures', 'trigger-model.ts');

const SKILL = (name: string) => `---\nname: ${name}\ndescription: x\n---\nx`;

const addSkill = (
  { write }: Workspace,
  name: string,
  cases?: Array<[query: string, shouldTrigger: boolean]>,
) => {
  write(
    `skills/${name}/SKILL.md`,
    `---\nname: ${name}\ndescription: x\n---\nx`,
  );
  if (cases) {
    write(
      `skills/${name}/evals/triggers.json`,
      cases.map(([query, shouldTrigger]) => ({
        query,
        should_trigger: shouldTrigger,
      })),
    );
  }
};

describe.each(launchers)('with %s', (_name, { command, args }) => {
  const run = async (workspace: Workspace, runs = 1) => {
    const log = join(workspace.project, 'requests.log');
    vi.stubEnv('TRIGGER_LOG', log);
    vi.stubEnv('PI_CODING_AGENT_DIR', workspace.agent);
    const plan = planTriggerTests(workspace.project, ['skills'], runs);
    const result = await runTriggerTests(
      plan,
      { command, args: [...args, '-e', MODEL] },
      { model: 'faux/faux-1' },
    );
    const requests = existsSync(log)
      ? readFileSync(log, 'utf8').trim().split('\n').length
      : 0;
    return { ...result, requests, planned: plan.requests };
  };

  test('correct choices pass, with exactly the planned number of requests', async () => {
    const workspace = createWorkspace();
    addSkill(workspace, 'alpha', [
      ['open alpha', true],
      ['open beta', false],
      ['something else', false],
      ['unknown tool', false],
    ]);
    addSkill(workspace, 'beta');

    const { text, failed, requests, planned } = await run(workspace, 2);

    expect(text).toContain('4 of 4 cases passed');
    expect(failed).toBe(false);
    expect(planned).toBe(8);
    expect(requests).toBe(8);
  });

  test('a linked SKILL.md and an installed skill of the same name do not confuse it', async () => {
    const workspace = createWorkspace();
    addSkill(workspace, 'alpha', [['open alpha', true]]);
    workspace.write('~/skills/alpha/SKILL.md', SKILL('alpha'));
    const file = join(workspace.project, 'skills/alpha/SKILL.md');
    const target = join(workspace.project, 'shared.md');
    renameSync(file, target);
    symlinkSync(target, file);

    expect(await run(workspace)).toMatchObject({ failed: false });
  });

  test('a provider that answers 429 gets one request, whatever the user retries', async () => {
    const workspace = createWorkspace();
    addSkill(workspace, 'alpha', [['open alpha', true]]);
    workspace.write('~/settings.json', {
      retry: { enabled: true, maxRetries: 3, provider: { maxRetries: 3 } },
    });
    const server = await startModelServer(() => ({
      status: 429,
      message: 'Rate limit reached',
    }));
    server.register(workspace.agent);
    vi.stubEnv('PI_CODING_AGENT_DIR', workspace.agent);
    vi.stubEnv('PI_OFFLINE', '1');

    try {
      const { text } = await runTriggerTests(
        planTriggerTests(workspace.project, ['skills']),
        { command, args },
        { model: 'local/m' },
      );

      expect(text).toContain('Rate limit reached');
      expect(server.requests).toHaveLength(1);
    } finally {
      server.close();
    }
  });

  test('wrong choices and failed requests are reported with the reason', async () => {
    const workspace = createWorkspace();
    addSkill(workspace, 'alpha', [
      ['open beta', true],
      ['open alpha', false],
      ['overloaded', false],
    ]);
    addSkill(workspace, 'beta');

    const { text, failed, requests } = await run(workspace);

    expect(text).toContain('0 of 3 cases passed');
    expect(text).toContain(
      'alpha should open for "open beta": 0 of 1 passed; it opened beta',
    );
    expect(text).toContain(
      'alpha should stay closed for "open alpha": 0 of 1 passed; it opened alpha',
    );
    expect(text).toContain('request failed: no quota');
    expect(failed).toBe(true);
    expect(requests).toBe(3);
  });
});

test('without --yes only the number of requests is shown', () => {
  const workspace = createWorkspace();
  addSkill(workspace, 'alpha', [
    ['a', true],
    ['b', false],
  ]);

  expect(
    workspace.cli(
      'triggers',
      'skills/alpha',
      '--model',
      'faux/faux-1',
      '--runs',
      '3',
    ),
  ).toMatchObject({
    status: 2,
    stderr: expect.stringContaining(
      'at most 6 model requests by pi; a provider may resend a failed one',
    ),
  });
});

test.each([
  ['a skill without cases', undefined, 'No cases found'],
  ['cases in another format', { query: 'x' }, 'must be a list'],
])('%s is refused', (_name, cases, expected) => {
  const workspace = createWorkspace();
  addSkill(workspace, 'alpha');
  if (cases) {
    workspace.write('skills/alpha/evals/triggers.json', cases);
  }

  expect(
    workspace.cli(
      'triggers',
      'skills/alpha',
      '--model',
      'faux/faux-1',
      '--yes',
    ),
  ).toMatchObject({
    status: 2,
    stderr: expect.stringContaining(expected),
  });
});

test('a skill that is hidden from the model is refused', () => {
  const workspace = createWorkspace();
  addSkill(workspace, 'alpha', [['a', true]]);
  workspace.write(
    'skills/alpha/SKILL.md',
    '---\nname: alpha\ndescription: x\ndisable-model-invocation: true\n---\nx',
  );

  expect(() => planTriggerTests(workspace.project, ['skills'])).toThrow(
    'hides this skill',
  );
});
