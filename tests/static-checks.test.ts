import { expect, test } from 'vite-plus/test';
import { join } from 'node:path';
import { checkConfig } from '../extensions/checks/config.ts';
import { runningPi } from '../extensions/runtime/running-pi.ts';
import { createWorkspace } from './support/workspace.ts';

const extension = (body: string) =>
  `import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";\nexport default function (pi: ExtensionAPI) {\n${body}\n}\n`;

test.each([
  [
    'misspelled setting',
    '.pi/settings.json',
    { defaultTols: ['read'] },
    'did you mean "defaultTools"?',
  ],
  [
    'misspelled nested setting',
    '.pi/settings.json',
    { compaction: { reserveTokns: 1 } },
    '/compaction/reserveTokns',
  ],
  [
    'wrong setting type',
    '.pi/settings.json',
    { theme: 5 },
    '/theme: expected string',
  ],
  ['invalid JSON', '.pi/settings.json', '{,}', 'invalid JSON'],
  [
    'misspelled server field',
    '.pi/mcp.json',
    { mcpServers: { a: { command: 'x', ags: [] } } },
    '/mcpServers/a/ags: unknown field',
  ],
  [
    'committed client secret',
    '.pi/mcp.json',
    { mcpServers: { a: { command: 'x', env: { clientSecret: 'abc' } } } },
    'clientSecret holds a literal credential',
  ],
  [
    'committed credential',
    '.pi/mcp.json',
    {
      mcpServers: {
        a: { url: 'https://a', headers: { Authorization: 'Bearer abc' } },
      },
    },
    'literal credential',
  ],
  [
    'misspelled key action',
    '~/keybindings.json',
    { 'app.sesion.new': 'ctrl+n' },
    'did you mean "app.session.new"?',
  ],
  [
    'theme in the wrong file',
    '~/themes/a.json',
    { name: 'b', colors: {} },
    'rename to b.json',
  ],
  [
    'skill without description',
    '.pi/skills/a/SKILL.md',
    '---\nname: a\n---\nx',
    'no description',
  ],
  [
    'invalid skill name',
    '.pi/skills/Bad_Name/SKILL.md',
    '---\nname: Bad_Name\ndescription: x\n---\nx',
    'name "Bad_Name"',
  ],
  [
    'missing skill reference',
    '.pi/skills/a/SKILL.md',
    '---\nname: a\ndescription: x\n---\nRead `references/b.md`.',
    'missing file references/b.md',
  ],
  [
    'broken frontmatter',
    '.pi/skills/a/SKILL.md',
    '---\nname: [a\n---\nx',
    'invalid frontmatter',
  ],
  [
    'nested prompt',
    '.pi/prompts/git/pr.md',
    '---\ndescription: x\n---\nx',
    'only files directly inside prompts/',
  ],
  [
    'prompt hidden by a built-in',
    '.pi/prompts/model.md',
    '---\ndescription: x\n---\nx',
    'built-in command',
  ],
  [
    'Claude tool names in an agent',
    '.pi/agents/a.md',
    '---\nname: a\ndescription: x\ntools: Read\n---\nx',
    'tool "Read" is not a pi name',
  ],
  [
    'test loaded as an extension',
    '.pi/extensions/a.test.ts',
    'export {};',
    'loads this test as an extension',
  ],
  [
    'extension folder without an entry',
    '.pi/extensions/a/tool.ts',
    'export {};',
    'does not find this extension',
  ],
  [
    'undeclared pi-schema',
    '.pi/extensions/a.ts',
    'import { str } from "@earendil-works/pi-schema"; export default () => str();',
    'does not supply @earendil-works/pi-schema',
  ],
  [
    'unknown API',
    '.pi/extensions/a.ts',
    extension('pi.registerCommnd("x", {});'),
    'registerCommnd',
  ],
])('reports %s', (_name, path, content, expected) => {
  const { write, cli } = createWorkspace();

  const { stdout } = cli('check', write(path, content));

  expect(stdout).toContain(expected);
});

