import {
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import piDev from '../extensions/index.ts';
import { startSession } from './support/pi-session.ts';

afterEach(() => vi.unstubAllEnvs());

const probes = (pi: ExtensionAPI) => {
  const tool = (name: string, extra: object) => {
    pi.registerTool({
      name,
      label: name,
      description: name,
      parameters: Type.Object({}),
      execute: async () => ({ content: [], details: undefined }),
      ...extra,
    });
  };
  tool('sleeping_tool', { defaultActive: false });
  tool('deferred_tool', { exposure: 'deferred' });
  pi.registerCommand('greet', { description: 'x', handler: async () => {} });
  piDev(pi);
};

async function explain(name: string): Promise<string> {
  const { session } = await startSession(
    probes,
    [
      fauxAssistantMessage(
        [fauxToolCall('pi_dev', { action: 'explain', name })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage([fauxText('done')]),
    ],
    {
      '.pi/settings.json': '{}',
      '.pi/skills/demo/SKILL.md':
        '---\nname: demo\ndescription: Use for demos\n---\nx\n',
    },
  );
  await session.prompt('go');
  const result = session.messages.find(
    (message) => message.role === 'toolResult',
  );
  return (
    result?.content
      .flatMap((part) => (part.type === 'text' ? [part.text] : []))
      .join('\n') ?? ''
  );
}

test.each([
  ['pi_dev', 'Active: the model sees it'],
  ['read', 'source: builtin'],
  ['sleeping_tool', 'add "+sleeping_tool" to "defaultTools"'],
  ['deferred_tool', 'exposure is deferred'],
  ['greet', 'command /greet'],
  ['demo', 'command /skill:demo'],
  ['sleeping_tol', 'Close matches: sleeping_tool'],
])('the pi_dev tool explains %s', async (name, expected) => {
  expect(await explain(name)).toContain(expected);
});
