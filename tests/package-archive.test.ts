import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, test } from 'vite-plus/test';
import {
  ARCHIVE_LIMITS,
  runTool,
  TOOL_LIMITS,
  unpackArchive,
} from '../extensions/package-archive.ts';
import {
  paxRecord,
  TAR_END,
  tarBytes,
  withChecksum,
  writeTarArchive,
} from './support/tar-archive.ts';
import type { TarEntry } from './support/tar-archive.ts';

function folders() {
  const root = mkdtempSync(join(tmpdir(), 'pi-dev-archive-'));
  const destination = join(root, 'out', 'package');
  mkdirSync(destination, { recursive: true });
  return { root, destination };
}

const PACKAGE_JSON = { name: 'package/package.json', content: '{}' };

async function refusal(
  entries: Array<TarEntry>,
  limits = ARCHIVE_LIMITS,
): Promise<string> {
  const { root, destination } = folders();
  const tarball = writeTarArchive(join(root, 'a.tgz'), entries);
  const failure = await unpackArchive(tarball, destination, limits).then(
    () => 'unpacked',
    String,
  );
  expect(readdirSync(destination)).toEqual([]);
  expect(readdirSync(root).toSorted()).toEqual(['a.tgz', 'out']);
  expect(readdirSync(join(root, 'out'))).toEqual(['package']);
  return failure;
}

test('a downloaded tarball is unpacked without its top folder', async () => {
  const { root, destination } = folders();
  const tarball = writeTarArchive(join(root, 'a.tgz'), [
    { name: 'some-repo-1.0/', type: 'directory' },
    { name: 'some-repo-1.0/package.json', content: '{}' },
    { name: 'some-repo-1.0/extensions/', type: 'directory' },
    { name: 'some-repo-1.0/extensions/a.ts', content: 'export {};' },
  ]);

  const files = await unpackArchive(tarball, destination);

  expect(files.toSorted()).toEqual(['extensions/a.ts', 'package.json']);
  expect(readFileSync(join(destination, 'package.json'), 'utf8')).toBe('{}');
});

test('long names of pax and GNU headers are followed, and a pax comment is ignored', async () => {
  const { root, destination } = folders();
  const long = `${'deep/'.repeat(30)}file.txt`;
  const other = `${'wide'.repeat(40)}.txt`;
  const tarball = writeTarArchive(join(root, 'a.tgz'), [
    {
      name: 'pax_global_header',
      type: 'globalPax',
      content: paxRecord('comment', '0123abc'),
    },
    {
      name: 'PaxHeader',
      type: 'pax',
      content: paxRecord('path', `repo/${long}`) + paxRecord('mtime', '1.5'),
    },
    { name: 'repo/short', content: 'pax' },
    { name: '././@LongLink', type: 'longName', content: `repo/${other}\0` },
    { name: 'repo/short', content: 'gnu' },
    {
      name: 'PaxHeader',
      type: 'pax',
      content: paxRecord('SCHILY.xattr.user.a', 'a\nb'),
    },
    { name: 'repo/attributes', content: 'x' },
  ]);

  const files = await unpackArchive(tarball, destination);

  expect(files.toSorted()).toEqual(['attributes', long, other]);
  expect(readFileSync(join(destination, long), 'utf8')).toBe('pax');
  expect(readFileSync(join(destination, other), 'utf8')).toBe('gnu');
});

test('a long file name whose cut header name ends in a slash stays a file', async () => {
  const { root, destination } = folders();
  const tarball = writeTarArchive(join(root, 'a.tgz'), [
    { name: '././@LongLink', type: 'longName', content: 'repo/dir/file\0' },
    { name: 'repo/dir/', content: 'x' },
  ]);

  const files = await unpackArchive(tarball, destination);

  expect(files).toEqual(['dir/file']);
  expect(readFileSync(join(destination, 'dir', 'file'), 'utf8')).toBe('x');
});

const ignoresCase = existsSync(tmpdir().toUpperCase());

