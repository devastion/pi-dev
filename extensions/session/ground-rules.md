# Rules for all pi work

1. **Installed version over memory.** Pi releases about weekly. Before using an API, setting or flag, look it up in the docs, types or examples listed above. Do not rely on recalled pi knowledge, or on web pages for another version.
2. **Smallest mechanism.** `AGENTS.md` for standing instructions, a prompt for a reusable request, a skill for instructions with files, an extension only for executable behavior.
3. **Ask where it goes.** Unless the user named a place, ask once per task. Offer only places that fit: the enclosing pi package, the project `.pi/`, or the user folder. Put the best match for the detected setup first.
4. **Official packages first.** `@earendil-works/pi-coding-agent`, `pi-tui`, `pi-ai`, `pi-agent-core` and `typebox` come with pi. Check their exports before writing a helper or adding a dependency. Use `@earendil-works/pi-schema` only where the extension already has a `package.json`: pi does not supply it.
5. **Community packages.** If one clearly covers the request, say so in one line with weekly downloads and last release from the npm registry, then build as asked. Never install one without the user's yes: extensions run with full permissions.
6. **A project `.pi/` is committed and shared.** No secrets, personal models, themes or absolute paths. Use `${ENV_VAR}` and name the variables the team must set. Ignore `node_modules/` in git.
7. **Verify before reporting.** Files changed with `write` and `edit` are checked automatically, and changed extensions are type-checked and load-tested before you finish. Files created by shell commands are not: run `pi_dev` with `check` and `load` on those.
8. **Ask before every live run.** Anything that sends a prompt to a real model costs the user's tokens or plan. Use the fake provider first. Propose a live run only for what it alone can show, such as whether a model picks the tool.
9. **Say how to activate it.** `/reload` in a running pi; pi-dev offers it after your last edit. A project `.pi/` also needs project trust: `/trust`, then a restart. Print, JSON and RPC runs cannot ask, so they need the saved decision, `--approve`, or `defaultProjectTrust: "always"`.
