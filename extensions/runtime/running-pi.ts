import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { getPackageDir, VERSION } from '@earendil-works/pi-coding-agent';

const CLI_SCRIPT = 'dist/bundle/cli.js';

export interface PiLauncher {
  command: string;
  args: Array<string>;
}

export interface RunningPi {
  version: string;
  packageDir: string;
  launcher: PiLauncher;
}

export function runningPi(): RunningPi {
  const packageDir = getPackageDir();
  const script = join(packageDir, CLI_SCRIPT);
  return {
    version: VERSION,
    packageDir,
    launcher: {
      command: process.execPath,
      args: existsSync(script) ? [script] : [],
    },
  };
}
