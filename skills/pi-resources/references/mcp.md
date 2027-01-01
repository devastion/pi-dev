# Configure MCP servers for pi

Read `docs/mcp.md`. Prefer `pi mcp add` over editing JSON, because it validates the entry.

```sh
pi mcp add <name> --description "<what it offers>" -- npx -y <package>
pi mcp add <name> --url https://example.com/mcp --bearer-token-env-var EXAMPLE_TOKEN
```

Add `-l` to write the project's `.pi/mcp.json` instead of `~/.pi/agent/mcp.json`. Put shared servers that the repository needs in the project, and personal ones in the user file.

## Decide

1. **Is MCP needed?** One script or a CLI the model can already run with `bash` needs a skill at most.
2. **Credentials.** `${ENV_VAR}` in `env` and `headers`, or `!command` as the whole value. OAuth servers need none: the user runs `pi mcp login <name>` or `/mcp`. `auth: { provider }` works only in the user file.
3. **Exposure,** which decides how the model reaches the tools:

   | Value                | Use for                                                                                |
   | -------------------- | -------------------------------------------------------------------------------------- |
   | `codemode` (default) | Most servers. Scripts call and filter the tools, and prompts stay small.               |
   | `deferred`           | Large servers whose tools should be called directly after a search                     |
   | `direct`             | A few tools used all the time. The first prompt waits up to 10 seconds for the server. |
   | `hidden`             | Tools that must not be reachable                                                       |

   `toolExposure` sets single tools or patterns, such as `"delete_*": "hidden"`. Hide destructive tools the task does not need.

4. **Description.** One sentence. It is how the model finds the server before it connects.

## Moving servers from another agent

- Pi does not read `.mcp.json`. Entries under `mcpServers` can be copied over, with one change: pi fills in variables only in `env`, `headers` and `oauth.clientSecret`. Replace variables in `command`, `args` and `url`, and every `${VAR:-default}`.
- SSE is not supported. Servers often offer streamable HTTP at `/mcp` instead of `/sse`.
- `command` is one executable. Arguments go into `args`.
- A project entry with `command`, `url` or `type` replaces the whole user entry of that name, credentials included. Without them it can set only `enabled`, `exposure` and `toolExposure`.
- To turn off a user server in one project, add `{ "enabled": false }` under its name in `.pi/mcp.json`.

## Verify

`pi mcp list` connects to every enabled server and prints tools and errors. That starts the configured programs and contacts their hosts, so say which ones first. It reads a project file only when the project is trusted.

If tools stay missing: look at the state in `/mcp`, then `~/.pi/agent/mcp.log`, then whether another extension replaced `/mcp`.
