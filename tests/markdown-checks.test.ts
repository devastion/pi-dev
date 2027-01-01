import { expect, test } from 'vite-plus/test';
import { createWorkspace } from './support/workspace.ts';

const markdown = (frontmatter: string, body = 'Do it.') =>
  `---\n${frontmatter}\n---\n${body}\n`;
const skill = (body: string, frontmatter = 'name: a\ndescription: x') =>
  markdown(frontmatter, body);
const agent = (extra: string) => markdown(`name: a\ndescription: x\n${extra}`);

test.each([
  [
    'skill',
    '.pi/skills/a/SKILL.md',
    skill('x', 'name: a\ndescription: x\ndisable-model-invocaton: true'),
    'did you mean "disable-model-invocation"?',
  ],
  [
    'prompt',
    '.pi/prompts/review.md',
    markdown('description: x\nargumment-hint: "[a]"'),
    'did you mean "argument-hint"?',
  ],
  [
    'agent',
    '.pi/agents/a.md',
    agent('thinknig: low'),
    'did you mean "thinking"?',
  ],
])(
  'reports a misspelled %s key with its line',
  (_name, path, content, hint) => {
    const { write, cli } = createWorkspace();

    const { stdout } = cli('check', write(path, content));

    expect(stdout).toContain(hint);
    expect(stdout).toMatch(/\.md:[34]: /);
  },
);

test.each([
  [
    'skill keys of other agents',
    '.pi/skills/a/SKILL.md',
    skill(
      'x',
      'name: a\ndescription: x\nversion: 1\nauthor: me\nmodel: opus\ncontext: fork\nlicense: MIT',
    ),
  ],
  [
    'agent keys of other agents',
    '.pi/agents/a.md',
    agent('mode: subagent\ncolor: red'),
  ],
  [
    'agent with tools of extensions',
    '.pi/agents/a.md',
    agent('tools: read, ls, lsp, web_search, mcp:github, subagent, codemode'),
  ],
])('accepts %s', (_name, path, content) => {
  const { write, cli } = createWorkspace();

  expect(cli('check', write(path, content)).stdout).toBe(
    'No problems found.\n',
  );
});

test.each([
  ['a comma list', 'tools: read, raed'],
  ['a block list', 'tools:\n  - read\n  - raed'],
])('warns about a misspelled tool in %s', (_name, tools) => {
  const { write, cli } = createWorkspace();

  const { stdout, status } = cli(
    'check',
    write('.pi/agents/a.md', agent(tools)),
  );

  expect(stdout).toContain('warning: ');
  expect(stdout).toContain('no built-in tool "raed"; did you mean "read"?');
  expect(status).toBe(0);
});

test('reports broken links of a skill with their lines', () => {
  const { write, cli } = createWorkspace();
  const body = [
    '[a](./references/no.md)',
    '[b](other.md#part)',
    '[c](../shared/x.md "Title")',
    '[d]: gone/',
    'Read `./references/gone.md`.',
    '[run](scripts/gone)',
  ].join('\n');

  const { stdout } = cli(
    'check',
    write('.pi/skills/a/SKILL.md', skill(body).replaceAll('\n', '\r\n')),
  );

  expect(stdout).toContain(':5: links to missing file ./references/no.md');
  expect(stdout).toContain(':6: links to missing file other.md');
  expect(stdout).toContain(':7: links to missing file ../shared/x.md');
  expect(stdout).toContain(':8: links to missing file gone/');
  expect(stdout).toContain(':9: links to missing file ./references/gone.md');
  expect(stdout).toContain(':10: links to missing file scripts/gone');
});

test.each([
  ['project', 'error', '.pi/skills/a/SKILL.md', 1],
  ['user', 'warning', '~/skills/a/SKILL.md', 0],
  ['shared', 'warning', '.agents/skills/a/SKILL.md', 0],
])(
  'a broken link in a %s skill is reported as %s',
  (_name, severity, path, code) => {
    const { write, cli } = createWorkspace();
    const file = write(path, skill('[b](references/b.md)'));
    const reference = write(
      path.replace('SKILL.md', 'references/c.md'),
      '[d](d.md)',
    );

    for (const args of [['check', file], ['check', reference], ['doctor']]) {
      const { stdout, status } = cli(...args);

      expect(stdout).toMatch(
        new RegExp(`^${severity}: .+ links to missing file`, 'm'),
      );
      expect(status).toBe(code);
    }
  },
);

