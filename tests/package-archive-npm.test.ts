import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, test } from 'vite-plus/test';
import { unpackArchive } from '../extensions/package-archive.ts';
import {
  paxRecord,
  TAR_END,
  tarBytes,
  withChecksum,
} from './support/tar-archive.ts';
import type { TarEntry } from './support/tar-archive.ts';

const PACOTE_FETCHER = join(
  dirname(process.execPath),
  '..',
  'lib/node_modules/npm/node_modules/pacote/lib/fetcher.js',
);
const hasNpmReader = existsSync(PACOTE_FETCHER);

interface NpmFetcher {
  get: (spec: string, options: object) => { cache: string };
  prototype: {
    extract: (this: object, destination: string) => Promise<object>;
  };
}

function isNpmFetcher(value: unknown): value is NpmFetcher {
  return typeof value === 'function' && 'get' in value && 'prototype' in value;
}

const ARCHIVES = 6000;
const BLOCK = 512;

type Random = () => number;

function seeded(seed: number): Random {
  let state = seed;
  return () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const below = (random: Random, limit: number): number =>
  Math.floor(random() * limit);

function pick<Item>(random: Random, items: ReadonlyArray<Item>): Item {
  const [item] = items.slice(below(random, items.length));
  if (item === undefined) {
    throw new Error('there is nothing to pick from');
  }
  return item;
}

const NAMES = [
  'package/a',
  'package/b/c',
  'package/a/',
  'package/b',
  'package',
  'package/',
  'other/a',
  './package/a',
  'package/./a',
  'package//a',
  'package/../a',
  '/package/a',
  '',
  '.',
  'c:a',
  'package/c:a',
  'package/c:/a',
  'package/b/c:a',
  'package/.gitignore',
  'package/.npmignore',
  'package/b/.gitignore',
  'package/b/.npmignore',
  'other/.npmignore',
  'package/é',
  'package/A',
  'package/a\u{2028}b',
  'package/a ',
  ' package/a',
  String.raw`package\a`,
  'package/a\nb',
];

const FIELDS = [
  [0, 100],
  [100, 108],
  [108, 116],
  [124, 136],
  [136, 148],
  [148, 157],
  [156, 157],
  [157, 257],
  [257, 265],
  [329, 345],
  [345, 500],
  [475, 476],
] as const;

const FRAGMENTS = [
  '',
  '\0',
  '\n',
  '\0\n',
  ' ',
  '/',
  './',
  '..',
  '.',
  'x',
  'g',
  'L',
  'K',
  'N',
  'X',
  'S',
  'D',
  '0',
  '1',
  '2',
  '5',
  '7',
  '8',
  '00',
  'c:',
  '\\',
  'é',
  '\u{2028}',
  'ustar',
  'ustar\u000000',
  'ustar  \0',
  '.gitignore',
];

const HIGH_BYTES = [0x80, 0x81, 0xc3, 0xff];

const VALUES = [
  'package/a',
  'package/b',
  'other/name',
  './package/a',
  'package/a/',
  'package/é',
  'c:a',
  '',
  '0',
  '1',
  '512',
  '1024',
  '0x10',
  'x\ny',
  `x\n${paxRecord('path', 'package/hidden')}`,
  `x\n${paxRecord('size', '0')}`,
  `x\n${paxRecord('linkpath', '../../x')}`,
  'a\0b',
];

const KEYS = [
  'path',
  'size',
  'linkpath',
  'comment',
  'mtime',
  'SCHILY.xattr.user.a',
  ' path',
  'SCHILY.dev',
];

const nested = (name: string): Buffer =>
  tarBytes([{ name, content: 'hidden' }]).subarray(0, -TAR_END.length);

function paxContent(random: Random): string | Buffer {
  const records = Array.from({ length: 1 + below(random, 3) }, () =>
    paxRecord(pick(random, KEYS), pick(random, VALUES)),
  ).join('');
  if (random() < 0.85) {
    return records;
  }
  const bytes = Buffer.from(records);
  bytes[below(random, bytes.length)] = pick(
    random,
    [0x00, 0x0a, 0x20, 0x30, 0x3d, 0xc3, 0xff],
  );
  return bytes;
}

function randomEntry(random: Random): Array<TarEntry> {
  const name = pick(random, NAMES);
  const content = pick(random, [
    '',
    'x',
    'y'.repeat(700),
    nested('package/hidden'),
  ]);
  const long = `package/${'deep/'.repeat(25)}${pick(random, ['f', 'é'])}`;
  const file: TarEntry = { name, content };
  return pick<() => Array<TarEntry>>(random, [
    () => [file],
    () => [file],
    () => [file],
    () => [{ name, type: 'directory' }],
    () => [{ name, type: 'directory', content }],
    () => [{ name, content, target: pick(random, ['x', '\0\nx', '\0x']) }],
    () => [{ name, type: 'symlink', target: 'x' }],
    () => [{ name: 'PaxHeader/a', type: 'pax', content: paxContent(random) }],
    () => [
      { name: 'PaxHeader/a', type: 'pax', content: paxContent(random) },
      file,
    ],
    () => [
      { name: 'PaxHeader/a', type: 'pax', content: paxRecord('path', long) },
      file,
    ],
    () => [{ name: 'g', type: 'globalPax', content: paxContent(random) }],
    () => [
      {
        name: '././@LongLink',
        type: 'longName',
        content: `${pick(random, [long, ...NAMES])}${pick(random, ['\0', '', '\0\nz'])}`,
      },
      file,
    ],
  ])();
}

const BASE: Array<TarEntry> = [
  { name: 'package/package.json', content: '{}' },
  { name: 'package/extensions/', type: 'directory' },
  { name: 'package/extensions/safe.js', content: 'safe'.repeat(200) },
];

function headerOffsets(tar: Buffer): Array<number> {
  const offsets: Array<number> = [];
  let offset = 0;
  while (offset + BLOCK <= tar.length && tar[offset] !== 0) {
    offsets.push(offset);
    const size = Number.parseInt(tar.toString('latin1', offset + 124), 8) || 0;
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
  }
  return offsets;
}

function mutateHeader(random: Random, tar: Buffer): void {
  const offsets = headerOffsets(tar);
  if (offsets.length === 0) {
    return;
  }
  const offset = pick(random, offsets);
  const header = tar.subarray(offset, offset + BLOCK);
  const [start, end] = pick(random, FIELDS);
  const at = random() < 0.5 ? start : start + below(random, end - start);
  if (random() < 0.15) {
    header[at] = pick(random, HIGH_BYTES);
  } else {
    const fragment = pick(random, FRAGMENTS);
    if (fragment === '') {
      header.fill(0, start, end);
    } else {
      header.write(fragment, at, end - at);
    }
  }
  if (random() < 0.9) {
    withChecksum(header);
  }
}

function mutateBlocks(random: Random, tar: Buffer): Buffer {
  const at = BLOCK * below(random, Math.floor(tar.length / BLOCK));
  const head = tar.subarray(0, at);
  const tail = tar.subarray(at);
  return pick<() => Buffer>(random, [
    () => Buffer.concat([head, Buffer.alloc(BLOCK), tail]),
    () => Buffer.concat([head, Buffer.alloc(2 * BLOCK), tail]),
    () => Buffer.concat([head, tail.subarray(BLOCK)]),
    () => Buffer.concat([head, tail.subarray(0, BLOCK), tail]),
    () => Buffer.concat([tar, nested('package/hidden')]),
    () => Buffer.concat([tar, Buffer.from('trailing')]),
    () => head,
  ])();
}

function compress(random: Random, tar: Buffer): Buffer {
  const packed = gzipSync(tar);
  const other = gzipSync(Buffer.concat([nested('package/hidden'), TAR_END]));
  const zeros = Buffer.alloc(1 + below(random, 64));
  if (random() < 0.85) {
    return packed;
  }
  return pick<() => Buffer>(random, [
    () => Buffer.concat([packed, zeros]),
    () => Buffer.concat([packed, other]),
    () => Buffer.concat([packed, zeros, other]),
    () => Buffer.concat([packed, Buffer.from('junk')]),
    () => {
      const at = below(random, tar.length);
      return Buffer.concat([
        gzipSync(tar.subarray(0, at)),
        gzipSync(tar.subarray(at)),
      ]);
    },
    () => {
      const damaged = Buffer.from(packed);
      const at = below(random, damaged.length);
      damaged[at] = (damaged[at] ?? 0) ^ (1 << below(random, 8));
      return damaged;
    },
  ])();
}

function archive(seed: number): Buffer {
  const random = seeded(seed);
  const entries = [...BASE];
  for (let added = below(random, 3); added >= 0; added -= 1) {
    entries.splice(
      below(random, entries.length + 1),
      0,
      ...randomEntry(random),
    );
  }
  let tar = tarBytes(entries);
  for (let left = below(random, 3); left > 0; left -= 1) {
    mutateHeader(random, tar);
  }
  if (random() < 0.2) {
    tar = mutateBlocks(random, tar);
  }
  return compress(random, tar);
}

function contents(root: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => !entry.isDirectory())
      .map((entry): [string, string] => {
        const path = join(entry.parentPath, entry.name);
        return [relative(root, path), readFileSync(path, 'latin1')];
      })
      .toSorted(([a], [b]) => a.localeCompare(b)),
  );
}

