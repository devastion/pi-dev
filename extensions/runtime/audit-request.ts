import { Type } from 'typebox';
import type { Static } from 'typebox';

export const AUDIT_COMMAND = 'pi-dev-audit';
export const AUDIT_REPORT = 'report.json';
export const AUDIT_REQUEST_VARIABLE = 'PI_DEV_AUDIT_REQUEST';

export const AuditRequest = Type.Object({
  cwd: Type.String(),
  source: Type.String(),
});
export type AuditRequest = Static<typeof AuditRequest>;
