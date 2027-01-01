import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

export interface TarEntry {
  name: string;
  content?: string | Buffer;
  type?: keyof typeof TYPE_FLAGS;
  target?: string;
  mode?: number;
}

const TYPE_FLAGS = {
  file: '0',
  hardlink: '1',
  symlink: '2',
  fifo: '6',
  directory: '5',
  pax: 'x',
  globalPax: 'g',
  longName: 'L',
};
const BLOCK = 512;
export const TAR_END = Buffer.alloc(2 * BLOCK);

export function withChecksum(header: Buffer): Buffer {
  header.write('        ', 148);
  const sum = header
    .subarray(0, BLOCK)
    .reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return header;
}

export function paxRecord(key: string, value: string): string {
  const rest = ` ${key}=${value}\n`;
  let length = Buffer.byteLength(rest);
  while (length !== Buffer.byteLength(`${String(length)}${rest}`)) {
    length = Buffer.byteLength(`${String(length)}${rest}`);
  }
  return `${String(length)}${rest}`;
}

export function tarBytes(entries: Array<TarEntry>): Buffer {
  const blocks = entries.flatMap(
    ({ name, content = '', type = 'file', target = '', mode = 0o644 }) => {
      const data = Buffer.from(content);
      const header = Buffer.alloc(BLOCK);
      header.write(name, 0);
      header.write(`${mode.toString(8).padStart(7, '0')}\0`, 100);
      header.write('0000000\0', 108);
      header.write('0000000\0', 116);
      header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
      header.write('00000000000\0', 136);
      header.write(TYPE_FLAGS[type], 156);
      header.write(target, 157);
      header.write('ustar\u000000', 257);
      withChecksum(header);
      const body = Buffer.alloc(Math.ceil(data.length / BLOCK) * BLOCK);
      data.copy(body);
      return [header, body];
    },
  );
  return Buffer.concat([...blocks, TAR_END]);
}

export function writeTarArchive(
  path: string,
  entries: Array<TarEntry>,
): string {
  writeFileSync(path, gzipSync(tarBytes(entries)));
  return path;
}
