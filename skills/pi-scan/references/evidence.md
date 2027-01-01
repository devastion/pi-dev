# Where to look for evidence

Skip what does not apply. In a large repository or monorepo, ask which part matters, or start with the most active one.

## Shape and commands

```sh
git rev-parse --is-shallow-repository
git ls-files | cut -d/ -f1-2 | sort | uniq -c | sort -rn | head -40
git ls-files | grep -iE '(^|/)(package\.json|makefile|justfile|taskfile\.ya?ml|pyproject\.toml|cargo\.toml|go\.mod|(docker-)?compose.*\.ya?ml)$' | grep -vE '(^|/)(test|tests|fixtures|examples)/'
git ls-files .github .gitlab-ci.yml
```

A shallow clone has almost no history, so the counts below mean nothing. Ask before running `git fetch --shallow-since='6 months ago'`.

Compare the scripts with the CI jobs. A step that only CI runs is a common reason for failed pull requests, and a good `AGENTS.md` line.

## What people do repeatedly

```sh
# Kinds of work, for conventional commits
git log --since='6 months ago' --format=%s | sed -E 's/^([a-z]+(\([^)]*\))?).*/\1/' | sort | uniq -c | sort -rn | head -25

# Most changed files that still exist
git log --since='6 months ago' --relative --name-only --format= | grep . | sort | uniq -c | sort -rn | head -200 |
  while read -r count file; do [ -e "$file" ] && echo "$count $file"; done | head -40
```

Files that change together in several commits point to a procedure. A route, its test, its schema and its client is one example. Confirm by reading two or three such commits: `git log -5 --stat -- <path>`.

Fixes that repeat point to a trap: `git log --since='6 months ago' -i --grep='forgot\|regenerate\|revert\|lint\|flaky' --oneline`.

With `gh` signed in, comments on recent pull requests show what reviewers keep asking for. Read a few; do not post.

## What must not be touched

```sh
git grep -lIiE '@generated|do not edit|auto-?generated' | head -40
cat .gitattributes 2>/dev/null | grep -E 'generated|vendored'
git ls-files | grep -iE 'migrations?/|vendor/|\.lock$|-lock\.|\.env'
```

Also search the guidance files for hard rules: `grep -nE 'Never|Do not|Always|MUST' AGENTS.md CLAUDE.md CONTRIBUTING.md`. A rule about a file or a command that a check can recognize is the best evidence for a guardrail, because a model can forget the text. See whether CI or a git hook enforces it already.

Find the command that regenerates each generated file. A guard that names it helps the model recover. A bare block does not.

Never open `.env` files or other secrets. Their names and the keys in `.env.example` are enough.

## Noisy or slow commands

Look for test, build and lint scripts without a filter option, and for logs in CI of several thousand lines. A tool that runs the affected part and trims the output is worth more than a wrapper around the full command.

## Services

Look at dependencies, environment variable names, docs and workflow files. Propose an MCP server only when it is official or already used by the team, and when the CLI that `bash` can call is not enough.

## Existing agent files

```sh
ls -a .pi .agents .claude .cursor .github/copilot-instructions.md .mcp.json AGENTS.md CLAUDE.md 2>/dev/null
```

Pi reads one context file per folder: `AGENTS.override.md`, else `AGENTS.md`, else `CLAUDE.md`. Add lines to the one that is read. A new `AGENTS.md` next to an existing `CLAUDE.md` hides it. Pi also reads `.agents/skills/`. Do not repeat what these files already say.

Settings of other agents, such as `.mcp.json`, often hold tokens. List only the server names: `jq '.mcpServers | keys' .mcp.json`.

Count the words in `AGENTS.md`: all of it goes into every prompt. A long section about one package or one kind of task is a candidate for a skill. Keep a pointer in `AGENTS.md`. Moving it to an `AGENTS.md` inside that package is different: pi loads that file only when it starts in that folder or below.
