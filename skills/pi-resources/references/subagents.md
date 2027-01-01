# Add pi subagents

Pi has no subagents of its own. An extension, the runner, reads agent files and starts the agents. Without one, agent files do nothing.

## Workflow

1. **Find the runner.** `pi_dev` with `action: "doctor"` reports agents without one. If the session has a `subagent` tool, a runner is installed: its package is in `packages` of `settings.json`, or its code is under `extensions/`.
2. **Without a runner,** suggest the community package `pi-subagents`, and say that it runs with full permissions. Only after the user's yes: `pi install npm:pi-subagents`, or with `-l` for the project. Pi's own `examples/extensions/subagent/` is a small alternative to copy and maintain.
3. **Read the format of that runner.** For `pi-subagents` that is `docs/agents.md` in its package folder. Fields differ between runners, and unknown ones are ignored or rejected.
4. **Write the agent** in `.pi/agents/<name>.md` or in `agents/<name>.md` of the user folder. Pi's example reads project agents only when the call sets `agentScope: "both"` or `"project"`.

## Agent file

This works with `pi-subagents` and with pi's example:

```markdown
---
name: route-finder
description: Finds the code that handles an HTTP route and returns exact locations
tools: read, grep, find, ls
---

Find the code for the given route. The reader has not seen any of these files.

Return:

- `path:start-end`: what is there and why it matters
- open questions

Do not propose changes.
```

- **`name` and `description`** are required.
- **`tools`** holds lowercase pi names. Adding `bash` allows writes, whatever the prompt says. A tool of an extension works only if the child loads that extension.
- **`model`:** leave it out of project agents, since teammates use other providers.

## Design

- Delegate for a clean context or for parallel work. A short task is cheaper in the main session.
- The child knows nothing about the conversation. Define the input it gets and the exact output it returns.
- A name that the runner already uses replaces that agent. Choose another one unless that is the goal.
- A child has the user's permissions. `tools` limits the model, not the process. Guard extensions may not be loaded in it: look that up for the runner.

A test with real models costs one run per agent. Ask first.
