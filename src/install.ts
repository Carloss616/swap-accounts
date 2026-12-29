import { SWAP, type Agent } from './accounts'

export interface InstallHelp {
  command: string
  /** A program the command needs and this computer lacks. */
  needs: string | null
  guide: string
}

const XSWAP = 'https://github.com/maddada/codex-swap'
/** What decides the command, looked for on this computer. */
export const INSTALLERS = ['brew', 'uv', 'pipx'] as const

/** The one command that suits this computer; the person runs it. */
export function installHelp(agent: Agent, found: readonly string[], windows: boolean): InstallHelp {
  if (SWAP[agent] === 'cswap') {
    const pipx = !found.includes('uv') && found.includes('pipx')
    return {
      command: pipx ? 'pipx install claude-swap' : 'uv tool install claude-swap',
      needs: pipx || found.includes('uv') ? null : 'uv',
      guide: 'https://github.com/realiti4/claude-swap#installation'
    }
  }
  const script = `${XSWAP}/releases/latest/download/install`
  const command = windows
    ? `irm ${script}.ps1 | iex`
    : found.includes('brew')
      ? 'brew tap maddada/tap && brew trust --formula maddada/tap/codex-swap && brew install maddada/tap/codex-swap'
      : `curl -fsSL ${script}.sh | sh`
  return { command, needs: null, guide: `${XSWAP}#install` }
}
