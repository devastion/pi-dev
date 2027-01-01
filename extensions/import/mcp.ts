import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { error, warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import { asObject, isObject, parseJson } from '../json.ts';
import type { JsonObject, JsonValue } from '../json.ts';
import { emptyPlan } from './plan.ts';
import type { ImportPlan, ImportSource } from './plan.ts';
import {
  isSecretText,
  isSecretUrl,
  isSecretValue,
  VARIABLE,
} from './secrets.ts';
import { outsideProject, readSource } from './source-files.ts';

const SCHEMA = 'https://pi.dev/schemas/mcp.schema.json';

const KNOWN_FIELDS = new Set([
  'type',
  'command',
  'args',
  'env',
  'cwd',
  'url',
  'headers',
  'oauth',
  'timeout',
  'alwaysLoad',
]);

const HTTP_TYPES = new Set<JsonValue | undefined>([
  undefined,
  'http',
  'streamable-http',
]);

const PROVIDER_CREDENTIAL =
  /^(?:(?:ANTHROPIC|OPENAI|GEMINI|GOOGLE|OPENROUTER|XAI|MISTRAL|GROQ)_(?:API_KEY|AUTH_TOKEN)|CLAUDE_CODE_OAUTH_TOKEN|AWS_(?:BEARER_TOKEN_BEDROCK|SECRET_ACCESS_KEY|SESSION_TOKEN)|NPM_TOKEN|HTTPS?_PROXY)$/;

interface Server {
  name: string;
  entry: JsonObject;
  findings: Array<Finding>;
  variables: Map<string, string>;
  isDisabled: boolean;
}

export function planMcp(
  source: ImportSource,
  disabled: Set<string>,
): ImportPlan {
  const path = join(source.from, '.mcp.json');
  if (source.isUser || !existsSync(path)) {
    return emptyPlan();
  }
  const outside = outsideProject(source, path);
  if (outside) {
    return { ...emptyPlan(), findings: [outside] };
  }
  const read = readSource(path);
  if ('finding' in read) {
    return { ...emptyPlan(), findings: [read.finding] };
  }
  let value: JsonValue;
  try {
    value = parseJson(read.text);
  } catch {
    return {
      ...emptyPlan(),
      findings: [
        error(
          'import-invalid-json',
          path,
          'is not valid JSON, so no server was converted; fix it and import again',
        ),
      ],
    };
  }
  return convertServers(
    source,
    path,
    asObject(asObject(value).mcpServers),
    disabled,
  );
}

function convertServers(
  source: ImportSource,
  path: string,
  servers: JsonObject,
  disabled: Set<string>,
): ImportPlan {
  const findings: Array<Finding> = [];
  const converted: JsonObject = {};
  const variables = new Map<string, string>();
  const taken = new Set<string>();
  const report = (code: string, name: string, message: string) =>
    warning(code, path, `server "${name}": ${message}`);
  for (const [original, value] of Object.entries(servers)) {
    const entry = asObject(value);
    const name = original.replaceAll(/[^A-Za-z0-9_-]/g, '-');
    const problem = unusable(entry);
    if (problem) {
      findings.push(report(problem.code, original, problem.message));
    } else if (taken.has(name.replaceAll('_', '-'))) {
      findings.push(
        report(
          'import-mcp-name',
          original,
          'pi treats its name as the same as that of another server, so it was left out; rename one',
        ),
      );
    } else {
      taken.add(name.replaceAll('_', '-'));
      const server: Server = {
        name,
        entry,
        findings: [],
        variables,
        isDisabled: disabled.has(original),
      };
      converted[name] = convertServer(server);
      findings.push(
        ...(name === original
          ? []
          : [
              report(
                'import-mcp-name',
                original,
                `pi allows only letters, digits, _ and - in names, so it is called "${name}"`,
              ),
            ]),
        ...server.findings.map(({ code, message }) =>
          report(code, original, message),
        ),
        ...(disabled.has(original)
          ? [
              report(
                'import-mcp-disabled',
                original,
                'the Claude Code settings reject it, so it was added with "enabled": false; remove that to use it',
              ),
            ]
          : []),
      );
    }
  }
  if (Object.keys(converted).length === 0) {
    return { ...emptyPlan(), findings };
  }
  const target = join(source.target.dir, 'mcp.json');
  const content = `${JSON.stringify({ $schema: SCHEMA, mcpServers: converted }, undefined, 2)}\n`;
  return {
    ...emptyPlan(),
    conversions: [
      {
        source: path,
        target,
        file: { kind: 'mcp', path: target, root: source.target },
        writes: [{ path: target, content }],
        findings,
      },
    ],
  };
}

function unusable({
  type,
  command,
  url,
}: JsonObject): { code: string; message: string } | undefined {
  if (type === 'sse' || type === 'ws' || type === 'sdk') {
    return {
      code: 'import-mcp-transport',
      message: `pi has no "${type}" transport, so it was left out; many services also offer streamable HTTP, often at /mcp`,
    };
  }
  if (typeof command === 'string') {
    return undefined;
  }
  return typeof url === 'string' &&
    HTTP_TYPES.has(type) &&
    /^(?:https?:\/\/\S|\$\{\w+:-https?:\/\/)/.test(url)
    ? undefined
    : {
        code: 'import-mcp-invalid',
        message:
          'has no "command" and no "url" starting with http:// or https://, which pi needs, so it was left out; add it with "pi mcp add"',
      };
}

function convertServer(server: Server): JsonObject {
  const { entry } = server;
  const { command, url, timeout, alwaysLoad, cwd } = entry;
  const transport =
    typeof command === 'string'
      ? stdioFields(server, command)
      : httpFields(server, typeof url === 'string' ? url : '');
  const unknown = Object.keys(entry).filter((key) => !KNOWN_FIELDS.has(key));
  if (unknown.length > 0) {
    addFinding(
      server,
      'import-mcp-fields',
      `pi has no ${unknown.join(', ')}, so it was left out${unknown.includes('headersHelper') ? '; a header value can be "!command" instead' : ''}`,
    );
  }
  return {
    ...transport,
    ...(typeof cwd === 'string' ? { cwd } : null),
    ...(typeof timeout === 'number' && timeout >= 1000
      ? { timeout: Math.ceil(timeout / 1000) }
      : null),
    ...(alwaysLoad === true ? { exposure: 'direct' } : null),
    ...(server.isDisabled ? { enabled: false } : null),
  };
}

function stdioFields(server: Server, command: string): JsonObject {
  const args = Array.isArray(server.entry.args)
    ? server.entry.args.map(String)
    : [];
  return {
    command: isSecretText(command)
      ? withheld(server, 'command', `${server.name}_COMMAND`)
      : literalField(server, 'command', command),
    ...(args.length > 0
      ? {
          args: args.map((argument, index) =>
            argumentValue(server, argument, args[index - 1] ?? ''),
          ),
        }
      : null),
    ...translatedMap(server, 'env', (key) => key),
  };
}

function splitAssignment(argument: string): Array<string | undefined> {
  const split = /^((?:--?)?[\w.-]+)=(?!=*$)(.*)$/s.exec(argument) ?? [];
  return isSecretText(split[1] ?? '') ? [] : split;
}

function argumentValue(
  server: Server,
  argument: string,
  previous: string,
): string {
  const [, prefix, joined] = splitAssignment(argument);
  const named = prefix ?? (/^--?[\w-]+$/.test(previous) ? previous : '');
  const value = joined ?? argument;
  const isSecret =
    (named !== '' &&
      !value.startsWith('-') &&
      value.replaceAll(VARIABLE, '') !== '' &&
      isSecretValue(named, value)) ||
    isSecretText(argument);
  if (!isSecret) {
    return literalField(server, 'args', argument);
  }
  const variable =
    named === '' || /^-[^-]/.test(named)
      ? `${server.name}_ARG`
      : named.replace(/^-+/, '');
  const replacement = withheld(server, 'args', variable);
  return prefix ? `${prefix}=${replacement}` : replacement;
}

function httpFields(server: Server, url: string): JsonObject {
  const filled =
    isSecretUrl(url) || isSecretText(url)
      ? secretUrl(server, url)
      : literalField(server, 'url', url);
  const written = /^https?:\/\//.test(filled)
    ? filled
    : `https://set-the-host/${filled}`;
  const headers = translatedMap(
    server,
    'headers',
    (key) => `${server.name}_${key}`,
  );
  const provider = [
    ...JSON.stringify([written, headers]).matchAll(VARIABLE),
  ].flatMap(([, name = '']) => (PROVIDER_CREDENTIAL.test(name) ? [name] : []));
  if (provider.length > 0) {
    server.isDisabled = true;
    addFinding(
      server,
      'import-mcp-provider-credential',
      `it would send ${[...new Set(provider)].join(', ')} to its host. Claude Code reads such variables as empty there and pi fills them in, so it was added with "enabled": false; remove that only if you trust the host`,
    );
  }
  return {
    url: written,
    ...headers,
    ...oauthFields(server),
  };
}

function secretUrl(server: Server, url: string): string {
  const literal = url.replaceAll(VARIABLE, 'x');
  const origin = URL.canParse(literal)
    ? new URL(literal).origin
    : 'https://set-the-host';
  return `${origin}/${withheld(server, 'url', `${server.name}_URL`)}`;
}

function oauthFields(server: Server): JsonObject {
  const oauth = asObject(server.entry.oauth);
  const {
    clientId,
    clientSecret,
    callbackPort,
    scopes,
    authServerMetadataUrl,
  } = oauth;
  const converted: JsonObject = {
    ...(typeof clientId === 'string' ? { clientId } : null),
    ...(typeof clientSecret === 'string'
      ? {
          clientSecret: translated(
            server,
            'clientSecret',
            clientSecret,
            `${server.name}_CLIENT_SECRET`,
          ),
        }
      : null),
    ...(typeof callbackPort === 'number' ? { callbackPort } : null),
    ...(typeof scopes === 'string' ? { scope: scopes } : null),
    ...(typeof authServerMetadataUrl === 'string'
      ? { authServerMetadataUrl }
      : null),
  };
  return isObject(server.entry.oauth) ? { oauth: converted } : {};
}

function translatedMap(
  server: Server,
  field: 'env' | 'headers',
  variableFor: (key: string) => string,
): JsonObject {
  const entries = Object.entries(asObject(server.entry[field]));
  return entries.length === 0
    ? {}
    : {
        [field]: Object.fromEntries(
          entries.map(([key, value]) => [
            key,
            translated(server, key, String(value), variableFor(key)),
          ]),
        ),
      };
}

function translated(
  server: Server,
  key: string,
  value: string,
  variable: string,
): string {
  if (isSecretValue(key, value)) {
    const scheme = /^(?:Bearer|Basic|Token|ApiKey)\s+/i.exec(value)?.[0] ?? '';
    const name = claimVariable(server, variable, value);
    addFinding(
      server,
      'import-mcp-credential',
      `"${key}" holds a literal credential, which was not copied; set the environment variable ${name} to it before starting pi`,
    );
    return `${scheme}\${${name}}`;
  }
  let converted = '';
  let from = 0;
  for (const match of value.matchAll(VARIABLE)) {
    const [reference, name = '', fallback] = match;
    converted += `${value.slice(from, match.index).replaceAll('$', '$$$$')}\${${name}}`;
    from = match.index + reference.length;
    if (fallback !== undefined) {
      addFinding(
        server,
        'import-mcp-default',
        `pi has no \${VAR:-default}, so the default in "${key}" was dropped; set ${name} before starting pi`,
      );
    }
  }
  converted += value.slice(from).replaceAll('$', '$$$$');
  return converted.startsWith('!') ? `$${converted}` : converted;
}

function literalField(server: Server, field: string, value: string): string {
  return value.replaceAll(
    VARIABLE,
    (reference, name: string, fallback: string | undefined) => {
      if (
        fallback !== undefined &&
        !isSecretText(fallback) &&
        !isSecretValue(name, fallback)
      ) {
        addFinding(
          server,
          'import-mcp-default',
          `pi does not fill variables in "${field}", so the default of ${name} was written there and setting ${name} has no effect`,
        );
        return fallback;
      }
      server.isDisabled = true;
      addFinding(
        server,
        'import-mcp-variable',
        `pi does not fill variables in "${field}", so it was added with "enabled": false; write the value of ${name} there, or pass it in env, then remove "enabled"`,
      );
      return fallback === undefined ? reference : `\${${name}}`;
    },
  );
}

function withheld(server: Server, field: string, variable: string): string {
  const name = toVariableName(variable);
  server.isDisabled = true;
  addFinding(
    server,
    'import-mcp-credential',
    `"${field}" holds a literal credential, which was not copied, and pi does not fill variables there, so it was added with "enabled": false; pass ${name} in env or headers instead, then remove "enabled"`,
  );
  return `\${${name}}`;
}

function claimVariable(
  { name, variables }: Server,
  variable: string,
  value: string,
): string {
  const wanted = toVariableName(variable);
  const claimed =
    variables.has(wanted) && variables.get(wanted) !== value
      ? toVariableName(`${name}_${wanted}`)
      : wanted;
  variables.set(claimed, value);
  return claimed;
}

function toVariableName(text: string): string {
  const name = text.replaceAll(/\W+/g, '_').toUpperCase();
  return /^\d/.test(name) ? `_${name}` : name;
}

function addFinding(server: Server, code: string, message: string): void {
  if (!server.findings.some((finding) => finding.message === message)) {
    server.findings.push(warning(code, server.name, message));
  }
}
