import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, beforeAll, describe, expect, test } from 'vite-plus/test';
import { PACKAGE_ROOT } from '../extensions/package-root.ts';
import { launchers } from './support/launchers.ts';
import { startRpcPi } from './support/rpc-pi.ts';
import type { RpcPi } from './support/rpc-pi.ts';

const SOURCE = 'git:github.com/devastion/pi-dev';
const MODEL = join(import.meta.dirname, 'fixtures/editing-extension.ts');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'pi-dev-install-')));
const source = join(root, 'source');
const home = join(root, 'home');
const PATH = [dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
const env = {
  PATH,
  HOME: home,
  npm_config_ignore_scripts: 'false',
  GIT_CONFIG_NOSYSTEM: '1',
};

const run = (command: string, args: Array<string>, cwd: string): string =>
  execFileSync(command, args, { cwd, env, encoding: 'utf8', stdio: 'pipe' });

beforeAll(() => {
  const files = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd: PACKAGE_ROOT, encoding: 'utf8' },
  )
    .split('\0')
    .filter((file) => file && existsSync(join(PACKAGE_ROOT, file)));
  for (const file of files) {
    cpSync(join(PACKAGE_ROOT, file), join(source, file));
  }
  mkdirSync(home);
  writeFileSync(
    join(home, '.gitconfig'),
    `[url "file://${source}"]\n\tinsteadOf = https://github.com/devastion/pi-dev\n[user]\n\tname = a\n\temail = a@example.com\n[commit]\n\tgpgsign = false\n`,
  );
  run('git', ['init', '-q'], source);
  run('git', ['add', '-A'], source);
  run('git', ['commit', '-qm', 'x'], source);
});

let pi: RpcPi | undefined;
afterEach(() => pi?.stop());

async function expectAudit(running: RpcPi): Promise<void> {
  const audited = join(source, 'skills/pi-extension/assets/tested-extension');
  running.send({ type: 'prompt', message: `/pi-dev audit ${audited}` });
  const { message } = await running.next(
    (request) => request.message?.startsWith('Audit of') === true,
  );
  expect(message).toContain('Package: word-count');
}

describe.each(launchers)('with %s', (name, launcher) => {
  test('pi installs the package from git with default settings, and audit works', async () => {
    const agent = join(root, `agent-${String(name.length)}`);
    const { status, stderr } = spawnSync(
      launcher.command,
      [...launcher.args, 'install', SOURCE],
      {
        cwd: root,
        env: { ...env, PI_CODING_AGENT_DIR: agent },
        encoding: 'utf8',
      },
    );
    expect(stderr).not.toContain('Error:');
    expect(status).toBe(0);

    const installed = join(agent, 'git/github.com/devastion/pi-dev');
    pi = startRpcPi(launcher, [installed, MODEL], 'other');
    await expectAudit(pi);
  });

  test('the packed package works from node_modules', async () => {
    const folder = join(root, `npm-${String(name.length)}`);
    mkdirSync(folder);
    const [archive = ''] = run(
      'npm',
      ['pack', '--ignore-scripts', '--silent', '--pack-destination', folder],
      source,
    )
      .trim()
      .split('\n')
      .slice(-1);
    run(
      'npm',
      [
        'install',
        join(folder, archive),
        '--prefix',
        folder,
        '--legacy-peer-deps',
        '--no-audit',
        '--no-fund',
      ],
      folder,
    );

    const installed = join(folder, 'node_modules/@devastion/pi-dev');
    pi = startRpcPi(launcher, [installed, MODEL], 'other');
    await expectAudit(pi);
  });
});
