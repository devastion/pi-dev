# Configure pi

| File                            | Scope           | Read                                             |
| ------------------------------- | --------------- | ------------------------------------------------ |
| `settings.json`                 | User or project | `docs/settings.md`                               |
| `keybindings.json`              | User            | `docs/keybindings.md`                            |
| `models.json`                   | User            | `docs/models.md`, `docs/models-configuration.md` |
| `themes/<name>.json`            | User or project | `docs/themes.md`                                 |
| `SYSTEM.md`, `APPEND_SYSTEM.md` | User or project | `docs/configuration.md`                          |
| `AGENTS.md`                     | Any folder      | `docs/configuration.md`                          |

User files are in `~/.pi/agent`, or in `PI_CODING_AGENT_DIR` when set.

## Workflow

1. Read the current file. Look the key up in the docs. **Pi ignores unknown keys silently** in settings and `models.json`, and rejects a theme that has one. Never guess a name.
2. Change only what was asked, and keep everything else in the file.
3. Add the `$schema` line when it is missing:
   `https://pi.dev/schemas/<settings|keybindings|models|theme|mcp>.schema.json`
4. The Markdown files have no check, so read them again. Tell the user to run `/reload`, or to restart pi after removing a tool from `defaultTools`: a reload only adds tools.

Never read, print or edit `auth.json`. Credentials go in through `/login` or an environment variable.

## Traps

- **Project settings override user settings,** but lists of packages and resources are combined. Some keys work only in the user file, such as `defaultProjectTrust` and `httpProxy`.
- **`defaultTools`:** plain names replace the whole selection. `"+codemode"` and `"-write"` change it.
- **`SYSTEM.md` replaces pi's prompt,** including its tool guidance. `APPEND_SYSTEM.md` is almost always the right one. A project file replaces the user file of the same name; they are not merged.
- **Keybindings** replace the default of that action. `[]` turns it off. When a key does nothing, the terminal may not report it: see `docs/terminal-setup.md`.
- **`models.json`** is for services that speak an API pi supports. Ollama needs a dummy `apiKey` to appear in `/model`. To change one field of a built-in model use `modelOverrides`. Anything needing code belongs to `../../pi-extension/references/providers.md`.
- **`compat` flags** describe tested behavior. Do not set them because a service claims to be compatible.
- **Themes:** copy the colors of a complete built-in theme, then change values. Missing required colors make the file invalid. Name the file after the theme.
