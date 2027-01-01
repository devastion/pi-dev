import { fileURLToPath } from 'node:url';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { afterEach, describe, expect, test } from 'vite-plus/test';
import { loadCheck } from '../extensions/runtime/load-check.ts';
import { launchers } from './support/launchers.ts';
import { startRpcPi } from './support/rpc-pi.ts';
import type { RpcPi } from './support/rpc-pi.ts';

const EXTENSION = fileURLToPath(
  new URL('fixtures/activation-extension.ts', import.meta.url),
);
const Status = Type.Object({
  tool: Type.Boolean(),
  launcher: Type.Object({
    command: Type.String(),
    args: Type.Array(Type.String()),
  }),
});

let pi: RpcPi | undefined;
afterEach(() => pi?.stop());

async function status(running: RpcPi) {
  running.send({ type: 'prompt', message: '/status' });
  const { message } = await running.next(
    (request) => request.message?.startsWith('{') === true,
  );
  return Value.Parse(Status, JSON.parse(message ?? ''));
}

const reloaded = (running: RpcPi) =>
  running.next(({ message }) => message === 'started: reload');

describe.each(launchers)('with %s', (_name, launcher) => {
  test('the tool is visible in pi work', async () => {
    pi = startRpcPi(launcher, [EXTENSION], 'pi-work');

    expect(await status(pi)).toMatchObject({ tool: true });
  });

  test('elsewhere it appears once activated, and stays after another reload', async () => {
    pi = startRpcPi(launcher, [EXTENSION], 'other');
    expect(await status(pi)).toMatchObject({ tool: false });

    pi.send({ type: 'prompt', message: '/activate' });
    await reloaded(pi);
    expect(await status(pi)).toMatchObject({ tool: true });

    pi.send({ type: 'prompt', message: '/reload-fixture' });
    await reloaded(pi);
    expect(await status(pi)).toMatchObject({ tool: true });
  });

  test('an accepted offer reloads pi after the run', async () => {
    pi = startRpcPi(launcher, [EXTENSION], 'pi-work');
    pi.send({ type: 'prompt', message: '/offer' });
    pi.send({ type: 'prompt', message: 'go' });

    const { id } = await pi.next(({ method }) => method === 'confirm');
    pi.send({ type: 'extension_ui_response', id, confirmed: true });

    await reloaded(pi);
  });

  test('the launcher found inside pi starts the same pi', async () => {
    pi = startRpcPi(launcher, [EXTENSION], 'pi-work');
    const found = (await status(pi)).launcher;

    expect((await loadCheck([EXTENSION], found)).commands).toContain('status');
  });
});