function npmReader(): (
  tarball: string,
  destination: string,
) => Promise<Record<string, string> | string> {
  const Fetcher: unknown = createRequire(import.meta.url)(PACOTE_FETCHER);
  if (!isNpmFetcher(Fetcher)) {
    throw new Error(`${PACOTE_FETCHER} is not pacote's fetcher`);
  }
  return async (tarball, destination) => {
    const fetcher = Fetcher.get(tarball, {});
    fetcher.cache = join(dirname(destination), 'cache');
    return Fetcher.prototype.extract
      .call(fetcher, destination)
      .then(() => contents(destination), String);
  };
}

const GNU_TAR = process.env.PI_DEV_TEST_GNU_TAR;

const shell = (command: string): Array<string> => ['sh', '-c', command];

const PRODUCERS: Array<[string, Array<string>]> = [
  ['npm pack', ['npm', 'pack', './package', '--ignore-scripts', '--offline']],
  ['pnpm pack', shell('cd package && pnpm pack --pack-destination ..')],
  ['tar to a file', ['tar', '-czf', 'a.tgz', 'package']],
  [
    'tar to a pipe, which pads with zeros',
    shell('tar -cz package | cat > a.tgz'),
  ],
  ...['ustar', 'posix', 'gnutar'].map((format): [string, Array<string>] => [
    `tar --format=${format}`,
    ['tar', `--format=${format}`, '-czf', 'a.tgz', 'package'],
  ]),
  ...(GNU_TAR
    ? ['gnu', 'oldgnu', 'ustar', 'posix'].map(
        (format): [string, Array<string>] => [
          `GNU tar --format=${format}`,
          [GNU_TAR, `--format=${format}`, '-czf', 'a.tgz', 'package'],
        ],
      )
    : []),
];

