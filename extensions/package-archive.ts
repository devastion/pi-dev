import { spawn } from 'node:child_process';
import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { createGunzip, createInflateRaw } from 'node:zlib';
import {
  ArchiveError,
  parseTarHeader,
  parseTarOverrides,
  pathInPackage,
  quoted,
  TAR_BLOCK,
} from './tar-header.ts';
import type { TarOverrides } from './tar-header.ts';

const OUTPUT_LINES = 12;
const MEGABYTE = 1024 * 1024;
const MINUTE = 60_000;
const KILL_GRACE = 5000;
const METADATA_BYTES = MEGABYTE;
const GZIP_MAGIC = Buffer.from([0x1f, 0x8b, 8]);
const GZIP_HEADER = 10;
const GZIP_TRAILER = 8;
const GZIP_HAS_CHECKSUM = 2;
const GZIP_HAS_EXTRA = 4;
const GZIP_HAS_NAME = 8;
const GZIP_HAS_COMMENT = 16;

export interface ToolLimits {
  outputCharacters: number;
  milliseconds: number;
}

export interface ArchiveLimits {
  packedBytes: number;
  unpackedBytes: number;
  entries: number;
  milliseconds: number;
}

export const TOOL_LIMITS: ToolLimits = {
  outputCharacters: MEGABYTE,
  milliseconds: 10 * MINUTE,
};

export const ARCHIVE_LIMITS: ArchiveLimits = {
  packedBytes: 100 * MEGABYTE,
  unpackedBytes: 500 * MEGABYTE,
  entries: 50_000,
  milliseconds: 5 * MINUTE,
};

