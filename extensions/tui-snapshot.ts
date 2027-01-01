import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { UsageError } from './commands.ts';
import type { CommandResult } from './commands.ts';
import { error, warning } from './findings.ts';
import type { Finding } from './findings.ts';
import { resolveUserPath } from './paths.ts';
import type { PiLauncher } from './runtime/running-pi.ts';
import { requireTmux } from './runtime/tmux.ts';
import {
  READY_LIMIT_MS,
  runInTerminal,
  STEP_LIMIT_MS,
} from './runtime/tui-pi.ts';
import type { TuiScreen } from './runtime/tui-pi.ts';

const FILE_MARKER = '--- pi-dev tui ';
const DEFAULT_WIDTHS = '40,80,120';
const DEFAULT_HEIGHT = '24';
const MESSAGE_LENGTH = 600;

export interface TuiOptions {
  run?: string | undefined;
  keys?: string | undefined;
  widths?: string | undefined;
  height?: string | undefined;
  out?: string | undefined;
}

export interface TuiRequest {
  extensions: Array<string>;
  run: string | undefined;
  keys: Array<string>;
  widths: Array<number>;
  height: number;
  out: string | undefined;
}

interface Shot {
  shown: string;
  saved: string;
}

export function parseTuiRequest(
  extensions: Array<string>,
  {
    run,
    keys = '',
    widths = DEFAULT_WIDTHS,
    height = DEFAULT_HEIGHT,
    out,
  }: TuiOptions,
): TuiRequest {
  if (extensions.length === 0) {
    throw new UsageError('tui needs at least one extension file or folder');
  }
  if (run !== undefined && (!run.startsWith('/') || /\p{Cc}/u.test(run))) {
    throw new UsageError(
      '--run takes one slash command on one line, such as "/name args". Other text would go to a model.',
    );
  }
  if (out === '') {
    throw new UsageError('--out needs a folder');
  }
  return {
    extensions,
    run,
    keys: keys.split(/\s+/).filter(Boolean),
    widths: [
      ...new Set(
        widths.split(',').map((width) => size('--widths', width, 20, 500)),
      ),
    ],
    height: size('--height', height, 5, 200),
    out,
  };
}

function size(option: string, given: string, min: number, max: number): number {
  const value = Number(given);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new UsageError(
      `${option} takes whole numbers from ${String(min)} to ${String(max)}, not "${given}"`,
    );
  }
  return value;
}

export async function tuiSnapshot(
  findLauncher: () => Promise<PiLauncher>,
  cwd: string,
  { extensions, run, keys, widths, height, out }: TuiRequest,
  { signal }: { signal?: AbortSignal | undefined } = {},
): Promise<CommandResult> {
  const entries = extensions.map((given) => {
    const path = resolveUserPath(cwd, given);
    if (!existsSync(path)) {
      throw new UsageError(`${given} does not exist`);
    }
    return path;
  });
  const folder = out === undefined ? undefined : resolveUserPath(cwd, out);
  const files =
    folder === undefined
      ? []
      : widths.map((width) => join(folder, `tui-${String(width)}.txt`));
  requireOwnFiles(folder, files);
  requireTmux();
  const launcher = await findLauncher();

  const subject =
    entries.length === 1
      ? (entries[0] ?? cwd)
      : `${String(entries.length)} extensions`;
  const relative = (text: string): string =>
    dirname(cwd) === cwd ? text : text.replaceAll(cwd + sep, `.${sep}`);
  const findings = new Map<string, Finding>();
  const shots: Array<Shot & { width: number }> = [];
  let failedToLoad: Shot | undefined;
  for (const width of widths) {
    if (failedToLoad) {
      shots.push({ width, ...failedToLoad });
      continue;
    }
    const screen = await runInTerminal(
      launcher,
      { extensions: entries, run, keys, columns: width, rows: height },
      signal,
    );
    const found = findingsOf(screen, width, subject, run).map((finding) => ({
      ...finding,
      message: relative(finding.message),
    }));
    for (const finding of found) {
      findings.set(`${finding.code} ${finding.message}`, finding);
    }
    const shot = describeShot(screen, relative, found);
    shots.push({ width, ...shot });
    if (found.some(({ code }) => code === 'tui-load-failed')) {
      failedToLoad = shot;
    }
  }

  const title = (width: number): string => `${String(width)}x${String(height)}`;
  const written = writeShots(
    folder,
    shots.map(({ width, saved }, index) => ({
      file: files[index] ?? '',
      content: `${FILE_MARKER}${title(width)} ---\n${saved}\n`,
    })),
  );
  return {
    findings: [...findings.values()],
    text: [
      ...shots.map(
        ({ width, shown }) => `=== ${title(width)} ===\n${shown.trimEnd()}`,
      ),
      ...written.map((file) => `Wrote ${file}`),
    ].join('\n'),
  };
}

