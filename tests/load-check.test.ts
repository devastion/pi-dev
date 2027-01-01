import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vite-plus/test';
import { loadCheck } from '../extensions/runtime/load-check.ts';
import { runningPi } from '../extensions/runtime/running-pi.ts';
import { launchers } from './support/launchers.ts';
import { createWorkspace } from './support/workspace.ts';

function extension(source: string): string {
  const file = join(mkdtempSync(join(tmpdir(), 'pi-dev-ext-')), 'ext.ts');
  writeFileSync(file, source);
  return file;
}

describe.each(launchers)('load test with %s', (_name, launcher) => {
  test('lists what an extension registers', async () => {
    const file = extension(`import { Type } from "typebox";
export default (pi) => {
  pi.registerCommand("hi", { description: "x", handler: async () => {} });
  pi.registerTool({ name: "t", label: "T", description: "t", parameters: Type.Object({}), execute: async () => ({ content: [], details: undefined }) });
};`);

    expect(await loadCheck([file], launcher)).toMatchObject({
      findings: [],
      tools: ['t'],
      commands: ['hi'],
    });
  });

  test.each([
    ['a syntax error', 'export default (pi) => {', 'ext.ts'],
    [
      'a throwing factory',
      'export default () => { throw new Error("no config"); };',
      'no config',
    ],
    [
      'a throwing session_start handler',
      'export default (pi) => pi.on("session_start", () => { throw new Error("no repo"); });',
      'session_start handler failed: no repo',
    ],
    [
      'a missing import',
      'import "./gone.ts"; export default () => {};',
      'gone.ts',
    ],
  ])('reports %s', async (_case, source, expected) => {
    const { findings } = await loadCheck([extension(source)], launcher);

    expect(findings).toEqual([
      expect.objectContaining({
        severity: 'error',
        message: expect.stringContaining(expected),
      }),
    ]);
  });

  test('reports an extension that never finishes loading and kills it', async () => {
    const file = extension(
      'export default () => new Promise(() => setInterval(() => {}, 1000));',
    );

    const { findings } = await loadCheck([file], launcher, {
      limitMs: 3000,
    });

    expect(findings[0]?.message).toContain('does not finish loading');
    const processes = execFileSync('ps', ['-Ao', 'args'], { encoding: 'utf8' });
    expect(processes).not.toContain(file);
  });
});

test('a pi that cannot start is reported at once', () => {
  const { cli } = createWorkspace();
  const started = Date.now();

  expect(cli('doctor', '--pi', './gone').status).toBe(2);
  expect(Date.now() - started).toBeLessThan(10_000);
});

test('a stopped command leaves no pi and no folder behind', async () => {
  const { project, write } = createWorkspace();
  const temporary = join(project, 'tmp');
  mkdirSync(temporary);
  const file = write(
    'hang.ts',
    `import { writeFileSync } from 'node:fs';
export default () => { writeFileSync(${JSON.stringify(join(project, 'pid'))}, String(process.pid)); return new Promise(() => setInterval(() => {}, 1000)); };`,
  );
  const cli = spawn(
    process.execPath,
    [
      join(import.meta.dirname, '../extensions/cli.ts'),
      'load',
      '--pi',
      join(import.meta.dirname, '../node_modules/.bin/pi'),
      file,
    ],
    { cwd: project, env: { ...process.env, TMPDIR: temporary } },
  );
  const ended = new Promise((done) => {
    cli.on('close', done);
  });
  await vi.waitFor(
    () => {
      expect(existsSync(join(project, 'pid'))).toBe(true);
    },
    { timeout: 20_000 },
  );

  cli.kill('SIGTERM');

  expect(await ended).toBe(143);
  const pid = Number(readFileSync(join(project, 'pid'), 'utf8'));
  await vi.waitFor(() => {
    expect(() => process.kill(pid, 0)).toThrow('ESRCH');
  });
  expect(
    readdirSync(temporary).filter((name) => name.startsWith('pi-dev-')),
  ).toEqual([]);
});

test('a load test that is stopped ends at once and leaves no pi behind', async () => {
  const file = extension(
    'export default () => new Promise(() => setInterval(() => {}, 1000));',
  );
  const stop = new AbortController();
  const started = Date.now();
  setTimeout(() => {
    stop.abort(new Error('Stopped by you.'));
  }, 1000);

  await expect(
    loadCheck([file], runningPi().launcher, { signal: stop.signal }),
  ).rejects.toThrow('Stopped by you.');

  expect(Date.now() - started).toBeLessThan(10_000);
  const processes = execFileSync('ps', ['-Ao', 'args'], { encoding: 'utf8' });
  expect(processes).not.toContain(file);
});
