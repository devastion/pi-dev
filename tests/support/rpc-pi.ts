import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Type } from 'typebox';
import type { Static } from 'typebox';
import { Value } from 'typebox/value';
import type { PiLauncher } from '../../extensions/runtime/running-pi.ts';

const UiRequest = Type.Object({
  type: Type.Literal('extension_ui_request'),
  id: Type.String(),
  method: Type.String(),
  message: Type.Optional(Type.String()),
  options: Type.Optional(Type.Array(Type.String())),
});
type UiRequest = Static<typeof UiRequest>;

type Command =
  | { type: 'prompt'; message: string }
  | { type: 'extension_ui_response'; id: string; confirmed: boolean }
  | { type: 'extension_ui_response'; id: string; value: string };

export interface RpcPi {
  cwd: string;
  send: (command: Command) => void;
  next: (matches: (request: UiRequest) => boolean) => Promise<UiRequest>;
  stop: () => void;
}

export function startRpcPi(
  { command, args }: PiLauncher,
  extensions: Array<string>,
  folder: string,
): RpcPi {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pi-dev-rpc-')));
  const cwd = join(root, folder);
  mkdirSync(cwd);
  const child = spawn(
    command,
    [
      ...args,
      '--mode',
      'rpc',
      '--no-session',
      '-ne',
      ...extensions.flatMap((path) => ['-e', path]),
      '--model',
      'faux/faux-1',
    ],
    {
      cwd,
      env: {
        ...process.env,
        PI_CODING_AGENT_DIR: join(root, 'agent'),
        PI_OFFLINE: '1',
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  );
  const requests: Array<UiRequest> = [];
  let wake: (() => void) | undefined;
  let buffer = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    const lines = (buffer + chunk).split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const record: unknown = JSON.parse(line);
      if (Value.Check(UiRequest, record)) {
        requests.push(record);
      }
    }
    wake?.();
  });
  return {
    cwd,
    send: (record) => {
      child.stdin.write(`${JSON.stringify(record)}\n`);
    },
    next: async (matches) => {
      for (;;) {
        for (
          let request = requests.shift();
          request;
          request = requests.shift()
        ) {
          if (matches(request)) {
            return request;
          }
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
    stop: () => {
      child.kill('SIGKILL');
    },
  };
}
