# Add model providers and routers to pi

Start with the least powerful option, and say which one fits:

| Requirement                                                    | Use                                                          |
| -------------------------------------------------------------- | ------------------------------------------------------------ |
| A service with an OpenAI-, Anthropic- or Google-compatible API | `models.json`, see `../../pi-resources/references/config.md` |
| A proxy in front of a built-in provider                        | `models.json` with only `baseUrl`                            |
| A model list fetched at runtime                                | `pi.registerProvider()`, see below                           |
| A `/login` flow                                                | A provider with OAuth                                        |
| An API pi does not speak                                       | A provider with its own stream functions                     |
| Picking a model per request                                    | `pi.registerVirtualModel()`                                  |

Read `docs/custom-provider.md` or `docs/virtual-models.md`, and `docs/models-configuration.md` for model fields. Examples: `custom-provider-anthropic/`, `custom-provider-gitlab-duo/` (OAuth), `jev-router.ts` (router).

## Providers

- For new work register a complete `Provider` built with `createProvider()` from `@earendil-works/pi-ai/compat`. The name-and-config form is the legacy one, and is fine for a redirect.
- Passing only `baseUrl` or `headers` keeps the built-in models. Passing `models` replaces that provider's whole list.
- Reuse one of pi-ai's API implementations whenever the protocol matches. A copied stream function loses message conversion, usage and cancellation fixes.
- Look up real context windows, output limits and prices. A wrong `contextWindow` breaks compaction. Ask the user rather than inventing numbers.
- Credentials: never log tokens, headers or payloads. `createProvider()` requires `auth`, such as `auth: { apiKey: envApiKeyAuth("Acme key", ["ACME_API_KEY"]) }`, which also gives `/login`. Strings like `$ACME_API_KEY` work only in the config form and in `models.json`.
- A model list fetched at runtime depends on the form. `createProvider()` takes `fetchModels`, which returns the list. The legacy config takes `refreshModels`, which also returns it. A hand-written `Provider` has a `refreshModels` that returns nothing and calls `context.publish({ update })`. Pass `context.signal` to the request in each.
- `createProvider({ api })` needs both `stream` and `streamSimple`. The config form takes `streamSimple` together with `api`.
- A custom stream reads its instructions and tools with `getCurrentSystemPrompt(context.messages)` and `getCurrentTools(context.messages)`. `context.systemPrompt` and `context.tools` are not there, so the model would get neither.
- A custom stream emits one `start`, balanced content events, and exactly one `done` or `error`. It also calls `onPayload`, `onResponse` and `onProviderStreamEvent`, which other extensions rely on.
- When the service reports context overflow in its own words, map only that message to `context_length_exceeded`, so pi compacts and retries.

## Routers

- `route()` runs before every request. Stay on the same model for `continuation` and `retry`, because switching loses the prompt cache: `const sticky = request.failed ?? request.previous`, then return `{ model: sticky.model, thinkingLevel: sticky.thinkingLevel ?? "medium" }`. Both can be missing, so fall through to the normal choice. Without a `thinkingLevel` pi uses the lowest.
- `direct` requests, such as compaction summaries, have no `state` and no conversation turn. Give them a sensible model too.
- Return a new `state` object only when it changes, because each one is stored in the session.
- A router cannot pick another virtual model, or a model without credentials.
- A classifier call in `route()` delays the first token of each turn.

## Verify

1. `pi --list-models <provider> -e <extension>` shows the models and needs no model call. It lists only providers with credentials, and it does not call `fetchModels`: a list from the network is missing until pi has stored one. It exits with 0 even when the extension fails, so read the output.
2. Test a custom stream against a local HTTP server that replays recorded responses: text, a tool call, an error, an abort, and a response cut off midway.
3. Test a router as a function of its request: `user`, `continuation`, `retry`, `direct` and a missing model.
4. A call to the real service costs the user's quota. Ask first.
