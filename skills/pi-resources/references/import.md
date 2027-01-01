# Move Claude Code configuration to pi

Run `pi-dev import claude`, or `/pi-dev import claude` in pi. It prints what would be converted and what pi cannot do. Nothing is written until `--apply`, or until the user confirms in pi.

```sh
pi-dev import claude                 # this project: .claude/, .mcp.json, CLAUDE.md
pi-dev import claude --from <dir>    # the Claude Code files of another project
pi-dev import claude --user --apply  # skills, commands and agents of ~/.claude
```

Run it in the project root. It never changes the source and never overwrites a file.

| Claude Code             | pi                    |
| ----------------------- | --------------------- |
| `.claude/skills/<name>` | `.pi/skills/<name>`   |
| `.claude/commands`      | `.pi/prompts`         |
| `.claude/agents`        | `.pi/agents`          |
| `.mcp.json`             | `.pi/mcp.json`        |
| `CLAUDE.md`             | read by pi as it is   |
| hooks and permissions   | listed, write by hand |

## Finish the job

The findings are the work that is left. Go through them with the user:

- Set the environment variables named in place of literal credentials. Never read a credential from the source to fill it in.
- Rewrite text that relies on ``!`command` ``, `@file` or argument placeholders in skills.
- Replace a hook or a `deny` rule with an extension on `tool_call`. Use the `pi-extension` skill.
- Install a subagent runner if agents were converted and none is installed. See `references/subagents.md`.
- A server added with `"enabled": false` needs the change its finding names before it is turned on.

If Claude Code should keep using a skill too, move it into `.agents/skills/`, which pi reads.
