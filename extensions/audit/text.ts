import { stripVTControlCharacters } from 'node:util';

const VALUE_CHARACTERS = 120;

export const redactCredentials = (text: string): string =>
  text.replaceAll(/([a-z][a-z0-9+.-]*:\/\/)[^/\s'"]*@/gi, '$1***@');

export function clean(text: string, most = VALUE_CHARACTERS): string {
  const plain = redactCredentials(
    stripVTControlCharacters(text).replaceAll(
      /[\p{Cc}\p{Cf}\u2028\u2029]+/gu,
      ' ',
    ),
  );
  return plain.length > most ? `${plain.slice(0, most)}…` : plain;
}
