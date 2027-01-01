import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Type } from 'typebox';
import type { Static } from 'typebox';
import { Value } from 'typebox/value';
import { error, warning } from '../findings.ts';
import type { Finding } from '../findings.ts';
import { INVENTORY_REQUEST_VARIABLE } from '../inventory.ts';
import type { InventoryRequest, LoadedSetup } from '../inventory.ts';
import { PACKAGE_ROOT } from '../package-root.ts';
import { ChildGroup } from './child-group.ts';
import type { GroupEnd } from './child-group.ts';
import { onProcessExit } from './child-processes.ts';
import { LoadedSetupSchema } from './inventory-schema.ts';
import type { PiLauncher, RunningPi } from './running-pi.ts';

const PROBE = join(PACKAGE_ROOT, 'extensions', 'runtime', 'probe.ts');
const PROBE_COMMAND = 'pi-dev-probe';
const LIMIT_MS = 20_000;

export interface LoadReport {
  findings: Array<Finding>;
  tools: Array<string>;
  commands: Array<string>;
  pi?: RunningPi;
  inventory?: LoadedSetup;
  inventoryError?: string;
}

const RpcRecord = Type.Union([
  Type.Object({
    type: Type.Literal('response'),
    command: Type.Literal('get_commands'),
    data: Type.Object({
      commands: Type.Array(
        Type.Object({ name: Type.String(), source: Type.String() }),
      ),
    }),
  }),
  Type.Object({
    type: Type.Literal('extension_error'),
    extensionPath: Type.String(),
    event: Type.String(),
    error: Type.String(),
  }),
  Type.Object({
    type: Type.Literal('extension_ui_request'),
    id: Type.String(),
    method: Type.String(),
    title: Type.Optional(Type.String()),
    message: Type.Optional(Type.String()),
  }),
]);
type RpcRecord = Static<typeof RpcRecord>;

const ProbeReport = Type.Object({
  pi: Type.Object({
    version: Type.String(),
    packageDir: Type.String(),
    launcher: Type.Object({
      command: Type.String(),
      args: Type.Array(Type.String()),
    }),
  }),
  tools: Type.Array(Type.String()),
  inventory: Type.Optional(LoadedSetupSchema),
  inventoryError: Type.Optional(Type.String()),
});
type ProbeReport = Pick<
  LoadReport,
  'tools' | 'pi' | 'inventory' | 'inventoryError'
>;

export interface LoadOptions {
  limitMs?: number;
  inventoryOf?: InventoryRequest;
  signal?: AbortSignal | undefined;
}

export async function loadCheck(
  entries: Array<string>,
  launcher: PiLauncher,
  options: LoadOptions = {},
): Promise<LoadReport> {
  const sandbox = mkdtempSync(join(tmpdir(), 'pi-dev-load-'));
  const remove = (): void => {
    rmSync(sandbox, { recursive: true, force: true });
  };
  const forget = onProcessExit(remove);
  try {
    return await loadIn(sandbox, entries, launcher, options);
  } finally {
    forget();
    remove();
  }
}

async function loadIn(
  sandbox: string,
  entries: Array<string>,
  launcher: PiLauncher,
  { limitMs = LIMIT_MS, inventoryOf, signal }: LoadOptions,
): Promise<LoadReport> {
  const pi = new ChildGroup(
    launcher,
    [
      '--mode',
      'rpc',
      '--no-session',
      '-ne',
      ...[...entries, PROBE].flatMap((entry) => ['-e', entry]),
    ],
    {
      cwd: sandbox,
      env: {
        ...process.env,
        PI_CODING_AGENT_DIR: join(sandbox, 'agent'),
        PI_OFFLINE: '1',
        [INVENTORY_REQUEST_VARIABLE]:
          inventoryOf && JSON.stringify(inventoryOf),
      },
      limitMs,
      signal,
    },
  );
  const report: LoadReport = { findings: [], tools: [], commands: [] };
  let stderr = '';
  let isProbed = false;
  let openDialog: string | undefined;

  const receive = (record: RpcRecord) => {
    if (record.type === 'response') {
      report.commands = record.data.commands
        .filter(
          ({ source, name }) =>
            source === 'extension' && name !== PROBE_COMMAND,
        )
        .map(({ name }) => name);
    } else if (record.type === 'extension_error') {
      report.findings.push(
        error(
          'handler-failed',
          record.extensionPath,
          `${record.event} handler failed: ${record.error}`,
        ),
      );
    } else if (
      ['select', 'confirm', 'input', 'editor'].includes(record.method)
    ) {
      openDialog = record.title;
      pi.send({
        type: 'extension_ui_response',
        id: record.id,
        cancelled: true,
      });
    } else if (record.message?.startsWith(`${PROBE_COMMAND}:`)) {
      const probed: ProbeReport = Value.Parse(
        ProbeReport,
        JSON.parse(record.message.slice(PROBE_COMMAND.length + 1)),
      );
      Object.assign(report, probed);
      isProbed = true;
      pi.closeInput();
    }
  };
  pi.onText('stderr', (text) => {
    stderr += text;
  });
  pi.onLine('stdout', (line) => {
    parseRecord(line).forEach(receive);
  });
  pi.send({ type: 'get_commands' });
  pi.send({ type: 'prompt', message: `/${PROBE_COMMAND}` });

  const end = await pi.ended;
  signal?.throwIfAborted();
  const ending = endFinding(subjectOf(entries), end, {
    isProbed,
    openDialog,
    stderr,
    limitMs,
  });
  return ending
    ? { ...report, findings: [...report.findings, ending] }
    : report;
}

function subjectOf(entries: Array<string>): string {
  const [only, ...others] = entries;
  return only !== undefined && others.length === 0
    ? only
    : `${String(entries.length)} extensions loaded together`;
}

function endFinding(
  subject: string,
  end: GroupEnd,
  {
    isProbed,
    openDialog,
    stderr,
    limitMs,
  }: {
    isProbed: boolean;
    openDialog: string | undefined;
    stderr: string;
    limitMs: number;
  },
): Finding | undefined {
  if (end.kind === 'timeout') {
    const seconds = String(limitMs / 1000);
    return error(
      'load-failed',
      subject,
      isProbed
        ? `loads, but keeps pi from exiting for ${seconds}s; close timers, watchers and servers in session_shutdown`
        : `does not finish loading within ${seconds}s`,
    );
  }
  if (isProbed) {
    return end.kind === 'exited' && end.leftProcess
      ? warning(
          'load-leftover-process',
          subject,
          'leaves a process running after pi exits; stop it in session_shutdown',
        )
      : undefined;
  }
  if (openDialog !== undefined) {
    return warning(
      'load-dialog',
      subject,
      `waits for the dialog "${openDialog}" in session_start, which ends pi in RPC mode; guard it with ctx.mode === "tui". Nothing after it was tested`,
    );
  }
  const output = stderr.trim().split('\n').slice(0, 8).join('\n');
  const ended =
    end.kind === 'failed'
      ? end.message
      : `pi exited with code ${String(end.kind === 'exited' ? end.code : null)} before it was ready`;
  return error('load-failed', subject, output || ended);
}

function parseRecord(line: string): Array<RpcRecord> {
  try {
    const record: unknown = JSON.parse(line);
    return Value.Check(RpcRecord, record) ? [record] : [];
  } catch {
    return [];
  }
}