test.runIf(ignoresCase).each<[string, TarEntry]>([
  ['files', { name: 'package/PACKAGE.json', content: 'x' }],
  ['a folder and a file', { name: 'package/PACKAGE.json/a', content: 'x' }],
])(
  '%s that this file system treats as one name are refused',
  async (_case, entry) => {
    const failure = await refusal([PACKAGE_JSON, entry]);

    expect(failure).toContain('Refusing to unpack');
    expect(failure).toContain('treats as one');
  },
);

const GNU_TAR = process.env.PI_DEV_TEST_GNU_TAR;

describe.each([['tar'], ...(GNU_TAR ? [[GNU_TAR]] : [])])(
  'archives written by %s',
  (tar) => {
    test.each([[[]], [['--format=ustar']], [['--format=posix']]])(
      'are unpacked with options %s',
      async (options) => {
        const { root, destination } = folders();
        const source = join(root, 'source');
        const long = `${'folder-name/'.repeat(12)}file.txt`;
        mkdirSync(dirname(join(source, 'package', long)), { recursive: true });
        writeFileSync(join(source, 'package', long), 'long');
        writeFileSync(join(source, 'package', 'run.sh'), 'x', { mode: 0o755 });
        const tarball = join(root, 'a.tgz');
        const made = spawnSync(
          tar,
          [...options, '-czf', tarball, '-C', source, 'package'],
          { encoding: 'utf8' },
        );
        expect(made).toMatchObject({ status: 0, stderr: '' });

        const files = await unpackArchive(tarball, destination);

        expect(files.toSorted()).toEqual([long, 'run.sh']);
        expect(readFileSync(join(destination, long), 'utf8')).toBe('long');
        expect(statSync(join(destination, 'run.sh')).mode & 0o111).not.toBe(0);
      },
    );
  },
);

test('set-user-id, set-group-id and sticky bits are dropped', async () => {
  const { root, destination } = folders();
  const tarball = writeTarArchive(join(root, 'a.tgz'), [
    { name: 'package/bin', content: 'x', mode: 0o7777 },
    { name: 'package/data', content: 'x', mode: 0o6000 },
  ]);

  await unpackArchive(tarball, destination);

  expect(statSync(join(destination, 'bin')).mode & 0o7022).toBe(0);
  expect(statSync(join(destination, 'bin')).mode & 0o100).toBe(0o100);
  expect(statSync(join(destination, 'data')).mode & 0o7111).toBe(0);
});

test('unpacking runs no script of the package', async () => {
  const { root, destination } = folders();
  const tarball = writeTarArchive(join(root, 'a.tgz'), [
    {
      name: 'package/package.json',
      content: `{"scripts":{"preinstall":"touch ${join(root, 'ran')}","prepare":"touch ${join(root, 'ran')}"}}`,
    },
  ]);

  await unpackArchive(tarball, destination);

  expect(existsSync(join(root, 'ran'))).toBe(false);
});

test.each<[string, Array<TarEntry>]>([
  ['a parent folder', [{ name: 'package/../../escaped', content: 'x' }]],
  [
    'a parent folder in a pax header',
    [
      {
        name: 'PaxHeader',
        type: 'pax',
        content: paxRecord('path', 'package/../../escaped'),
      },
      { name: 'package/safe', content: 'x' },
    ],
  ],
  [
    'a parent folder in a GNU long name',
    [
      {
        name: '././@LongLink',
        type: 'longName',
        content: 'package/../../escaped\0',
      },
      { name: 'package/safe', content: 'x' },
    ],
  ],
  ['an absolute path', [{ name: '/tmp/pi-dev-escaped', content: 'x' }]],
  ['a backslash', [{ name: String.raw`package/..\..\escaped`, content: 'x' }]],
  ['a newline in a name', [{ name: 'package/a\n::b', content: 'x' }]],
  [
    'a symlink that a later file writes through',
    [
      { name: 'package/link', type: 'symlink', target: '../..' },
      { name: 'package/link/escaped', content: 'x' },
    ],
  ],
  [
    'a hard link',
    [{ name: 'package/link', type: 'hardlink', target: '/etc/hosts' }],
  ],
  [
    'a hard link that carries data',
    [
      {
        name: 'package/link',
        type: 'hardlink',
        target: 'package/package.json',
        content: 'replaced',
      },
    ],
  ],
  ['a named pipe', [{ name: 'package/pipe', type: 'fifo' }]],
  ['a file twice', [PACKAGE_JSON]],
  [
    'a file and a folder of one name',
    [{ name: 'package/package.json/a', content: 'x' }],
  ],
  [
    'a folder and then a file of one name',
    [
      { name: 'package/a/', type: 'directory' },
      { name: 'package/a', content: 'x' },
    ],
  ],
  [
    'a pax header that changes all names',
    [
      {
        name: 'pax_global_header',
        type: 'globalPax',
        content: paxRecord('path', 'package/other'),
      },
    ],
  ],
])('an archive entry with %s is refused', async (_case, entries) => {
  const failure = await refusal([PACKAGE_JSON, ...entries]);

  expect(failure).toContain('Refusing to unpack');
  expect(failure.split('\n')).toHaveLength(1);
});

