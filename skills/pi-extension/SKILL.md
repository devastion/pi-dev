---
name: pi-extension
description: 'Build, change, debug or test extensions of the pi coding agent: custom tools, slash commands that run code, event handlers, guards that block tool calls, custom terminal UI, model providers and routers. Use for code under .pi/extensions or ~/.pi/agent/extensions and for requests such as "add a tool to pi", "block this command in pi", "custom pi footer" or "connect our AI gateway to pi".'
---

# Build a pi extension

Call the `pi_dev` tool with `action: "brief"` first, unless this session already did. It prints where the docs of the installed pi are and the rules for pi work. Paths like `docs/skills.md` below are in that folder.

An extension is a TypeScript module whose default export receives `pi: ExtensionAPI`. Pi runs it without a build step. If the request needs only text sent to the model, use the `pi-resources` skill instead.

## Workflow

1. **Find the closest example.** The table "Examples Reference" in `docs/extensions.md` maps use cases to files in `examples/extensions/`. Read that example and the matching section of `docs/extensions.md`. Copy its approach, not memory.
2. **Pick the integration point** from the table below. State it before writing code.
3. **Write the failing test first.** Run `pi-dev new extension <name> --tested` in the shell, or ask the user for `/pi-dev new extension <name> --tested`. It creates `<extensions>/<name>/` with a test for the installed pi and prints how to install. Without either command, copy `assets/tested-extension/` there, rename, and set the `@earendil-works/*` devDependencies to the installed pi version. See `references/testing.md`. A few lines of glue with no logic, such as a notification, need only the load test and can stay a single file.
4. **Implement** the least code that passes, in strict TypeScript. Keep decisions in plain functions and pi calls at the edge.
5. **Verify** with the tests. Type checks and the load test run on their own before you finish; `pi_dev` with `action: "load"` runs the load test earlier. Then tell the user how to try it.
6. **Review** anything that guards tool calls, keeps state or opens resources. With a `subagent` tool available, start the `pi-extension-reviewer` agent and give it the paths that `brief` printed.

Read `references/tui.md` for custom screens, editors, footers and tool rendering, and `references/providers.md` for model services and routers.

## Choose the integration point

| Goal                                        | Use                                                              |
| ------------------------------------------- | ---------------------------------------------------------------- |
| Let the model do something new              | `pi.registerTool()`                                              |
| Let the user start something                | `pi.registerCommand()` or `registerShortcut()`                   |
| Block or rewrite a tool call                | `tool_call`                                                      |
| Redact, trim or annotate a result           | `tool_result`                                                    |
| Add context or change the prompt for a run  | `before_agent_start`, through `systemPromptOptions.sections`     |
| Rewrite or intercept what the user typed    | `input`                                                          |
| Do something when pi is really done         | `agent_settled`, not `agent_end`                                 |
| Make the agent continue after it finishes   | `agent_before_settle` returning `continue: true`, behind a guard |
| Start and stop a watcher, socket or process | `session_start` and `session_shutdown`                           |
| Keep data out of the model's context        | `pi.appendEntry()`                                               |

## Rules that are easy to get wrong

- **Errors:** report a failed tool by throwing from `execute()` or returning `isError: true`. Error text in `content` alone counts as success.
- **Every result needs `details`,** partial ones too. Use `undefined` when there is nothing to store.
- **Output limits:** truncate with pi's `truncateHead` or `truncateTail`, and tell the model where the full output is.
- **File changes:** wrap the whole read-modify-write in `withFileMutationQueue()` with an absolute path. Tool calls run in parallel, so edits get lost otherwise.
- **String enums:** use `StringEnum` from `@earendil-works/pi-ai`. Some providers reject `anyOf` with constants. In a project that type-checks against the npm package of pi-ai, its type does not narrow inside `Type.Object`; there use `Type.Unsafe<"a" | "b">({ type: "string", enum: ["a", "b"] })`.
- **`promptGuidelines`** land in one shared list. Name the tool in each line, never "this tool".
- **Guards fail closed.** Without UI (`ctx.hasUI` is false in print and JSON mode), block instead of skipping the question.
- **Factories run without a session.** Open nothing long-lived there, and call no action methods such as `sendMessage()`: they throw while loading.
- **No awaited dialog in `session_start`** without a `ctx.mode === "tui"` guard. RPC mode cannot answer it yet, and pi exits.
- **After `ctx.newSession()`, `fork()`, `switchSession()` or `reload()`** the old `pi` and `ctx` throw. Continue only inside `withSession`, and return right after `reload()`.
- **State that belongs to the conversation** goes into tool result `details` and is rebuilt from `getBranch()` on `session_start` and `session_tree`. Otherwise `/tree` shows state from another branch.
- **Tools called by other tools** leave no result in the transcript. `codemode` scripts can call any `direct` tool, the default. When state depends on the result, set `exposure: "model-only"` or use `pi.appendEntry()`.
- **A `tool_call` guard does not see the user's `!` commands.** Those fire `user_bash`.
- **`pi.sendUserMessage()`** fails during a run without `deliverAs`, and sends `/command` as plain text without `expandPromptTemplates: true`.
- **Model calls** go through `ctx.modelRegistry.streamSimple()` or `complete()`. The functions in `pi-ai/compat` do not see providers from extensions. Return the nested `usage` from a tool, or its cost is missing.
- **Pass `signal`** to `fetch` and `pi.exec()`, so Escape works.
- **Paths:** use `CONFIG_DIR_NAME` and `getAgentDir()`, and check `ctx.isProjectTrusted()` before reading project config. It is also true for folders where pi had nothing to ask about, so ask the user before running code from one.

## Strict TypeScript, functions and classes

- **No `any`, `as` casts or `!` to silence an error.** Give unknown data, such as JSON, entries or `details`, the type `unknown` and check it once with `Value.Check()` or `Value.Parse()` from `typebox/value`. A single file is checked with `strict`; `--tested` adds a `tsconfig.json` that is stricter.
- **Functions by default:** the factory, handlers, tools and decisions. State that a few handlers share fits in the closure of the factory or of a `registerX(pi)` function that returns what others may call.
- **A class when one object owns changing state and a lifecycle,** such as a child process, socket, watcher or cache with a limit, and a method must not leave it half changed. Use `#private` fields, start it in `session_start` and give it one method that `session_shutdown` calls.
- **A class when pi expects one:** a subclass of `CustomEditor`, or an `Error` that callers tell apart.
- **No class** that only groups functions, wraps `pi`, or has one instance and no state. Do not keep `ctx` in a field: it is stale after the session is replaced.

## Layout

- `extensions/<name>.ts` for a small, untested file. `extensions/<name>/index.ts` once it has tests or helpers.
- Pi loads every `.ts` and `.js` directly inside `extensions/`, so tests and helpers there would run as extensions. An `index.ts` directly in `extensions/` makes pi ignore everything else in it.
- Pi does not install dependencies of extensions in `.pi/extensions/` or `~/.pi/agent/extensions/`. Every user runs the install in that folder, so a single runtime dependency has a real cost.
- Packages pi supplies never go into `dependencies`. In a shared package they are `peerDependencies` with `"*"`.

For guards, redaction, dynamic tools, tools that call tools, and compaction hooks, read the linked section of `docs/extensions.md` first. `references/testing.md` covers what to test and how.
