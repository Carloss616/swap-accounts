export type Agent = 'claude' | 'codex'
/** The plain login, or the number of an account saved in cswap or xswap. */
export type Account = string

export const AGENTS: readonly Agent[] = ['claude', 'codex']
export const PERSONAL: Account = 'personal'
/** What a line of the folders file means when it names no account. */
export const FIRST: Account = '1'
export const SWAP = { claude: 'cswap', codex: 'xswap' } as const

export const isAgent = (value: unknown): value is Agent => value === 'claude' || value === 'codex'

export interface AgentProcess {
  agent: Agent
  account: Account | null
  terminalId?: string
  sessionId?: string
  resumed: boolean
  scratch?: string
}

/** For `grep -E` right after `ps`, so nothing else reaches the worker. */
export const ARGUMENTS = '^ *[0-9]+ |(--resume|--session-id|resume)[ =][0-9a-f-]{36}|/chat-scratch/[0-9a-f]{32}'
export const ENVIRONMENT = '^ *[0-9]+ |(^| )(CLAUDE_CONFIG_DIR|CODEX_HOME|ORCA_TERMINAL_HANDLE)=[^ ]*'
/** Only for Codex: a Claude chat has it in its arguments. It can have spaces. */
export const CODEX_CHAT = '^ *[0-9]+ |(^| )ORCA_CHAT_SCRATCH_DIR=[^=]*/chat-scratch/[0-9a-f]{32}'

export function agentPids(ps: string): Map<string, Agent> {
  const pids = new Map<string, Agent>()
  for (const line of ps.split('\n')) {
    const [, pid, name] = /^\s*(\d+)\s+(?:.*\/)?(\S+)\s*$/.exec(line) ?? []
    if (pid && isAgent(name)) pids.set(pid, name)
  }
  return pids
}

/** Groups `grep -noE` output, `<line>:<match>`, by each line's pid. */
function byPid(output: string): Map<string, string[]> {
  const rows = new Map<string, string[]>()
  for (const line of output.split('\n')) {
    const at = line.indexOf(':')
    if (at < 0) continue
    const row = line.slice(0, at)
    rows.set(row, [...(rows.get(row) ?? []), line.slice(at + 1).trim()])
  }
  return new Map([...rows.values()].map(([pid = '', ...fields]) => [pid, fields]))
}

export function parseProcesses(
  argumentLines: string,
  environmentLines: string,
  codexChatLines: string,
  pids: Map<string, Agent>,
  home: string,
  codexHomes: Record<string, Account>
): AgentProcess[] {
  const environment = byPid(environmentLines)
  const codexChats = byPid(codexChatLines)
  return [...byPid(argumentLines)].flatMap(([pid, args]) => {
    const agent = pids.get(pid)
    const variables = environment.get(pid)
    if (!agent || !variables) return []
    // `ps -E` prints the arguments first, so the last match is the variable.
    const env = (name: string) => variables.filter((f) => f.startsWith(`${name}=`)).at(-1)?.slice(name.length + 1)
    const dir = env(agent === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME')
    const chat = agent === 'codex' ? (codexChats.get(pid) ?? []) : args
    return [
      {
        agent,
        account: accountOf(agent, dir, home, codexHomes),
        terminalId: env('ORCA_TERMINAL_HANDLE'),
        sessionId: args.map((f) => /[= ]([0-9a-f-]{36})$/.exec(f)?.[1]).find(Boolean),
        resumed: args.some((f) => /^(--)?resume[= ]/.test(f)),
        scratch: chat.map((f) => /chat-scratch\/(\w{32})$/.exec(f)?.[1]).filter(Boolean).at(-1)
      }
    ]
  })
}

function accountOf(
  agent: Agent,
  dir: string | undefined,
  home: string,
  codexHomes: Record<string, Account>
): Account | null {
  if (!dir || dir === `${home}/.${agent}`) return PERSONAL
  if (agent === 'codex') return codexHomes[dir] ?? null
  return /\/\.claude-swap-backup\/sessions\/(\d+)-[^/]*$/.exec(dir)?.[1] ?? null
}

/** A chat's pane is its scratch folder's id as a UUID, but for two digits. */
export function isChatOf(paneKey: string, scratch: string | undefined): boolean {
  const pane = paneKey.split(':').at(-1)?.replaceAll('-', '') ?? ''
  const same = (id: string) => id.slice(0, 12) + id.slice(13, 16) + id.slice(17)
  return !!scratch && same(pane) === same(scratch)
}

/** Agent, session and account per line; the last one wins. */
export function parseSessions(text: string): Map<string, Account> {
  const sessions = new Map<string, Account>()
  for (const line of text.split('\n')) {
    const [agent, id, account] = line.split('\t')
    if (agent && id && account) sessions.set(`${agent} ${id}`, account)
  }
  return sessions
}

/** Orca can list a past session twice, newest first. */
export function firstOfEach<T extends { agent: string; sessionId: string }>(sessions: readonly T[]): T[] {
  const seen = new Set<string>()
  return sessions.filter(({ agent, sessionId }) => {
    const key = `${agent} ${sessionId}`
    return !seen.has(key) && seen.add(key)
  })
}

/** A folder and the account each CLI uses in it. */
export type Folder = { path: string } & Record<Agent, Account>

const isAccount = (text: string | undefined): text is Account => /^(personal|\d+)$/.test(text ?? '')

/** A path per line, then both accounts unless they are the first ones. */
export function parseFolders(text: string): Folder[] {
  return text.split('\n').flatMap((line) => {
    const [path, claude, codex] = line.split('\t')
    return path ? [{ path, claude: isAccount(claude) ? claude : FIRST, codex: isAccount(codex) ? codex : FIRST }] : []
  })
}

export const formatFolders = (folders: readonly Folder[]) =>
  folders
    .map(({ path, claude, codex }) => (claude === FIRST && codex === FIRST ? path : `${path}\t${claude}\t${codex}`))
    .map((line) => `${line}\n`)
    .join('')

/** The innermost folder of the list that holds this path. */
export const folderOf = (path: string, folders: readonly Folder[]): Folder | undefined =>
  folders
    .filter((folder) => path === folder.path || path.startsWith(`${folder.path}/`))
    .sort((a, b) => b.path.length - a.path.length)[0]