function describeShot(
  { screen, isSettled, ended }: TuiScreen,
  relative: (text: string) => string,
  findings: Array<Finding>,
): Shot {
  const shown = relative(screen);
  if (ended && ended.status !== 0) {
    const reason = findings.map(({ message }) => message).join('\n');
    return { shown: reason, saved: reason };
  }
  return {
    shown,
    saved: isSettled
      ? shown
      : 'The screen never settled, so its changing content is not saved.',
  };
}

function findingsOf(
  { screen, isReady, isSettled, unknownCommands, ended }: TuiScreen,
  width: number,
  subject: string,
  run: string | undefined,
): Array<Finding> {
  const at = `at ${String(width)} columns`;
  const unknown = unknownCommands.map((name) =>
    error(
      'tui-unknown-command',
      subject,
      `/${name} is not a command of pi or of these extensions, so pi would send it to the model as text. Use the name passed to registerCommand.`,
    ),
  );
  if (ended) {
    const output = ended.output;
    if (output.includes('Failed to load extension')) {
      return [
        error(
          'tui-load-failed',
          subject,
          `an extension did not load, so pi ended: ${endMessage(output)} Fix the extension; pi-dev load tests loading alone.`,
        ),
      ];
    }
    return [
      ...unknown,
      ended.status === 0
        ? warning(
            'tui-ended',
            subject,
            `pi ended ${at}, so the screen shows what it left behind. Leave out the command or keys that quit pi.`,
          )
        : error(
            'tui-crashed',
            subject,
            `pi crashed ${at}, which takes the session from the user: ${endMessage(output)} Fix the code that causes it.`,
          ),
    ];
  }
  const findings = [...unknown];
  if (!isReady && screen === '') {
    findings.push(
      error(
        'tui-load-failed',
        subject,
        `pi drew nothing within ${seconds(READY_LIMIT_MS)}, so an extension does not finish loading. Return from the factory and move slow work to session_start.`,
      ),
    );
  } else if (!isReady) {
    findings.push(
      warning(
        'tui-not-ready',
        subject,
        `session_start did not finish within ${seconds(READY_LIMIT_MS)} ${at}, such as while a dialog is open${run === undefined ? '' : `, so ${run} was not typed`}. Do not wait in session_start for input.`,
      ),
    );
  }
  if (!isSettled) {
    findings.push(
      warning(
        'tui-unsettled',
        subject,
        `the screen never settled ${at} within ${seconds(STEP_LIMIT_MS)}, as with a spinner, so it shows one moment. No model answers here, so a command that starts the agent stays busy.`,
      ),
    );
  }
  return findings;
}

const seconds = (milliseconds: number): string =>
  `${String(milliseconds / 1000)} seconds`;

function endMessage(output: string): string {
  const lines = output.split('\n');
  const failed = lines.findIndex((line) =>
    line.includes('Failed to load extension'),
  );
  const crashed = lines.findIndex((line) =>
    line.includes('exiting due to uncaughtException'),
  );
  const [from, end] =
    failed === -1
      ? [crashed + 1, /^\s+at |^Debug log written|^To report this crash/]
      : [failed, /^(?:Warning|Hint):/];
  const rest = lines.slice(from);
  const stop = rest.findIndex((line) => end.test(line));
  const picked =
    failed === -1 && crashed === -1
      ? lines.filter((line) => line.trim() !== '').slice(-8)
      : rest.slice(0, stop === -1 ? undefined : stop);
  const message = picked
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/^error: /i, '')
    .slice(0, MESSAGE_LENGTH);
  if (message === '') {
    return 'it printed nothing.';
  }
  return /[.!?]$/.test(message) ? message : `${message}.`;
}

function requireOwnFiles(
  folder: string | undefined,
  files: Array<string>,
): void {
  if (folder !== undefined && existsSync(folder)) {
    if (!statSync(folder).isDirectory()) {
      throw new UsageError(`${folder} is not a folder`);
    }
  }
  for (const file of files) {
    const stats = lstatSync(file, { throwIfNoEntry: false });
    const isOwn =
      !stats ||
      (stats.isFile() && readFileSync(file, 'utf8').startsWith(FILE_MARKER));
    if (!isOwn) {
      throw new UsageError(
        `${file} was not written by pi-dev tui, so it is left alone. Choose another --out folder, or remove the file.`,
      );
    }
  }
}

function writeShots(
  folder: string | undefined,
  shots: Array<{ file: string; content: string }>,
): Array<string> {
  if (folder === undefined) {
    return [];
  }
  const files = shots.map(({ file }) => file);
  requireOwnFiles(folder, files);
  mkdirSync(folder, { recursive: true });
  for (const { file, content } of shots) {
    writeFileSync(file, content);
  }
  return files;
}
