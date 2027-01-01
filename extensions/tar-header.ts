export const TAR_BLOCK = 512;

const PATH_CHARACTERS = 4096;
const PATH_SEGMENTS = 1024;
const USTAR = 'ustar\u000000';
const LONG_PREFIX_MARK = 475;
const NUMBER_FIELDS = [
  [100, 108],
  [108, 116],
  [116, 124],
  [124, 136],
  [136, 148],
] as const;
const USTAR_NUMBER_FIELDS = [
  [329, 337],
  [337, 345],
] as const;
const SHORT_PREFIX_NUMBER_FIELDS = [
  [476, 488],
  [488, 500],
] as const;

export class ArchiveError extends Error {}

export interface TarHeader {
  type: 'file' | 'folder' | 'pax' | 'global-pax' | 'long-name';
  name: string;
  size: number;
  isExecutable: boolean;
}

export interface TarOverrides {
  name?: string;
  size?: number;
}

const TYPES: Partial<Record<string, TarHeader['type']>> = {
  '0': 'file',
  '\0': 'file',
  '5': 'folder',
  x: 'pax',
  g: 'global-pax',
  L: 'long-name',
};

const REFUSED_TYPES: Partial<Record<string, string>> = {
  '1': 'a hard link',
  '2': 'a symlink',
  '3': 'a device',
  '4': 'a device',
  '6': 'a named pipe',
};

export const quoted = (name: string): string =>
  JSON.stringify(name.slice(0, 200));

export function parseTarHeader(block: Buffer): TarHeader {
  const sum = checksum(block);
  if (readOctal(block, 148, 156) !== sum || checksumNpmReads(block) !== sum) {
    throw new ArchiveError('it is damaged: a header checksum is wrong');
  }
  const name = headerName(block);
  const flag = block.toString('latin1', 156, 157);
  const type = TYPES[flag];
  if (!type) {
    throw new ArchiveError(
      `${quoted(name)} is ${REFUSED_TYPES[flag] ?? 'a special entry'}, and only files and folders are unpacked`,
    );
  }
  if (npmText(block, 157, 257) !== '') {
    throw new ArchiveError(
      `${quoted(name)} has a link name, and only files and folders are unpacked`,
    );
  }
  if (type !== 'file' && type !== 'folder' && name === '') {
    throw new ArchiveError('a name or pax header has no name of its own');
  }
  if (hasNumberNpmCannotRead(block)) {
    throw new ArchiveError(`${quoted(name)} has a number that npm cannot read`);
  }
  const size = readOctal(block, 124, 136);
  if (size === undefined) {
    throw new ArchiveError(`${quoted(name)} has a size that cannot be read`);
  }
  return {
    type,
    name,
    size,
    isExecutable: ((readOctal(block, 100, 108) ?? 0) & 0o111) !== 0,
  };
}

export function parseTarOverrides(
  type: 'pax' | 'global-pax' | 'long-name',
  data: Buffer,
): TarOverrides {
  if (type === 'long-name') {
    return { name: wholeName(npmText(data, 0, data.length), data) };
  }
  const records = parsePaxRecords(data);
  if ([...records.keys()].some((key) => key.startsWith('GNU.sparse.'))) {
    throw new ArchiveError(
      'it has a sparse file, which pi-dev does not unpack',
    );
  }
  const name = records.get('path');
  const size = records.get('size');
  const npm = paxRecordsNpmReads(data);
  if (records.has('linkpath') || npm.has('linkpath')) {
    throw new ArchiveError('a pax header sets a link name');
  }
  if (name !== npm.get('path') || size !== npm.get('size')) {
    throw new ArchiveError('npm reads a pax header differently');
  }
  if (size !== undefined && !/^\d+$/.test(size)) {
    throw new ArchiveError('a pax header has a size that cannot be read');
  }
  if (type === 'global-pax' && (name !== undefined || size !== undefined)) {
    throw new ArchiveError('a global pax header renames or resizes entries');
  }
  return {
    ...(name === undefined ? null : { name: wholeName(name, data) }),
    ...(size === undefined ? null : { size: Number(size) }),
  };
}

