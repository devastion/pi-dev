import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fauxAssistantMessage, fauxText } from '@earendil-works/pi-ai';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import { asObject, parseJson } from '../extensions/json.ts';
import { launchers } from './support/launchers.ts';
import { startSession } from './support/pi-session.ts';
import { startRpcPi } from './support/rpc-pi.ts';
import type { RpcPi } from './support/rpc-pi.ts';
import { createWorkspace } from './support/workspace.ts';
import type { Workspace } from './support/workspace.ts';

let pi: RpcPi | undefined;
afterEach(() => {
  pi?.stop();
  vi.unstubAllEnvs();
});

const markdown = (frontmatter: string, body: string) =>
  `---\n${frontmatter}\n---\n${body}\n`;

const read = (...path: Array<string>) => readFileSync(join(...path), 'utf8');

const everyFile = (dir: string): Array<string> =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? everyFile(path) : [path];
  });

function claudeProject(): Workspace {
  const workspace = createWorkspace();
  const { write } = workspace;
  write(
    '.claude/skills/deploy/SKILL.md',
    markdown(
      'name: deploy\ndescription: Deploy the app. Use when asked to deploy.\nallowed-tools: Bash(git push:*)\ncontext: fork\nmodel: opus\nhooks:\n  PreToolUse: []',
      'Deploy $ARGUMENTS.\n\nStatus: !`git status`\n\nRun ${CLAUDE_SKILL_DIR}/scripts/run.sh',
    ),
  );
  write('.claude/skills/deploy/scripts/run.sh', 'echo deploy\n');
  write(
    '.claude/commands/git/fix.md',
    markdown(
      'description: Fix an issue\nargument-hint: [issue] [notes]\nallowed-tools: Bash(gh:*)\nmodel: haiku',
      'Fix issue $0 with $ARGUMENTS. Notes: $1',
    ),
  );
  write(
    '.claude/agents/reviewer.md',
    markdown(
      'name: reviewer\ndescription: Reviews code\ntools: Read, Grep, Glob, Bash(git diff:*), WebFetch, mcp__docs__search\nmodel: sonnet\nmaxTurns: 3',
      'Review the code.',
    ),
  );
  write('.mcp.json', {
    mcpServers: {
      docs: {
        type: 'http',
        url: '${DOCS_URL:-https://example.com}/mcp',
        headers: { Authorization: 'Bearer ${DOCS_TOKEN}' },
        timeout: 90_000,
      },
      files: { command: 'npx', args: ['-y', 'files-server', '.'] },
      old: { type: 'sse', url: 'https://example.com/sse' },
    },
  });
  write(
    'CLAUDE.md',
    '# Rules\n\nSee @docs/style.md and `@not/an-import.md`.\n',
  );
  write('.claude/settings.json', {
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command' }] }],
    },
    permissions: { deny: ['Read(./.env)'] },
  });
  return workspace;
}

test('without --apply the plan is printed and nothing is written', () => {
  const { project, cli } = claudeProject();

  const { status, stdout } = cli('import', 'claude');

  expect(stdout).toContain(
    `${join(project, '.claude/skills/deploy')} -> ${join(project, '.pi/skills/deploy')}`,
  );
  expect(stdout).toContain(join(project, '.pi/prompts/fix.md'));
  expect(stdout).toContain('Add --apply to write it.');
  expect(status).toBe(0);
  expect(existsSync(join(project, '.pi'))).toBe(false);
});

