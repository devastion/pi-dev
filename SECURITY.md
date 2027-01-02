# Security

## Supported versions

pi-dev is not published yet. Only the latest commit on `main` gets security fixes.

## Report a vulnerability

Use [GitHub's private form](https://github.com/devastion/pi-dev/security/advisories/new), not a public issue. Include:

- the pi-dev commit, the pi version and your operating system
- the steps or files that show the problem
- what an attacker gains

Leave out real credentials.

## What counts

- Code, commands or settings of a project run although you did not trust it.
- `audit` installs or runs the package it inspects.
- Unpacking an archive writes outside its folder.
- Text from a checked file runs as a workflow command with `--github`.
- pi-dev prints credentials, or copies ones it recognizes into files that `import claude` converts.

## What does not

- Code you trusted or chose to run has your permissions. `load`, `trace`, `tui`, `release` and `evals` are not sandboxes.
- `load`, `doctor --load`, `release`, `evals` and the automatic load test pass your environment variables, API keys included, to the code they run.
- `import claude` copies skill folders without looking for credentials in them. It leaves out only `.env` files.
- A package is malicious although `audit` showed nothing unusual. Its report lists facts and is not proof of safety.

Report problems in pi itself to [pi](https://github.com/earendil-works/pi).
