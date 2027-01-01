import { expect, test } from 'vite-plus/test';
import { createWorkspace } from './support/workspace.ts';

const SECRET = 'sk-live-4f9a8b7c6d5e4f3a2b1c';
const GITHUB = 'ghp_a1B2c3D4e5F6g7H8i9J0k1L2m3N4';
const server = (config: object) => ({ mcpServers: { a: config } });

test.each([
  [
    'an argument after its flag',
    { command: 'x', args: ['--api-key', SECRET] },
    'after --api-key',
  ],
  [
    'an argument joined to its flag',
    { command: 'x', args: ['--token=abc123def456'] },
    'after --token',
  ],
  [
    'a known key among the arguments',
    { command: 'x', args: ['run', GITHUB] },
    'args[1]',
  ],
  [
    'a url query parameter',
    { url: 'https://a.example/mcp?api_key=abc123def456' },
    'url query parameter "api_key"',
  ],
  [
    'an env value under any name',
    { command: 'x', env: { GH: GITHUB } },
    'GH holds a literal credential',
  ],
  [
    'a header value under any name',
    { url: 'https://a', headers: { 'X-Auth': `Bearer ${SECRET}` } },
    'X-Auth holds a literal credential',
  ],
])('reports %s without printing it', (_name, config, expected) => {
  const { write, cli } = createWorkspace();

  const { stdout, status } = cli(
    'check',
    write('.pi/mcp.json', server(config)),
  );

  expect(stdout).toContain(expected);
  expect(stdout.match(/literal credential/g)).toHaveLength(1);
  expect(stdout).not.toContain('abc123def456');
  expect(stdout).not.toContain(SECRET);
  expect(stdout).not.toContain(GITHUB);
  expect(status).toBe(1);
});

test.each([
  [
    'arguments that name no secret',
    {
      command: 'x',
      args: [
        '--token-env-var',
        'EXAMPLE_TOKEN',
        '--token',
        'GITHUB_TOKEN',
        '--api-key',
        '${API_KEY}',
        '--api-key=<your-key-1>',
        '--max-token',
        '4096',
        '--secret',
        'name-of-the-secret',
        '--password',
        '--verbose-logging-2',
        'task-sk-1234567890abcdefgh',
        '--label=my-token',
        'server12345',
      ],
    },
  ],
  [
    'a url without a secret',
    { url: 'https://a.example/mcp?token=${TOKEN}&page=20000000' },
  ],
  [
    'a placeholder key',
    { command: 'x', env: { A: 'sk-your-api-key-goes-here' } },
  ],
])('accepts %s', (_name, config) => {
  const { write, cli } = createWorkspace();

  expect(cli('check', write('.pi/mcp.json', server(config))).stdout).toBe(
    'No problems found.\n',
  );
});

test('a user file may hold credentials', () => {
  const { write, cli } = createWorkspace();
  write('~/mcp.json', server({ command: 'x', args: ['--api-key', SECRET] }));
  write('~/models.json', {
    providers: {
      a: {
        baseUrl: 'http://a',
        api: 'openai-completions',
        apiKey: SECRET,
        models: [{ id: 'm' }],
      },
    },
  });

  expect(cli('doctor').stdout).toContain('No problems found.');
});

test('an empty value is not a credential', () => {
  const { write, cli } = createWorkspace();
  const config = { command: 'x', env: { GITHUB_TOKEN: '' } };

  expect(cli('check', write('.pi/mcp.json', server(config))).stdout).toBe(
    'No problems found.\n',
  );
});