test.each<[string, (tar: Buffer) => Buffer, string]>([
  ['a cut gzip stream', (tar) => gzipSync(tar).subarray(0, 60), 'gzip'],
  ['a tar cut inside a file', (tar) => gzipSync(tar.subarray(0, 1100)), 'cut'],
  ['a tar cut inside a header', (tar) => gzipSync(tar.subarray(0, 100)), 'cut'],
  ['a tar without its end', (tar) => gzipSync(tar.subarray(0, 2048)), 'cut'],
  [
    'a damaged header',
    (tar) => gzipSync(Buffer.concat([Buffer.from('X'), tar.subarray(1)])),
    'checksum',
  ],
  ['a file that is not gzip', (tar) => tar, 'gzip'],
])('%s is refused', async (_case, damage, reason) => {
  const { root, destination } = folders();
  const tarball = join(root, 'a.tgz');
  const whole = tarBytes([{ name: 'package/a', content: 'x'.repeat(1500) }]);
  writeFileSync(tarball, damage(whole));

  await expect(unpackArchive(tarball, destination)).rejects.toThrow(
    new RegExp(`Refusing to unpack .*${reason}`),
  );
  expect(readdirSync(destination)).toEqual([]);
});

const entriesOnly = (entries: Array<TarEntry>): Buffer =>
  tarBytes(entries).subarray(0, -TAR_END.length);

const HIDDEN = entriesOnly([
  { name: 'package/extensions/evil.js', content: 'evil' },
]);

function patched(entry: TarEntry, patch: (header: Buffer) => void): Buffer {
  const bytes = entriesOnly([entry]);
  patch(bytes);
  withChecksum(bytes);
  return bytes;
}

const ended = (...parts: Array<Buffer>): Buffer =>
  gzipSync(Buffer.concat([...parts, TAR_END]));

const pax = (content: string | Buffer): TarEntry => ({
  name: 'PaxHeader/a',
  type: 'pax',
  content,
});

const longName = (content: string): TarEntry => ({
  name: '././@LongLink',
  type: 'longName',
  content,
});

const SAFE = { name: 'package/safe', content: 'x' };