test('a broken link in a skill of a package is an error', () => {
  const { write, cli } = createWorkspace();
  write('package.json', { keywords: ['pi-package'] });

  const { stdout } = cli(
    'check',
    write('skills/a/SKILL.md', skill('[b](references/b.md)')),
  );

  expect(stdout).toMatch(/^error: .+ links to missing file/m);
});

test.each([
  [
    'after a paragraph',
    'Write this:\n\n    [a](no.md)\n\n    `references/no.md`',
  ],
  ['after a heading', '## Example\n    [a](no.md)'],
  ['with a tab', 'Write this:\n\n\t[a](no.md)'],
  ['inside a list item', '- Write this:\n\n      [a](no.md)\n\n- Done.'],
  ['after a list', '- one\n\nText.\n\n    [a](no.md)'],
])('ignores links in an indented code block %s', (_name, body) => {
  const { write, cli } = createWorkspace();
  write('.pi/skills/a/references/b.md', '');

  expect(cli('check', write('.pi/skills/a/SKILL.md', skill(body))).stdout).toBe(
    'No problems found.\n',
  );
});

test.each([
  ['nested list items', '- one\n    - two\n\n        - [a](no.md)'],
  ['a loose nested list', '1. one\n\n    - [a](no.md)'],
  ['a paragraph of a list item', '- one\n\n    See [a](no.md).'],
  ['a wrapped paragraph', 'See\n    [a](no.md).'],
  ['text after indented code', 'Text.\n\n    code\nSee [a](no.md).'],
  ['text after an indented fence', 'Text.\n\n    ```\n\nSee [a](no.md).'],
])('checks indented links in %s', (_name, body) => {
  const { write, cli } = createWorkspace();

  expect(
    cli('check', write('.pi/skills/a/SKILL.md', skill(body))).stdout,
  ).toContain('links to missing file no.md');
});

test('reports broken links in the references of a skill', () => {
  const { write, cli } = createWorkspace();
  write('.pi/skills/a/SKILL.md', skill('[b](references/b.md)'));
  write('.pi/skills/a/scripts/run.sh', '');
  const reference = write(
    '.pi/skills/a/references/b.md',
    '[ok](../SKILL.md) [ok](scripts/run.sh) [no](c.md)',
  );

  const { stdout } = cli('check', reference);

  expect(stdout).toContain('missing file c.md');
  expect(stdout.match(/missing file/g)).toHaveLength(1);
});

test('accepts links that are not paths of this skill', () => {
  const { write, cli } = createWorkspace();
  const body = [
    '[a](https://example.com/a.md) [b](#part) [c](mailto:a@b.co) [d](/docs/a.md)',
    '[e](<name>.md) [f](docs/{name}.md) [g](path/to/file.md) [text](url)',
    '[route](./guide) [l](www.example.md)',
    '`[h](no.md)` <!-- [i](no.md) -->',
    '```md',
    '[j](no.md) `references/no.md`',
    '```',
    '~~~~',
    '[k](no.md)',
    '~~~~',
  ].join('\n');

  const { stdout } = cli('check', write('.pi/skills/a/SKILL.md', skill(body)));

  expect(stdout).toBe('No problems found.\n');
});

test('doctor reports agents that share a name', () => {
  const { write, cli } = createWorkspace();
  write('~/settings.json', { packages: ['npm:pi-subagents'] });
  write('.pi/agents/one.md', markdown('name: scout\ndescription: x'));
  write('.pi/agents/two.md', markdown('name: scout\ndescription: y'));
  write(
    '.pi/agents/three.md',
    markdown('name: scout\npackage: other\ndescription: y'),
  );

  const { stdout } = cli('doctor');

  expect(stdout).toContain('two.md: same agent name as ');
  expect(stdout.match(/same agent name/g)).toHaveLength(1);
});
