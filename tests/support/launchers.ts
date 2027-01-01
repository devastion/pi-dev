import { runningPi } from '../../extensions/runtime/running-pi.ts';
import type { PiLauncher } from '../../extensions/runtime/running-pi.ts';

const installed = process.env.PI_DEV_TEST_PI;

type NamedLauncher = [name: string, launcher: PiLauncher];

export const launchers: [NamedLauncher, ...Array<NamedLauncher>] = [
  ['the npm package', runningPi().launcher],
  ...(installed
    ? [[installed, { command: installed, args: [] }] satisfies NamedLauncher]
    : []),
];
