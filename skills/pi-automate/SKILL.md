---
name: pi-automate
description: 'Run the pi coding agent from another program: print mode, JSON events, RPC, the SDK, and CI jobs. Use for requests such as "call pi from Node", "parse pi --mode json", "pi RPC client", "embed pi with the SDK" or "run pi in CI", and for code that uses RpcClient or createAgentSession.'
---

# Drive pi from code

Call the `pi_dev` tool with `action: "brief"` first, unless this session already did. It prints where the docs of the installed pi are and the rules for pi work. Paths like `docs/skills.md` below are in that folder.

| Need                                    | Use                    | Read                                  |
| --------------------------------------- | ---------------------- | ------------------------------------- |
| Only the final text of one run          | `pi -p`                | `docs/cli-integration.md`             |
| Progress or tool calls of one run       | `pi --mode json`       | `docs/json.md`                        |
| A long conversation, in its own process | `RpcClient`            | `docs/rpc.md`, `docs/rpc-commands.md` |
| Full control in the same Node process   | `createAgentSession()` | `docs/sdk.md`                         |

Choose RPC over the SDK when a crash or a leak in pi must not take the service down. Choose the SDK for custom tools that share the service's objects.

`references/clients.md` has a TypeScript start for each. The installed `examples/rpc-client.ts`, `examples/rpc-extension-ui.ts` and `examples/sdk/` are type-checked with that version.

## Rules that are easy to get wrong

- **Done means `agent_settled`.** `agent_end` can be followed by a retry, compaction or queued messages.
- **A successful `prompt` response means accepted,** not finished. With `disposition: "handled"` no run follows.
- **Subscribe before prompting.** `promptAndWait()` does. It waits 60 seconds by default, so pass a timeout that fits. If pi crashes during the run, it notices only when that timeout ends, and it never returns early for an extension command: send those with `prompt()`.
- **Close stdin for `pi -p` and `--mode json`.** Otherwise pi waits for piped input. With `spawn`, use `stdio: ["ignore", "pipe", "pipe"]`.
- **Split output on `\n` only.** Node's `readline` also splits on U+2028, which is valid inside JSON.
- **Exit codes:** `--mode json` exits with 0 even when the model call failed. Check `stopReason` of the last assistant message. `pi -p` does exit non-zero.
- **Trust differs.** Print, JSON and RPC runs skip project resources without a saved decision, `--approve`, or `defaultProjectTrust: "always"`. **The SDK trusts the project by default** and runs its `.pi/extensions` inside the service. Pass a `SettingsManager` created with `projectTrusted: false`, unless the service trusts the repository.
- **Extension dialogs block** until the client answers `extension_ui_request`. `RpcClient` cannot answer them: start with `--no-extensions`, or write the client on the raw protocol as in `examples/rpc-extension-ui.ts`.
- **SDK sessions load no built-in extensions.** Add `createMcpExtension()`, `createCodemodeExtension()` and `createToolSearchExtension()` when needed, and call `session.bindExtensions()`. The last two are registered inactive: add `"+codemode"` or `"+tool_search"` to `defaultTools`. Always `dispose()`.
- **Isolation:** tools run with the service's permissions. For input from other people use a container, see `docs/containerization.md`, and limit `--tools`. That list keeps MCP tools, so add `--no-mcp`.
- **Context files ignore trust.** `AGENTS.md` and `CLAUDE.md` of a checkout load even when the project is not trusted. Add `--no-context-files` when other people can change them.
- **A second prompt during a run is rejected** unless it says how to queue: `streamingBehavior` in RPC and the SDK.

## In CI

```sh
pi -p --no-session --no-extensions --no-context-files --tools read,grep,find,ls "Review this diff" < changes.diff
```

Pin the pi version, take the key from a CI secret, and set a job timeout. Text from a pull request can carry instructions, so give such a job no write token and no `bash`.

## Test without a model

For the SDK, use pi's fake provider as in `../pi-extension/references/testing.md`. For RPC and JSON clients, load a small extension that registers the fake provider, and pass `--model faux/<id>`. `references/clients.md` shows both.
