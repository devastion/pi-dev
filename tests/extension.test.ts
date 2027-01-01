import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai';
import { VERSION } from '@earendil-works/pi-coding-agent';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import piDev from '../extensions/index.ts';
import { startSession } from './support/pi-session.ts';

afterEach(() => vi.unstubAllEnvs());

const PI_PROJECT = { '.pi/settings.json': '{}' };
const MISSPELLED_API = `import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
export default (pi: ExtensionAPI) => { if (Math.random() > 2) pi.registerCommnd("x", {}); };
`;

const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' });
const write = (path: string, content: string) =>
  call('write', { path, content });
const done = () => fauxAssistantMessage([fauxText('done')]);

const toolResult = (session: AgentSession) =>
  JSON.stringify(
    session.messages.find((message) => message.role === 'toolResult'),
  );
const reports = (session: AgentSession) =>
  session.messages.filter(
    (message) =>
      message.role === 'custom' && message.customType === 'pi-dev-finish-check',
  );

test('problems in a changed pi file are added to the result of the edit', async () => {
  const { session } = await startSession(
    piDev,
    [write('.pi/settings.json', '{"defaultTols": []}'), done()],
    PI_PROJECT,
  );

  await session.prompt('go');

  expect(toolResult(session)).toContain(
    String.raw`did you mean \"defaultTools\"?`,
  );
  expect(toolResult(session)).toContain('Successfully wrote');
});

test('type errors reach the agent once, before it finishes', async () => {
  const { session } = await startSession(
    piDev,
    [write('.pi/extensions/a.ts', MISSPELLED_API), done(), done()],
    PI_PROJECT,
  );

  await session.prompt('go');

  expect(toolResult(session)).not.toContain('registerCommnd');
  expect(reports(session)).toHaveLength(1);
  expect(JSON.stringify(reports(session))).toContain('registerCommnd');
});

test('the agent gets facts about the installed pi and the rules', async () => {
  const { session } = await startSession(
    piDev,
    [
      (context) => {
        expect(JSON.stringify(context)).toContain('not from memory');
        return call('pi_dev', { action: 'brief' });
      },
      done(),
    ],
    PI_PROJECT,
  );

  await session.prompt('go');

  expect(toolResult(session)).toMatch(/Installed: pi \d+\.\d+/);
  expect(toolResult(session)).toContain('Rules for all pi work');
  expect(toolResult(session)).toContain('(trusted)');
  expect(toolResult(session)).toContain('"isError":false');
});

test('a request that cannot run is a failed tool call', async () => {
  const { session } = await startSession(
    piDev,
    [call('pi_dev', { action: 'check', paths: ['gone.ts'] }), done()],
    PI_PROJECT,
  );

  await session.prompt('go');

  expect(toolResult(session)).toContain('gone.ts does not exist');
  expect(toolResult(session)).toContain('"isError":true');
});

test('a folder that has nothing to do with pi sees none of it', async () => {
  const { session } = await startSession(piDev, [
    (context) => {
      expect(JSON.stringify(context)).not.toContain('pi_dev');
      expect(JSON.stringify(context)).not.toContain('not from memory');
      return write('.pi/extensions/a.ts', 'export default 1;');
    },
    done(),
  ]);
  expect(session.getActiveToolNames()).not.toContain('pi_dev');

  await session.prompt('go');

  expect(session.getActiveToolNames()).not.toContain('pi_dev');
});

test('both automatic checks can be turned off in the settings', async () => {
  const { session } = await startSession(
    piDev,
    [write('.pi/extensions/a.test.ts', 'export default 1;'), done()],
    {
      '.pi/settings.json':
        '{"piDev": {"checkEdits": false, "checkBeforeFinish": false}}',
    },
  );

  await session.prompt('go');

  expect(toolResult(session)).not.toContain('pi-dev');
  expect(reports(session)).toHaveLength(0);
});

const PACKAGE = {
  'package.json': '{"name": "x", "type": "module", "pi": {}}',
};
const THROWS = 'export default () => { throw new Error("it ran"); };\n';