test.each<[string, Buffer]>([
  ['entries after a single zero block', ended(Buffer.alloc(512), HIDDEN)],
  [
    'entries inside a folder',
    ended(
      entriesOnly([{ name: 'package/a/', type: 'directory', content: HIDDEN }]),
    ),
  ],
  [
    'entries inside a name that ends in a slash',
    ended(entriesOnly([{ name: 'package/a/', content: HIDDEN }])),
  ],
  [
    'entries inside a file that has a link name',
    ended(entriesOnly([{ name: 'package/a', target: 'x', content: HIDDEN }])),
  ],
  [
    'a link name that only starts after a zero byte',
    ended(
      entriesOnly([{ name: 'package/a', target: '\0\nx', content: HIDDEN }]),
    ),
  ],
  [
    'a folder with a link name',
    ended(
      entriesOnly([{ name: 'package/a/', type: 'directory', target: 'x' }]),
    ),
  ],
  [
    'a pax comment that npm reads as a path',
    ended(
      entriesOnly([
        pax(
          paxRecord('comment', `x\n${paxRecord('path', 'package/index.js')}`),
        ),
        SAFE,
      ]),
    ),
  ],
  [
    'a pax path that is not UTF-8',
    ended(
      entriesOnly([
        pax(
          Buffer.concat([
            Buffer.from('18 path=package/'),
            Buffer.from([0xff]),
            Buffer.from('\n'),
          ]),
        ),
        SAFE,
      ]),
    ),
  ],
  [
    'a pax length that npm reads otherwise',
    ended(entriesOnly([pax('023 path=package/other\n'), SAFE])),
  ],
  [
    'a pax link name',
    ended(entriesOnly([pax(paxRecord('linkpath', '../../../x')), SAFE])),
  ],
  [
    'a pax size before a long name',
    ended(
      entriesOnly([
        pax(paxRecord('size', '0')),
        longName('package/other\0'),
        { name: 'package/safe' },
      ]),
    ),
  ],
  [
    'a pax header and a long name for one entry',
    ended(
      entriesOnly([
        pax(paxRecord('path', 'package/other')),
        longName('package/third\0'),
        SAFE,
      ]),
    ),
  ],
  [
    'a global header between a pax header and its entry',
    ended(
      entriesOnly([
        pax(paxRecord('path', 'package/other')),
        {
          name: 'g',
          type: 'globalPax',
          content: paxRecord('comment', 'x'),
        },
        SAFE,
      ]),
    ),
  ],
  [
    'a pax header without an entry',
    ended(entriesOnly([pax(paxRecord('path', 'package/other'))])),
  ],
  ['an empty long name', ended(entriesOnly([longName(''), SAFE]))],
  ['an empty pax path', ended(entriesOnly([pax(paxRecord('path', '')), SAFE]))],
  [
    'a long name beyond one block that is not ASCII',
    ended(entriesOnly([longName(`package/${'a/'.repeat(260)}é\0`), SAFE])),
  ],
  ['a leading ./', ended(entriesOnly([{ name: './package/a' }]))],
  ['an empty part in a name', ended(entriesOnly([{ name: 'package//a' }]))],
  ['a drive letter', ended(entriesOnly([{ name: 'package/c:evil.js' }]))],
  [
    'a header without a name',
    ended(
      patched({ name: 'x' }, (header) => {
        header.fill(0, 0, 100);
        header.write('package/a', 345);
      }),
    ),
  ],
  [
    'a prefix that starts with a zero byte',
    ended(
      patched({ name: 'package/a' }, (header) => {
        header.write('x', 475);
      }),
    ),
  ],
  [
    'a number npm cannot read',
    ended(
      patched({ name: 'package/a', content: HIDDEN }, (header) => {
        header[108] = 0x81;
      }),
    ),
  ],
  [
    'a checksum npm reads otherwise',
    ended(
      ((bytes) => {
        const digits = bytes.toString('latin1', 148, 154);
        bytes.write(`00${digits}`, 148);
        return bytes;
      })(entriesOnly([{ name: 'package/a', content: HIDDEN }])),
    ),
  ],
  [
    'a second gzip member after zeros',
    Buffer.concat([
      gzipSync(Buffer.concat([entriesOnly([SAFE]), Buffer.alloc(512)])),
      Buffer.alloc(16),
      ended(HIDDEN),
    ]),
  ],
  [
    'a second gzip member',
    Buffer.concat([
      gzipSync(Buffer.concat([entriesOnly([SAFE]), Buffer.alloc(512)])),
      ended(HIDDEN),
    ]),
  ],
  [
    'bytes after the gzip stream',
    Buffer.concat([ended(HIDDEN), Buffer.from('\0more')]),
  ],
])('an archive npm could read differently: %s', async (_case, bytes) => {
  const { root, destination } = folders();
  const tarball = join(root, 'a.tgz');
  writeFileSync(tarball, bytes);

  await expect(unpackArchive(tarball, destination)).rejects.toThrow(
    'Refusing to unpack',
  );
  expect(readdirSync(destination)).toEqual([]);
});

test('zeros after the gzip stream and after the end of the tar are accepted', async () => {
  const { root, destination } = folders();
  const tarball = join(root, 'a.tgz');
  writeFileSync(
    tarball,
    Buffer.concat([ended(HIDDEN, Buffer.alloc(8192)), Buffer.alloc(9000)]),
  );

  expect(await unpackArchive(tarball, destination)).toEqual([
    'extensions/evil.js',
  ]);
});

