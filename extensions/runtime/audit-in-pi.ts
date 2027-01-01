import { writeFileSync } from 'node:fs';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Value } from 'typebox/value';
import { auditInThisProcess } from '../audit.ts';
import { parseJson } from '../json.ts';
import { renderJson, renderJsonError } from '../render.ts';
import {
  AUDIT_COMMAND,
  AUDIT_REPORT,
  AUDIT_REQUEST_VARIABLE,
  AuditRequest,
} from './audit-request.ts';

export default function auditInPi(pi: ExtensionAPI): void {
  pi.registerCommand(AUDIT_COMMAND, {
    description: 'Write the audit of a package to a file',
    handler: async (_args, ctx) => {
      writeFileSync(AUDIT_REPORT, await report());
      ctx.shutdown();
    },
  });
}

async function report(): Promise<string> {
  try {
    const { cwd, source } = Value.Parse(
      AuditRequest,
      parseJson(process.env[AUDIT_REQUEST_VARIABLE] ?? ''),
    );
    return renderJson(await auditInThisProcess(cwd, source));
  } catch (error) {
    return renderJsonError(
      error instanceof Error ? error.message : String(error),
    );
  }
}
