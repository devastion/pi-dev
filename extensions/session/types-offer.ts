import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import {
  downloadPiTypes,
  findDownload,
  findPiTypes,
} from '../runtime/pi-types.ts';
import type { PiTypes } from '../runtime/pi-types.ts';

const ENTRY_TYPE = 'pi-dev-types-asked';

export async function offerPiTypes(
  pi: ExtensionAPI,
  version: string,
  ctx: ExtensionContext,
  isCwdTrusted: boolean,
): Promise<PiTypes | undefined> {
  const found = isCwdTrusted
    ? findPiTypes(version, ctx.cwd)
    : findDownload(version);
  const wasAsked = ctx.sessionManager
    .getEntries()
    .some(
      (entry) => entry.type === 'custom' && entry.customType === ENTRY_TYPE,
    );
  if (found || wasAsked || !ctx.hasUI) {
    return found;
  }
  pi.appendEntry(ENTRY_TYPE);
  const accepted = await ctx.ui.confirm(
    `Download pi ${version} types?`,
    'Type checks and config schemas need about 200 MB from npm, kept in the pi-dev cache. Install scripts stay off. The agent waits for it, up to 3 minutes. Later: /pi-dev types.',
    { timeout: 60_000 },
  );
  return accepted ? downloadWithStatus(version, ctx) : undefined;
}

export async function downloadWithStatus(
  version: string,
  { ui }: ExtensionContext,
): Promise<PiTypes | undefined> {
  ui.setStatus('pi-dev', `Downloading pi ${version} types…`);
  try {
    return await downloadPiTypes(version);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    ui.notify(`The download failed: ${reason}`, 'error');
    return undefined;
  } finally {
    ui.setStatus('pi-dev', undefined);
  }
}
