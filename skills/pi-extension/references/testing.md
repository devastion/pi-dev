# Test a pi extension

`assets/tested-extension/pi-session.ts` starts a real pi session in memory with only the extension under test and pi's fake provider. It needs no key, no network and no user config. An extension that does not load, or a handler that throws, fails the test.

- `callTool(extension, name, args)` has the fake model call one tool. It returns the text the model would see and `isError`.
- `runSession(extension, responses, prompt)` runs a scripted conversation and returns the session.

## What to test

Test behavior through the session, one test per behavior:

- a tool's result for a normal input, and its error for a bad one
- what a guard blocks, and that it lets the ordinary case through
- what the model receives after `tool_result` or `input` changed it

Skip what types already guarantee, how often something was called, and rendering details. Test pure functions directly only when they have real cases, such as a parser.

## A guard

```ts
import {
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai';

test('blocks writes to generated files', async () => {
  const session = await runSession(guard, [
    fauxAssistantMessage(
      [fauxToolCall('write', { path: 'src/generated/api.ts', content: '' })],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage([fauxText('done')]),
  ]);

  const result = session.messages.find(
    (message) => message.role === 'toolResult',
  );
  expect(result).toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining('generated') }],
  });
  session.dispose();
});
```

Built-in tools really run in the session's temporary folder. An allowed `write` creates a file there.

## A command

`runSession(extension, [], "/my-command args")` runs it without a model call. Assert on its effect: a file, `session.messages`, or session entries.

## Dialogs

By default there is no UI: `ctx.hasUI` is false and dialogs return their defaults. To test an answer, pass the fourth argument of `runSession`: `{ uiContext, mode }`, with the dialog methods the extension calls. `uiContext` is typed as the complete `ExtensionUIContext`, so a partial one needs a cast. Code behind `ctx.mode === "tui"` needs `mode: "tui"`. The shape is `ExtensionBindings` in `dist/core/agent-session.d.ts`.

## What tests cannot show

`ctx.newSession()`, `fork()`, `switchSession()` and `reload()` do nothing in this session, and `dispose()` does not fire `session_shutdown`. Test those in a real pi.

Whether a real model chooses the tool, or reads its description as intended. Propose one live run for that, and wait for the user's yes:

```sh
pi -p --no-session -e ./extensions/<name> "<a request that should need the tool>"
```
