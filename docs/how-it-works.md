# How it works

## Parts

| File | What it does |
|---|---|
| `src/worker.ts` | Everything that touches Orca or the machine: the launch hook, sessions, marks, usage |
| `src/panel.tsx`, `src/text.ts` | The panel, in English and Spanish |
| `src/launch.ts` | Reads and writes launch lines |
| `src/accounts.ts` | Folders, sessions and the account of a running process |
| `src/logins.ts` | Turns the JSON of `cswap` and `xswap` into cards |
| `src/marks.ts` | Decides what to do with a title |
| `bin/claude`, `bin/codex` | The wrapper for Orca's Command field; both run the same script |

State lives in `~/.config/swap-accounts`:

- `folders`: a path per line. Alone it means account 1 in both CLIs; otherwise the Claude and the Codex account follow, separated by tabs, as a number or `personal`.
- `sessions`: agent, session and account per line. The last line of a session wins.
- `bin/`: a copy of the wrapper, refreshed at each start, because the plugin's folder can move.

## Launch hook

`agent.launch.before` changes the line just before Orca types it:

| | Saved account | Default login |
|---|---|---|
| Claude | `cswap run 1 -- …` | `claude …;` |
| Codex | `xswap run 1 -- --no-daemon …` | `codex …` |

- After the hook, Orca adds `--plugin-dir` to a plain `claude` line. The `;` stops it: the same folder is already in `CLAUDE_CODE_PLUGIN_DIRS`.
- In Orca's terminals `codex` is a shell function that adds `--no-daemon`. `xswap` goes past it, so the plugin adds the flag. Without it another tab's server can answer.
- Orca gives its MCP servers only to a line that starts with the agent, so with any configured the wrapper runs instead.
- The wrapper also runs when the account is `cswap`'s default login too, because `cswap run` would follow a later switch, and when this cannot be checked within a second.
- Orca waits 2 seconds. The hook refuses by itself after 1.7, so the person reads why. `"onError": "deny"` in the manifest covers a hook that throws, hangs or has no process. It blocks every agent, since only the hook knows which ones it handles.

The hook does not run for chats, for terminals restored after a restart, or for "Resume in Worktree".

## Which account a session is on

- Only four variables are read from Claude and Codex processes: `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `ORCA_TERMINAL_HANDLE` and, for Codex, `ORCA_CHAT_SCRATCH_DIR`. `grep` filters them before they reach the plugin.
- A Codex chat matches its process through the scratch folder's id, which is the pane's UUID with two digits changed.
- An idle chat has no process, so its last known account is shown.
- When something does not match, the account is "Unidentified". Never guess.

## Usage

`cswap list`, `cswap status` and `xswap usage`, with `--json`, run only while the panel is visible and at most every 5 minutes each. Emails, organizations and plans are shown but never stored or logged; only numbers and aliases are kept.

`xswap usage` exits with 1 when an account fails, but its output says why.

## Titles

Orca does not tell whether a person typed a title. For a terminal, the plugin clears the name and looks at what is left. A chat's name cannot be cleared, so only chats born while the plugin runs are marked.

## Orca, worth knowing

- A session that a chat holds cannot start in a terminal by its id; it has to be forked.
- A workspace's id in the hook is `<project>::<path>`, not the one `workspace.list` gives.
- `orca plugin dev reload` does not restart the worker; unloading and loading does.
- Panel components: `List` takes only `ListItem`, `Link` takes only text, `Image` takes no SVG, and status bar items take no image.
