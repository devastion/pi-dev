import { expect, test } from 'vite-plus/test';
import { createWorkspace } from './support/workspace.ts';

const extension = (body: string) =>
  `export default function (pi) {\n${body}\n}\n`;

test('reports a misspelled event of a JavaScript extension', () => {
  const { write, cli } = createWorkspace();

  const { stdout, status } = cli(
    'check',
    write('.pi/extensions/a.js', extension('pi.on("agent_ended", () => {});')),
  );

  expect(stdout).toContain(':2: pi has no event "agent_ended"');
  expect(stdout).toContain('did you mean "agent_end"?');
  expect(status).toBe(1);
});

test('warns about an event that resembles none', () => {
  const { write, cli } = createWorkspace();

  const { stdout, status } = cli(
    'check',
    write(
      '.pi/extensions/a.js',
      extension("pi.on('when_the_moon_is_full', () => {});"),
    ),
  );

  expect(stdout).toContain('warning: ');
  expect(stdout).toContain('"when_the_moon_is_full"');
  expect(status).toBe(0);
});

test.each([
  [
    'documented events',
    extension(
      'pi.on("session_start", () => {});\npi.on(`agent_end`, () => {});',
    ),
  ],
  [
    'text in comments, strings and regular expressions',
    extension(
      [
        '// pi.on("agent_ended")',
        '/* pi.on("agent_ended") */',
        'const a = \'pi.on("agent_ended")\';',
        'const b = /"/.test(a) ? `pi.on("agent_ended")` : /pi.on("x")/;',
        'const c = a.split(/`/); // `',
        'const d = `pi.on("agent_ended") ${b}`;',
      ].join('\n'),
    ),
  ],
  [
    'other objects',
    extension(
      'pi.events.on("my:event", () => {});\nother.pi.on("agent_ended");',
    ),
  ],
  [
    'a variable of its own that is named pi',
    extension('const pi = spawn("pi");\npi.on("exit", () => {});'),
  ],
])('accepts %s', (_name, source) => {
  const { write, cli } = createWorkspace();

  expect(cli('check', write('.pi/extensions/a.js', source)).stdout).toBe(
    'No problems found.\n',
  );
});

test('leaves a TypeScript extension to the type check', () => {
  const { write, cli } = createWorkspace();

  const { stdout } = cli(
    'check',
    write(
      '.pi/extensions/a.ts',
      'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";\nexport default (pi: ExtensionAPI) => { pi.on("agent_ended", () => {}); };\n',
    ),
  );

  expect(stdout).toContain('agent_ended');
  expect(stdout).not.toContain('pi has no event');
});

test.each([
  [
    'a regular expression after a keyword',
    'const a = (s) => typeof /"/; pi.on("agent_ended", a);',
  ],
  [
    'a template inside a template',
    'const a = `${pi ? `\\`` : ""}`; pi.on("agent_ended", () => `x`);',
  ],
])('still reads the events after %s', (_name, body) => {
  const { write, cli } = createWorkspace();

  const { stdout } = cli(
    'check',
    write('.pi/extensions/a.js', extension(body)),
  );

  expect(stdout).toContain('pi has no event "agent_ended"');
});
