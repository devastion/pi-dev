import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { readHostSupport } from '../extensions/host-support.ts';
import { findPi } from '../extensions/runtime/find-pi.ts';
import { findPiTypes } from '../extensions/runtime/pi-types.ts';
import type { PiTypes } from '../extensions/runtime/pi-types.ts';
import { runningPi } from '../extensions/runtime/running-pi.ts';
import { typeCheck } from '../extensions/runtime/type-check.ts';

const repository = join(import.meta.dirname, '..');
const sources: Array<[string, string]> = [
  ["the project's packages", repository],
  ['a download', tmpdir()],
];

function typesFrom(cwd: string): PiTypes {
  const types = findPiTypes(runningPi().version, cwd);
  if (!types) {
    throw new Error(`no types for ${cwd}`);
  }
  return types;
}

function extension(source: string): string {
  const file = join(mkdtempSync(join(tmpdir(), 'pi-dev-ext-')), 'ext.ts');
  writeFileSync(file, source);
  return file;
}

test.each(sources)(
  'accepts every package pi supplies, with types from %s',
  async (_name, cwd) => {
    const file =
      extension(`import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { Value } from "typebox/value";
export type Kept = AgentMessage;
export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "a", label: "A", description: "a",
    parameters: Type.Object({ mode: StringEnum(["x", "y"] as const) }),
    execute: async (_id, { mode }) => ({ content: [{ type: "text", text: mode + String(Value.Check(Type.String(), mode)) }], details: undefined }),
    renderCall: (args, theme) => new Text(theme.fg("accent", args.mode), 0, 0),
  });
}
`);

    expect(
      await typeCheck([file], typesFrom(cwd), runningPi().packageDir),
    ).toEqual([]);
  },
);

test('reports a misspelled API with file and line', async () => {
  const file =
    extension(`import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
export default (pi: ExtensionAPI) => pi.registerCommnd("x", {});
`);

  const [finding] = await typeCheck(
    [file],
    typesFrom(repository),
    runningPi().packageDir,
  );

  expect(finding).toMatchObject({ file, line: 2 });
  expect(finding?.message).toContain('registerCommnd');
});

test('a version that was not downloaded has no types', () => {
  expect(findPiTypes('0.0.1', repository)).toBeUndefined();
});

function piDocumenting(written: string): string {
  const packageDir = mkdtempSync(join(tmpdir(), 'pi-dev-host-'));
  mkdirSync(join(packageDir, 'docs'));
  writeFileSync(
    join(packageDir, 'docs', 'extensions.md'),
    `### ${written}(value)\n`,
  );
  return packageDir;
}

const using = (body: string) =>
  extension(`import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
export default (pi: ExtensionAPI) => { ${body} };
`);

const severities = async (body: string, packageDir: string) =>
  (await typeCheck([using(body)], typesFrom(repository), packageDir)).map(
    ({ severity, code }) => `${severity} ${code}`,
  );

test.each([
  ['a member of the API', 'pi.onlyHere', 'pi.onlyHere?.({});'],
  [
    'a member of the context',
    'ctx.onlyHere',
    'pi.on("session_start", (_event, ctx) => { ctx.onlyHere(); });',
  ],
  [
    'a member close to a known one',
    'ctx.ui.notifyy',
    'pi.on("session_start", (_event, ctx: ExtensionContext) => { ctx.ui.notifyy("x"); });',
  ],
])(
  '%s that only the running pi documents is a warning',
  async (_case, written, body) => {
    expect(await severities(body, piDocumenting(written))).toEqual([
      'warning type-newer-than-types',
    ]);
  },
);

test.each([
  ['a misspelled member', 'pi.onlyHre();'],
  ['a member of another type', 'const own = { a: 1 }; String(own.onlyHere);'],
  [
    'a member of an own type named like one of pi',
    'interface ExtensionUIContext { a: 1 } const own = {} as ExtensionUIContext; String(own.onlyHere);',
  ],
  [
    'a member of the API used on the context',
    'pi.on("session_start", (_event, ctx) => { ctx.onlyHere(); });',
  ],
])('%s stays an error', async (_case, body) => {
  expect(await severities(body, piDocumenting('pi.onlyHere'))).toEqual([
    'error type-error',
  ]);
});

const inCommand = (body: string) =>
  `pi.registerCommand("x", { handler: async (_args, ctx) => { ${body} } });`;

test.each([
  ['the UI on the API', 'pi.ui.notify("x");'],
  ['an API method on the context', inCommand('ctx.registerTool({} as never);')],
  [
    'a command method in an event handler',
    'pi.on("session_start", async (_event, ctx) => { await ctx.reload(); });',
  ],
])('%s stays an error with the docs of this pi', async (_case, body) => {
  expect(await severities(body, runningPi().packageDir)).toEqual([
    'error type-error',
  ]);
});

const installed = process.env.PI_DEV_TEST_PI;

test.runIf(installed)(
  'a member only the other pi documents is a warning there',
  async ({ skip }) => {
    const { packageDir } = await findPi(repository, installed);
    skip(
      !readHostSupport(packageDir).documents(
        'ExtensionAPI',
        'registerCapabilities',
      ),
    );

    expect(
      await severities(
        'pi.registerCapabilities?.({ messagesReadOnly: true });',
        packageDir,
      ),
    ).toEqual(['warning type-newer-than-types']);
  },
);

test('only the members of pi are let through, next to other errors', async () => {
  const body = 'pi.onlyHere(); const own = { a: 1 }; String(own.onlyHere);';

  expect(await severities(body, piDocumenting('pi.onlyHere'))).toEqual([
    'warning type-newer-than-types',
    'error type-error',
  ]);
});

test('a member the installed pi does not document is an error', async () => {
  expect(await severities('pi.onlyHere();', runningPi().packageDir)).toEqual([
    'error type-error',
  ]);
});

test.each([
  ['a callback', 'pi.onlyHere((event) => { String(event); });'],
  ['a callback in options', 'pi.onlyHere({ run: ({ a }) => a });'],
])('%s passed to a newer member is not an error', async (_case, body) => {
  expect(await severities(body, piDocumenting('pi.onlyHere'))).toEqual([
    'warning type-newer-than-types',
  ]);
});

test('an untyped callback elsewhere stays an error next to a newer member', async () => {
  expect(
    await severities(
      'pi.onlyHere(); const own = (event) => event; own(1);',
      piDocumenting('pi.onlyHere'),
    ),
  ).toEqual(['warning type-newer-than-types', 'error type-error']);
});
