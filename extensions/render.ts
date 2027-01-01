import { randomUUID } from 'node:crypto';
import { isAbsolute, relative, sep } from 'node:path';
import type { CommandResult } from './commands.ts';
import { formatFindings, hasErrors } from './findings.ts';
import type { Finding } from './findings.ts';

export interface JsonReport {
  ok: boolean;
  findings: Array<Omit<Finding, 'fix'> & { fixable: boolean }>;
  heading?: string | undefined;
  text?: string | undefined;
  error?: string;
}

export function renderText({ heading, findings, text }: CommandResult): string {
  const report =
    findings &&
    (findings.length === 0 ? 'No problems found.' : formatFindings(findings));
  return [heading && `${heading}\n`, report, text]
    .filter((part) => part !== undefined && part !== '')
    .join('\n');
}

export const hasFailed = ({ failed, findings = [] }: CommandResult): boolean =>
  failed === true || hasErrors(findings);

export function renderJson(result: CommandResult): string {
  const { heading, text, findings = [] } = result;
  return toDocument({
    ok: !hasFailed(result),
    findings: findings.map(({ fix, ...finding }) => ({
      ...finding,
      fixable: fix !== undefined,
    })),
    heading,
    text,
  });
}

export const renderJsonError = (message: string): string =>
  toDocument({ ok: false, findings: [], error: message });

const toDocument = (report: JsonReport): string => JSON.stringify(report);

export function renderGithub(
  result: CommandResult,
  repositoryRoot: string,
): string {
  return [
    ...(result.findings ?? []).map((finding) =>
      annotation(finding, repositoryRoot),
    ),
    stopCommands(renderText(result)),
  ].join('\n');
}

export function stopCommands(text: string): string {
  const token = randomUUID();
  return [`::stop-commands::${token}`, text, `::${token}::`].join('\n');
}

export const githubError = (message: string): string =>
  workflowCommand('error', { title: 'pi-dev' }, message);

function annotation(
  { severity, code, file, line, message }: Finding,
  repositoryRoot: string,
): string {
  const path = isAbsolute(file) ? relative(repositoryRoot, file) : '';
  const isInRepository =
    path !== '' && path.split(sep)[0] !== '..' && !isAbsolute(path);
  return isInRepository
    ? workflowCommand(
        severity,
        { file: path.split(sep).join('/'), line, title: code },
        message,
      )
    : workflowCommand(severity, { title: code }, `${file}: ${message}`);
}

function workflowCommand(
  command: string,
  properties: Record<string, string | number | undefined>,
  message: string,
): string {
  const list = Object.entries(properties)
    .flatMap(([name, value]) =>
      value === undefined ? [] : [`${name}=${escapeProperty(String(value))}`],
    )
    .join(',');
  return `::${command} ${list}::${escapeData(message)}`;
}

const escapeData = (value: string): string =>
  value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

const escapeProperty = (value: string): string =>
  escapeData(value).replaceAll(':', '%3A').replaceAll(',', '%2C');
