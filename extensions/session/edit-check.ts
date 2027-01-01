import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import { formatFindings } from '../findings.ts';
import type { Finding } from '../findings.ts';
import type { PiFile } from '../pi-files.ts';
import { changedPiFile } from './changed-files.ts';
import { contentHash } from './snapshot.ts';

export interface EditCheckOptions {
  isEnabled: (ctx: ExtensionContext) => boolean;
  check: (file: PiFile, ctx: ExtensionContext) => Array<Finding>;
}

export interface EditCheck {
  wasShown: (finding: Finding) => boolean;
}

export function registerEditCheck(
  pi: ExtensionAPI,
  { isEnabled, check }: EditCheckOptions,
): EditCheck {
  const shown = new Set<string>();

  pi.on('tool_result', (event, ctx) => {
    if (!isEnabled(ctx)) {
      return;
    }
    const file = changedPiFile(event, ctx.cwd);
    const findings = file ? check(file, ctx) : [];
    if (findings.length === 0) {
      return;
    }
    for (const finding of findings) {
      shown.add(inItsFile(finding));
    }
    return {
      content: [
        ...event.content,
        {
          type: 'text',
          text: `The file was saved. pi-dev found problems in it:\n${formatFindings(findings)}`,
        },
      ],
    };
  });

  return { wasShown: (finding) => shown.has(inItsFile(finding)) };
}

const inItsFile = (finding: Finding): string =>
  `${contentHash(finding.file) ?? ''}\n${formatFindings([finding])}`;
