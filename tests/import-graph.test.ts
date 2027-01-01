import { expect, test } from 'vite-plus/test';
import { createWorkspace } from './support/workspace.ts';

const HELPER = 'export const name: string = 1;\n';

const entry = (imports: string) => `${imports}\nexport default () => {};\n`;

function checkHelper(files: Record<string, string>, helper: string) {
  const { write, cli } = createWorkspace();
  for (const [path, content] of Object.entries(files)) {
    write(path, content);
  }
  write(helper, HELPER);
  return cli('check', helper);
}

test.each([
  [
    'a named import',
    'import { name } from "../../src/h.ts";\nname;',
    'src/h.ts',
  ],
  ['a bare import', "import '../../src/h.ts';", 'src/h.ts'],
  ['a re-export', 'export * from "../../src/h.ts";', 'src/h.ts'],
  ['a literal import()', 'void import("../../src/h.ts");', 'src/h.ts'],
  ['.js that means .ts', 'import "../../src/h.js";', 'src/h.ts'],
  ['no file extension', 'import "../../src/h";', 'src/h.ts'],
  ['a folder index', 'import "../../src";', 'src/index.ts'],
  [
    'a regular expression with a quote before it',
    'export const quote = /["\'`]/;\nimport "../../src/h.ts";',
    'src/h.ts',
  ],
  [
    'an import() inside a template',
    'export const late = `${await import("../../src/h.ts")}`;',
    'src/h.ts',
  ],
])(
  'check on a helper checks the extension that imports it by %s',
  (_name, imports, helper) => {
    const { stdout, status } = checkHelper(
      { '.pi/extensions/a.ts': entry(imports) },
      helper,
    );

    expect(stdout).toContain('TS2322');
    expect(status).toBe(1);
  },
);

test.each([
  ['a line comment', '// import "../../src/h.ts";'],
  ['a block comment', '/* import "../../src/h.ts"; */'],
  ['a string', 'export const text = \'import "../../src/h.ts"\';'],
  ['a template', 'export const text = `import "../../src/h.ts"`;'],
])('an import in %s is no import', (_name, imports) => {
  const { stderr, status } = checkHelper(
    { '.pi/extensions/a.ts': entry(imports) },
    'src/h.ts',
  );

  expect(stderr).toContain('has no checks');
  expect(status).toBe(2);
});

test('imports are followed through other files and cycles', () => {
  const { stdout } = checkHelper(
    {
      'package.json': '{"pi": {}, "type": "module"}',
      'extensions/a.ts': entry('import "../src/b.ts";'),
      'src/b.ts': 'import "./c.ts";\n',
      'src/c.ts': 'import "./b.ts";\nimport "./h.ts";\n',
    },
    'src/h.ts',
  );

  expect(stdout).toContain('TS2322');
});

test('a helper in a shared extension folder is not taken for an extension', () => {
  const { stdout } = checkHelper(
    { '.pi/extensions/a.ts': entry('import "./shared/h.ts";') },
    '.pi/extensions/shared/h.ts',
  );

  expect(stdout).toContain('TS2322');
  expect(stdout).not.toContain('pi does not find this extension');
});

test('imports do not lead into node_modules', () => {
  const { stderr } = checkHelper(
    {
      '.pi/extensions/a.ts': entry('import "../../node_modules/x/h.ts";'),
    },
    'node_modules/x/h.ts',
  );

  expect(stderr).toContain('has no checks');
});

test('load on a helper starts the extensions that import it', () => {
  const { write, cli } = createWorkspace();
  write(
    '.pi/extensions/a.ts',
    'import { fail } from "../../src/h.ts";\nexport default () => fail();\n',
  );
  write(
    'src/h.ts',
    'export const fail = () => { throw new Error("from helper"); };\n',
  );

  const { stdout, status } = cli('load', 'src/h.ts');

  expect(stdout).toContain('from helper');
  expect(status).toBe(1);
});
