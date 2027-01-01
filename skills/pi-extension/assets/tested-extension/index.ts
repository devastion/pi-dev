import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

export default function (pi: ExtensionAPI): void {
  pi.registerTool({
    name: 'word_count',
    label: 'Word count',
    description: 'Count the words in a text',
    promptSnippet: 'Count the words in a text',
    parameters: Type.Object({
      text: Type.String({ description: 'Text to count' }),
    }),
    async execute(_toolCallId, { text }) {
      const words = text.split(/\s+/).filter(Boolean).length;
      return {
        content: [{ type: 'text', text: `${words} words` }],
        details: { words },
      };
    },
  });
}
