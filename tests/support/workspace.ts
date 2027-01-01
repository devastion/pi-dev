import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const REPOSITORY = join(import.meta.dirname, '..', '..');

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface Workspace {
  project: string;
  agent: string;
  write: (path: string, content: unknown) => string;
  cli: (...args: Array<string>) => CliResult;
  cliIn: (cwd: string, ...args: Array<string>) => CliResult;
}

export function createWorkspace(env: NodeJS.ProcessEnv = {}): Workspace {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pi-dev-test-')));
  const project = join(root, 'project');
  const agent = join(root, 'home', '.pi', 'agent');
  mkdirSync(project, { recursive: true });
  mkdirSync(agent, { recursive: true });
  const run = (cwd: string, args: Array<string>): CliResult => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [join(REPOSITORY, 'extensions', 'cli.ts'), ...args],
      {
        cwd,
        env: {
          ...process.env,
          HOME: join(root, 'home'),
          PATH: `${join(REPOSITORY, 'node_modules', '.bin')}:${process.env.PATH ?? ''}`,
          PI_CODING_AGENT_DIR: agent,
          ...env,
        },
        encoding: 'utf8',
      },
    );
    return { status, stdout, stderr };
  };
  return {
    project,
    agent,
    write: (path, content) => {
      const file = path.startsWith('~/')
        ? join(agent, path.slice(2))
        : join(project, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(
        file,
        typeof content === 'string' ? content : JSON.stringify(content),
      );
      return file;
    },
    cli: (...args) => run(project, args),
    cliIn: (cwd, ...args) => run(cwd, args),
  };
}