export function pathInPackage(name: string): Array<string> {
  const segments = name.replace(/\/$/, '').split('/');
  if (
    name.length > PATH_CHARACTERS ||
    segments.length > PATH_SEGMENTS ||
    segments.some((segment) => ['', '.', '..'].includes(segment)) ||
    /[\\\p{Cc}]/u.test(name) ||
    /^[a-z]:/i.test(segments[1] ?? '')
  ) {
    throw new ArchiveError(
      `${quoted(name)} is not a plain path inside the package`,
    );
  }
  return segments.slice(1);
}

function parsePaxRecords(data: Buffer): Map<string, string> {
  const records = new Map<string, string>();
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(' ', offset);
    const end = offset + Number(data.toString('latin1', offset, space));
    const record = data.toString('utf8', space + 1, end - 1);
    const equals = record.indexOf('=');
    if (
      space < offset ||
      !(end > space && end <= data.length) ||
      data.toString('latin1', end - 1, end) !== '\n' ||
      equals < 0
    ) {
      throw new ArchiveError('a pax header cannot be read');
    }
    records.set(record.slice(0, equals), record.slice(equals + 1));
    offset = end;
  }
  return records;
}

function paxRecordsNpmReads(data: Buffer): Map<string, string> {
  const records = new Map<string, string>();
  const lines = data.toString('utf8').replace(/\n$/, '').split('\n');
  for (const line of lines) {
    const length = Number.parseInt(line, 10);
    if (length !== Buffer.byteLength(line) + 1) {
      continue;
    }
    const [key = '', ...value] = line
      .slice(`${String(length)} `.length)
      .split('=');
    if (key) {
      records.set(key, value.join('=').replace(/\0.*/, ''));
    }
  }
  return records;
}

function wholeName(name: string, data: Buffer): string {
  if (data.length > TAR_BLOCK && /\P{ASCII}/u.test(name)) {
    throw new ArchiveError(
      `${quoted(name)} is a long name that is not ASCII, which npm can read in pieces`,
    );
  }
  return name;
}

function headerName(block: Buffer): string {
  const name = npmText(block, 0, 100);
  if (name === '' || block.toString('latin1', 257, 265) !== USTAR) {
    return name;
  }
  if (block[LONG_PREFIX_MARK] !== 0) {
    return `${npmText(block, 345, 500)}/${name}`;
  }
  const prefix = npmText(block, 345, LONG_PREFIX_MARK);
  return prefix ? `${prefix}/${name}` : name;
}

const npmText = (bytes: Buffer, start: number, end: number): string =>
  bytes.toString('utf8', start, end).replace(/\0.*/, '');

function readOctal(
  block: Buffer,
  start: number,
  end: number,
): number | undefined {
  const digits = npmText(block, start, end).trim();
  return /^[0-7]+$/.test(digits) ? Number.parseInt(digits, 8) : undefined;
}

const checksumNpmReads = (block: Buffer): number =>
  Number.parseInt(
    block.toString('utf8', 148, 160).replace(/\0.*$/, '').trim(),
    8,
  );

function hasNumberNpmCannotRead(block: Buffer): boolean {
  const isUstar = block.toString('latin1', 257, 265) === USTAR;
  return [
    ...NUMBER_FIELDS,
    ...(isUstar ? USTAR_NUMBER_FIELDS : []),
    ...(isUstar && block[LONG_PREFIX_MARK] === 0
      ? SHORT_PREFIX_NUMBER_FIELDS
      : []),
  ].some(([start, end]) => {
    const field = block.subarray(start, end);
    const [first = 0] = field;
    const fill = first === 0xff ? 0xff : 0;
    return (
      first >= 0x80 &&
      ((first !== 0x80 && first !== 0xff) ||
        field.subarray(1, -6).some((byte) => byte !== fill))
    );
  });
}

const checksum = (block: Buffer): number =>
  block.reduce(
    (total, byte, index) => total + (index >= 148 && index < 156 ? 32 : byte),
    0,
  );
