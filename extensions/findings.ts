export type Severity = 'error' | 'warning';

export interface Fix {
  description: string;
  edits: Array<{ start: number; end: number; text: string }>;
}

export interface Finding {
  severity: Severity;
  code: string;
  file: string;
  line?: number | undefined;
  message: string;
  fix?: Fix;
}

type Details = Pick<Finding, 'line' | 'fix'>;

export const error = (
  code: string,
  file: string,
  message: string,
  details: Details = {},
): Finding => ({ severity: 'error', code, file, message, ...details });

export const warning = (
  code: string,
  file: string,
  message: string,
  details: Details = {},
): Finding => ({ severity: 'warning', code, file, message, ...details });

export const hasErrors = (findings: Array<Finding>): boolean =>
  findings.some(({ severity }) => severity === 'error');

export function formatFindings(findings: Array<Finding>): string {
  return findings
    .map(
      ({ severity, file, line, message }) =>
        `${severity}: ${file}${line === undefined ? '' : `:${String(line)}`}: ${message}`,
    )
    .join('\n');
}
