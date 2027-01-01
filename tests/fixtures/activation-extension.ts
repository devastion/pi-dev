import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
} from '@earendil-works/pi-ai';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { registerActivation } from '../../extensions/session/activation.ts';
import { registerReloadOffer } from '../../extensions/session/reload-offer.ts';
import { runningPi } from '../../extensions/runtime/running-pi.ts';

export default function activationExtension(pi: ExtensionAPI): void {
  const faux = fauxProvider();
  faux.setResponses([fauxAssistantMessage([fauxText('done')])]);
  pi.registerProvider(faux.provider);

  const activation = registerActivation(pi, {
    isPiWork: (cwd) => cwd.endsWith('pi-work'),
    toolNames: ['pi_dev'],
  });
  const { offer } = registerReloadOffer(pi, 'reload-fixture');

  pi.registerTool({
    name: 'pi_dev',
    label: 'pi-dev',
    description: 'Fixture',
    parameters: Type.Object({}),
    execute: async () => ({ content: [], details: undefined }),
  });
  pi.registerCommand('reload-fixture', {
    description: 'Reload',
    handler: async (_args, ctx) => {
      await ctx.reload();
    },
  });
  pi.registerCommand('activate', {
    description: 'Activate for this session',
    handler: async (_args, ctx) => {
      activation.set(true);
      await ctx.reload();
    },
  });
  pi.registerCommand('offer', {
    description: 'Offer a reload after the next run',
    handler: async () => {
      offer();
    },
  });
  pi.registerCommand('status', {
    description: 'Report what is visible',
    handler: async (_args, ctx) => {
      ctx.ui.notify(
        JSON.stringify({
          tool: pi.getActiveTools().includes('pi_dev'),
          launcher: runningPi().launcher,
        }),
      );
    },
  });
  pi.on('session_start', ({ reason }, ctx) => {
    ctx.ui.notify(`started: ${reason}`);
  });
}
