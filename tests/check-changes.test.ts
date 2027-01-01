import { once } from 'node:events';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { checkChanges } from '../extensions/session/check-changes.ts';
import type { CheckedChanges } from '../extensions/session/check-changes.ts';
import { registerTrust } from '../extensions/session/trust.ts';
import { classifyPiFile } from '../extensions/pi-files.ts';
import { runningPi } from '../extensions/runtime/running-pi.ts';
import { startSession } from './support/pi-session.ts';

afterEach(() => vi.unstubAllEnvs());

const WORKING = 'export default () => {};\n';

test.each([
  [
    'in an undecided package',
    { 'package.json': '{"pi": {}}', 'extensions/a.ts': WORKING },
    'extensions/a.ts',
    false,
  ],
  [
    'in a trusted project',
    { '.pi/settings.json': '{}', '.pi/extensions/a.ts': WORKING },
    '.pi/extensions/a.ts',
    true,
  ],
])(
  'an extension %s counts as load-tested only if it was started',
  async (_case, files, path, isLoadTested) => {
    let result: CheckedChanges | undefined;
    const { session } = await startSession(
      (pi) => {
        const trust = registerTrust(pi);
        pi.registerCommand('verify', {
          handler: async (_args, ctx) => {
            const file = classifyPiFile(join(ctx.cwd, path));
            result = await checkChanges(
              pi,
              runningPi(),
              trust,
              file ? [file] : [],
              ctx,
            );
          },
        });
      },
      [],
      files,
    );

    await session.prompt('/verify');

    expect(result).toMatchObject({ isLoadTested });
    expect(
      result?.findings.some(({ code }) => code === 'extensions-not-started'),
    ).toBe(!isLoadTested);
  },
);

test.each([
  ['an unanswered question is asked again', true, 2],
  ['a "no" counts for the session', false, 1],
])('%s', async (_case, isIgnored, asked) => {
  let questions = 0;
  const { session } = await startSession((pi) => {
    const trust = registerTrust(pi, 20);
    pi.registerCommand('ask', {
      handler: async (_args, ctx) => {
        expect(await trust.askToRun(ctx, ctx.cwd)).toBe(false);
      },
    });
  }, []);
  await session.bindExtensions({
    uiContext: {
      ...session.extensionRunner.getUIContext(),
      confirm: async (_title, _message, options) => {
        questions += 1;
        if (isIgnored) {
          await once(options?.signal ?? new EventTarget(), 'abort');
        }
        return false;
      },
    },
  });

  await session.prompt('/ask');
  await session.prompt('/ask');

  expect(questions).toBe(asked);
});
