import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from '@earendil-works/pi-coding-agent';
import { compareVersions, parseVersion } from '../changelog.ts';
import { UsageError } from '../commands.ts';
import type { Workbench } from '../commands.ts';
import { findPi } from '../runtime/find-pi.ts';
import {
  downloadedPi,
  findDownload,
  newestPiVersion,
} from '../runtime/pi-types.ts';
import { downloadWithStatus } from './types-offer.ts';

export async function openDownloadedPi(
  bench: Workbench,
  version: string,
): Promise<Workbench> {
  const types = parseVersion(version) ? findDownload(version) : undefined;
  if (!types) {
    throw new UsageError(
      `pi ${version} is not downloaded. The user can do that with /pi-dev upgrade ${version}.`,
    );
  }
  return {
    ...bench,
    types,
    pi: await findPi(bench.cwd, downloadedPi(version), false, bench.signal),
  };
}

export async function startUpgrade(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  installed: string,
  given?: string,
): Promise<string> {
  const other = given ?? (await newestPiVersion());
  const from = parseVersion(installed);
  const to = parseVersion(other);
  if (!from || !to) {
    throw new UsageError(`${other} is not a full version, such as 1.12.0`);
  }
  const difference = compareVersions(to, from);
  if (difference === 0) {
    return `pi ${installed} is installed, so there is nothing to compare. After an update, name the version you came from: /pi-dev upgrade <version>`;
  }
  if (difference > 0 && !findDownload(other)) {
    const accepted = await ctx.ui.confirm(
      `Download pi ${other}?`,
      'To check your files against it, about 200 MB come from npm into the pi-dev cache. Your pi is not updated.',
    );
    if (!accepted || !(await downloadWithStatus(other, ctx))) {
      return `pi ${other} was not downloaded.`;
    }
  }
  await ctx.waitForIdle();
  pi.sendUserMessage(
    `/skill:pi-doctor Follow references/upgrade.md. ${
      difference > 0
        ? `I consider updating pi from ${installed} to ${other}, which is downloaded.`
        : `I updated pi from ${other} to ${installed}.`
    }`,
    { expandPromptTemplates: true },
  );
  return difference > 0
    ? `Checking an update to pi ${other}.`
    : `Checking what changed since pi ${other}.`;
}
