import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fauxProvider } from '@earendil-works/pi-ai';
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
import { vi } from 'vite-plus/test';

export interface TestSession {
  session: AgentSession;
  cwd: string;
  agentDir: string;
  requests: () => number;
}

export async function startSession(
  extension: ExtensionFactory,
  responses: Array<FauxResponseStep>,
  files: Record<string, string> = {},
  sessionsIn?: string,
): Promise<TestSession> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pi-dev-session-')));
  const cwd = join(root, 'project');
  const agentDir = join(root, 'agent');
  mkdirSync(cwd);
  mkdirSync(agentDir);
  vi.stubEnv('PI_CODING_AGENT_DIR', agentDir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
  }
  const faux = fauxProvider();
  faux.setResponses(responses);
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, 'auth.json'),
    modelsPath: join(agentDir, 'models.json'),
  });
  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    extensionFactories: [
      (pi) => {
        pi.registerProvider(faux.provider);
      },
      extension,
    ],
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    model: faux.getModel(),
    modelRuntime,
    settingsManager,
    resourceLoader,
    sessionManager:
      sessionsIn === undefined
        ? SessionManager.inMemory(cwd)
        : SessionManager.create(cwd, sessionsIn),
  });
  await session.bindExtensions({});
  return { session, cwd, agentDir, requests: () => faux.state.callCount };
}