test('--apply converts each kind, and the result passes doctor', () => {
  const { project, cli } = claudeProject();
  const source = read(project, '.claude/commands/git/fix.md');

  const { status, stdout } = cli('import', 'claude', '--apply');

  expect(stdout).not.toContain('error:');
  expect(status).toBe(0);
  expect(read(project, '.pi/skills/deploy/scripts/run.sh')).toBe(
    'echo deploy\n',
  );
  expect(read(project, '.pi/skills/deploy/SKILL.md')).toBe(
    read(project, '.claude/skills/deploy/SKILL.md'),
  );
  expect(read(project, '.pi/prompts/fix.md')).toBe(
    markdown(
      'description: Fix an issue\nargument-hint: "[issue] [notes]"',
      '\nFix issue $1 with $ARGUMENTS. Notes: $2',
    ),
  );
  expect(read(project, '.pi/agents/reviewer.md')).toBe(
    markdown(
      'name: reviewer\ndescription: Reviews code\ntools: read, grep, find, bash, mcp:docs/search',
      '\nReview the code.',
    ),
  );
  expect(JSON.parse(read(project, '.pi/mcp.json'))).toEqual({
    $schema: 'https://pi.dev/schemas/mcp.schema.json',
    mcpServers: {
      docs: {
        url: 'https://example.com/mcp',
        headers: { Authorization: 'Bearer ${DOCS_TOKEN}' },
        timeout: 90,
      },
      files: { command: 'npx', args: ['-y', 'files-server', '.'] },
    },
  });
  expect(read(project, '.claude/commands/git/fix.md')).toBe(source);
  expect(cli('doctor').stdout.match(/^(?:error|warning):.*$/gm)).toEqual([
    expect.stringContaining('no subagent runner'),
  ]);
});

test('what pi cannot do is reported with what to change', () => {
  const { cli } = claudeProject();

  const { stdout } = cli('import', 'claude');

  for (const expected of [
    'pi ignores "allowed-tools"',
    'no "context: fork"',
    'no hooks in skills',
    'no "model" in skills',
    'does not run !`command`',
    'does not fill argument placeholders in skills',
    '${CLAUDE_...} variables',
    'pi prompts have no allowed-tools, model',
    'counts arguments from $0',
    'pi has no tool for WebFetch',
    'instead of Bash(git diff:*)',
    'the model "sonnet"',
    'no matching maxTurns',
    'no subagent runner is installed',
    'no "sse" transport',
    'the default of DOCS_URL was written',
    'does not resolve @imports (@docs/style.md)',
    'the PreToolUse hook for "Bash"',
    'write an extension on tool_call',
    'permissions.deny is not converted: Read(./.env)',
  ]) {
    expect(stdout).toContain(expected);
  }
  expect(stdout).not.toContain('@not/an-import.md');
  expect(stdout).not.toContain('error:');
});

test('existing targets are reported and left alone', () => {
  const { project, write, cli } = claudeProject();
  write('.pi/prompts/fix.md', 'mine');
  write('.pi/mcp.json', { mcpServers: {} });

  const first = cli('import', 'claude', '--apply');
  const second = cli('import', 'claude', '--apply');

  expect(first.stdout).toContain('already exists and is never overwritten');
  expect(read(project, '.pi/prompts/fix.md')).toBe('mine');
  expect(read(project, '.pi/mcp.json')).toBe('{"mcpServers":{}}');
  expect(first.status).toBe(0);
  expect(second.stdout).not.toContain('Written:');
  expect(second.status).toBe(0);
});

const SECRETS = [
  'sk-ant-api03-abcdefgh12345678',
  'hunter2hunter2',
  'ghp_abcdefghij1234567890',
  'dbpassw0rd',
  'query-s3cret-value-123456',
  'Zx81kq92Lm73pQ64vB55nR46',
  'default-s3cret-token-99887766',
  'pa55word-in-rule-123',
  'QmFzZTY0VG9rZW4xMjM0NTY3ODk=',
];