test.each([
  [
    'settings',
    '.pi/settings.json',
    {
      defaultTools: ['+codemode'],
      packages: [{ source: './x', skills: [] }],
    },
  ],
  [
    'settings that belong to an extension',
    '.pi/settings.json',
    { subagents: { maxThinking: 'low' } },
  ],
  [
    'project override of a user server',
    '.pi/mcp.json',
    { mcpServers: { a: { enabled: false } } },
  ],
  [
    'server with an environment credential',
    '.pi/mcp.json',
    {
      mcpServers: {
        a: {
          url: 'https://a',
          headers: { Authorization: 'Bearer ${TOKEN}' },
        },
      },
    },
  ],
  [
    'models with custom providers',
    '~/models.json',
    {
      providers: {
        a: {
          baseUrl: 'http://a',
          api: 'openai-completions',
          apiKey: 'a',
          models: [{ id: 'm' }],
        },
      },
    },
  ],
  [
    'custom shortcut ids',
    '~/keybindings.json',
    { 'app.session.new': 'ctrl+n', 'my.extension.action': 'ctrl+m' },
  ],
  [
    'prompt',
    '.pi/prompts/review.md',
    '---\ndescription: x\nargument-hint: "[focus]"\n---\nReview $1',
  ],
  [
    'private extension package',
    '.pi/extensions/a/package.json',
    { private: true, pi: { extensions: [] } },
  ],
  [
    'agent',
    '.pi/agents/scout.md',
    '---\nname: scout\ndescription: x\ntools: read, grep\n---\nLook around.',
  ],
  [
    'extension using every supplied package',
    '.pi/extensions/a.ts',
    `import { StringEnum } from "@earendil-works/pi-ai";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
${extension(`pi.registerTool({
	name: "a", label: "A", description: "a", parameters: Type.Object({ mode: StringEnum(["x", "y"] as const) }),
	execute: async (_id, { mode }) => ({ content: [{ type: "text", text: mode }], details: undefined }),
	renderCall: (args, theme) => new Text(theme.fg("accent", args.mode), 0, 0),
});`)}`,
  ],
  ['models with comments', '~/models.json', '{ // local\n"providers": {} }'],
  [
    'settings with a byte order mark',
    '.pi/settings.json',
    '\uFEFF{"theme":"dark"}',
  ],
  [
    'server limits that only sound like credentials',
    '.pi/mcp.json',
    {
      mcpServers: {
        a: { command: 'x', env: { MAX_TOKENS: '4096', TOKENIZER: 'cl100k' } },
      },
    },
  ],
  [
    'skill shared with other agents',
    '.agents/skills/a/SKILL.md',
    '---\nname: a\ndescription: x\n---\nx',
  ],
  [
    "extension using pi's former package names",
    '.pi/extensions/a.ts',
    `import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { Type } from "@sinclair/typebox";
export default (pi: ExtensionAPI) => pi.registerTool({ name: "a", label: "A", description: "a", parameters: Type.Object({}), execute: async () => ({ content: [], details: undefined }) });`,
  ],
])('accepts valid %s', (_name, path, content) => {
  const { write, cli } = createWorkspace();

  const { stdout, stderr } = cli('check', write(path, content));

  expect(stdout + stderr).toBe('No problems found.\n');
});

test('settings that only the installed build documents are known', () => {
  const { write, project } = createWorkspace();
  const settings = write('.pi/settings.json', {
    compaction: { thresholdPercent: 90, thresholdPercnt: 90 },
  });
  write('build/docs/settings.md', '| `compaction.thresholdPercent` | number |');

  const findings = checkConfig(
    {
      kind: 'settings',
      path: settings,
      root: { scope: 'project', dir: join(project, '.pi') },
    },
    'settings',
    join(project, 'build'),
    join(runningPi().packageDir, 'schemas'),
  );

  expect(findings.map(({ message }) => message)).toEqual([
    expect.stringContaining('/compaction/thresholdPercnt'),
  ]);
});

test('rejects supplied packages as dependencies of a pi package', () => {
  const { write, cli } = createWorkspace();
  const manifest = write('package.json', {
    keywords: ['pi-package'],
    dependencies: { typebox: '*' },
    pi: { extensions: ['./gone.ts'] },
  });

  const { stdout } = cli('check', manifest);

  expect(stdout).toContain('pi supplies typebox');
  expect(stdout).toContain('missing path ./gone.ts');
});

test('doctor finds problems between files', () => {
  const { write, cli } = createWorkspace();
  write('.pi/agents/a.md', '---\nname: a\ndescription: x\n---\nx');
  write('.pi/prompts/pr.md', '---\ndescription: x\n---\nx');
  write('~/prompts/pr.md', '---\ndescription: x\n---\nx');

  const { stdout, status } = cli('doctor');

  expect(stdout).toContain('no subagent runner is installed');
  expect(stdout).toContain('same prompt name');
  expect(stdout).toContain('trust not decided');
  expect(status).toBe(1);
});

test("type errors inside a dependency are not the extension's problem", () => {
  const { write, cli } = createWorkspace();
  write('.pi/extensions/a/node_modules/dep/package.json', {
    name: 'dep',
    main: 'index.ts',
  });
  write(
    '.pi/extensions/a/node_modules/dep/index.ts',
    "export const n: number = 'x';",
  );

  const { stdout } = cli(
    'check',
    write(
      '.pi/extensions/a/index.ts',
      'import { n } from "dep"; export default () => void n;',
    ),
  );

  expect(stdout).toBe('No problems found.\n');
});

