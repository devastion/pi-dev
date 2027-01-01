import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding, error } from '../findings.ts';
import { lineAt } from './source-range.ts';

export interface PathMention {
  target: string;
  offset: number;
}

const LIST_MARKER = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/;

export function prose(source: string): string {
  let fence = '';
  const isIndentedCode = indentedCodeReader();
  return source
    .replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---/, blank)
    .split('\n')
    .map((line) => {
      const [, marker = '', rest = ''] =
        /^[ \t>]*(`{3,}|~{3,})(.*)$/s.exec(line) ?? [];
      if (fence) {
        const isClosing = marker.startsWith(fence) && !rest.trim();
        fence = isClosing ? '' : fence;
        return blank(line);
      }
      if (isIndentedCode(line)) {
        return blank(line);
      }
      if (marker && !(marker.startsWith('`') && rest.includes('`'))) {
        fence = marker;
        return blank(line);
      }
      return line;
    })
    .join('\n')
    .replaceAll(/<!--[\s\S]*?-->/g, blank);
}

function indentedCodeReader(): (line: string) => boolean {
  const listColumns: Array<number> = [];
  let canOpen = true;
  let isCode = false;
  return (line) => {
    if (!line.trim()) {
      canOpen = true;
      return false;
    }
    const indent = columns(/^[ \t]*/.exec(line)?.[0] ?? '');
    const marker = LIST_MARKER.exec(line)?.[0];
    if (canOpen || marker) {
      while ((listColumns.at(-1) ?? 0) > indent) {
        listColumns.pop();
      }
    }
    const isListItem = marker !== undefined && listColumns.length > 0;
    isCode =
      indent >= (listColumns.at(-1) ?? 0) + 4 &&
      (isCode || (canOpen && !isListItem));
    if (!isCode && marker) {
      listColumns.push(columns(marker));
    }
    canOpen = /^ {0,3}#{1,6}(?:\s|$)/.test(line);
    return isCode;
  };
}

const columns = (text: string): number => text.replaceAll('\t', '    ').length;

export function markdownLinks(text: string): Array<PathMention> {
  const withoutCode = text.replaceAll(
    /(?<!`)(`+)(?!`)[^\n]*?(?<!`)\1(?!`)/g,
    blank,
  );
  const links = withoutCode.matchAll(
    /(?:\]\(\s*|^ {0,3}\[[^\]^\n]+\]:[ \t]+)([^()\s]+)(?=\s+["'][^\n]*?["']\s*\)|\s*\)|\s*$)/gm,
  );
  return [...links].flatMap((match) => {
    const [, link = ''] = match;
    const target = decode(link.replace(/[#?].*$/, ''));
    return isRelativePath(target) ? [{ target, offset: match.index }] : [];
  });
}

export function brokenLinks(
  path: string,
  source: string,
  mentions: Array<PathMention>,
  bases: Array<string>,
  report: typeof error,
): Array<Finding> {
  return mentions.flatMap(({ target, offset }) =>
    bases.some((base) => existsSync(join(base, target)))
      ? []
      : [
          report(
            'broken-link',
            path,
            `links to missing file ${target}, so the model cannot read it; fix the path or add the file`,
            { line: lineAt(source, offset) },
          ),
        ],
  );
}

export function isPlaceholder(target: string): boolean {
  return /[<>{}[\]*$|…]|\.\.\.|(?:^|\/)path\/to\//.test(target);
}

function isRelativePath(target: string): boolean {
  return (
    !/^(?:[a-z][\w+.-]*:|[/~]|www\.)/i.test(target) &&
    !isPlaceholder(target) &&
    /\/$|\.[a-z][a-z0-9]{0,7}$|^(?:\.\/)?(?:references|scripts|assets)\//i.test(
      target,
    )
  );
}

function decode(target: string): string {
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
}

function blank(text: string): string {
  return text.replaceAll(/[^\n]/g, ' ');
}