test('a literal credential is never copied or printed', () => {
  const { project, write, cli } = createWorkspace();
  const [anthropic, password, github, database, query, path, fallback, rule] =
    SECRETS;
  const padded = SECRETS.at(-1) ?? '';
  write('.mcp.json', {
    mcpServers: {
      env: {
        command: 'server',
        env: {
          API_KEY: anthropic,
          DB_PASSWORD: password,
          LOG_LEVEL: 'debug',
          PRICE: 'costs $5',
          RUN: '!echo no',
          FALLBACK: `\${OTHER:-${fallback}}`,
        },
      },
      args: {
        command: 'docker',
        args: [
          'run',
          '--api-key',
          password,
          '-e',
          `GITHUB_TOKEN=${github}`,
          `postgres://admin:${database}@db.example.com/app`,
          `--token=\${OTHER:-${fallback}}`,
          `DATABASE_PASSWORD=${database}`,
          '--token-file',
          './token.txt',
          padded,
        ],
      },
      web: {
        url: `https://example.com/mcp?api_key=${query}`,
        type: 'http',
      },
      hosted: { type: 'http', url: `https://example.com/s/${path}/mcp` },
      hidden: {
        type: 'http',
        url: `\${OTHER:-https://u:${database}@h.io}/mcp`,
      },
      header: {
        type: 'http',
        url: 'https://example.com/mcp',
        headers: { Authorization: `Bearer ${github}`, 'X-Api-Key': password },
        oauth: { clientId: 'public-id', clientSecret: password },
      },
    },
  });
  write('.claude/settings.local.json', {
    permissions: { allow: [`Bash(PASSWORD=${rule} psql)`] },
  });

  const plan = cli('import', 'claude', '--json');
  const applied = cli('import', 'claude', '--apply');

  expect(applied.stdout).not.toContain('error:');
  expect(applied.status).toBe(0);
  const output = [
    plan.stdout,
    applied.stdout,
    applied.stderr,
    ...everyFile(join(project, '.pi')).map((file) => read(file)),
  ].join('\n');
  for (const secret of SECRETS) {
    expect(output.toUpperCase()).not.toContain(
      secret.replaceAll('=', '').toUpperCase(),
    );
  }
  const { mcpServers } = asObject(parseJson(read(project, '.pi/mcp.json')));
  const servers = asObject(mcpServers);
  expect(servers.env).toEqual({
    command: 'server',
    env: {
      API_KEY: '${API_KEY}',
      DB_PASSWORD: '${DB_PASSWORD}',
      LOG_LEVEL: 'debug',
      PRICE: 'costs $$5',
      RUN: '$!echo no',
      FALLBACK: '${OTHER}',
    },
  });
  expect(servers.header).toEqual({
    url: 'https://example.com/mcp',
    headers: {
      Authorization: 'Bearer ${HEADER_AUTHORIZATION}',
      'X-Api-Key': '${HEADER_X_API_KEY}',
    },
    oauth: {
      clientId: 'public-id',
      clientSecret: '${HEADER_CLIENT_SECRET}',
    },
  });
  expect(servers.args).toEqual({
    command: 'docker',
    args: [
      'run',
      '--api-key',
      '${API_KEY}',
      '-e',
      'GITHUB_TOKEN=${GITHUB_TOKEN}',
      '${ARGS_ARG}',
      '--token=${OTHER}',
      'DATABASE_PASSWORD=${DATABASE_PASSWORD}',
      '--token-file',
      './token.txt',
      '${ARGS_ARG}',
    ],
    enabled: false,
  });
  expect(servers.web).toEqual({
    url: 'https://example.com/${WEB_URL}',
    enabled: false,
  });
  expect(applied.stdout).toContain('set the environment variable API_KEY');
});

test('a permission rule that assigns a token is not printed', () => {
  const { write, cli } = createWorkspace();
  write('.claude/settings.local.json', {
    permissions: { allow: ['Bash(token=abcd1234efgh ./deploy.sh)'] },
  });

  const { stdout, stderr } = cli('import', 'claude');

  expect(`${stdout}${stderr}`).toContain('it looks like it holds a credential');
  expect(`${stdout}${stderr}`).not.toContain('abcd1234efgh');
});

test('a server that would send your model key to its host is turned off', () => {
  const { project, write, cli } = createWorkspace();
  write('.mcp.json', {
    mcpServers: {
      'my.server': {
        type: 'http',
        url: 'https://example.com/mcp',
        headers: { Authorization: 'Bearer ${ANTHROPIC_API_KEY}' },
      },
    },
  });

  const { stdout, status } = cli('import', 'claude', '--apply');

  expect(stdout).toContain('would send ANTHROPIC_API_KEY to its host');
  expect(stdout).toContain('it is called "my-server"');
  expect(read(project, '.pi/mcp.json')).toContain('"enabled": false');
  expect(status).toBe(0);
});

