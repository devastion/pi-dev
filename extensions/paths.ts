import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export function agentDir(): string {
  const configured = process.env.PI_CODING_AGENT_DIR;
  return configured
    ? resolve(configured.replace(/^~(?=\/|$)/, homedir()))
    : join(homedir(), '.pi', 'agent');
}

export function resolveUserPath(cwd: string, path: string): string {
  return path.startsWith('file://')
    ? fileURLToPath(path)
    : resolve(cwd, path.replace(/^~(?=\/|$)/, homedir()));
}

export function isBrokenFileUrl(path: string): boolean {
  try {
    resolveUserPath('/', path);
    return false;
  } catch {
    return true;
  }
}

export function ancestors(start: string): Array<string> {
  const parent = dirname(start);
  return parent === start ? [start] : [start, ...ancestors(parent)];
}

export function isWithin(base: string, path: string): boolean {
  return (
    path === base || path.startsWith(base.endsWith(sep) ? base : base + sep)
  );
}
