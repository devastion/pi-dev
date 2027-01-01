import { literalCredentials } from './checks/credentials.ts';
import { findMember, jsonPositions } from './checks/json-positions.ts';
import type { JsonNode } from './checks/json-positions.ts';
import { UsageError } from './commands.ts';
import { asObject, isObject, parseJson } from './json.ts';
import type { JsonValue } from './json.ts';

export type McpServer =
  | { command: string; args?: Array<string> }
  | { url: string; headers?: { Authorization: string } };

export function parseMcpServer(
  [command, ...args]: Array<string>,
  url: string | undefined,
  bearerTokenEnvVar: string | undefined,
): McpServer {
  if ((url === undefined) === (command === undefined)) {
    throw new UsageError(
      'new mcp needs either -- <command> [args...] or --url <url>',
    );
  }
  if (url === undefined && bearerTokenEnvVar !== undefined) {
    throw new UsageError('--bearer-token-env-var only applies with --url');
  }
  const server =
    url === undefined
      ? { command: command ?? '', ...(args.length > 0 ? { args } : null) }
      : httpServer(url, bearerTokenEnvVar);
  const [problem] = literalCredentials(server);
  if (problem) {
    throw new UsageError(`Nothing was added: ${problem}`);
  }
  return server;
}

export function withMcpServer(
  source: string | undefined,
  path: string,
  name: string,
  server: McpServer,
): string {
  if (source === undefined) {
    return `${JSON.stringify({ mcpServers: { [name]: server } }, undefined, 2)}\n`;
  }
  const { mcpServers } = parseConfig(source, path);
  const taken = Object.keys(asObject(mcpServers)).find(
    (other) => asPiName(other) === asPiName(name),
  );
  if (taken !== undefined) {
    throw new UsageError(
      `${path} already has the server "${taken}"${taken === name ? '' : ', which pi treats as the same name'}. Choose another name, or remove it first with "pi mcp remove"`,
    );
  }
  const root = jsonPositions(source);
  const list = findMember(root, '/mcpServers')?.member.value;
  return list
    ? withMember(source, list, name, server)
    : withMember(source, root, 'mcpServers', { [name]: server });
}

function httpServer(
  url: string,
  bearerTokenEnvVar: string | undefined,
): McpServer {
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  if (parsed?.protocol !== 'https:' && parsed?.protocol !== 'http:') {
    throw new UsageError('--url needs an http or https URL');
  }
  if (parsed.username || parsed.password) {
    throw new UsageError(
      'Nothing was added: the url holds a literal credential; send it with --bearer-token-env-var',
    );
  }
  if (bearerTokenEnvVar === undefined) {
    return { url };
  }
  const isVariableName =
    /^[A-Z_][A-Z0-9_]*$/.test(bearerTokenEnvVar) &&
    literalCredentials({ env: { VALUE: bearerTokenEnvVar } }).length === 0;
  if (!isVariableName) {
    throw new UsageError(
      '--bearer-token-env-var needs the name of an environment variable in capitals, such as DOCS_TOKEN, never the token itself',
    );
  }
  return {
    url,
    headers: { Authorization: `Bearer \${${bearerTokenEnvVar}}` },
  };
}

function parseConfig(source: string, path: string): { mcpServers?: JsonValue } {
  let config: JsonValue;
  try {
    config = parseJson(source);
  } catch {
    throw new UsageError(`${path} is not valid JSON, so fix it first`);
  }
  if (
    !isObject(config) ||
    (config.mcpServers !== undefined && !isObject(config.mcpServers))
  ) {
    throw new UsageError(
      `${path} is not an object with an "mcpServers" object, so fix it first`,
    );
  }
  return config;
}

const asPiName = (name: string): string => name.replaceAll('-', '_');

function withMember(
  source: string,
  { start, end, members }: JsonNode,
  name: string,
  value: object,
): string {
  const lineEnd = source.includes('\r\n') ? '\r\n' : '\n';
  const unit = /^([ \t]+)\S/m.exec(source)?.[1] ?? '  ';
  const multiline = (indent: string): string =>
    `${JSON.stringify(name)}: ${JSON.stringify(value, undefined, unit).replaceAll('\n', lineEnd + indent)}`;
  const insert = (from: number, to: number, text: string): string =>
    source.slice(0, from) + text + source.slice(to);
  const last = members.at(-1);
  if (!last) {
    const lineStart = source.lastIndexOf('\n', start) + 1;
    const closing = /^[ \t]*/.exec(source.slice(lineStart))?.[0] ?? '';
    const indent = closing + unit;
    return insert(
      start + 1,
      end - 1,
      `${lineEnd}${indent}${multiline(indent)}${lineEnd}${closing}`,
    );
  }
  const before = /\s*$/.exec(source.slice(0, last.keyStart))?.[0] ?? '';
  const indent = before.slice(before.lastIndexOf('\n') + 1);
  return insert(
    last.value.end,
    last.value.end,
    before.includes('\n')
      ? `,${lineEnd}${indent}${multiline(indent)}`
      : `, ${JSON.stringify(name)}: ${JSON.stringify(value)}`,
  );
}
