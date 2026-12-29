import { assert, test } from 'orca/testing'
import { installHelp } from './install'

test('shows the one command that suits the computer, and what it still needs', () => {
  const claude = (...found: string[]) => installHelp('claude', found, false)
  assert.deepEqual([claude('brew', 'uv', 'pipx').command, claude('uv').needs], ['uv tool install claude-swap', null])
  assert.deepEqual([claude('pipx').command, claude('pipx').needs], ['pipx install claude-swap', null])
  assert.deepEqual([claude('brew').command, claude().needs], ['uv tool install claude-swap', 'uv'])
  assert.equal(claude().guide, 'https://github.com/realiti4/claude-swap#installation')

  const codex = (windows: boolean, ...found: string[]) => installHelp('codex', found, windows)
  const latest = 'https://github.com/maddada/codex-swap/releases/latest/download'
  assert.equal(codex(true, 'brew').command, `irm ${latest}/install.ps1 | iex`)
  assert.equal(
    codex(false, 'brew').command,
    'brew tap maddada/tap && brew trust --formula maddada/tap/codex-swap && brew install maddada/tap/codex-swap'
  )
  assert.equal(codex(false, 'uv').command, `curl -fsSL ${latest}/install.sh | sh`)
  assert.deepEqual([codex(false).needs, codex(false).guide], [null, 'https://github.com/maddada/codex-swap#install'])
})