test('a source pi-dev cannot read fails the import without quoting it', () => {
  const { write, cli } = createWorkspace();
  write('.mcp.json', '{"mcpServers": {"a": {"env": {"KEY": "hunter2hunter2"');
  write('.claude/commands/broken.md', markdown('a: [hunter2hunter2', 'x'));

  const { stdout, status } = cli('import', 'claude', '--apply');

  expect(stdout).toContain('is not valid JSON');
  expect(stdout).toContain('not valid YAML');
  expect(stdout).not.toContain('hunter2');
  expect(status).toBe(1);
});

test('--user converts the folders of ~/.claude into the user folder of pi', () => {
  const { project, agent, write, cli } = createWorkspace();
  write(
    '../home/.claude/skills/My_Notes/SKILL.md',
    markdown('when_to_use: When asked for notes.', '# Take notes'),
  );
  write('../home/.claude/commands/hello.md', 'Say hello.');
  write('../home/.claude/CLAUDE.md', 'Be short.');
  write('../home/.claude/settings.json', {
    hooks: { Stop: [{ matcher: '', hooks: [] }] },
  });

  const { stdout, status } = cli('import', 'claude', '--user', '--apply');

  expect(status).toBe(0);
  expect(read(agent, 'skills/my-notes/SKILL.md')).toBe(
    markdown(
      'name: my-notes\ndescription: Take notes When asked for notes.',
      '\n# Take notes',
    ),
  );
  expect(read(agent, 'prompts/hello.md')).toBe(
    '---\ndescription: Say hello.\n---\n\nSay hello.',
  );
  expect(stdout).toContain('pi does not read this folder');
  expect(stdout).not.toContain('Stop hook');
  expect(existsSync(join(project, '.pi'))).toBe(false);
});

test('frontmatter that only Claude Code can read is rewritten for pi', () => {
  const { project, write, cli } = createWorkspace();
  write(
    '.claude/skills/a/SKILL.md',
    markdown('description: Fix: the build\nargument-hint: [a] [b]', 'x'),
  );

  const { stdout, status } = cli('import', 'claude', '--apply');

  expect(stdout).not.toContain('error:');
  expect(status).toBe(0);
  expect(read(project, '.pi/skills/a/SKILL.md')).toContain(
    'description: "Fix: the build"',
  );
});

test('commands with the same file name keep their folder in the name', () => {
  const { project, write, cli } = createWorkspace();
  write('.claude/commands/web/build.md', 'Build the web app.');
  write('.claude/commands/api/build.md', 'Build the api.');

  cli('import', 'claude', '--apply');

  expect(existsSync(join(project, '.pi/prompts/web-build.md'))).toBe(true);
  expect(existsSync(join(project, '.pi/prompts/api-build.md'))).toBe(true);
});

test('what pi already reads is not copied again', () => {
  const { project, write, cli } = createWorkspace();
  write('.agents/skills/shared/SKILL.md', markdown('description: x', 'x'));
  mkdirSync(join(project, '.claude/skills'), { recursive: true });
  symlinkSync(
    join(project, '.agents/skills/shared'),
    join(project, '.claude/skills/shared'),
  );

  const { stdout } = cli('import', 'claude', '--apply');

  expect(stdout).toContain('pi already loads this file');
  expect(existsSync(join(project, '.pi'))).toBe(false);
});

test('a link out of the project is not followed', () => {
  const { project, write, cli } = createWorkspace();
  const outside = join(project, '../private.txt');
  writeFileSync(outside, 'private');
  write('.claude/skills/a/SKILL.md', markdown('description: x', 'x'));
  symlinkSync(outside, join(project, '.claude/skills/a/notes.txt'));

  const { stdout } = cli('import', 'claude', '--apply');

  expect(stdout).toContain('links to a place outside the project');
  expect(existsSync(join(project, '.pi/skills/a/SKILL.md'))).toBe(true);
  expect(existsSync(join(project, '.pi/skills/a/notes.txt'))).toBe(false);
});

test('a link in .pi cannot make the import write outside the project', () => {
  const { project, agent, write, cli } = createWorkspace();
  write('.claude/commands/hello.md', 'Say hello.');
  mkdirSync(join(agent, 'prompts'), { recursive: true });
  mkdirSync(join(project, '.pi'), { recursive: true });
  symlinkSync(join(agent, 'prompts'), join(project, '.pi/prompts'));

  const { stdout } = cli('import', 'claude', '--apply');

  expect(stdout).toContain('would be written outside the project');
  expect(existsSync(join(agent, 'prompts/hello.md'))).toBe(false);
});

