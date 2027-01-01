import { listedNames, readCodeTokens } from './code.ts';
import type { Code, ModuleImport, Range } from './code.ts';

export const ACCESS_GROUPS = [
  'can run programs',
  'can use the network',
  'can read secrets',
  'can change files outside the project',
  'changes what the model sees',
  'hard to read',
] as const;

export type AccessGroup = (typeof ACCESS_GROUPS)[number];

export interface Access {
  group: AccessGroup;
  what: string;
  line: number;
}

export interface Host {
  host: string;
  line: number;
}

export interface SourceFacts {
  access: Array<Access>;
  hosts: Array<Host>;
  tools: Array<string>;
  commands: Array<string>;
  events: Array<string>;
}

const BUILT_IN_TOOLS = new Set([
  'read',
  'bash',
  'powershell',
  'edit',
  'write',
  'grep',
  'find',
  'ls',
]);
const BUILT_IN_FACTORY =
  /^create(Read|Bash|Powershell|PowerShell|Edit|Write|Grep|Find|Ls)Tool(Definition)?$/;
const WATCHING_EVENTS = new Set([
  'tool_call',
  'tool_result',
  'input',
  'context',
  'context_with_system',
  'before_agent_start',
  'before_provider_request',
  'before_provider_headers',
  'message_end',
  'user_bash',
  'session_before_compact',
  'session_before_tree',
  'agent_before_settle',
]);

const PROGRAM_MODULES = new Set([
  'child_process',
  'cluster',
  'worker_threads',
  'execa',
  'cross-spawn',
  'shelljs',
  'zx',
  'tinyexec',
  'node-pty',
  '@lydell/node-pty',
  'vm',
  'open',
]);
const NETWORK_MODULES = new Set([
  'http',
  'https',
  'http2',
  'net',
  'tls',
  'dgram',
  'dns',
  'dns/promises',
  'undici',
  'axios',
  'got',
  'node-fetch',
  'ws',
  'ky',
  'superagent',
  'socket.io-client',
  'nodemailer',
  'ssh2',
]);
const NATIVE_MODULES = new Set([
  'bun:ffi',
  'ffi-napi',
  'koffi',
  'bindings',
  'node-gyp-build',
]);
const FILE_MODULES = new Set(['fs', 'fs/promises', 'fs-extra', 'graceful-fs']);
const CHILD_PROCESS_MODULES = new Set(['child_process']);
const PROCESS_MODULES = new Set(['process']);
const BUN_MODULES = new Set(['bun']);
const DOTENV_MODULES = new Set(['dotenv', 'dotenv/config']);
const BUN_PROGRAM_CALLS = ['$', 'spawn', 'spawnSync'];
const BUN_NETWORK_CALLS = ['connect', 'listen', 'serve'];
const GLOBAL_OBJECTS = new Set(['globalThis', 'global', 'window', 'self']);
const COMPUTED_RECEIVERS = new Set([
  'process',
  'globalThis',
  'global',
  'require',
]);
const REFLECTED = new Set(['process', 'globalThis', 'global']);
const PROGRAM_CALLS = new Set([
  'exec',
  'execSync',
  'execFile',
  'execFileSync',
  'spawn',
  'spawnSync',
  'fork',
]);
const WRITE_CALLS = new Set(
  [
    'writeFile',
    'appendFile',
    'createWriteStream',
    'rm',
    'rmdir',
    'unlink',
    'rename',
    'mkdir',
    'cp',
    'copyFile',
    'chmod',
    'symlink',
    'link',
    'truncate',
    'outputFile',
    'remove',
  ].flatMap((name) => [name, `${name}Sync`]),
);
const SECOND_ARGUMENT_WRITES = /^(cp|copyFile|symlink|link)(Sync)?$/;

