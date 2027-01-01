import { appendFileSync } from 'node:fs';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai';
import type { FauxResponseStep } from '@earendil-works/pi-ai';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

const answer: FauxResponseStep = (context) => {
  appendFileSync(process.env.TRIGGER_LOG ?? '', 'request\n');
  const request = JSON.stringify(context.messages.at(-1));
  if (request.includes('overloaded')) {
    return fauxAssistantMessage([], {
      stopReason: 'error',
      errorMessage: 'no quota',
    });
  }
  if (request.includes('unknown tool')) {
    return fauxAssistantMessage([fauxToolCall('missing', {})], {
      stopReason: 'toolUse',
    });
  }
  const [, skill] = /open (\w+)/.exec(request) ?? [];
  const location = new RegExp(`<location>([^<]*/${skill}/SKILL.md)<`).exec(
    context.messages
      .map((message) =>
        'sections' in message ? (message.sections?.skills ?? '') : '',
      )
      .join('\n'),
  )?.[1];
  return location
    ? fauxAssistantMessage([fauxToolCall('read', { path: location })], {
        stopReason: 'toolUse',
      })
    : fauxAssistantMessage([fauxText('done')]);
};

export default function triggerModel(pi: ExtensionAPI): void {
  const faux = fauxProvider();
  faux.setResponses([answer, answer, answer]);
  pi.registerProvider(faux.provider);
}
