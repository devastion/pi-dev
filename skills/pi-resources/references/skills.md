# Write a pi skill

Pi follows the Agent Skills format: a folder with `SKILL.md`, and optional `scripts/`, `references/` and `assets/`. Read `docs/skills.md`.

## Workflow

1. **Collect real cases.** Get two or three requests that should trigger it, and what goes wrong today without it. If nothing goes wrong, recommend not adding one.
2. **Write the description first.** Pi shows only the name, description and path to the model. State what it does and when it applies, in the words users type. Limit: 1024 characters.
3. **Write only what the model cannot know:** this project's commands, decisions, traps and formats. Delete general advice.
4. **Move detail out.** Keep `SKILL.md` to the steps and decisions. Put long tables into `references/`, and repeated commands into `scripts/`, with a line that says when to open each.

```markdown
---
name: release
description: Cut a release of this repository. Use when asked to release, tag, publish a version or write release notes.
---

# Release

1. Run `pnpm test`. Stop on any failure.
2. Pick the version from the commits since the last tag: `feat` is minor, `fix` is patch.
3. Read `references/changelog-format.md`, then update `CHANGELOG.md`.
4. Show the diff and wait for approval before tagging.
```

## Moving skills from another agent

- Pi ignores `allowed-tools`, and skills cannot inject command output or substitute variables.
- Arguments after `/skill:name` are appended as a user request. There is no placeholder for them.
- `disable-model-invocation: true` hides the skill from the model. `/skill:name` still works.
- Pi does not read `.claude/skills/`. It does read `.agents/skills/` in the repository and `~/.agents/skills/`. Use those when other tools should share the skill.
- On a name clash the first one found wins, with a warning.

Write paths relative to the skill folder. Pi tells the model where that is.

Whether a model loads the skill at the right moment shows only in live runs. Write `evals/triggers.json` into the skill folder, with requests that should load it and similar ones that should not:

```json
[
  { "query": "Cut a release", "should_trigger": true },
  { "query": "What changed in the last release?", "should_trigger": false }
]
```

Then ask the user to run `/pi-dev triggers <skill folder>`. It shows the most model requests pi will make and asks before it starts. Only the named skills compete in the test: pass a folder of skills to see whether they are told apart. Models that an extension provides do not work in it.

To see whether the skill improves the result, write `evals/tasks.json`:

```json
[
  {
    "name": "release notes",
    "prompt": "Write the release notes for 1.2.0 to NOTES.md",
    "files": "release",
    "checks": [{ "file": "NOTES.md", "contains": "Breaking changes" }]
  }
]
```

`files` is a folder in `evals/` that is copied into the working folder. Other checks are `{ "answer": "text" }` and `{ "command": ["program", "argument"] }`. Check what the user needs, not words that only the skill would use. Then ask the user to run `/pi-dev evals <skill folder>`, which compares runs with and without the skill. It costs several requests per task and asks first.