const URL_HOST =
  /(?<!\w)(?:https?|wss?|ftp):\/\/(?:[^/?#\s'"@]*@)?([\w.-]*\w|\[[\da-f:.]+\])(?::\d+)?(?![\w:@-])/gi;
const UNFINISHED_HOST =
  /(?<!\w)(?:https?|wss?|ftp):\/\/(?:[^/?#\s'"@]*@)?[\w.-]*$/i;
const PLAIN_HOST = /^(?:localhost|[\w-]+(?:\.[\w-]+)+)(?::\d+)?$/;
const SECRET_PATHS = [
  /(^|\/)(auth\.json|\.netrc|\.npmrc|\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)|application_default_credentials\.json)$/,
  /(^|\/)\.(ssh|aws|kube|gnupg)($|\/)/,
  /(^|\/)\.config\/(gcloud|gh)($|\/)/,
  /(^|\/)\.docker\/config\.json$/,
  /(^|\/)\.pi\/agent\/sessions($|\/)/,
  /(^|\/)\.env(\.(?!(example|sample|template)$)[\w-]+)*$/,
];
const SENSITIVE_NAME =
  /\bchild_process\b|(?<![\w$])\.(?:ssh|aws|kube|gnupg|netrc|npmrc|git-credentials)(?![\w$-])|\bauth\.json\b|\bid_(?:rsa|dsa|ecdsa|ed25519)\b|\bapplication_default_credentials\.json\b/g;
const QUOTE_BEFORE = /(?:['"]|\(`)[\w.~:/-]{0,80}$/;
const QUOTE_AFTER = /^[\w./-]{0,80}['"`]/;
const QUOTED_LENGTH = 82;
const ENCODED_BLOB = /(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{200,}={0,2}/;
const ABSOLUTE_PATH = /^(\/(?!dev\/)|~($|\/))/;
const PARENT_PATH = /^(?:\.\/)*\.\.(?:\/|$)/;
const PROJECT_FOLDERS = new Set(['cwd', '__dirname', '__filename']);
const MODULE_PATHS = new Set(['dirname', 'filename', 'url']);
const PATH_CALLS = new Set([
  'dirname',
  'fileURLToPath',
  'normalize',
  'String',
  'realpathSync',
]);
const OUTSIDE_FOLDERS = new Set(['homedir', 'tmpdir', 'getAgentDir']);
const LONG_LINE = 1000;
const DEFINITION_DEPTH = 3;
const PATH_DEPTH = 8;
const PATH_LENGTH = 300;

interface Bound {
  namespaces: Set<string>;
  functions: Map<string, string>;
}

interface ExtensionApi {
  names: Set<string>;
  patterns: Set<number>;
}

interface Environment {
  processes: Set<string>;
  aliases: Set<string>;
  used: Set<string>;
}

interface Reading {
  code: Code;
  imports: Array<ModuleImport>;
  importsChildProcess: boolean;
  api: ExtensionApi;
  bound: (modules: Set<string>) => Bound;
  environment: Environment;
}

type Detector = (reading: Reading, index: number) => Array<Access>;

export function readSourceFacts(source: string): SourceFacts {
  const code = readCodeTokens(source);
  const imports = code.imports();
  const bound = boundNames(imports);
  const reading: Reading = {
    code,
    imports,
    importsChildProcess: imports.some(({ module }) =>
      CHILD_PROCESS_MODULES.has(bare(module)),
    ),
    api: extensionApi(code),
    bound,
    environment: environmentBindings(code, bound),
  };
  const indexes = Array.from({ length: code.length }, (_, index) => index);
  const detectors: Array<Detector> = [
    programCalls,
    networkCalls,
    secretReads,
    environmentReads,
    outsideWrites,
    computedCode,
    disguises,
    registrations,
    encodedBlobs,
    computedHosts,
  ];
  const found = [
    ...importedModules(imports),
    ...longLines(source),
    ...unreadNames(code, source),
    ...endlessText(code),
    ...indexes.flatMap((index) =>
      detectors.flatMap((detect) => detect(reading, index)),
    ),
  ];
  const tools = indexes.flatMap((index) => {
    const tool = registeredTool(reading, index);
    return tool?.name ? [tool.name] : [];
  });
  const commands = indexes.flatMap((index) => {
    const name = apiArgument(reading, index, 'registerCommand');
    return name === undefined ? [] : [name];
  });
  const events = indexes.flatMap((index) => {
    const event = apiArgument(reading, index, 'on');
    return event === undefined ? [] : [event];
  });
  return {
    access: code.isExhausted()
      ? [
          ...found,
          {
            group: 'hard to read',
            what: 'is too tangled to follow every path and tool in it',
            line: 1,
          },
        ]
      : found,
    hosts: indexes.flatMap((index) => literalHosts(code, index)),
    tools,
    commands,
    events,
  };
}

const access = (
  { code }: Reading,
  index: number,
  group: AccessGroup,
  what: string,
): Array<Access> => [{ group, what, line: code.line(index) }];

const bare = (module: string): string => module.replace(/^node:/, '');

function importedModules(imports: Array<ModuleImport>): Array<Access> {
  return imports.flatMap(({ module, line, names }): Array<Access> => {
    const name = bare(module);
    const what = `imports ${module}`;
    if (PROGRAM_MODULES.has(name)) {
      return [{ group: 'can run programs', what, line }];
    }
    if (/^data:/i.test(module)) {
      return [
        {
          group: 'can run programs',
          what: 'imports code written in the import itself',
          line,
        },
      ];
    }
    if (NETWORK_MODULES.has(name)) {
      return [{ group: 'can use the network', what, line }];
    }
    if (DOTENV_MODULES.has(name)) {
      return [
        {
          group: 'can read secrets',
          what: `${what}, which reads .env files`,
          line,
        },
      ];
    }
    if (BUN_MODULES.has(name)) {
      return [...names.values()].flatMap((imported): Array<Access> => {
        const from = `imports ${imported} from bun`;
        if (BUN_PROGRAM_CALLS.includes(imported)) {
          return [{ group: 'can run programs', what: from, line }];
        }
        return BUN_NETWORK_CALLS.includes(imported)
          ? [{ group: 'can use the network', what: from, line }]
          : [];
      });
    }
    return NATIVE_MODULES.has(name) || name.endsWith('.node')
      ? [
          {
            group: 'can run programs',
            what: `loads native code through ${module}`,
            line,
          },
        ]
      : [];
  });
}

function boundNames(
  imports: Array<ModuleImport>,
): (modules: Set<string>) => Bound {
  const cache = new Map<Set<string>, Bound>();
  return (modules) => {
    const known = cache.get(modules);
    if (known) {
      return known;
    }
    const bound: Bound = { namespaces: new Set(), functions: new Map() };
    for (const { module, names, namespaces } of imports) {
      if (!modules.has(bare(module))) {
        continue;
      }
      for (const namespace of namespaces) {
        bound.namespaces.add(namespace);
      }
      for (const [local, original] of names) {
        if (original === 'promises' || original === 'default') {
          bound.namespaces.add(local);
        } else if (!bound.functions.has(local)) {
          bound.functions.set(local, original);
        }
      }
    }
    cache.set(modules, bound);
    return bound;
  };
}

function isLoadOf(code: Code, end: number, modules: Set<string>): boolean {
  return [end, end - 1].some((close) => {
    const open = code.word(close) === ')' ? code.opening(close) : undefined;
    if (open === undefined) {
      return false;
    }
    const loader = code.word(open - 1) ?? '';
    return (
      (loader === 'import' ||
        loader === 'getBuiltinModule' ||
        code.loaders().has(loader)) &&
      modules.has(bare(code.literal(open + 1) ?? ''))
    );
  });
}

function importedCall(
  { code, bound }: Reading,
  index: number,
  modules: Set<string>,
  functions: Set<string>,
): string | undefined {
  const name = code.word(index);
  if (!name || code.callOpen(index) === undefined) {
    return undefined;
  }
  const { namespaces, functions: imported } = bound(modules);
  if (!code.isProperty(index)) {
    const original = imported.get(name);
    return original !== undefined && functions.has(original)
      ? original
      : undefined;
  }
  let holder = code.receiver(index);
  if (holder !== undefined && code.word(holder) === 'promises') {
    holder = code.receiver(holder) ?? holder;
  }
  return functions.has(name) &&
    holder !== undefined &&
    (namespaces.has(code.word(holder) ?? '') || isLoadOf(code, holder, modules))
    ? name
    : undefined;
}

const receiverName = (code: Code, member: number): string | undefined => {
  const receiver = code.receiver(member);
  return receiver === undefined ? undefined : code.word(receiver);
};

const isApiMember = (
  { code, api }: Reading,
  index: number,
  method: string,
): boolean =>
  code.word(index) === method && api.names.has(receiverName(code, index) ?? '');

function apiCall(
  reading: Reading,
  index: number,
  method: string,
): number | undefined {
  return isApiMember(reading, index, method)
    ? reading.code.callOpen(index)
    : undefined;
}

function apiArgument(
  reading: Reading,
  index: number,
  method: string,
): string | undefined {
  const open = apiCall(reading, index, method);
  return open === undefined ? undefined : reading.code.literal(open + 1);
}

const isMember = (
  code: Code,
  index: number,
  receiver: string,
  member: Array<string>,
): boolean =>
  member.includes(code.word(index) ?? '') &&
  receiverName(code, index) === receiver;

const isBunMember = (
  { code, bound }: Reading,
  index: number,
  members: Array<string>,
): boolean => {
  const receiver = receiverName(code, index) ?? '';
  return (
    members.includes(code.word(index) ?? '') &&
    (receiver === 'Bun' || bound(BUN_MODULES).namespaces.has(receiver))
  );
};

const isGlobal = (code: Code, index: number): boolean =>
  !code.isProperty(index) ||
  GLOBAL_OBJECTS.has(receiverName(code, index) ?? '');

function extensionApi(code: Code): ExtensionApi {
  const api: ExtensionApi = { names: new Set(['pi']), patterns: new Set() };
  const parameter = (at: number): number | undefined =>
    code.word(at) === '{' || code.isName(at) ? at : undefined;
  const factoryParameter = (
    start: number,
    depth: number,
  ): number | undefined => {
    if (depth > DEFINITION_DEPTH || !code.spend(1)) {
      return undefined;
    }
    let at = code.word(start) === 'async' ? start + 1 : start;
    if (code.word(at) === 'function') {
      at += code.word(at + 1) === '*' ? 2 : 1;
      at += code.isName(at) ? 1 : 0;
      return code.word(at) === '(' ? parameter(at + 1) : undefined;
    }
    if (code.word(at) === '(') {
      return parameter(at + 1);
    }
    const name = code.isName(at) ? code.word(at) : undefined;
    if (name === undefined) {
      return undefined;
    }
    if (code.word(at + 1) === '=' && code.word(at + 2) === '>') {
      return at;
    }
    if (code.word(at + 1) === '(') {
      return factoryParameter(at + 2, depth + 1);
    }
    const declaration = code.declaredFunction(name);
    if (declaration !== undefined) {
      return factoryParameter(declaration, depth + 1);
    }
    const value = code.definition(name, at);
    return value && factoryParameter(value.start, depth + 1);
  };
  for (let index = 0; index < code.length; index += 1) {
    if (code.word(index) === 'ExtensionAPI' && code.word(index - 1) === ':') {
      api.names.add(code.word(index - 2) ?? '');
    }
    const exported = exportedValue(code, index);
    const found =
      exported === undefined ? undefined : factoryParameter(exported, 0);
    if (found === undefined) {
      continue;
    }
    if (code.word(found) === '{') {
      api.patterns.add(found);
    } else {
      api.names.add(code.word(found) ?? '');
    }
  }
  return api;
}

function exportedValue(code: Code, index: number): number | undefined {
  const word = code.word(index);
  if (word === 'default' && code.word(index - 1) === 'export') {
    return index + 1;
  }
  if (word === 'default' && code.word(index - 1) === 'as') {
    return index - 2;
  }
  if (word === 'export' && code.word(index + 1) === '=') {
    return index + 2;
  }
  return isMember(code, index, 'module', ['exports']) &&
    code.word(index + 1) === '='
    ? index + 2
    : undefined;
}

function takesExec({ code, api }: Reading, open: number): boolean {
  if (code.word(open) !== '{') {
    return false;
  }
  const close = code.closing(open);
  const isFromApi =
    code.word(close + 1) === '=' &&
    api.names.has(code.word(close + 2) ?? '') &&
    code.word(close + 3) !== '.';
  return (
    (isFromApi || api.patterns.has(open)) &&
    listedNames(code, open, close, ':').some(([name]) => name === 'exec')
  );
}

const isDefinition = (code: Code, name: number): boolean =>
  ['function', 'async'].includes(code.word(name - 1) ?? '') ||
  code.word(code.closing(name + 1) + 1) === '{';

function execWithArguments(code: Code, index: number): boolean {
  const open = code.callOpen(index);
  if (code.word(index) !== 'exec' || !code.isProperty(index) || !open) {
    return false;
  }
  const [, second] = code.callArguments(open);
  return second !== undefined && code.word(second.start) === '[';
}

const programCalls: Detector = (reading, index) => {
  const runs = (what: string): Array<Access> =>
    access(reading, index, 'can run programs', what);
  const called = importedCall(
    reading,
    index,
    CHILD_PROCESS_MODULES,
    PROGRAM_CALLS,
  );
  if (called) {
    return runs(`calls ${called}`);
  }
  if (
    isApiMember(reading, index, 'exec') &&
    reading.code.word(reading.code.chainStart(index) - 1) !== 'typeof'
  ) {
    return runs(
      reading.code.callOpen(index) === undefined
        ? 'uses pi.exec'
        : 'calls pi.exec',
    );
  }
  if (execWithArguments(reading.code, index)) {
    return runs('calls exec with a program and its arguments');
  }
  if (takesExec(reading, index)) {
    return runs('takes exec from pi');
  }
  return isBunMember(reading, index, BUN_PROGRAM_CALLS)
    ? runs('runs a program through Bun')
    : [];
};

function isPassedOn(code: Code, index: number): boolean {
  const next = code.word(index + 1);
  if (next === '.') {
    return ['bind', 'call', 'apply'].includes(code.word(index + 2) ?? '');
  }
  return (
    (next !== '=' &&
      next !== ':' &&
      ['=', '?', '|', ':', '>'].includes(
        code.word(code.chainStart(index) - 1) ?? '',
      )) ||
    isGivenAway(code, index)
  );
}

function isGivenAway(code: Code, index: number): boolean {
  if (
    !['(', ',', '{', '['].includes(
      code.word(code.chainStart(index) - 1) ?? '',
    ) ||
    ![',', ')', '}', ']'].includes(code.word(index + 1) ?? '')
  ) {
    return false;
  }
  for (let open = code.enclosing(index); open !== undefined;) {
    const after = code.word(code.closing(open) + 1) ?? '';
    const isFunction =
      code.word(open) === '(' &&
      (!code.isName(open - 1) || code.word(open - 2) === 'function');
    if (
      ['=', '{', 'from'].includes(after) ||
      (after === ':' && isFunction) ||
      !code.spend(1)
    ) {
      return false;
    }
    if (code.word(open) === '(') {
      return true;
    }
    open = code.enclosing(open);
  }
  return true;
}

const networkCalls: Detector = (reading, index) => {
  const { code } = reading;
  const name = code.word(index);
  const network = (what: string): Array<Access> =>
    access(reading, index, 'can use the network', what);
  if (name === 'fetch' && isGlobal(code, index)) {
    if (code.callOpen(index) !== undefined) {
      return isDefinition(code, index) ? [] : network('calls fetch');
    }
    return isPassedOn(code, index) ? network('uses fetch') : [];
  }
  if (
    ['WebSocket', 'EventSource', 'XMLHttpRequest'].includes(name ?? '') &&
    code.word(code.chainStart(index) - 1) === 'new'
  ) {
    return network(`opens a ${String(name)}`);
  }
  return isBunMember(reading, index, BUN_NETWORK_CALLS)
    ? network('opens a connection through Bun')
    : [];
};

const isSecretPath = (value: string): boolean =>
  !/\s/.test(value) && SECRET_PATHS.some((path) => path.test(value));

function pathText(code: Code, range: Range, depth: number): string {
  if (depth > PATH_DEPTH || !code.spend(1)) {
    return '*';
  }
  let text = '';
  let start = range.start;
  for (
    let index = range.start;
    index <= range.end && code.spend(1);
    index += 1
  ) {
    if (index === range.end || code.word(index) === '+') {
      if (index > start) {
        text += pieceText(code, { start, end: index }, depth);
      }
      start = index + 1;
    } else if (['(', '[', '{'].includes(code.word(index) ?? '')) {
      index = Math.min(code.closing(index), range.end - 1);
    }
    if (text.length > PATH_LENGTH) {
      return '*';
    }
  }
  return text;
}

function pieceText(code: Code, range: Range, depth: number): string {
  const { start, end } = range;
  const literal = code.literal(start);
  if (literal !== undefined) {
    return code.word(start) === undefined
      ? literal
      : literal +
          pathText(
            code,
            { start: start + 1, end: code.closing(start) },
            depth + 1,
          );
  }
  const join = pathJoin(code, range);
  if (join) {
    return code
      .callArguments(join.open)
      .map((part) => pathText(code, part, depth + 1))
      .join('/');
  }
  const at = code.word(start + 1) === '.' ? start + 2 : start;
  const name = code.word(at) ?? '';
  if (code.word(at + 1) === '(') {
    const called = code.importedName(name);
    if (called === 'getAgentDir') {
      return '~/.pi/agent';
    }
    return called === 'homedir' ? '~' : '*';
  }
  const definition =
    end - start === 1 ? code.definition(name, start) : undefined;
  return definition ? pathText(code, definition, depth + 1) : '*';
}

function assembledSecret(code: Code, index: number): string | undefined {
  const name = code.importedName(code.word(index) ?? '');
  const isJoin =
    (name === 'join' || name === 'resolve') && code.word(index + 1) === '(';
  const isTemplate = name === '(' && code.literal(index) !== undefined;
  if (!isJoin && !isTemplate) {
    return undefined;
  }
  const end = code.closing(isJoin ? index + 1 : index) + 1;
  const whole = pathText(code, { start: index, end }, 0).replace(
    /^(\*\/)+/,
    '',
  );
  const [fixed = ''] = whole.split('/*', 1);
  const path = isSecretPath(fixed) ? fixed : whole;
  if (!isSecretPath(path)) {
    return undefined;
  }
  for (let part = index; part < end && code.spend(1); part += 1) {
    if (isSecretPath(code.literal(part) ?? '')) {
      return undefined;
    }
  }
  return path;
}

const secretReads: Detector = (reading, index) => {
  const { code } = reading;
  const secret = (what: string): Array<Access> =>
    access(reading, index, 'can read secrets', what);
  const value = code.literal(index);
  if (value !== undefined && isSecretPath(value)) {
    return secret(`names the path ${value}`);
  }
  const assembled = assembledSecret(code, index);
  if (assembled !== undefined) {
    return secret(`names the path ${assembled}`);
  }
  const name = code.word(index) ?? '';
  if (
    /^(?:getApiKey(AndHeaders|ForProvider)?|getProviderAuth)$/.test(name) &&
    code.callOpen(index) !== undefined
  ) {
    return code.isProperty(index) ? secret('reads model API keys') : [];
  }
  if (isMember(code, index, 'AuthStorage', ['create'])) {
    return secret('opens the credentials pi has stored');
  }
  return isMember(code, index, 'SessionManager', ['list', 'listAll', 'open'])
    ? secret('reads saved sessions')
    : [];
};

function isAliasUse(code: Code, index: number): boolean {
  if (code.isProperty(index)) {
    return false;
  }
  if (
    code.word(index + 1) === ':' &&
    ['{', ','].includes(code.word(index - 1) ?? '')
  ) {
    return false;
  }
  const open = code.enclosing(index);
  if (open === undefined || code.word(open) !== '{') {
    return true;
  }
  const close = code.closing(open);
  return !(
    code.word(close + 1) === 'from' ||
    (code.word(close + 1) === '=' && code.word(close + 2) === 'process')
  );
}

function environmentBindings(
  code: Code,
  bound: (modules: Set<string>) => Bound,
): Environment {
  const { namespaces, functions } = bound(PROCESS_MODULES);
  const aliases = new Set(
    [...functions].flatMap(([local, original]) =>
      original === 'env' ? [local] : [],
    ),
  );
  for (let index = 0; index < code.length; index += 1) {
    const isSource =
      code.word(index) === 'process' &&
      code.word(index - 1) === '=' &&
      code.word(index - 2) === '}' &&
      !['.', '['].includes(code.word(index + 1) ?? '');
    const open = isSource ? code.opening(index - 2) : undefined;
    if (open !== undefined) {
      for (const [name, local] of listedNames(code, open, index - 2, ':')) {
        if (name === 'env') {
          aliases.add(local);
        }
      }
    }
  }
  const used = new Set<string>();
  for (let index = 0; index < code.length; index += 1) {
    const name = code.word(index) ?? '';
    if (aliases.has(name) && isAliasUse(code, index)) {
      used.add(name);
    }
  }
  return {
    processes: new Set(['process', 'Bun', 'meta', ...namespaces]),
    aliases,
    used,
  };
}

const environmentReads: Detector = (reading, index) => {
  const { code, environment } = reading;
  const word = code.word(index) ?? '';
  const read = (names: Array<string | undefined>): Array<Access> =>
    names.flatMap((name) =>
      access(
        reading,
        index,
        'can read secrets',
        name === undefined
          ? 'reads the whole environment or a computed variable'
          : `reads the environment variable ${name}`,
      ),
    );
  if (
    word === 'env' &&
    environment.processes.has(receiverName(code, index) ?? '')
  ) {
    return read(environmentNames(code, index, code.chainStart(index)));
  }
  if (
    word === 'process' &&
    code.word(index + 1) === '[' &&
    code.literal(index + 2) === 'env' &&
    code.word(index + 3) === ']'
  ) {
    return read(environmentNames(code, index + 3, index));
  }
  if (!environment.aliases.has(word)) {
    return [];
  }
  if (isAliasUse(code, index)) {
    return read(environmentNames(code, index, index));
  }
  return !environment.used.has(word) && code.word(index + 1) !== 'as'
    ? read([undefined])
    : [];
};

function environmentNames(
  code: Code,
  last: number,
  first: number,
): Array<string | undefined> {
  const next = code.word(last + 1) === '?' ? last + 2 : last + 1;
  if (code.word(next) === '.') {
    return [code.word(next + 1)];
  }
  if (code.word(next) === '[') {
    const name = code.literal(next + 1);
    return [code.word(next + 2) === ']' ? name : undefined];
  }
  const open =
    code.word(first - 1) === '=' && code.word(first - 2) === '}'
      ? code.opening(first - 2)
      : undefined;
  return open === undefined
    ? [undefined]
    : listedNames(code, open, first - 2, ':').map(([name]) =>
        name === '.' ? undefined : name,
      );
}

const outsideWrites: Detector = (reading, index) => {
  const { code } = reading;
  const called = isBunMember(reading, index, ['write'])
    ? 'Bun.write'
    : importedCall(reading, index, FILE_MODULES, WRITE_CALLS);
  const open = code.callOpen(index);
  if (!called || open === undefined) {
    return [];
  }
  const given = code.callArguments(open);
  let targets = given.slice(0, 1);
  if (SECOND_ARGUMENT_WRITES.test(called)) {
    targets = given.slice(1, 2);
  } else if (called.startsWith('rename')) {
    targets = given.slice(0, 2);
  }
  if (targets.some((target) => isOutsideProject(code, target))) {
    return access(
      reading,
      index,
      'can change files outside the project',
      `calls ${called} on a path outside the project`,
    );
  }
  return targets.some((target) => isUnfollowed(code, target))
    ? access(
        reading,
        index,
        'hard to read',
        'changes files at a path that was not followed',
      )
    : [];
};

function isUnfollowed(code: Code, range: Range, depth = 0): boolean {
  if (depth > PATH_DEPTH || !code.spend(1)) {
    return true;
  }
  const at = code.word(range.start) === 'await' ? range.start + 1 : range.start;
  const join = pathJoin(code, { start: at, end: range.end });
  const literal = code.literal(at);
  if (literal === '' && code.word(at) === '(') {
    return isUnfollowed(
      code,
      { start: at + 1, end: code.closing(at) },
      depth + 1,
    );
  }
  if (literal === '' && code.word(at + 1) === '+') {
    return isUnfollowed(code, { start: at + 2, end: range.end }, depth + 1);
  }
  if (!join && literal !== undefined) {
    return false;
  }
  let last = at;
  while (code.word(last + 1) === '.' && last + 2 < range.end) {
    last += 2;
  }
  const open = join?.open ?? code.callOpen(last);
  const name = code.importedName(code.word(last) ?? '');
  const definition =
    last === at && open === undefined ? code.definition(name, at) : undefined;
  if (definition) {
    return isUnfollowed(code, definition, depth + 1);
  }
  if (
    PROJECT_FOLDERS.has(name) ||
    (MODULE_PATHS.has(name) && code.word(last - 2) === 'meta')
  ) {
    return false;
  }
  if (open !== undefined) {
    const returned = join || last !== at ? [] : code.returns(name, at);
    if (returned.length > 0) {
      return returned.some((value) => isUnfollowed(code, value, depth + 1));
    }
    const [base] = code.callArguments(open);
    return join || PATH_CALLS.has(name)
      ? base !== undefined && isUnfollowed(code, base, depth + 1)
      : true;
  }
  return true;
}

function isOutsideProject(code: Code, range: Range, depth = 0): boolean {
  if (
    depth > PATH_DEPTH ||
    range.end <= range.start ||
    !code.spend(range.end - range.start)
  ) {
    return false;
  }
  for (let index = range.start; index < range.end; index += 1) {
    const word = code.word(index) ?? '';
    const isHome =
      (code.word(index + 1) === '(' &&
        OUTSIDE_FOLDERS.has(code.importedName(word))) ||
      (word === 'HOME' && code.word(index - 2) === 'env') ||
      (code.word(index) === 'env' && code.literal(index + 2) === 'HOME');
    if (isHome) {
      return true;
    }
  }
  const base = baseLiteral(code, range, depth) ?? '';
  return ABSOLUTE_PATH.test(base) || PARENT_PATH.test(base)
    ? true
    : isBaseOutside(code, range, depth);
}

const isReturnedOutside = (
  code: Code,
  name: string,
  use: number,
  depth: number,
): boolean =>
  code
    .returns(name, use)
    .some((returned) => isOutsideProject(code, returned, depth + 1));

function baseLiteral(
  code: Code,
  range: Range,
  depth: number,
): string | undefined {
  const join = pathJoin(code, range);
  if (!join) {
    return code.literal(range.start);
  }
  if (depth > PATH_DEPTH) {
    return undefined;
  }
  const parts = code.callArguments(join.open);
  const bases = (join.name === 'resolve' ? parts : parts.slice(0, 1)).map(
    (part) => baseLiteral(code, part, depth + 1),
  );
  return bases.find((value) => ABSOLUTE_PATH.test(value ?? '')) ?? bases[0];
}

function valueStarts(code: Code, range: Range): Array<number> {
  const starts = [range.start];
  for (
    let index = range.start;
    index < range.end && code.spend(1);
    index += 1
  ) {
    const word = code.word(index) ?? '';
    if (['(', '[', '{'].includes(word)) {
      index = code.closing(index);
    } else if (['|', '?', ':', '='].includes(word)) {
      starts.push(index + 1);
    }
  }
  return starts;
}

const isBaseOutside = (code: Code, range: Range, depth: number): boolean =>
  valueStarts(code, range).some((start) =>
    isValueOutside(code, { start, end: range.end }, depth),
  );

function isValueOutside(code: Code, range: Range, depth: number): boolean {
  const join = pathJoin(code, range);
  if (join) {
    const [base] = code.callArguments(join.open);
    return base !== undefined && isOutsideProject(code, base, depth + 1);
  }
  const first =
    code.literal(range.start) === '' || code.word(range.start) === 'await'
      ? 1
      : 0;
  const at = range.start + first;
  const name = code.word(at) ?? '';
  if (code.word(at + 1) === '(') {
    return isReturnedOutside(code, name, at, depth);
  }
  const definition =
    code.word(at + 1) === '.' ? undefined : code.definition(name, range.start);
  return (
    definition !== undefined && isOutsideProject(code, definition, depth + 1)
  );
}

function pathJoin(
  code: Code,
  { start }: Range,
): { name: string; open: number } | undefined {
  const at = code.word(start + 1) === '.' ? start + 2 : start;
  const name = code.importedName(code.word(at) ?? '');
  return (name === 'join' || name === 'resolve') && code.word(at + 1) === '('
    ? { name, open: at + 1 }
    : undefined;
}

const isValueUse = (code: Code, index: number): boolean =>
  [')', ',', ';', ']'].includes(code.word(index + 1) ?? '') ||
  (code.word(index - 1) === '=' && code.word(index + 1) !== ':');

const computedCode: Detector = (reading, index) => {
  const { code } = reading;
  const name = code.word(index) ?? '';
  const runs = (what: string): Array<Access> =>
    access(reading, index, 'can run programs', what);
  const open = code.callOpen(index);
  if (name === 'eval' && isGlobal(code, index)) {
    if (open !== undefined) {
      return isDefinition(code, index) ? [] : runs('calls eval');
    }
    return isValueUse(code, index) ? runs('uses eval') : [];
  }
  if (open === undefined) {
    return [];
  }
  if (
    name === 'Function' &&
    isGlobal(code, index) &&
    !isDefinition(code, index)
  ) {
    return runs(
      code.word(index - 1) === 'new' ? 'calls new Function' : 'calls Function',
    );
  }
  if (isMember(code, index, 'constructor', ['constructor'])) {
    return runs('calls Function');
  }
  const native = ['dlopen', 'binding', '_linkedBinding'];
  if (isMember(code, index, 'process', native)) {
    return runs(`loads native code with process.${name}`);
  }
  const isLoader =
    (name === 'import' && !code.isProperty(index)) ||
    (code.loaders().has(name) &&
      (!code.isProperty(index) ||
        ['module', 'mainModule'].includes(receiverName(code, index) ?? '')));
  if (
    !isLoader ||
    ['typeof', 'function'].includes(code.word(index - 1) ?? '')
  ) {
    return [];
  }
  const isLiteral =
    code.literal(open + 1) !== undefined &&
    code.word(open + 1) === undefined &&
    [')', ','].includes(code.word(open + 2) ?? '');
  return isLiteral ? [] : runs('imports a module by a computed name');
};

function computedReceiver(
  { code, api }: Reading,
  index: number,
): string | undefined {
  if (isMember(code, index, 'Reflect', ['get'])) {
    const target = code.word(index + 2) ?? '';
    return REFLECTED.has(target) ? target : undefined;
  }
  const bracket =
    code.word(index + 1) === '?' && code.word(index + 2) === '.'
      ? index + 3
      : index + 1;
  if (code.word(bracket) !== '[' || isSymbolKey(code, bracket + 1)) {
    return undefined;
  }
  let named = index;
  const open = code.word(index) === ')' ? code.opening(index) : undefined;
  if (
    open !== undefined &&
    ['as', 'satisfies'].includes(code.word(open + 2) ?? '')
  ) {
    named = open + 1;
  }
  const name = code.word(named) ?? '';
  const isCalledApi =
    api.names.has(name) && code.word(code.closing(bracket) + 1) === '(';
  return !code.isProperty(named) &&
    (COMPUTED_RECEIVERS.has(name) || isCalledApi)
    ? name
    : undefined;
}

function isSymbolKey(code: Code, key: number): boolean {
  if (code.word(key) === 'Symbol') {
    return true;
  }
  const definition =
    code.word(key + 1) === ']'
      ? code.definition(code.word(key) ?? '', key)
      : undefined;
  return definition !== undefined && code.word(definition.start) === 'Symbol';
}

function isUnimportedChildProcess(
  { code, importsChildProcess }: Reading,
  index: number,
): boolean {
  const before = code.word(index - 1);
  return (
    !importsChildProcess &&
    code.word(index) === undefined &&
    CHILD_PROCESS_MODULES.has(bare(code.literal(index) ?? '')) &&
    before !== 'from' &&
    !(before === '(' && code.word(index - 2) === 'import')
  );
}

const disguises: Detector = (reading, index) => {
  const { code } = reading;
  const hard = (what: string): Array<Access> =>
    access(reading, index, 'hard to read', what);
  if (code.hidesLettersInEscapes(index)) {
    return hard('writes plain letters as escapes in a string');
  }
  if (code.word(index) === '\\' && code.word(index + 1)?.startsWith('u')) {
    return hard('writes a name with escapes');
  }
  if (isUnimportedChildProcess(reading, index)) {
    return hard('names child_process without a readable import of it');
  }
  const computed = computedReceiver(reading, index);
  if (computed !== undefined) {
    return hard(`reaches ${computed} by a computed name`);
  }
  const isPassedOnRequire =
    code.word(index) === 'require' &&
    !code.isProperty(index) &&
    ['=', '(', ',', ':', '?', '|'].includes(code.word(index - 1) ?? '') &&
    [')', ',', ';', '}', ']'].includes(code.word(index + 1) ?? '');
  return isPassedOnRequire
    ? hard('passes require around, so what it loads cannot be read')
    : [];
};

function unreadNames(code: Code, source: string): Array<Access> {
  return [...source.matchAll(SENSITIVE_NAME)].flatMap(
    ({ 0: name, index }): Array<Access> => {
      const from = Math.max(index - QUOTED_LENGTH, 0);
      const before = QUOTE_BEFORE.exec(source.slice(from, index));
      const end = index + name.length;
      if (
        !before ||
        !QUOTE_AFTER.test(source.slice(end, end + QUOTED_LENGTH))
      ) {
        return [];
      }
      const quote = from + before.index + (before[0].startsWith('(') ? 1 : 0);
      return code.isReadAsText(quote, end)
        ? []
        : [
            {
              group: 'hard to read',
              what: `names ${name} in text that was not read as code`,
              line: code.lineAt(index),
            },
          ];
    },
  );
}

const endlessText = (code: Code): Array<Access> =>
  code.endlessAt === undefined
    ? []
    : [
        {
          group: 'hard to read',
          what: 'has a template or comment that never ends, so code after it was not read',
          line: code.lineAt(code.endlessAt),
        },
      ];

interface RegisteredTool {
  name?: string | undefined;
  builtIn?: string | undefined;
}

function registeredTool(
  reading: Reading,
  index: number,
): RegisteredTool | undefined {
  const { code } = reading;
  const open =
    code.word(index) === 'defineTool'
      ? code.callOpen(index)
      : apiCall(reading, index, 'registerTool');
  if (open === undefined) {
    return undefined;
  }
  const [argument] = code.callArguments(open);
  if (!argument) {
    return undefined;
  }
  const name = toolName(code, argument, 0);
  const factory = builtInFactory(code, argument, 0);
  const builtIn = name ?? factory;
  return {
    name: builtIn,
    builtIn: BUILT_IN_TOOLS.has(builtIn ?? '') ? builtIn : undefined,
  };
}

function toolName(code: Code, range: Range, depth: number): string | undefined {
  if (depth > DEFINITION_DEPTH || !code.spend(range.end - range.start)) {
    return undefined;
  }
  if (range.end - range.start === 1) {
    const definition = code.definition(
      code.word(range.start) ?? '',
      range.start,
    );
    return definition && toolName(code, definition, depth + 1);
  }
  let open = range.start;
  while (open < range.end && code.word(open) !== '{') {
    open += 1;
  }
  if (open === range.end) {
    return undefined;
  }
  const property = code
    .callArguments(open)
    .find(
      ({ start }) =>
        (code.word(start) ?? code.literal(start)) === 'name' &&
        code.word(start + 1) === ':',
    );
  return property && code.literal(property.start + 2);
}

function builtInFactory(
  code: Code,
  range: Range,
  depth: number,
): string | undefined {
  if (depth > DEFINITION_DEPTH) {
    return undefined;
  }
  for (
    let index = range.start;
    index < range.end && code.spend(1);
    index += 1
  ) {
    const word = code.word(index) ?? '';
    const factory = BUILT_IN_FACTORY.exec(word)?.[1];
    if (factory && code.word(index + 1) === '(') {
      return factory.toLowerCase();
    }
    const isWhole =
      range.end - range.start === 1 ||
      (code.word(index - 1) === '.' && code.word(index - 2) === '.');
    const definition = isWhole ? code.definition(word, index) : undefined;
    const found = definition && builtInFactory(code, definition, depth + 1);
    if (found) {
      return found;
    }
  }
  return undefined;
}

function watchedEvent(reading: Reading, index: number): string | undefined {
  const { code } = reading;
  const open = apiCall(reading, index, 'on');
  if (open === undefined) {
    return '';
  }
  const [given] = code.callArguments(open);
  if (!given) {
    return '';
  }
  const definition =
    given.end - given.start === 1
      ? code.definition(code.word(given.start) ?? '', given.start)
      : undefined;
  return code.literal(given.start) ?? code.literal(definition?.start ?? -1);
}

const registrations: Detector = (reading, index) => {
  const sees = (what: string): Array<Access> =>
    access(reading, index, 'changes what the model sees', what);
  const builtIn = registeredTool(reading, index)?.builtIn;
  if (builtIn) {
    return sees(`replaces the built-in tool ${builtIn}`);
  }
  if (
    reading.code.word(index) === 'sendUserMessage' &&
    reading.code.callOpen(index) !== undefined
  ) {
    return sees('sends messages to the model as the user');
  }
  if (apiCall(reading, index, 'registerProvider') !== undefined) {
    return sees('registers a model provider, which gets every request');
  }
  if (apiCall(reading, index, 'registerMcpServer') !== undefined) {
    return access(
      reading,
      index,
      'can run programs',
      'registers an MCP server',
    );
  }
  if (apiCall(reading, index, 'sendMessage') !== undefined) {
    return sees('adds messages to the conversation');
  }
  const event = watchedEvent(reading, index);
  if (event === undefined) {
    return access(
      reading,
      index,
      'hard to read',
      'handles an event with a computed name',
    );
  }
  if (event === 'project_trust') {
    return access(
      reading,
      index,
      'can run programs',
      'handles project_trust, so it can mark a project as trusted',
    );
  }
  return WATCHING_EVENTS.has(event) ? sees(`handles ${event}`) : [];
};

const encodedBlobs: Detector = (reading, index) => {
  const blob = ENCODED_BLOB.exec(reading.code.literal(index) ?? '')?.[0];
  return blob
    ? access(
        reading,
        index,
        'hard to read',
        `has a ${String(blob.length)}-character encoded string`,
      )
    : [];
};

function longLines(source: string): Array<Access> {
  const long = source
    .split('\n')
    .flatMap((text, index) =>
      text.length > LONG_LINE ? [{ line: index + 1, size: text.length }] : [],
    );
  const [first] = long;
  return first
    ? [
        {
          group: 'hard to read',
          what: `has ${String(long.length)} line(s) over ${String(LONG_LINE)} characters, up to ${String(Math.max(...long.map(({ size }) => size)))}, which looks minified`,
          line: first.line,
        },
      ]
    : [];
}

function literalHosts(code: Code, index: number): Array<Host> {
  const literal = code.literal(index) ?? '';
  const isHostField =
    code.word(index - 1) === ':' &&
    ['host', 'hostname'].includes(
      code.word(index - 2) ?? code.literal(index - 2) ?? '',
    );
  const named =
    isHostField && PLAIN_HOST.test(literal)
      ? [literal.replace(/:\d+$/, '')]
      : [];
  const linked = [...literal.matchAll(URL_HOST)].map(([, host = '']) => host);
  return [...named, ...linked].map((host) => ({
    host,
    line: code.line(index),
  }));
}

const computedHosts: Detector = (reading, index) => {
  const { code } = reading;
  const isContinued = code.word(index) === '(' || code.word(index + 1) === '+';
  return isContinued && UNFINISHED_HOST.test(code.literal(index) ?? '')
    ? access(
        reading,
        index,
        'hard to read',
        'builds a URL with a computed host',
      )
    : [];
};
