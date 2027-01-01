import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vite-plus/test';
import { parse } from 'yaml';
import type { AgentRunner } from '../extensions/checks/agent.ts';
import { checkFiles } from '../extensions/checks/index.ts';
import { applyFixes } from '../extensions/fix.ts';
import { classifyPiFile } from '../extensions/pi-files.ts';
import { runningPi } from '../extensions/runtime/running-pi.ts';
import { createWorkspace } from './support/workspace.ts';

const manifest = (text: string) =>
  `{\n  "keywords": ["pi-package"],\n${text}\n}\n`;
const skill = (frontmatter: string) => `---\nname: a\n${frontmatter}\n---\nx\n`;
const agent = (frontmatter: string) =>
  `---\nname: a\ndescription: x\n${frontmatter}\n---\nraed\n`;

interface Case {
  name: string;
  path: string;
  before: string;
  after: string;
  left?: Array<string>;
  runner?: AgentRunner;
}

async function fixFile(path: string, runner: AgentRunner = 'none') {
  const file = classifyPiFile(path);
  const files = file ? [file] : [];
  const context = {
    packageDir: runningPi().packageDir,
    types: undefined,
    runner,
    listed: { files: new Map(), entries: new Set<string>() },
  };
  const before = await checkFiles(files, context);

  await applyFixes(async () => ({ files, context }));

  const source = readFileSync(path, 'utf8');
  expect(syntaxError(path, source)).toBe('');
  const left = await checkFiles(files, context);
  for (const { code, message } of before.filter(({ fix }) => fix)) {
    expect(left).not.toContainEqual(expect.objectContaining({ code, message }));
  }
  return { source, left };
}

function syntaxError(path: string, source: string): string {
  if (path.endsWith('.js')) {
    return spawnSync(process.execPath, ['--check', path], { encoding: 'utf8' })
      .stderr;
  }
  const yaml = path.endsWith('.md')
    ? (/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(source)?.[1] ?? '')
    : source.replace(/^\uFEFF/, '');
  try {
    parse(yaml);
    return '';
  } catch (error_) {
    return String(error_);
  }
}

test.each<Case>([
  {
    name: 'a frontmatter key, keeping the byte order mark and line ends',
    path: '.pi/skills/a/SKILL.md',
    before:
      '\uFEFF---\r\nname: a\r\ndescription: x\r\ndisable-model-invocaton: true\r\n---\r\nx\r\n',
    after:
      '\uFEFF---\r\nname: a\r\ndescription: x\r\ndisable-model-invocation: true\r\n---\r\nx\r\n',
  },
  {
    name: 'only one of two misspellings of the same key',
    path: '.pi/skills/a/SKILL.md',
    before: skill('desciption: x\ndescripton: y'),
    after: skill('description: x\ndescripton: y'),
    left: ['unknown-key'],
  },
  {
    name: 'only one of two ignored fields with the same correction',
    path: '.pi/agents/a.md',
    before: agent('modle: a\nmodl: b'),
    after: agent('model: a\nmodl: b'),
    left: ['agent-ignored-field'],
    runner: 'other',
  },
  {
    name: 'a misspelled tool',
    path: '.pi/agents/a.md',
    before: agent('tools: [read, raed]'),
    after: agent('tools: [read, read]'),
  },
  {
    name: 'a misspelled tool listed twice',
    path: '.pi/agents/a.md',
    before: agent('tools: reaad, reaad'),
    after: agent('tools: read, read'),
  },
  {
    name: 'capitalised tools',
    path: '.pi/agents/a.md',
    before: agent('tools: Read, Bash'),
    after: agent('tools: read, bash'),
  },
  {
    name: 'a tool that an earlier entry also names',
    path: '.pi/agents/a.md',
    before: agent('tools: Bash(git:*), Bash'),
    after: agent('tools: Bash(git:*), bash'),
    left: ['agent-tool-name'],
  },
  {
    name: 'a tool that a comment also names',
    path: '.pi/agents/a.md',
    before: agent('tools:\n  - read # not Bash\n  - Bash'),
    after: agent('tools:\n  - read # not Bash\n  - bash'),
  },
  {
    name: 'event names',
    path: '.pi/extensions/a.js',
    before:
      '\uFEFFexport default (pi) => {\r\n  pi.on("agent_ended", () => {});\r\n  pi.on(`agent_ended`, () => {});\r\n};\r\n',
    after:
      '\uFEFFexport default (pi) => {\r\n  pi.on("agent_end", () => {});\r\n  pi.on(`agent_end`, () => {});\r\n};\r\n',
  },
  {
    name: 'a setting',
    path: '.pi/settings.json',
    before: '\uFEFF{\r\n  "compaction": { "reserveTokns": 1 }\r\n}\r\n',
    after: '\uFEFF{\r\n  "compaction": { "reserveTokens": 1 }\r\n}\r\n',
  },
  {
    name: 'only one of two settings with the same correction',
    path: '.pi/settings.json',
    before: '{ "compaction": { "reserveTokns": 1, "reservTokens": 2 } }',
    after: '{ "compaction": { "reserveTokens": 1, "reservTokens": 2 } }',
    left: ['unknown-key'],
  },
  {
    name: 'nothing when the right key is already there',
    path: '.pi/settings.json',
    before: '{ "theme": "dark", "them": "light" }',
    after: '{ "theme": "dark", "them": "light" }',
    left: ['unknown-key'],
  },
  {
    name: 'packages pi supplies into new peer dependencies',
    path: 'package.json',
    before: manifest(
      '  "dependencies": {\n    "typebox": "^1",\n    "yaml": "2",\n    "@earendil-works/pi-ai": "1"\n  }',
    ),
    after: manifest(
      '  "dependencies": {\n    "yaml": "2"\n  },\n  "peerDependencies": {\n    "typebox": "*",\n    "@earendil-works/pi-ai": "*"\n  }',
    ),
  },
  {
    name: 'packages pi supplies into existing peer dependencies',
    path: 'package.json',
    before: manifest(
      '  "peerDependencies": {\n    "typebox": "^1"\n  },\n  "dependencies": {\n    "typebox": "^1",\n    "@earendil-works/pi-tui": "1"\n  }',
    ),
    after: manifest(
      '  "peerDependencies": {\n    "typebox": "*",\n    "@earendil-works/pi-tui": "*"\n  },\n  "dependencies": {}',
    ),
  },
  {
    name: 'packages pi supplies in a file on one line',
    path: 'package.json',
    before:
      '{"keywords":["pi-package"],"dependencies":{"typebox":"*"},"peerDependencies":{}}',
    after:
      '{"keywords":["pi-package"],"dependencies":{},"peerDependencies":{"typebox": "*"}}',
  },
])(
  'applying every fix of a file corrects $name',
  async ({ path, before, after, left = [], runner }) => {
    const { write } = createWorkspace();

    const result = await fixFile(write(path, before), runner);

    expect(result.source).toBe(after);
    expect(result.left.map(({ code }) => code)).toEqual(left);
  },
);
