# @devastion/pi-dev

A package for the [Pi coding agent](https://pi.dev) that helps you build extensions, skills, prompts, subagents, MCP configuration and packages for it, and checks them against the pi version you use.

**Status:** in development and not published. The command line, the `pi_dev` tool, the `/pi-dev` command, the automatic checks, six skills, two agents, scaffolding and the repository scan work.

## Install

```bash
pi install git:github.com/devastion/pi-dev
```

It is an ordinary pi package: `pi config` and the package filters in `settings.json` can turn its extension and its skills off.

## In pi

Six skills load when they fit: `pi-extension`, `pi-resources` (skills, prompts, subagents, MCP, settings), `pi-package`, `pi-automate`, `pi-doctor` and `pi-scan`.

The tool and the automatic checks are active in folders that contain pi work: a project with a `.pi/` folder, a pi package, or pi's own user folder. Elsewhere only the skills and the `/pi-dev` command are visible, and `/pi-dev on` turns the rest on for the session.

While it is active:

- **The agent gets the `pi_dev` tool**, which tells it where the docs of the installed pi are, the rules for pi work, and runs the checks below.
- **Changed pi files are checked** right after each `write` or `edit`. This includes extensions, skills, prompts, themes and local packages that `settings.json` lists outside `.pi/`.
- **Before the agent finishes, everything that changed during the run is checked,** whichever tool changed it. Extensions, including those whose imported files changed, are type-checked and started in a separate pi. Errors go back to the agent, at most 3 times per request. Starting an extension runs its code, so it happens only in folders you trust. Pi does not ask about every folder; where it did not, pi-dev asks, and your answer counts for the session. Without an answer it asks again next time. An extension it may not start is reported as not load-tested.
- **A reload is offered** once the agent is done, when it changed something pi has loaded. Extensions must pass their checks first.

`/pi-dev explain <name>` says why a skill, prompt, theme, extension, agent, MCP server, tool, command, package or setting is active, overridden, disabled, untrusted or missing, where it comes from, and what changes it. `kind:name` narrows it, such as `theme:night`.

`/pi-dev prompt` shows the system prompt sections with their size, and the active tools and skills with their sources. `/pi-dev prompt <section>` prints one. Only you see it; the model does not.

`/pi-dev audit <source>` inspects a package before you install it: `npm:<name>[@version]`, a git URL, a folder or a `.tgz`. It installs and runs nothing. It lists what pi would load, install scripts, dependencies, registry facts and the access found in the code: programs, network, secrets, writes outside the project, and handlers that see or change what the model sees. Every host named in the code is listed, and what it cannot follow is listed as hard to read. It says what it could not read and what it does not know, such as dependencies that an `.npmrc` or lockfile redirects. These are facts to look at, and a clean report is not proof of safety.

`/pi-dev trace <extension...> [--prompt <text>] [--call <json>]...` runs one conversation with pi's fake model and lists which handlers ran, in what order, how long they took, what they returned and changed, and which never ran. Each `--call`, such as `{"tool": "bash", "arguments": {"command": "ls"}}`, really runs with your permissions, starting in a temporary folder. Only `pi.on` handlers are traced, not `pi.events`, tools, commands or renderers, nor what a handler does through `pi` or `ctx`.

`/pi-dev tui <extension...> [--run /command] [--keys <keys>] [--widths 40,80,120]` shows what an extension draws. It starts pi with only those extensions in a private tmux server at each width, runs the command, sends the keys and prints the screen. It needs tmux.

Both run the extension's code, so they ask first where you have not trusted the folder. Pi starts with an empty configuration, without your credentials, and sends nothing to a model. The payload that `before_provider_request` handlers see in a trace is a stand-in with only `model` and `messages`.

`/pi-dev release [dir]` checks a package before you publish it. It packs it with npm, compares the archive with the folder, installs it in a temporary folder and loads its extensions from there. That runs the package's `prepack` and `prepare` scripts and its code, so it asks first where you have not trusted the folder. It never publishes.

`/pi-dev import claude [--from <dir>] [--user]` converts Claude Code skills, commands, agents and MCP servers to pi. It shows the plan and asks before writing.

`/pi-dev upgrade` shows what a newer pi version would break in your files, before you install it. `/pi-dev upgrade 1.11.0` does the same for an update you already made.

With [pi-subagents](https://www.npmjs.com/package/pi-subagents) installed, two read-only agents are available in every project: `pi-researcher` answers questions from the installed pi's docs and source, and `pi-extension-reviewer` reviews extensions.

`/pi-dev scan` looks for evidence in the repository, proposes at most ten additions to its `.pi/` with their cost, and creates the ones you pick. It works in any project.

`/pi-dev triggers <skill folder>` tests whether a model opens a skill when it should, from the cases in the skill's `evals/triggers.json`. It shows the most model requests pi will make and asks first; a provider may resend a failed one.

`/pi-dev evals <skill folder>` runs each task in the skill's `evals/tasks.json` on the current model, with and without the skill, and compares. It shows the number of runs and the most model requests, and asks first.

`/pi-dev sessions` looks through your saved sessions of this folder for requests and corrections you repeat in at least three of them, and suggests a prompt template or a line for `AGENTS.md`. `--all` reads every folder and `--days <n>` changes the 90-day window. It runs only when you ask, sends and writes nothing, and only you see the result; the model does not. Pi does not record who wrote a message, so messages sent by extensions can be included. Corrections are recognized in English only.

`/pi-dev new extension|skill|prompt|agent|theme|package <name>` creates a working starting point; add `--tested` to an extension or package to get a test with pi's fake provider. A theme starts as a copy of pi's dark theme. `/pi-dev new mcp <name> -- <command...>` or `--url <url> [--bearer-token-env-var NAME]` adds a server to `mcp.json`.

`/pi-dev fix [file...]` shows the fixes the checks offer and applies them after you agree.

Escape stops `audit`, `evals`, `trace`, `triggers` and `tui` while they run, and the type checks and load tests that the agent runs with the `pi_dev` tool.

`/pi-dev cost` shows how many tokens your tools, skills and instructions add to every request, and where they come from.

To turn the automatic parts off, in the user or project `settings.json`:

```json
{
  "piDev": {
    "checkEdits": false,
    "checkBeforeFinish": false,
    "offerReload": false
  }
}
```

## Command line

`pi install` does not put `pi-dev` on your PATH, and an install from git does not build it. Until the package is on npm, build and link it from a checkout:

```bash
git clone https://github.com/devastion/pi-dev && cd pi-dev
vp install && vp pack
npm link        # puts pi-dev on PATH; npm unlink -g @devastion/pi-dev removes it
```

```bash
pi-dev check .pi/settings.json         # schema, frontmatter and types of single files
pi-dev check --fix .pi/settings.json   # apply the fixes of the checks
pi-dev doctor --fix                    # same for the project and its packages; --user adds pi's user folder
pi-dev load .pi/extensions/guard.ts    # start extensions in a separate pi and list what they register
pi-dev trace ext.ts                    # which handlers ran, how long they took and what they changed
pi-dev tui ext.ts --run /menu --keys "Down Enter" --out screens  # the screen at 40, 80 and 120 columns
pi-dev doctor --load                   # everything that applies in this folder
pi-dev new skill release-notes         # create an extension, skill, prompt, agent, theme, MCP server or package
pi-dev changelog --from 1.11.0         # changes in pi that can affect your files
pi-dev explain compaction.enabled      # why something is or is not active, and which file decides
pi-dev audit npm:some-pi-package       # what a package loads and can access, before you install it
pi-dev release                         # pack, compare, install and load a package; runs its code
pi-dev import claude                   # plan the conversion of .claude/ and .mcp.json
pi-dev import claude --apply           # write it; nothing is overwritten
pi-dev evals skills/notes --model provider/id  # plan a comparison with and without a skill; --yes runs it
pi-dev doctor --json                   # one JSON document, for scripts
pi-dev check --github package.json     # annotations in GitHub Actions
```

It needs Node.js 22.19 or later and pi 1.12 or later, and works with npm installs and compiled builds such as Pi-Bolt. `check`, `load`, `trace`, `tui`, `doctor` and `release` exit with 1 when they find errors, so they also work in CI.

- **Nothing from a project runs unless you trust it:** not its pi in `node_modules`, its TypeScript, its extensions or the commands in its settings. You trust it with a decision saved by pi, `defaultProjectTrust: "always"`, or `--approve` for one run. In CI, pass `--approve` if you want the project's own tools.
- **`load`, `trace`, `tui` and `release` run the code you name** with your permissions. They use an empty pi configuration, but that is not a sandbox. `load`, `doctor --load`, `release` and the automatic load test also pass on your environment variables, API keys included, because an extension may need them to load, and so does `evals`; `trace` and `tui` leave them out.
- **Types and schemas** come from a trusted project's own pi and TypeScript when the version matches. Otherwise `--download` fetches them from npm (about 200 MB per pi version, without install scripts) into `~/.cache/pi-dev`. A member that the types lack, but the running pi documents, is a warning instead of an error.
- **`doctor` also checks what `settings.json` brings in.** Listed files and local packages are checked like your own, installed npm and git packages get at most one warning each, and missing packages and paths are reported.
- **Instruction files** such as `AGENTS.md` and `SYSTEM.md` are checked for missing links and paths, hidden files and size.
- **`--json`** prints `{ ok, findings: [{ severity, code, file, line?, message, fixable }], heading?, text?, error? }` and nothing else on stdout. With **`--github`**, nothing from a checked file runs as a workflow command.
- **`release` and `audit` unpack archives themselves** and accept only files and folders, up to 100 MB packed, 500 MB unpacked and 50,000 entries. They refuse an archive that npm could unpack differently. `audit` works in a separate process and gives up after 3 minutes; it then reports that nothing is known about the package.
- **`import claude`** lists what pi can't carry over, such as hooks, permission rules or `!` commands, with what would replace it. Credentials it recognizes are left out, and a command or agent that holds one is not converted, but skill folders are copied without looking for credentials, except that `.env` files are left out.
- **`evals`** reads `evals/tasks.json` in the skill folder: a list of `{ "name", "prompt", "files"?, "maxRequests"?, "bash"?, "checks" }`. `files` is a folder in `evals/` that is copied into the working folder, and `maxRequests` is 10 unless you set it. A check is `{ "file", "contains"? }`, `{ "answer" }` or `{ "command": [program, ...args] }`. The model's tools run with your permissions; the temporary folder is not a sandbox. Command checks and `bash` tasks need a trusted folder or `--approve`.

## Development

```bash
vp install      # install dependencies
vp run dev      # start Pi with this package loaded
vp check        # format, lint, and type-check
vp test         # run the tests
vp pack         # build the command line into dist/; npm runs it before packing, unless ignore-scripts is on
```

To also run the tests against another pi, such as a compiled build: `PI_DEV_TEST_PI=$(which pi) vp test`.

Run `/reload` inside Pi to pick up source changes.

`vp install` turns on the Git hooks in `.vite-hooks/`:

- `pre-commit` formats, lints and type-checks the staged files.
- `commit-msg` accepts subjects of up to 72 characters, without a type prefix such as `feat:` and without AI or co-author trailers.
- `pre-push` runs `vp check` and all tests, which takes about 2 minutes.

`vp hooks status` shows whether they are active, and `vp hooks enable` turns them on.

## Structure

- `extensions/index.ts`: connects everything to pi. While it exists, pi loads no other file in `extensions/`.
- `extensions/`, apart from that: the checks, the load test, the commands, the command line (`cli.ts`) and, in `session/`, the code that runs inside a pi session.
- `agents/`: agents for pi-subagents.
- `skills/`: the skills, which pi loads like those of any package.
- `extensions/session/ground-rules.md`: the rules for the agent.

Dependencies:

- Packages Pi provides (`@earendil-works/pi-*` and `typebox`) belong in `peerDependencies` as `*`, with a matching dev dependency. Other runtime packages belong in `dependencies`.

## Security

[SECURITY.md](SECURITY.md) says how to report a vulnerability, and what counts as one.