export interface ToolRun {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export interface PackedPackage {
  tarball: string;
  refusedDevEngines: boolean;
}

export async function runTool(
  command: 'npm' | 'git',
  args: Array<string>,
  cwd: string,
  limits: ToolLimits = TOOL_LIMITS,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ToolRun> {
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output = { stdout: '', stderr: '' };
  const keepEnd = (stream: 'stdout' | 'stderr') => (chunk: string) => {
    output[stream] = (output[stream] + chunk).slice(-limits.outputCharacters);
  };
  child.stdout.setEncoding('utf8').on('data', keepEnd('stdout'));
  child.stderr.setEncoding('utf8').on('data', keepEnd('stderr'));
  let killTimer: NodeJS.Timeout | undefined;
  const timer = setTimeout(() => {
    child.kill();
    child.stdout.destroy();
    child.stderr.destroy();
    killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE);
  }, limits.milliseconds);
  return new Promise((resolve, reject) => {
    child.on('error', (failure: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(
        failure.code === 'ENOENT'
          ? new Error(
              `${command} is not on PATH, and pi-dev needs it to handle the package. Install ${command === 'npm' ? 'Node.js with npm' : 'git'}.`,
            )
          : failure,
      );
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolve(
        killTimer
          ? {
              ok: false,
              stdout: output.stdout,
              stderr: `${output.stderr}\n${command} was stopped after ${String(limits.milliseconds / 1000)} seconds, its time limit`,
            }
          : { ok: code === 0, ...output },
      );
    });
  });
}

export async function skipsScripts(dir: string): Promise<boolean> {
  const { stdout } = await runTool(
    'npm',
    ['config', 'get', 'ignore-scripts', '--force'],
    dir,
  );
  return stdout.trim() === 'true';
}

export const lastLines = ({ stdout, stderr }: ToolRun): string =>
  (stderr.trim() || stdout.trim()).split('\n').slice(-OUTPUT_LINES).join('\n');

export async function packPackage(
  dir: string,
  destination: string,
): Promise<PackedPackage> {
  const args = [
    'pack',
    '--pack-destination',
    destination,
    '--dry-run=false',
    '--no-update-notifier',
  ];
  let run = await runTool('npm', args, dir);
  const refusedDevEngines = !run.ok && run.stderr.includes('EBADDEVENGINES');
  if (refusedDevEngines) {
    run = await runTool('npm', [...args, '--force'], dir);
  }
  const tarball = readdirSync(destination).find((name) =>
    name.endsWith('.tgz'),
  );
  if (!run.ok || !tarball) {
    throw new PackError(lastLines(run));
  }
  return { tarball: join(destination, tarball), refusedDevEngines };
}

export class PackError extends Error {}

export async function unpackArchive(
  tarball: string,
  destination: string,
  limits: ArchiveLimits = ARCHIVE_LIMITS,
): Promise<Array<string>> {
  const refusal = (reason: string): Error =>
    new Error(`Refusing to unpack ${tarball}: ${reason}`);
  if (readdirSync(destination).length > 0) {
    throw new Error(
      `${destination} is not empty, so nothing is unpacked there`,
    );
  }
  if (statSync(tarball).size > limits.packedBytes) {
    throw refusal(`it is bigger than ${String(limits.packedBytes)} bytes`);
  }
  const signal = AbortSignal.timeout(limits.milliseconds);
  try {
    const member = await onlyGzipMember(
      readFileSync(tarball),
      limits.unpackedBytes,
      signal,
    );
    return await pipeline(
      Readable.from([member]),
      createGunzip(),
      async (source: AsyncIterable<Buffer>) =>
        writeEntries(
          byteReader(source, limits.unpackedBytes),
          destination,
          limits.entries,
        ),
      { signal },
    );
  } catch (error_) {
    for (const name of readdirSync(destination)) {
      rmSync(join(destination, name), { recursive: true, force: true });
    }
    if (signal.aborted) {
      throw refusal(
        `it took more than ${String(limits.milliseconds)} milliseconds`,
      );
    }
    if (!(error_ instanceof Error)) {
      throw error_;
    }
    if (errorCode(error_).startsWith('Z_')) {
      throw refusal(`it is not a complete gzip archive (${error_.message})`);
    }
    if (!(error_ instanceof ArchiveError)) {
      throw error_;
    }
    throw refusal(error_.message);
  }
}

async function onlyGzipMember(
  packed: Buffer,
  most: number,
  signal: AbortSignal,
): Promise<Buffer> {
  if (!packed.subarray(0, GZIP_MAGIC.length).equals(GZIP_MAGIC)) {
    throw new ArchiveError('it is not a complete gzip archive');
  }
  const start = compressedStart(packed);
  const inflate = createInflateRaw();
  let total = 0;
  inflate.on('data', (piece: Buffer) => {
    total += piece.length;
    if (total > most) {
      inflate.destroy(tooMuch(most));
    }
  });
  try {
    inflate.end(packed.subarray(start));
    await finished(inflate, { signal });
  } finally {
    inflate.destroy();
  }
  const end = start + inflate.bytesWritten + GZIP_TRAILER;
  if (packed.subarray(end).some((byte) => byte !== 0)) {
    throw new ArchiveError('it has data after its gzip stream');
  }
  return packed.subarray(0, end);
}

function compressedStart(packed: Buffer): number {
  const flags = packed[3] ?? 0;
  const pastZero = (from: number): number => packed.indexOf(0, from) + 1;
  let start = GZIP_HEADER;
  if (flags & GZIP_HAS_EXTRA) {
    start += 2 + (packed[start] ?? 0) + 256 * (packed[start + 1] ?? 0);
  }
  if (flags & GZIP_HAS_NAME) {
    start = pastZero(start);
  }
  if (flags & GZIP_HAS_COMMENT) {
    start = pastZero(start);
  }
  return flags & GZIP_HAS_CHECKSUM ? start + 2 : start;
}

const tooMuch = (most: number): ArchiveError =>
  new ArchiveError(`it unpacks to more than ${String(most)} bytes`);

const errorCode = (failure: unknown): string =>
  failure instanceof Error && 'code' in failure ? String(failure.code) : '';

interface ByteReader {
  consume: (length: number, onPiece?: (piece: Buffer) => void) => Promise<void>;
  read: (length: number) => Promise<Buffer>;
  readZerosToEnd: () => Promise<void>;
}

function byteReader(source: AsyncIterable<Buffer>, most: number): ByteReader {
  const chunks = source[Symbol.asyncIterator]();
  let held: Buffer = Buffer.alloc(0);
  let total = 0;
  const pull = async (): Promise<boolean> => {
    const next = await chunks.next();
    if (next.done) {
      return false;
    }
    total += next.value.length;
    if (total > most) {
      throw tooMuch(most);
    }
    held = next.value;
    return true;
  };
  const consume: ByteReader['consume'] = async (length, onPiece) => {
    let left = length;
    while (left > 0) {
      if (held.length === 0 && !(await pull())) {
        throw new ArchiveError('it is cut off before its end');
      }
      const piece = held.subarray(0, left);
      held = held.subarray(piece.length);
      left -= piece.length;
      onPiece?.(piece);
    }
  };
  return {
    consume,
    read: async (length) => {
      const pieces: Array<Buffer> = [];
      await consume(length, (piece) => pieces.push(piece));
      return Buffer.concat(pieces);
    },
    readZerosToEnd: async () => {
      do {
        if (held.some((byte) => byte !== 0)) {
          throw new ArchiveError('it has data after its end marker');
        }
      } while (await pull());
    },
  };
}

const inBlocks = (size: number): number =>
  Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;

async function writeEntries(
  reader: ByteReader,
  destination: string,
  mostEntries: number,
): Promise<Array<string>> {
  const tree = packageTree(destination, mostEntries);
  const asNpmNames = npmIgnoreFiles();
  const files = new Set<string>();
  let pending: TarOverrides | undefined;
  for (;;) {
    const block = await reader.read(TAR_BLOCK);
    if (block.every((byte) => byte === 0)) {
      if (pending) {
        throw new ArchiveError('it ends after a name or pax header');
      }
      await reader.readZerosToEnd();
      return [...files];
    }
    const header = parseTarHeader(block);
    if (header.type !== 'file' && header.type !== 'folder') {
      if (pending) {
        throw new ArchiveError(
          'it has more than one name or pax header for one entry',
        );
      }
      if (header.size > METADATA_BYTES) {
        throw new ArchiveError('a name or pax header is too big');
      }
      const data = await reader.read(inBlocks(header.size));
      const overrides = parseTarOverrides(
        header.type,
        data.subarray(0, header.size),
      );
      if (header.type !== 'global-pax') {
        pending = overrides;
      }
      continue;
    }
    const { name = header.name, size = header.size }: TarOverrides =
      pending ?? {};
    pending = undefined;
    const path = pathInPackage(name);
    let unread = inBlocks(size);
    if (header.type === 'folder' || name.endsWith('/')) {
      if (size > 0) {
        throw new ArchiveError(`${quoted(name)} is a folder with contents`);
      }
      tree.addFolder(path);
    } else if (path.length > 0) {
      const unpacked = asNpmNames(name, path);
      if (unpacked) {
        if (unpacked.isReplacing) {
          tree.removeFile(unpacked.path);
        }
        const file = tree.addFile(unpacked.path);
        await writeNewFile(file, header.isExecutable, async (write) =>
          reader.consume(size, write),
        );
        unread -= size;
        files.add(unpacked.path.join('/'));
      }
    }
    await reader.consume(unread);
  }
}

function npmIgnoreFiles() {
  const own = new Set<string>();
  const renamed = new Set<string>();
  return (
    name: string,
    path: Array<string>,
  ): { path: Array<string>; isReplacing: boolean } | undefined => {
    const last = path.at(-1);
    if (last === '.npmignore') {
      own.add(name);
      return { path, isReplacing: renamed.delete(name) };
    }
    if (last !== '.gitignore') {
      return { path, isReplacing: false };
    }
    const target = name.replace(/\.gitignore$/, '.npmignore');
    if (own.has(target)) {
      return undefined;
    }
    renamed.add(target);
    return {
      path: [...path.slice(0, -1), '.npmignore'],
      isReplacing: false,
    };
  };
}

async function writeNewFile(
  file: string,
  isExecutable: boolean,
  fill: (write: (piece: Buffer) => void) => Promise<void>,
): Promise<void> {
  const descriptor = refusingTwice(file, () =>
    openSync(file, 'wx', isExecutable ? 0o755 : 0o644),
  );
  try {
    await fill((piece) => {
      writeFileSync(descriptor, piece);
    });
  } finally {
    closeSync(descriptor);
  }
}

function packageTree(destination: string, mostEntries: number) {
  const made = new Map<string, 'file' | 'folder'>();
  const add = (segments: Array<string>, kind: 'file' | 'folder'): void => {
    const path = segments.join('/');
    const known = made.get(path);
    if (known === 'folder' && kind === 'folder') {
      return;
    }
    if (known) {
      throw new ArchiveError(`${quoted(path)} is in it twice`);
    }
    if (made.size >= mostEntries) {
      throw new ArchiveError(
        `it has more than ${String(mostEntries)} files and folders`,
      );
    }
    made.set(path, kind);
    if (kind === 'folder') {
      const folder = join(destination, ...segments);
      refusingTwice(folder, () => {
        mkdirSync(folder);
      });
    }
  };
  const addFolder = (segments: Array<string>): void => {
    for (let depth = 1; depth <= segments.length; depth += 1) {
      add(segments.slice(0, depth), 'folder');
    }
  };
  return {
    addFolder,
    removeFile: (segments: Array<string>): void => {
      made.delete(segments.join('/'));
      rmSync(join(destination, ...segments));
    },
    addFile: (segments: Array<string>): string => {
      addFolder(segments.slice(0, -1));
      add(segments, 'file');
      return join(destination, ...segments);
    },
  };
}

function refusingTwice<Result>(path: string, make: () => Result): Result {
  try {
    return make();
  } catch (error_) {
    throw errorCode(error_) === 'EEXIST'
      ? new ArchiveError(
          `${quoted(basename(path))} is in it twice, under names this file system treats as one`,
        )
      : error_;
  }
}