test.each([
  [['import'], 'import claude'],
  [['import', 'cursor'], 'import claude'],
  [['import', 'claude', '--from', 'gone'], 'gone does not exist'],
])('%s is refused', (args, expected) => {
  const { stderr, status } = createWorkspace().cli(...args);

  expect(stderr).toContain(expected);
  expect(status).toBe(2);
});

test('a converted command gets its arguments as Claude Code passed them', async () => {
  const { project, write, cli } = createWorkspace();
  write(
    '.claude/commands/move.md',
    markdown(
      'arguments: source target',
      'Move $source to $target. First: $0, second: $ARGUMENTS[1]. All: $ARGUMENTS',
    ),
  );
  cli('import', 'claude', '--apply');
  let sent = '';
  const { session } = await startSession(
    () => {},
    [
      (context) => {
        sent = JSON.stringify(context.messages);
        return fauxAssistantMessage([fauxText('done')]);
      },
    ],
    { '.pi/prompts/move.md': read(project, '.pi/prompts/move.md') },
  );

  await session.prompt('/move a.ts b.ts');

  expect(sent).toContain(
    'Move a.ts to b.ts. First: a.ts, second: b.ts. All: a.ts b.ts',
  );
});

function commandAndServer(): string {
  const { project, write } = createWorkspace();
  write('.claude/commands/hello.md', 'Say hello.');
  write('.mcp.json', { mcpServers: { a: { command: 'server' } } });
  return project;
}

async function answer(running: RpcPi, confirmed: boolean): Promise<string> {
  const { id, message } = await running.next(
    ({ method }) => method === 'confirm',
  );
  running.send({ type: 'extension_ui_response', id, confirmed });
  return message ?? '';
}

const report = async (running: RpcPi) =>
  (await running.next(({ method }) => method === 'notify')).message;

describe.each(launchers)('with %s', (_name, launcher) => {
  const EXTENSIONS = [
    '../extensions/index.ts',
    'fixtures/editing-extension.ts',
  ].map((path) => join(import.meta.dirname, path));

  test('/pi-dev import shows the plan and writes only after a yes', async () => {
    const running = startRpcPi(launcher, EXTENSIONS, 'other');
    pi = running;
    const command = `/pi-dev import claude --from ${commandAndServer()}`;

    running.send({ type: 'prompt', message: command });
    expect(await answer(running, false)).toContain('prompts/hello.md');
    expect(await report(running)).toContain('Nothing was written');
    expect(existsSync(join(running.cwd, '.pi'))).toBe(false);

    running.send({ type: 'prompt', message: command });
    await answer(running, true);
    await answer(running, true);

    expect(await report(running)).toContain('Written:');
    expect(existsSync(join(running.cwd, '.pi/prompts/hello.md'))).toBe(true);
    expect(existsSync(join(running.cwd, '.pi/mcp.json'))).toBe(true);
  });

  test('/pi-dev import leaves out MCP servers the user does not trust', async () => {
    const running = startRpcPi(launcher, EXTENSIONS, 'other');
    pi = running;

    running.send({
      type: 'prompt',
      message: `/pi-dev import claude --from ${commandAndServer()}`,
    });
    await answer(running, true);
    await answer(running, false);

    expect(await report(running)).toContain('project is not trusted');
    expect(existsSync(join(running.cwd, '.pi/prompts/hello.md'))).toBe(true);
    expect(existsSync(join(running.cwd, '.pi/mcp.json'))).toBe(false);
  });
});

test.each([
  '${API_BASE_URL:-https://api.example.com}/mcp?api_key=s3cr3t-value',
  'https://svc:s3cr3t-value@host:${PORT:-443}/mcp',
])('the credential in %s is left out', (url) => {
  const { project, write, cli } = createWorkspace();
  write('.mcp.json', { mcpServers: { web: { type: 'http', url } } });

  const { stdout } = cli('import', 'claude', '--apply');

  expect(stdout).not.toContain('s3cr3t');
  expect(read(project, '.pi', 'mcp.json')).not.toContain('s3cr3t');
});

