# How it works

## Parts

| File | What it does |
|---|---|
| `src/worker.ts` | Everything that touches Orca or the machine: the launch hook, sessions, marks, usage |
| `src/panel.html`, `src/panel.css`, `src/panel.ts` | The page of the panel |
| `src/app.ts`, `src/dom.ts`, `src/text.ts` | What the page shows, how it is drawn, and its texts in English and Spanish |
| `src/identity.ts` | The name, badge and colour of each account |
| `src/launch.ts` | Reads and writes launch lines |
| `src/accounts.ts` | Folders, sessions and the account of a running process |
| `src/logins.ts` | Turns the JSON of `cswap` and `xswap` into cards |
| `src/history.ts` | Finds where Claude keeps each account's conversations, and moves folders of them |
| `src/marks.ts` | Decides what to do with a title |
| `bin/claude`, `bin/codex` | The wrapper for Orca's Command field; both run the same script |
| `bin/add-claude` | Signs in to one more Claude account for `cswap` older than 1.4 |

State lives in `~/.config/swap-accounts`:

- `folders`: a path per line. Alone it means account 1 in both CLIs; otherwise the Claude and the Codex account follow, separated by tabs, as a number or `personal`.
- `sessions`: agent, session and account per line. The last line of a session wins.
- `bin/`: a copy of the wrapper, refreshed at each start, because the plugin's folder can move.

Orca's storage for the plugin keeps the rest: the names, badges and colours, the title marks, the names of the tabs it marked and the CLIs that are off.

## Badges

- A choice is kept by CLI and account. The key is a hash of ids that `cswap` (organization and email) and `xswap` (account and user) give, so it follows the account to another number. Without those ids the key is the number.
- Claude and Codex accounts are paired by email each time the logins are read. Only the pair of numbers is kept, never the email. While Claude is off or `cswap` does not answer, a Codex account keeps its last pair by its key.
- The choice of a pair is kept in its Claude account. Separating it copies the choice to the Codex account.
- `cswap` and `xswap` aliases are the first default for a name. The plugin never writes them.
- A default login that is also a saved account shows once, as the saved one: opening that one is safe if the default login changes later. In a folder that uses the default login it shows as Personal, with a warning if that saved account has folders of its own.
- `cswap` only tells the usage of saved accounts. For a default login that is not one, Personal says to run `cswap add`.

## Adding an account

Neither way touches the default login.

- Codex: `xswap add --login`.
- Claude: `cswap login`, which exists since `cswap` 1.4. Before, `bin/add-claude` does the same: `claude auth login` with a folder of its own in `CLAUDE_CONFIG_DIR`, then `cswap add` with the same folder, then it deletes the folder and its Keychain item. It never logs out, because that would revoke the login just saved.
- Before 1.0, `cswap add` could store the default login under the new email, so the panel asks to update it instead.

## Signing in again

An account's card offers it when its login ends within a week, has ended or is missing. It opens a terminal.

- A saved account: `cswap login <n>` or `xswap login <n>`. The first also renews the default login when that account is the one in use, so a saved default login is renewed this way too.
- A default login that is not saved: `claude auth login` or `codex login`.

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

The hook also tells whether Orca's Command field has the wrapper, since nothing else does. Settings shows, for each agent:

- **Not checked yet**: no terminal of that agent has opened.
- **Ready**: the last one used the wrapper.
- **Needs setup**: the last one did not.

The hook does not run for chats, for terminals restored after a restart, or for "Resume in Worktree".

## Which account a session is on