function sourcePackage(root: string, longestName: number): void {
  const files = {
    'package.json': '{"name":"a","version":"1.0.0"}',
    [`${'folder-name/'.repeat(12)}file.txt`]: 'long',
    [`${'n'.repeat(longestName)}.txt`]: 'long name',
    'é-ünï/使い方.md': 'not ASCII',
    'extensions/a.js': 'x'.repeat(100_000),
    'extensions/.gitignore': 'dist',
    'run.sh': 'x',
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, 'package', path)), { recursive: true });
    writeFileSync(join(root, 'package', path), content);
  }
}

describe.skipIf(!hasNpmReader)(
  `unpacking matches the reader npm installs with${hasNpmReader ? '' : ' (skipped: pacote is not beside this node)'}`,
  () => {
    test.each(PRODUCERS)(
      'an archive written by %s is accepted and unpacked as npm does',
      async (producer, [command = '', ...args]) => {
        const root = mkdtempSync(join(tmpdir(), 'pi-dev-npm-reader-'));
        sourcePackage(root, producer.endsWith('ustar') ? 90 : 120);
        const made = spawnSync(command, args, { cwd: root, encoding: 'utf8' });
        expect(made.status, made.stderr).toBe(0);
        const tarball = join(
          root,
          readdirSync(root).find((name) => name.endsWith('.tgz')) ?? '',
        );
        const ours = join(root, 'ours');
        mkdirSync(ours);

        await unpackArchive(tarball, ours);

        const npm = await npmReader()(tarball, join(root, 'theirs'));
        expect(contents(ours)).toEqual(npm);
        expect(contents(ours)).toHaveProperty(['package.json']);
        rmSync(root, { recursive: true, force: true });
      },
    );

    test(
      `whatever is accepted of ${String(ARCHIVES)} mutated archives, npm extracts the same`,
      { timeout: 120_000 },
      async () => {
        const readAsNpm = npmReader();
        const root = mkdtempSync(join(tmpdir(), 'pi-dev-npm-reader-'));
        const tarball = join(root, 'a.tgz');
        const ours = join(root, 'ours');
        const theirs = join(root, 'theirs');
        const different: Array<object> = [];
        let accepted = 0;
        for (let seed = 1; seed <= ARCHIVES; seed += 1) {
          writeFileSync(tarball, archive(seed));
          rmSync(ours, { recursive: true, force: true });
          mkdirSync(ours);
          const isAccepted = await unpackArchive(tarball, ours).then(
            () => true,
            () => false,
          );
          if (!isAccepted) {
            continue;
          }
          accepted += 1;
          const npm = await readAsNpm(tarball, theirs);
          const own = contents(ours);
          if (JSON.stringify(own) !== JSON.stringify(npm)) {
            different.push({ seed, own, npm });
          }
        }
        rmSync(root, { recursive: true, force: true });

        expect(different.slice(0, 5)).toEqual([]);
        expect(different).toHaveLength(0);
        expect(accepted).toBeGreaterThan(ARCHIVES / 12);
        expect(ARCHIVES - accepted).toBeGreaterThan(ARCHIVES / 12);
      },
    );
  },
);
