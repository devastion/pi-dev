import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vite-plus/test';
import { launchers } from './support/launchers.ts';
import { startRpcPi } from './support/rpc-pi.ts';
import type { RpcPi } from './support/rpc-pi.ts';

const EXTENSIONS = [
  '../extensions/index.ts',
  'fixtures/prompt-extension.ts',
].map((path) => fileURLToPath(new URL(path, import.meta.url)));

let pi: RpcPi | undefined;
afterEach(() => pi?.stop());

describe.each(launchers)('with %s', (_name, launcher) => {
  test('/pi-dev prompt and cost add the run-time sections once a run happened', async () => {
    const running = startRpcPi(launcher, EXTENSIONS, 'other');
    pi = running;
    const answer = async (message: string, expected: string) => {
      running.send({ type: 'prompt', message });
      const request = await running.next(
        (candidate) => candidate.message?.includes(expected) === true,
      );
      return request.message ?? '';
    };

    const before = await answer('/pi-dev prompt', 'characters per token');
    expect(before).toContain('No run has happened yet');
    expect(before).toContain('- preamble');
    expect(before).toContain('- rules');
    expect(before).toContain('- cwd');
    expect(before).toContain('- read: builtin');
    expect(before).toContain('- fixture_tool: ');
    expect(before).toContain('prompt-extension.ts');
    expect(before).not.toContain('run-time-section');
    expect(await answer('/pi-dev cost', 'Every request')).toContain(
      'appear here after the first run',
    );

    await answer('hello', 'the model got no inspector');
    await running.next(({ message }) => message === 'settled');

    const after = await answer('/pi-dev prompt', 'characters per token');
    expect(after).toContain('as last sent to the model');
    expect(after).toContain('- run-time-section');
    expect(
      await answer('/pi-dev prompt run-time-section', 'Added when'),
    ).toContain(
      '<run-time-section>\nAdded when the run started.\n</run-time-section>',
    );
    expect(await answer('/pi-dev prompt nothing', 'No section')).toContain(
      'run-time-section',
    );
    const cost = await answer('/pi-dev cost', 'Every request');
    expect(cost).toContain('sections added when a run starts');
    expect(cost).not.toContain('appear here after the first run');
    await answer('again', 'the model got no inspector');
    expect(
      await answer('/pi-dev explain fixture_tool', 'tool fixture_tool'),
    ).toContain('Active: the model sees it.');
  });
});
