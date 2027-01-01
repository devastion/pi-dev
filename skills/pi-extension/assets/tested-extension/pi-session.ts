import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai';
import type { FauxResponseStep } from '@earendil-works/pi-ai';
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import type {
  AgentSession,
  ExtensionFactory,
} from '@earendil-works/pi-coding-agent';

export async function runSession(
  extension: ExtensionFactory,
  responses: Array<FauxResponseStep>,
  prompt = 'go',
  bindings: Parameters<AgentSession['bindExtensions']>[0] = {},
): Promise<AgentSession> {
  const agentDir = mkdtempSync(join(tmpdir(), 'pi-extension-test-'));
  const faux = fauxProvider();
  faux.setResponses(responses);
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, 'auth.json'),
    modelsPath: join(agentDir, 'models.json'),
  });
  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({
    cwd: agentDir,
    agentDir,
    settingsManager,
    noSkills: true,
    extensionFactories: [(pi) => pi.registerProvider(faux.provider), extension],
  });
  await resourceLoader.reload();
  const [failure] = resourceLoader.getExtensions().errors;
  if (failure) {
    throw new Error(failure.error);
  }
  const { session } = await createAgentSession({
    cwd: agentDir,
    agentDir,
    model: faux.getModel(),
    modelRuntime,
    settingsManager,
    resourceLoader,
    sessionManager: SessionManager.inMemory(agentDir),
  });
  const handlerErrors: Array<string> = [];
  await session.bindExtensions({
    onError: ({ event, error }) => handlerErrors.push(`${event}: ${error}`),
    ...bindings,
  });
  await session.prompt(prompt);
  if (handlerErrors.length > 0) {
    throw new Error(handlerErrors.join('\n'));
  }
  return session;
}

export async function callTool(
  extension: ExtensionFactory,
  name: string,
  args: Parameters<typeof fauxToolCall>[1],
): Promise<{ text: string; isError: boolean }> {
  const session = await runSession(extension, [
    fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' }),
    fauxAssistantMessage([fauxText('done')]),
  ]);
  const result = session.messages.find(
    (message) => message.role === 'toolResult',
  );
  session.dispose();
  if (!result) {
    throw new Error(`${name} did not run`);
  }
  return {
    text: result.content
      .map((block) =>
        block.type === 'text' ? block.text : `[${block.mimeType}]`,
      )
      .join('\n'),
    isError: result.isError,
  };
}
