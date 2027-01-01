# Build pi terminal UI

Read `docs/tui.md` before writing a component.

## Use the least UI that works

| Need                                    | Use                                                                |
| --------------------------------------- | ------------------------------------------------------------------ |
| A choice, yes/no or text                | `ctx.ui.select()`, `confirm()`, `input()`, `editor()`              |
| A short message or ongoing state        | `notify()`, `setStatus()`                                          |
| Lines near the editor                   | `setWidget()` with a string array, which also works in RPC clients |
| A searchable or settings list           | `SelectList` or `SettingsList` inside `ctx.ui.custom()`            |
| A floating panel                        | `ctx.ui.custom(..., { overlay: true })`                            |
| Nicer tool output                       | `renderCall` and `renderResult` on the tool                        |
| Another look for a built-in or MCP tool | `pi.registerToolRenderer()`                                        |
| A different editor                      | A subclass of `CustomEditor`                                       |

`pi-tui` already has `Text`, `Markdown`, `Box`, `Container`, `VStack`, `HStack`, `Input`, `SelectList`, `SettingsList`, `ScrollView` and `Loader`. Compose them before drawing lines by hand.

## Closest examples

Read one before starting: `preset.ts` and `tools.ts` (lists), `qna.ts` (cancellable work), `modal-editor.ts` (editor), `custom-footer.ts`, `widget-placement.ts`, `overlay-qa-tests.ts` (positioning and focus), `built-in-tool-renderer.ts` (replaces the tools; prefer `registerToolRenderer()`, documented in `docs/extensions.md`).

## Rules that are easy to get wrong

- **Guard with `ctx.mode === "tui"`.** `ctx.hasUI` is also true in RPC mode, where `custom()` returns `undefined` and component factories are ignored.
- **Width is terminal columns, not string length.** Every line must fit. Use `truncateToWidth()`, `visibleWidth()` and `wrapTextWithAnsi()`.
- **Never modify lines returned by another component's `render()`.** They are cached and shared. Copy first.
- **After a state change:** invalidate, then `tui.requestRender()`. Clear caches in `invalidate()`, because a theme change calls it.
- **Keys:** use the injected `keybindings.matches(data, "tui.select.confirm")`. Hardcoded keys ignore the user's configuration.
- **Colors:** use the theme passed in. Strings with stored colors stay wrong after a theme switch.
- **Key hints in renderers:** `context.keyHint()` for tools and `options.keyHint()` for messages and entries, not an imported `keyHint()`, which may come from a second copy of pi.
- **Text input inside a container:** implement `Focusable` and pass `focused` to the child, or input-method windows appear in the wrong place.
- **Close with `done()`.** Do not call `hide()` on an overlay that `ctx.ui.custom()` created.
- **Editors:** extend `CustomEditor`, not `Editor`, and pass unhandled keys to `super.handleInput()`. Wrap the previous editor from `getEditorComponent()` so other extensions keep working.
- **Mouse input exists only in fullscreen mode.** Give every action a key.
- **Renderers:** handle `isPartial`, keep the collapsed view short, and show detail when `expanded`.

## Verify

1. Unit-test `render(width)` for a narrow and a normal width: no line wider than `width`, and the selected item visible. Test input by calling `handleInput()` and checking what `done` received.
2. Look at it in a real terminal. With tmux installed, this needs no model:

   ```sh
   pi-dev tui <extension> --run "/<command>" --keys "Down Enter" --widths 40,80,120
   ```

   Inside pi it is `/pi-dev tui <extension> --run /<command> --keys Down Enter`. For each width it starts pi in regular TUI mode with only the named extensions, waits for the screen to settle, and prints it. It runs the extension's code, and no model is reachable.

   It reports a crash such as a line wider than the terminal, an extension that does not load, an unknown command and a screen that never settles. `--keys` takes tmux key names; other words are typed as text. `--out <dir>` writes one file per width, to commit and compare after a change.

   Regular mode is what makes pi throw on a wide line. The default fullscreen mode cuts the line off without a word, so check fullscreen-only features by hand.
