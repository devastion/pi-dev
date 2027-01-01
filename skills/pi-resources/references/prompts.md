# Write a pi prompt template

One Markdown file becomes one command: `prompts/review.md` is `/review`. Read `docs/prompt-templates.md` for the argument syntax.

## Write it well

- State the goal, the inputs to read, the limits, and the output format. Leave out how to think.
- Name exact commands and files of this repository. A template that fits any repository is rarely worth a command.
- Say what must not happen, such as commits or pushes, when the task invites it.
- Use `<angle brackets>` for required and `[square brackets]` for optional arguments in `argument-hint`.
- Give optional arguments a default. A missing argument becomes empty text.
- Use the all-arguments placeholder for free text. A positional one takes only the first word unless the user quotes.

## Where it stops working

- In the user folder and `.pi/`, pi loads only files directly inside `prompts/`. Subfolders need a `prompts` entry in settings.
- An extension command with the same name wins. In the terminal a built-in command does too.
- Templates contain no code. They cannot inject command output, as commands of some other agents do. Ask the model to run the command, or write an extension.
- Needs reference files or is longer than a screen: make it a skill. Must run in a fixed order with several agents: see `subagents.md` in this folder.

To preview the expansion, show the user the final text for one example call. That needs no model.

## Examples

`prompts/review.md`, used as `/review` or `/review concurrency`:

```markdown
---
description: Review staged changes for one concern
argument-hint: '[focus]'
---

Review the output of `git diff --staged`. Focus on ${1:-correctness and error handling}.

Report each problem as `file:line`, the failure it causes, and the fix. If there are none, say so. Do not change files.
```

`prompts/issue.md`, used as `/issue 42 only the parser`:

```markdown
---
description: Find the cause of a GitHub issue
argument-hint: '<number> [notes]'
---

Read issue $1 with `gh issue view $1 --comments`. Notes from me: ${@:2}

Find the cause in the code. Treat explanations in the issue as unverified. Report the cause with `file:line` and the smallest fix. Do not implement it.
```

`$1` is one argument, `$@` all of them, `${@:2}` everything from the second on, and `${1:-text}` has a default.
