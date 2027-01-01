import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vite-plus/test';
import { launchers } from './support/launchers.ts';
import { startRpcPi } from './support/rpc-pi.ts';
import type { RpcPi } from './support/rpc-pi.ts';

const EXTENSIONS = ['..', 'fixtures/editing-extension.ts'].map((path) =>
  fileURLToPath(new URL(path, import.meta.url)),
);

let pi: RpcPi | undefined;
afterEach(() => pi?.stop());

describe.each(launchers)('with %s', (_name, launcher) => {
  test('/pi-dev turns the package on and off for the session', async () => {
    const running = startRpcPi(launcher, EXTENSIONS, 'other');
    pi = running;
    const answer = async (message: string, expected: string) => {
      running.send({ type: 'prompt', message });
      return running.next(
        (request) => request.message?.includes(expected) === true,
      );
    };

    await answer('/pi-dev', 'pi-dev is off here');
    await answer('/pi-dev on', 'pi-dev is on for this session');
    await answer('/pi-dev', 'pi-dev is on here');
    await answer('/pi-dev off', 'pi-dev is off for this session');
    await answer('/pi-dev', 'pi-dev is off here');
    const { message } = await answer('/pi-dev doctor', 'Installed: pi');

    expect(message).toContain('No problems found.');
  });

  test.each([
    ['a changed skill', 'skill'],
    ['an extension that loads', 'working'],
    ['a changed helper of an extension', 'helper'],
  ])('%s leads to a reload once the user agrees', async (_case, file) => {
    const running = await startActive(launcher);
    running.send({ type: 'prompt', message: `/edit ${file}` });

    const { id, method } = await running.next(isOfferOrEnd);
    expect(method).toBe('confirm');
    running.send({ type: 'extension_ui_response', id, confirmed: true });

    await running.next(({ message }) => message === 'started: reload');
  });

  test('a skill that a command changed leads to a reload offer', async () => {
    const running = await startActive(launcher);
    running.send({ type: 'prompt', message: '/shell' });

    expect(await running.next(isOfferOrEnd)).toMatchObject({
      method: 'confirm',
    });
  });

  test.each([
    ['an extension that fails', 'broken'],
    ['a skill next to an extension that fails', 'mixed'],
    ['a helper that breaks its extension', 'brokenHelper'],
  ])('%s leads to no reload', async (_case, edits) => {
    const running = await startActive(launcher);
    running.send({ type: 'prompt', message: `/edit ${edits}` });

    expect(await running.next(isOfferOrEnd)).toMatchObject({
      method: 'notify',
      message: 'settled',
    });
  });

  test('/pi-dev upgrade with an older version starts the skill', async () => {
    const running = await startActive(launcher);
    running.send({ type: 'prompt', message: '/pi-dev upgrade 1.1.0' });

    const { message } = await running.next(
      (request) => request.message?.startsWith('prompt: ') === true,
    );
    expect(message).toContain('# Diagnose a pi setup');
    expect(message).toContain('I updated pi from 1.1.0 to');
  });

  test('/pi-dev scan works where pi-dev is off', async () => {
    const running = startRpcPi(launcher, EXTENSIONS, 'other');
    pi = running;
    running.send({ type: 'prompt', message: '/pi-dev scan releases' });

    const { message } = await running.next(
      (request) => request.message?.startsWith('prompt: ') === true,
    );
    expect(message).toContain('pi-scan/SKILL.md');
    expect(message).toContain('Focus on: releases');
    running.send({ type: 'prompt', message: '/pi-dev' });
    await running.next(
      (request) => request.message?.includes('pi-dev is on here') === true,
    );
  });

  test('/pi-dev cost names the source of each tool', async () => {
    const running = await startActive(launcher);
    running.send({ type: 'prompt', message: '/pi-dev cost' });

    const { message } = await running.next(
      (request) => request.message?.startsWith('Every request') === true,
    );
    expect(message).toContain('tool pi_dev');
    expect(message).toContain('skill pi-extension');
  });
});

async function startActive(
  launcher: Parameters<typeof startRpcPi>[0],
): Promise<RpcPi> {
  const running = startRpcPi(launcher, EXTENSIONS, 'other');
  pi = running;
  running.send({ type: 'prompt', message: '/pi-dev on' });
  await running.next(
    ({ message }) => message === 'pi-dev is on for this session.',
  );
  return running;
}

const isOfferOrEnd = ({
  method,
  message,
}: {
  method: string;
  message?: string;
}): boolean =>
  message === 'settled' ||
  (method === 'confirm' && message?.includes('only after a reload') === true);
