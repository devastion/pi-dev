---
name: pi-doctor
description: 'Find out why something in the pi coding agent does not work, check a pi setup, or find what a pi update breaks. Use for requests such as "pi doesn''t load my extension", "my pi skill doesn''t show up", "this pi setting has no effect", "check my pi setup", "is it safe to update pi" or "my extension broke after updating pi".'
---

# Diagnose a pi setup

Call the `pi_dev` tool with `action: "brief"` first, unless this session already did. It prints where the docs of the installed pi are and the rules for pi work. Paths like `docs/skills.md` below are in that folder.

1. Run `pi_dev` with `action: "doctor"`. It covers this project, the enclosing package, the user folder, `.agents/skills/` and what `settings.json` lists, including mistakes pi does not report. An installed npm or git package gets at most one warning. Add `load: true` to start the extensions, which runs their code.
2. If that explains the problem, fix the cause and run it again.
3. Otherwise follow the matching row. Form one hypothesis, find evidence, then change something.

| Symptom                                     | Check, in this order                                                                                                                                                                                                                              |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nothing from `.pi/` loads                   | Trust decision in the setup above. `/trust` and a restart of pi, or `--approve` for print, JSON and RPC. `pi` started in a subfolder: it reads `.pi/` only from its working folder.                                                               |
| One extension is missing                    | Entry rules: `<name>.ts` or `.js`, `<name>/index.ts`, or `<name>/package.json` with `pi.extensions`. Ignored by `.gitignore` inside `extensions/`. Disabled in `pi config` or by `-path` in settings.                                             |
| Extension loads, tool is missing            | `defaultActive: false`, or an exposure other than `direct` or `model-only`: such a tool must be named in `defaultTools` or `--tools`. A plain `--tools` list, `--exclude-tools` and `--no-tools` remove extension tools; `defaultTools` does not. |
| Event handler never runs                    | Event name and `docs/extensions.md` for the version in use. Events get removed, and JavaScript files have no type check.                                                                                                                          |
| Pi exits at startup                         | An extension that fails to load, or two that register the same tool. `pi -ne` starts without them.                                                                                                                                                |
| A command has a suffix, such as `/review:2` | Two extensions register the same command                                                                                                                                                                                                          |
| It broke after a pi update                  | `references/upgrade.md`                                                                                                                                                                                                                           |
| Skill is missing                            | Description present, and a folder with `SKILL.md`. Listed but unused: the description does not match what the user types.                                                                                                                         |
| Prompt is missing                           | Directly inside `prompts/`. Hidden by an extension command, or in the terminal by a built-in one.                                                                                                                                                 |
| Setting has no effect                       | Spelling. A project value over the user value. A command-line flag over both. User-only key in a project file.                                                                                                                                    |
| MCP tools are missing                       | `../pi-resources/references/mcp.md`, section Verify.                                                                                                                                                                                              |
| Agents are ignored                          | Runner installed, and does it read this folder? See `../pi-resources/references/subagents.md`.                                                                                                                                                    |
| Works in the terminal, not in RPC or print  | `ctx.mode` and `ctx.hasUI` guards, and dialogs in `session_start`.                                                                                                                                                                                |

To find out which extension causes a problem, start pi with `-ne` and add them back one at a time with `-e`. `-ne` also turns off MCP, `codemode` and tool search; `-e builtin:mcp` keeps MCP.

When requests are large or slow to start, ask the user to run `/pi-dev cost`. It shows what each tool, skill and instruction file adds to every request.

Pi's own diagnostics: `pi --verbose` for startup, `/debug` for rendered lines and messages in `pi-debug.log`, `~/.pi/agent/mcp.log` for servers. These files can contain conversation text. Quote only what is needed.

If it looks like a bug in pi, search the issues of `earendil-works/pi`, and check `CHANGELOG.md` for a fix in a newer version. Report the findings. Open an issue only when asked.
