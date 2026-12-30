# Swap Accounts

An [Orca](https://orca.dev) plugin that opens and resumes Claude Code and Codex with the right account, and shows which one each session uses.

It works with the accounts you saved in [cswap](https://pypi.org/project/claude-swap/) (Claude) and [xswap](https://github.com/maddada/codex-swap) (Codex). It never switches the global account and never reads a token.

| Light | Dark |
|---|---|
| ![Panel, light theme](docs/panel-light.png) | ![Panel, dark theme](docs/panel-dark.png) |

## Which account a session gets

1. The one you pick in the panel.
2. For a resumed session, the one it was last used with.
3. The one of its folder, if the folder is in **Settings → Folders**. The innermost folder wins.
4. The default login of the CLI, called Personal.

If a saved account cannot start, you get an error. It never falls back to Personal.

## Install

Needs macOS, Orca 1.4.259 or later, and `cswap` or `xswap` for any account besides the default login. **Add account** in the panel shows the command to install the one that is missing.

```sh
orca plugin install Carloss616/swap-accounts
```

Orca shows what the plugin may do and stops there: run the command it prints last to approve and install it. **Until then, sessions open with the default login.**

To update, run `orca plugin update carloss616.swap-accounts`.

## Use

- **Panel:** the accounts of this folder in large, with their usage, and the others in a line each. Every one has a button that opens a session with it.
- **Badge:** each account has a name, two letters or an icon, and a colour. Press any account, also this folder's, to change them. Claude and Codex accounts with the same email share one badge, unless you separate them.
- **Folders:** in Settings, choose the account of each folder once for both CLIs, or one for each.
- **Add account:** opens a terminal where you sign in. Your default login does not change.
- **Resume with another account:** past sessions of this workspace. A session that was a chat continues as a copy, in a terminal.
- **CLIs you use:** in Settings, turn off Claude or Codex and the panel and the status bar leave it out. New sessions of it still follow the folder.
- **Conversations:** the panel says whether your accounts share their conversations, for each CLI, and its page says what that means. `cswap` joins those of every saved Claude account with the default login's unless told otherwise: turn it off there for work that must stay apart. A session then resumes only with the account that has it. For Codex, its page separates one account at a time; that needs `xswap` 0.3.9 or newer.
- **Moving what was shared:** once Claude's are apart, that page lists the folders still with the default login that belong to a saved account, and moves them there with their memory. It never joins or replaces a folder, and leaves one with an open session where it is.
- **Command palette:** Claude or Codex, Work or Personal.
- **Orca's own buttons:** new terminals follow the folder without any setting.
- **Title marks:** `[AL] Fix the login`, with the letters of the badge, or another style. Names you typed are never changed.

Orca tells plugins about new terminals only. For **chats, and sessions that Orca itself reopens**, paste the line shown in Settings → Chats and reopened sessions into Orca's Command field. The plugin sees that field only when a terminal opens, so it says **Not checked yet** until one does, then **Ready** or **Needs setup**. After pasting the line, open a new terminal of that agent.

| An account | Folders | Resume with another account |
|---|---|---|
| ![An account's badge, folders and usage](docs/account.png) | ![Folders and their accounts](docs/folders.png) | ![Past sessions](docs/resume.png) |

## When the plugin is down

Orca opens no agent in a terminal, of any kind, and the tab says that `carloss616.swap-accounts` failed. This is on purpose: otherwise a work folder would open with the default login.

Orca restarts the plugin by itself. After three failures in a row it stops trying: press **Restart** on Orca's Plugins page, or run `orca plugin restart carloss616.swap-accounts`. To work without the plugin, disable it there; agents then open as if it were not installed.

## Limits

- The command palette still lists a CLI you turned off.
- Chats do not go through the plugin, so the block above does not reach them.
- Codex's "Resume in New Chat" uses the folder's account, not the session's.
- "Claude Agent Teams" cannot use a saved account, so it does not open in a folder that has one.
- With MCP servers set in Orca, the line in the terminal is longer. Nothing else changes.
- Moving a folder takes its conversations and memory. What you typed in it stays in the default login's prompt history (the up arrow).
- Adding a Claude account needs `cswap` 1.0 or later.
- "Unidentified" means the running process does not tell its account.

## Remove

1. In Settings → Title marks, choose **No mark** for both.
2. In Orca, Settings → Agents, reset the Command of Claude and Codex.
3. Run `orca plugin uninstall carloss616.swap-accounts`.
4. Delete `~/.config/swap-accounts`.

## Change it

[docs/how-it-works.md](docs/how-it-works.md) explains the parts and what Orca does around them.

Load your copy with `orca plugin dev load .`. Its id is then `local.swap-accounts`, and after a change to `orca-plugin.json` the plugin stops until you approve it again. Uninstall the published one first, or both will act on every launch.

```sh
npm install
orca plugin types .
npm run typecheck
orca plugin test .
orca plugin check .
orca plugin validate .
```

## Credits

The Claude and OpenAI logos come from [Lobe Icons](https://github.com/lobehub/lobe-icons) ([MIT](assets/LICENSE-lobe-icons.txt)), unchanged. They are trademarks of Anthropic and OpenAI, which do not sponsor or endorse this plugin.

## License

[MIT](LICENSE), © 2026 Carlos Espinoza. It does not cover the Claude and OpenAI logos: see Credits.
