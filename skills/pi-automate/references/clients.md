# TypeScript clients for pi

## One run with events

```ts
import { spawn } from 'node:child_process';
import type { JsonAgentSessionEvent } from '@earendil-works/pi-coding-agent';

export async function* runPi(
  prompt: string,
  args: string[],
  signal: AbortSignal,
): AsyncGenerator<JsonAgentSessionEvent> {
  const pi = spawn(
    'pi',
    ['--mode', 'json', '--no-session', ...args, '--', prompt],
    { stdio: ['ignore', 'pipe', 'inherit'], signal },
  );
  const exitCode = new Promise<number | null>((resolve, reject) =>
    pi.once('error', reject).once('close', resolve),
  );
  // An abort rejects while the loop below still reads. The await after the loop reports it.
  exitCode.catch(() => {});
  try {
    let buffer = '';
    for await (const chunk of pi.stdout.setEncoding('utf8')) {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const record = JSON.parse(line);
        // The first record is the session header, not an event.
        if (record.type !== 'session') yield record;
      }
    }
    const code = await exitCode;
    if (code !== 0) throw new Error(`pi exited with code ${code}`);
  } finally {
    pi.kill();
  }
}
```

Read the answer from the last `message_end` with `message.role === "assistant"`, and treat `stopReason` `"error"`, `"aborted"` and `"length"` as failures.

## A conversation over RPC

```ts
import { RpcClient } from '@earendil-works/pi-coding-agent';

const client = new RpcClient({
  cliPath,
  cwd: repository,
  args: ['--no-session', '--no-extensions', '--tools', 'read,grep,find,ls'],
});
const unsubscribe = client.onEvent((event) => {
  if (
    event.type === 'message_update' &&
    event.assistantMessageEvent.type === 'text_delta'
  )
    onText(event.assistantMessageEvent.delta);
});
try {
  await client.start();
  await client.promptAndWait('Explain the build', undefined, 10 * 60_000);
  const answer = await client.getLastAssistantText();
} finally {
  unsubscribe();
  await client.stop();
}
```

`cliPath` is the JavaScript file in the package's `bin.pi`, not the `pi` launcher. Resolve it from the service's own dependency, so client and CLI have the same version:

```ts
const manifest = fileURLToPath(
  new URL(
    '../package.json',
    import.meta.resolve('@earendil-works/pi-coding-agent'),
  ),
);
const cliPath = join(
  dirname(manifest),
  JSON.parse(readFileSync(manifest, 'utf8')).bin.pi,
);
```

## In the same process

```ts
const { session } = await createAgentSession({
  cwd: repository,
  settingsManager: SettingsManager.create(repository, getAgentDir(), {
    projectTrusted: false,
  }),
  sessionManager: SessionManager.inMemory(repository),
  tools: ['read', 'grep'],
});
const unsubscribe = session.subscribe(onEvent);
try {
  await session.prompt('Explain the build');
  return session.getLastAssistantText();
} finally {
  unsubscribe();
  session.dispose();
}
```

Without `projectTrusted: false` the repository's own extensions run in this process. `tools` does not prevent that.

By default it uses the discovered extensions, settings and credentials of the user that runs the service. In a server pass `agentDir`, `modelRuntime`, `settingsManager` and `resourceLoader` explicitly. See `examples/sdk/12-full-control.ts`.

## A fake model for process-level tests

```ts
// tests/fake-model.ts, started with: pi -ne -e tests/fake-model.ts --model faux/test ...
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
} from '@earendil-works/pi-ai';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export default function (pi: ExtensionAPI) {
  const faux = fauxProvider({ provider: 'faux', models: [{ id: 'test' }] });
  faux.setResponses([fauxAssistantMessage([fauxText('Hello')])]);
  pi.registerProvider(faux.provider);
}
```