- Only four variables are read from Claude and Codex processes: `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `ORCA_TERMINAL_HANDLE` and, for Codex, `ORCA_CHAT_SCRATCH_DIR`. `grep` filters them before they reach the plugin.
- A Codex chat matches its process through the scratch folder's id, which is the pane's UUID with two digits changed.
- An idle chat has no process, so its last known account is shown.
- When something does not match, the account is "Unidentified". Never guess.

## Usage

`cswap list`, `cswap status` and `xswap usage`, with `--json`, run only while the panel is visible and at most every 5 minutes each; `cswap` also right after its list of accounts changes. Emails and plans are shown but never stored or logged. Numbers, aliases, organization names and badge letters are kept, to name an account before the tools answer.

`xswap usage` exits with 1 when an account fails, but its output says why.

## Conversations

### Claude

The switch is `cswap`'s own `run.shareHistory`, so it also holds for a `cswap run` typed by hand.

- While it is on, `projects` and `history.jsonl` in each profile (`~/.claude-swap-backup/sessions/<number>-<email>`) are links to `~/.claude`.
- Turning it off removes the links when the account opens its next session. A session open at that moment goes on in a new, partial file.
- What was shared stays in `~/.claude`. Turning it on again merges each profile's history there, but only when that account opens its next session.
- `cswap run 1 --share-history` wins over the setting, and links the profile again. So the panel looks at the link of each profile too, and says when an account still shares although the setting is off, or has not joined yet. It cannot know why.
- With `autoMemoryDirectory` in `~/.claude/settings.json`, which every account uses, project memory is one for all even with history apart.
- The worker looks for each past session's file in `~/.claude` and in the profiles, so the panel offers only the accounts that can go on with it. While history is shared, that is any account for a file in `~/.claude`, and only its own account for one not merged yet.

### Moving folders

With the setting off, the page lists the folders in `~/.claude/projects` that belong to a saved account.

- The account comes from the `cwd` written in each conversation and the folders in Settings, not from the name of the folder. Nothing else in a conversation is used. If one has no `cwd`, or they belong to different accounts, the folder is not listed.
- The profile needs a `projects` folder of its own. If it is still a link, the page says to open and close a session first.
- If the profile already has that folder, it stays. Folders are never joined.
- A folder with an open session stays, and the page names the session. Claude writes one file for each process in `sessions/<pid>.json`, in `~/.claude` and in each profile, also outside Orca. The chats come from Orca's list.
- Each folder moves with one rename, which happens whole or not at all. If one fails, the others still move and the page names the one that did not.
- Everything is checked again when the button is pressed.
- `history.jsonl`, the prompts of the up arrow, is one file for all folders, so it does not move.

### Codex

`xswap list --json` says for each account whether it shares. An account shares after its first `xswap run --share-history`. The panel adds accounts without that flag, so they start separate.

The button runs `xswap run <number> --no-share-history -- --version`, which needs `xswap` 0.3.9. `xswap` separates the account before it starts Codex, and Codex only tells its version, so no session stays open.

- It takes out the links in the account's home and remembers the choice. Earlier conversations stay in the main home (`~/.codex`), and new ones go to the account's own.
- It refuses while Codex runs with that account, while the account is the main Codex login, and when the main `config.toml` sets `sqlite_home`. The button runs it with `XSWAP_STOP_CODEX=never`, so it never closes a session.
- `xswap run <number> --share-history --merge-history` is the way back. It adds the account's conversations to the main home and sets its own folders aside as `own-history-<time>`. The page only explains it, because it mixes them again. `--share-history` alone is refused once the account has a history of its own.
- For each past session, the worker looks for its file by name, without opening it: in `~/.codex/sessions`, which the default login and the accounts that share read, and in the home of each separate account. The panel offers only the accounts that read it. If the file is in neither, or `xswap` does not tell what an account reads, that account is not offered.
- Orca lists only the sessions in `~/.codex`, and leaves out archived ones. So a separate account's own sessions do not show in Resume: open Codex with that account and use its `/resume`.

## Titles

Orca does not tell whether a person typed a title. For a terminal, the plugin clears the name and looks at what is left. A chat's name cannot be cleared, so only chats born while the plugin runs are marked.

## Orca, worth knowing

- A session that a chat holds cannot start in a terminal by its id; it has to be forked.
- A workspace's id in the hook is `<project>::<path>`, not the one `workspace.list` gives.
- `orca plugin dev reload` does not restart the worker; unloading and loading does.
- `orca plugin dev hook` runs the real hook: a bare `claude` or `codex` saves a false **Needs setup** in that Orca. Use it only in one made for tests.
- Orca's panel components cannot draw letters over a logo, so the panel is an HTML page. Its own background is white in a dark theme unless the page sets one.
- Status bar items take no image.
- There is no button in the New tab (+) menu on purpose. A plugin gets one with `newFiles`, but it creates a real `untitled.<extension>` file in the project.
- A session that runs `git add -A` can pick that file up, even when the plugin deletes it at once. Orca also gives no way to rename or close its tab.