test("a package's skill may mention the package's own scripts", () => {
  const { write, cli } = createWorkspace();
  write('package.json', { pi: {} });
  write('scripts/build.sh', '');

  const { stdout } = cli(
    'check',
    write(
      'skills/release/SKILL.md',
      '---\nname: release\ndescription: x\n---\nRun `scripts/build.sh`.',
    ),
  );

  expect(stdout).toBe('No problems found.\n');
});

test('files a package does not hand to pi are not pi files', () => {
  const { write, cli } = createWorkspace();
  write('package.json', { pi: { extensions: ['./ext.ts'] } });
  write('ext.ts', 'export default () => {};');

  expect(
    cli('check', write('agents/a.md', '---\nname: a\ntools: Read\n---\nx'))
      .status,
  ).toBe(2);
  expect(cli('check', write('skills/a/SKILL.md', 'x')).status).toBe(2);
});

test('files matched by a manifest glob are pi files', () => {
  const { write, cli } = createWorkspace();
  write('package.json', { pi: { extensions: ['./src/ext-*.ts'] } });
  write('src/other.ts', 'export default () => {};');

  expect(
    cli('check', write('src/ext-a.ts', 'export default () => {};')).stdout,
  ).toBe('No problems found.\n');
  expect(cli('check', 'src/other.ts').status).toBe(2);
});

test('resource lists of the wrong type are reported, because pi ignores them', () => {
  const { write, cli } = createWorkspace();

  expect(
    cli(
      'check',
      write('package.json', {
        private: true,
        keywords: { a: 1 },
        pi: { extensions: './a.ts' },
      }),
    ).stdout,
  ).toContain('pi.extensions must be a list');
});

test('a package that is no subagent runner does not count as one', () => {
  const { write, cli } = createWorkspace();
  write('.pi/agents/a.md', '---\nname: a\ndescription: x\n---\nx');
  write('.pi/settings.json', { packages: ['npm:some-package'] });

  expect(cli('doctor')).toMatchObject({
    status: 1,
    stdout: expect.stringContaining('no subagent runner'),
  });
});

test('doctor survives a damaged trust file', () => {
  const { write, cli } = createWorkspace();
  write('.pi/settings.json', {});
  write('~/trust.json', '{bad');

  expect(cli('doctor')).toMatchObject({
    status: 0,
    stdout: expect.stringContaining('trust not decided'),
  });
});

const AGENT =
  '---\nname: a\ndescription: x\nmodel: inherit\nthinking: low\n---\nx';

test('agents may use every field of pi-subagents when it is installed', () => {
  const { write, cli } = createWorkspace();
  write('~/settings.json', { packages: ['npm:pi-subagents@0.91.0'] });
  write('~/npm/node_modules/pi-subagents/package.json', { version: '0.91.0' });
  write('.pi/agents/a.md', AGENT);

  expect(cli('doctor').stdout).toContain('No problems found.');
});

test("agents are held to the format of pi's example runner when that is installed", () => {
  const { write, cli } = createWorkspace();
  write(
    '.pi/extensions/subagent/index.ts',
    'export const name = { name: "subagent" }; export default () => {};',
  );

  const { stdout } = cli('check', write('.pi/agents/a.md', AGENT));

  expect(stdout).toContain('model: inherit');
  expect(stdout).toContain('ignores "thinking"');
});

test('agents that a package lists for pi-subagents are checked', () => {
  const { write, cli } = createWorkspace();
  write('package.json', {
    keywords: ['pi-package'],
    'pi-subagents': { agents: ['./agents'] },
  });

  expect(
    cli('check', write('agents/a.md', '---\nname: a\n---\nx')).stdout,
  ).toContain('no description');
});

test('a helper that extensions share is not an extension without an entry', () => {
  const { write, cli } = createWorkspace();
  write(
    '.pi/extensions/a.ts',
    'import "./shared/h.ts";\nexport default () => {};\n',
  );
  const helper = write('.pi/extensions/shared/h.ts', 'export const a = 1;\n');
  const unused = write('.pi/extensions/other/h.ts', 'export const a = 1;\n');

  const { stdout } = cli('doctor');

  expect(stdout).not.toContain(`${helper}: pi does not find`);
  expect(stdout).toContain(`${unused}: pi does not find`);
});

test('a message about invalid JSON does not repeat the file', () => {
  const { write, cli } = createWorkspace();
  const path = write(
    '.pi/mcp.json',
    '{"mcpServers": {"a": {"env": {"KEY": sk-secret-value}}}}',
  );

  const { stdout } = cli('check', path);

  expect(stdout).toContain('invalid JSON');
  expect(stdout).not.toContain('secret');
});
