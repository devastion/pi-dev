---
name: pi-resources
description: 'Choose and write resources and configuration of the pi coding agent: skills, prompt templates, subagents, MCP servers, settings, keybindings, themes, models.json and the system prompt. Use when the user wants to customize pi and has not settled on how, for files under .pi/ or ~/.pi/agent, or for requests such as "create a pi skill", "add a /command to pi", "add an MCP server to pi", "change a pi setting" or "add Ollama to pi".'
---

# Choose and write pi resources

Call the `pi_dev` tool with `action: "brief"` first, unless this session already did. It prints where the docs of the installed pi are and the rules for pi work. Paths like `docs/skills.md` below are in that folder.

Turn the request into one mechanism, and say which and why in a sentence. Then read the matching file and continue there.

| The user wants                                               | Mechanism               | Read                                                                                                                               |
| ------------------------------------------------------------ | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Pi to always know or follow something in a folder            | `AGENTS.md`             | Write it directly, or into the file that exists. Pi reads one per folder: `AGENTS.override.md`, else `AGENTS.md`, else `CLAUDE.md` |
| To stop retyping a prompt                                    | Prompt template         | `references/prompts.md`                                                                                                            |
| Know-how for a kind of task, with reference files or scripts | Skill                   | `references/skills.md`                                                                                                             |
| A different default, key, color or model entry               | Config                  | `references/config.md`                                                                                                             |
| Tools from an existing service                               | MCP server              | `references/mcp.md`                                                                                                                |
| Work done in a separate context                              | Subagent                | `references/subagents.md`                                                                                                          |
| A new tool, command, guard, screen or model service          | Extension               | the `pi-extension` skill                                                                                                           |
| Another program to drive pi                                  | RPC, JSON or SDK client | the `pi-automate` skill                                                                                                            |
| To share several of these                                    | Package                 | the `pi-package` skill                                                                                                             |
| To move Claude Code configuration to pi                      | Import                  | `references/import.md`                                                                                                             |

To find out what a project needs, use the `pi-scan` skill.

## Signs of the wrong mechanism

- **A skill or prompt that must be followed every time.** Models can skip instructions. A rule that must hold, such as "never write to generated files", needs an extension that blocks the tool call.
- **An extension that only adds text to the prompt.** Use `AGENTS.md` or `APPEND_SYSTEM.md`.
- **A custom tool that wraps one CLI command.** The model already has `bash`. A tool earns its place when it trims output, validates input, keeps state or returns structured data.
- **An MCP server for one local script.** A skill with the script costs no process and no tool context.
- **A subagent for a short lookup.** It starts with an empty context and has to find everything again.

## Verify

Problems in a file show up in the result of the `write` or `edit` that caused them. Fix them before going on. For files changed in another way, run `pi_dev` with `action: "check"`.
