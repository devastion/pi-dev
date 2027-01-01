import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
} from '@earendil-works/pi-ai';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

export default function promptExtension(pi: ExtensionAPI): void {
  const faux = fauxProvider();
  pi.registerProvider(faux.provider);

  pi.registerTool({
    name: 'fixture_tool',
    label: 'fixture',
    description: 'A tool of the fixture',
    parameters: Type.Object({}),
    execute: async () => ({ content: [], details: undefined }),
  });

  pi.on('before_agent_start', ({ systemPromptOptions }) => {
    systemPromptOptions.sections['run-time-section'] =
      'Added when the run started.';
    faux.setResponses([fauxAssistantMessage([fauxText('done')])]);
  });
  pi.on('context', (event, ctx) => {
    ctx.ui.notify(
      JSON.stringify(event.messages).includes('characters per token')
        ? 'the model got the inspector'
        : 'the model got no inspector',
    );
  });
  pi.on('agent_settled', (_event, ctx) => {
    ctx.ui.notify('settled');
  });
}