function expectNotStarted(session: AgentSession): void {
  const report = JSON.stringify(reports(session));
  expect(report).toContain('1 changed extension(s) were not load-tested');
  expect(report).not.toContain('it ran');
}

test('a package that nobody decided to trust is not started', async () => {
  const { session } = await startSession(
    piDev,
    [
      write('extensions/a.ts', THROWS),
      call('pi_dev', { action: 'load', paths: ['extensions/a.ts'] }),
      done(),
    ],
    PACKAGE,
  );

  await session.prompt('go');

  expect(JSON.stringify(session.messages)).toContain('has not allowed that');
  expectNotStarted(session);
});

test("another project's extensions are not started on the trust of this one", async () => {
  const { session, cwd } = await startSession(
    piDev,
    [write('../other/.pi/extensions/a.ts', THROWS), done()],
    PI_PROJECT,
  );

  await session.prompt('go');

  expect(existsSync(join(cwd, '../other/.pi/extensions/a.ts'))).toBe(true);
  expectNotStarted(session);
});

test('the TypeScript of an undecided package does not run', async () => {
  const marker = 'typescript-ran';
  const modules = {
    'node_modules/@earendil-works/pi-coding-agent/package.json': JSON.stringify(
      { version: VERSION },
    ),
    'node_modules/@types/node/package.json': '{}',
    ...Object.fromEntries(
      [
        'typebox',
        '@earendil-works/pi-ai',
        '@earendil-works/pi-agent-core',
        '@earendil-works/pi-tui',
      ].map((name) => [`node_modules/${name}/package.json`, '{}']),
    ),
    'node_modules/typescript/package.json': '{"version": "7.0.2"}',
    'node_modules/typescript/bin/tsc': `require("node:fs").writeFileSync(require("node:path").join(__dirname, "${marker}"), "")`,
  };
  const responses = [
    write('extensions/a.ts', 'export default () => {};\n'),
    call('pi_dev', { action: 'check', paths: ['extensions/a.ts'] }),
    done(),
  ];
  vi.stubEnv('PI_DEV_CACHE_DIR', '/missing');
  const undecided = await startSession(piDev, responses, {
    ...PACKAGE,
    ...modules,
  });
  await undecided.session.prompt('go');

  expect(
    existsSync(join(undecided.cwd, 'node_modules/typescript/bin', marker)),
  ).toBe(false);
});

test('the checks can use a downloaded pi instead of the installed one', async () => {
  const { session } = await startSession(
    piDev,
    [
      write('.pi/extensions/a.ts', MISSPELLED_API),
      call('pi_dev', { action: 'doctor', load: true, version: VERSION }),
      call('pi_dev', { action: 'doctor', version: '1.0.0' }),
      done(),
      done(),
    ],
    PI_PROJECT,
  );

  await session.prompt('go');

  const results = session.messages
    .filter((message) => message.role === 'toolResult')
    .map((message) => JSON.stringify(message));
  expect(results[1]).toContain(`pi-${VERSION}/node_modules`);
  expect(results[1]).toContain('registerCommnd');
  expect(results[2]).toContain('/pi-dev upgrade 1.0.0');
});

const bash = (command: string) => call('bash', { command });

test('problems in a file that a command changed are reported before the agent finishes', async () => {
  const { session, requests } = await startSession(
    piDev,
    [bash(`echo '{"defaultTols": []}' > .pi/settings.json`), done(), done()],
    PI_PROJECT,
  );

  await session.prompt('go');

  expect(reports(session)).toHaveLength(1);
  expect(JSON.stringify(reports(session))).toContain('changed during this run');
  expect(JSON.stringify(reports(session))).toContain('defaultTools');
  expect(requests()).toBe(2);
});

test('an error in a file that a command changed goes back to the agent', async () => {
  const { session, requests } = await startSession(
    piDev,
    [bash(`echo '{' > .pi/settings.json`), done(), done()],
    PI_PROJECT,
  );

  await session.prompt('go');

  expect(reports(session)).toHaveLength(1);
  expect(JSON.stringify(reports(session))).toContain('invalid JSON');
  expect(requests()).toBe(3);
});