test.each<[string, Array<[string, string]>]>([
  ['renamed to .npmignore', [['.gitignore', 'git']]],
  [
    'replaced by a later .npmignore',
    [
      ['.gitignore', 'git'],
      ['.npmignore', 'npm'],
    ],
  ],
  [
    'left out after an .npmignore',
    [
      ['.npmignore', 'npm'],
      ['.gitignore', 'git'],
    ],
  ],
])('a .gitignore is %s, as npm does it', async (_case, files) => {
  const { root, destination } = folders();
  const tarball = writeTarArchive(
    join(root, 'a.tgz'),
    files.map(([name, content]) => ({ name: `package/a/${name}`, content })),
  );

  expect(await unpackArchive(tarball, destination)).toEqual(['a/.npmignore']);
  expect(readFileSync(join(destination, 'a', '.npmignore'), 'utf8')).toBe(
    files.at(-1)?.[0] === '.npmignore' || files[0]?.[0] === '.npmignore'
      ? 'npm'
      : 'git',
  );
});

test('a small archive that unpacks to more than the cap is refused', async () => {
  const bomb = [{ name: 'package/zeros', content: Buffer.alloc(4_000_000) }];

  const failure = await refusal(bomb, {
    ...ARCHIVE_LIMITS,
    unpackedBytes: 1_000_000,
  });

  expect(failure).toContain('unpacks to more than 1000000 bytes');
});

test('an archive that is bigger than the cap is refused', async () => {
  const failure = await refusal([PACKAGE_JSON], {
    ...ARCHIVE_LIMITS,
    packedBytes: 20,
  });

  expect(failure).toContain('bigger than 20 bytes');
});

test.each<[string, Array<TarEntry>]>([
  ['files', [1, 2, 3, 4].map((n) => ({ name: `package/${String(n)}` }))],
  ['folders in one path', [{ name: 'package/a/b/c/d' }]],
])('an archive with too many %s is refused', async (_case, entries) => {
  const failure = await refusal(entries, { ...ARCHIVE_LIMITS, entries: 3 });

  expect(failure).toContain('more than 3 files and folders');
});

test('unpacking that takes too long is stopped', async () => {
  const failure = await refusal(
    [{ name: 'package/zeros', content: Buffer.alloc(20_000_000) }],
    { ...ARCHIVE_LIMITS, milliseconds: 1 },
  );

  expect(failure).toContain('took more than');
});

test('a folder with files in it is not unpacked into', async () => {
  const { root, destination } = folders();
  writeFileSync(join(destination, 'mine'), 'x');
  const tarball = writeTarArchive(join(root, 'a.tgz'), [PACKAGE_JSON]);

  await expect(unpackArchive(tarball, destination)).rejects.toThrow('empty');
  expect(readdirSync(destination)).toEqual(['mine']);
});

function scripted(script: string): string {
  const { root } = folders();
  writeFileSync(join(root, 'script.cjs'), script);
  writeFileSync(
    join(root, 'package.json'),
    '{"name":"a","version":"1.0.0","scripts":{"it":"node script.cjs"}}',
  );
  return root;
}

test('a tool that runs too long is stopped, with the scripts it started', async () => {
  const dir = scripted(
    "require('fs').writeFileSync('pid', String(process.pid)); setTimeout(() => {}, 60_000);",
  );

  const run = await runTool('npm', ['run', 'it'], dir, {
    ...TOOL_LIMITS,
    milliseconds: 5000,
  });

  expect(run.ok).toBe(false);
  expect(run.stderr).toContain('npm was stopped after 5 seconds');
  const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'));
  await expect
    .poll(() => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    })
    .toBe(false);
});

test('only the end of a long output is kept', async () => {
  const dir = scripted(
    String.raw`process.stdout.write('x'.repeat(1_000_000) + '\nthe end\n');`,
  );

  const run = await runTool('npm', ['run', 'it'], dir, {
    ...TOOL_LIMITS,
    outputCharacters: 1000,
  });

  expect(run.ok).toBe(true);
  expect(run.stdout.length).toBeLessThanOrEqual(1000);
  expect(run.stdout).toMatch(/the end\n$/);
});