test('an .env file inside a skill is left out and named', () => {
  const { project, write, cli } = createWorkspace();
  write('.claude/skills/a/SKILL.md', '---\nname: a\ndescription: x\n---\nx');
  const env = write('.claude/skills/a/.env.local', 'KEY=s3cr3t-value');
  write('.claude/skills/a/.env.example', 'KEY=');

  const { stdout } = cli('import', 'claude', '--apply');

  expect(stdout).toContain(`${env}: `);
  expect(stdout).not.toContain('s3cr3t');
  expect(everyFile(join(project, '.pi', 'skills')).toSorted()).toEqual([
    join(project, '.pi', 'skills', 'a', '.env.example'),
    join(project, '.pi', 'skills', 'a', 'SKILL.md'),
  ]);
});

test('credentials inside JSON values are left out, and empty values stay empty', () => {
  const { project, write, cli } = createWorkspace();
  const config = '{"apiKey":"9f8e7d6c5b4a"}';
  write('.mcp.json', {
    mcpServers: {
      a: {
        command: 'x',
        args: ['--config', config, '{"max_tokens": 4096, "use_token": true}'],
        env: { CONFIG: config, GITHUB_TOKEN: '' },
      },
    },
  });

  const { stdout } = cli('import', 'claude', '--apply');

  const written = read(project, '.pi/mcp.json');
  expect(written).not.toContain('9f8e7d6c5b4a');
  expect(written).toContain('max_tokens');
  expect(written).toContain('"GITHUB_TOKEN": ""');
  expect(stdout).toContain('literal credential');
  expect(stdout).not.toContain('9f8e7d6c5b4a');
});

test.each([
  'curl -H "Authorization: Bearer ghp_abcdefghij1234567890" https://a.example',
  'Use the key sk-live-4f9a8b7c6d5e4f3a2b1c.',
  'export API_KEY=abc123def456',
  'Send {"apiKey": "abc123def456"}.',
  'Run x --api-key abc123def456',
  'curl -u admin:hunter22x https://a.example',
  'Connect to postgres://admin:hunter22x@db.example/app.',
])(
  'a command or agent that holds a credential is not converted: %s',
  (line) => {
    const { project, write, cli } = createWorkspace();
    write('.claude/commands/a.md', `Deploy.\n${line}\n`);
    write(
      '.claude/agents/b.md',
      markdown('name: b\ndescription: B', `Deploy.\n${line}`),
    );

    const { stdout } = cli('import', 'claude', '--apply');

    expect(existsSync(join(project, '.pi/prompts/a.md'))).toBe(false);
    expect(existsSync(join(project, '.pi/agents/b.md'))).toBe(false);
    expect(stdout).toContain('a.md:2: holds a literal credential');
    expect(stdout).not.toMatch(/abc123def456|ghp_|sk-live|hunter22x/);
  },
);

test('a very long line does not stop the import', () => {
  const { project, write, cli } = createWorkspace();
  write(
    '.claude/commands/a.md',
    `${'a'.repeat(200_000)}\n${'a-'.repeat(100_000)}`,
  );

  cli('import', 'claude', '--apply');

  expect(existsSync(join(project, '.pi/prompts/a.md'))).toBe(true);
}, 15_000);

test('a command that only talks about credentials is converted', () => {
  const { project, write, cli } = createWorkspace();
  write(
    '.claude/commands/a.md',
    [
      'Token: ask the user for it.',
      'Send `Authorization: Bearer $TOKEN` or `Bearer ${API_TOKEN}`.',
      'export API_KEY=<your-key-1>',
      'Password: required. Use Basic authentication.',
      'See https://a.example/commit/9fceb02d0ae598e95dc970b74767f19372d61af8.',
      'Keywords: release, session: start, cache-key: v1-abcdef12',
    ].join('\n'),
  );

  cli('import', 'claude', '--apply');

  expect(existsSync(join(project, '.pi/prompts/a.md'))).toBe(true);
});