test('problems the agent was shown after an edit are not reported again', async () => {
  const { session } = await startSession(
    piDev,
    [write('.pi/settings.json', '{"defaultTols": []}'), done()],
    PI_PROJECT,
  );

  await session.prompt('go');

  expect(reports(session)).toHaveLength(0);
});

test('without the check after edits, the problems are reported before the agent finishes', async () => {
  const { session } = await startSession(
    piDev,
    [
      write(
        '.pi/settings.json',
        '{"piDev": {"checkEdits": false}, "defaultTols": []}',
      ),
      done(),
    ],
    { '.pi/settings.json': '{"piDev": {"checkEdits": false}}' },
  );

  await session.prompt('go');

  expect(JSON.stringify(reports(session))).toContain('defaultTools');
});

test('a changed helper of a package is type-checked', async () => {
  const { session } = await startSession(
    piDev,
    [write('src/h.ts', 'export const name: string = 1;\n'), done(), done()],
    {
      ...PACKAGE,
      'extensions/a.ts': 'import "../src/h.ts";\nexport default () => {};\n',
      'src/h.ts': 'export const name: string = "a";\n',
    },
  );

  await session.prompt('go');

  expect(JSON.stringify(reports(session))).toContain('TS2322');
});

test('the agent is told when types could not be checked', async () => {
  vi.stubEnv('PI_DEV_CACHE_DIR', '/missing');
  const { session, requests } = await startSession(
    piDev,
    [write('.pi/extensions/a.ts', 'export default () => {};\n'), done()],
    PI_PROJECT,
  );

  await session.prompt('go');

  expect(JSON.stringify(reports(session))).toContain('not checked');
  expect(reports(session)).toHaveLength(1);
  expect(requests()).toBe(2);
});

test('the agent is told when the type check cannot run', async () => {
  const modules = Object.fromEntries(
    ['@earendil-works/pi-coding-agent', '@types/node', 'typescript'].map(
      (name) => [
        `node_modules/${name}/package.json`,
        JSON.stringify({ version: name === 'typescript' ? '7.0.2' : VERSION }),
      ],
    ),
  );
  const { session } = await startSession(
    piDev,
    [write('.pi/extensions/a.ts', 'export default () => {};\n'), done()],
    { ...PI_PROJECT, ...modules },
  );

  await session.prompt('go');

  expect(JSON.stringify(reports(session))).toContain(
    'not checked: the type check could not run',
  );
});

test('doctor inside pi reports what settings list and pi cannot find', async () => {
  const { session } = await startSession(
    piDev,
    [call('pi_dev', { action: 'doctor' }), done()],
    { '.pi/settings.json': '{"skills": ["./nope"]}' },
  );
  await session.prompt('/pi-dev on');

  await session.prompt('go');

  expect(toolResult(session)).toContain('skills lists missing path ./nope');
});

test('a slash command that only shows a result fails without a UI', async () => {
  const { session } = await startSession(piDev, [], PI_PROJECT);
  const errors: Array<string> = [];
  session.extensionRunner.onError(({ error }) => errors.push(error));

  await session.prompt('/pi-dev doctor');

  expect(errors).toEqual([expect.stringContaining('interactive session')]);
});

async function answerNo(session: AgentSession) {
  const questions: Array<string> = [];
  const messages: Array<string> = [];
  await session.bindExtensions({
    uiContext: {
      ...session.extensionRunner.getUIContext(),
      confirm: async (title) => {
        questions.push(title);
        return false;
      },
      notify: (message) => {
        messages.push(message);
      },
    },
  });
  return { questions, messages };
}

test('doctor load asks before it starts a package nobody decided to trust', async () => {
  const { session, cwd } = await startSession(piDev, [], {
    ...PACKAGE,
    'extensions/a.ts': `import { writeFileSync } from 'node:fs';
export default () => { writeFileSync(${'`${import.meta.dirname}/ran`'}, ''); };`,
  });
  const { questions, messages } = await answerNo(session);

  await session.prompt('/pi-dev doctor load');

  expect(questions).toEqual([`Run code from ${cwd}?`]);
  expect(messages.join()).toContain('1 extension(s) were not started');
  expect(existsSync(join(cwd, 'extensions/ran'))).toBe(false);
});

test('a reload after new pi files does not count as trust', async () => {
  const { session, cwd, agentDir } = await startSession(
    piDev,
    [
      call('pi_dev', { action: 'load', paths: ['extensions/a.ts'] }),
      done(),
      call('pi_dev', { action: 'load', paths: ['extensions/a.ts'] }),
      done(),
    ],
    { ...PACKAGE, 'extensions/a.ts': 'export default () => {};\n' },
  );
  mkdirSync(join(cwd, '.pi/prompts'), { recursive: true });

  await session.reload();
  writeFileSync(join(agentDir, 'trust.json'), JSON.stringify({ [cwd]: true }));
  await session.prompt('go');

  expect(toolResult(session)).toContain('has not allowed that');
});

test('a decision to trust made without a reload counts', async () => {
  const { session, cwd, agentDir } = await startSession(
    piDev,
    [call('pi_dev', { action: 'load', paths: ['extensions/a.ts'] }), done()],
    { ...PACKAGE, 'extensions/a.ts': 'export default () => {};\n' },
  );
  writeFileSync(join(agentDir, 'trust.json'), JSON.stringify({ [cwd]: true }));

  await session.prompt('go');

  expect(toolResult(session)).toContain('Loaded 1 extension(s)');
});

test('the tool follows the on/off state after /tree', async () => {
  const { session } = await startSession(piDev, [done(), done()]);
  await session.prompt('one');
  const first = session.sessionManager.getLeafId() ?? '';
  await session.prompt('/pi-dev on');
  await session.prompt('two');
  expect(session.getActiveToolNames()).toContain('pi_dev');

  await session.navigateTree(first);

  expect(session.getActiveToolNames()).toContain('pi_dev');
});

test('without the check before finishing, a changed extension does not stop later reload offers', async () => {
  const { session } = await startSession(
    piDev,
    [
      write('.pi/extensions/a.ts', 'export default () => {};\n'),
      done(),
      write('.pi/prompts/a.md', 'x'),
      done(),
    ],
    { '.pi/settings.json': '{"piDev": {"checkBeforeFinish": false}}' },
  );
  const { questions } = await answerNo(session);

  await session.prompt('go');
  await session.prompt('again');

  expect(questions).toEqual(['Reload pi?']);
});

test('a question that was missed can be asked again after a reload', async () => {
  const { session, cwd } = await startSession(piDev, [], {
    ...PACKAGE,
    'extensions/a.ts': 'export default () => {};\n',
  });
  const { questions } = await answerNo(session);

  await session.prompt('/pi-dev load extensions/a.ts');
  await session.reload();
  await session.prompt('/pi-dev load extensions/a.ts');

  const question = `Run code from ${cwd}?`;
  expect(questions).toEqual([question, question]);
});

test('stopping the agent stops the load test it asked for', async () => {
  const { session, cwd } = await startSession(
    piDev,
    [call('pi_dev', { action: 'load', paths: ['slow.ts'] })],
    {
      ...PI_PROJECT,
      'slow.ts': `import { writeFileSync } from 'node:fs';
export default () => { writeFileSync(${'`${import.meta.dirname}/ran`'}, ''); return new Promise(() => setInterval(() => {}, 1000)); };`,
    },
  );
  const running = session.prompt('go');
  await vi.waitFor(
    () => {
      expect(existsSync(join(cwd, 'ran'))).toBe(true);
    },
    { timeout: 20_000 },
  );
  const stopped = Date.now();

  await session.abort();
  await running;

  expect(Date.now() - stopped).toBeLessThan(10_000);
  expect(toolResult(session)).toContain('"isError":true');
});
