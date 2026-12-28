import { execFile } from 'node:child_process'
import { appendFile, chmod, mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { PluginRequestInput } from 'orca/host'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  agentPids,
  AGENTS,
  ARGUMENTS,
  CODEX_CHAT,
  ENVIRONMENT,
  FIRST,
  firstOfEach,
  folderOf,
  formatFolders,
  isAgent,
  isChatOf,
  parseFolders,
  parseProcesses,
  parseSessions,
  PERSONAL,
  SWAP,
  type Account,
  type Agent,
  type AgentProcess,
  type Folder
} from './accounts'
import { parseCommand, picksAccount, quote, resumedIn, shortLine, withResume, type Resume } from './launch'
import { claudeLogins, codexLogins, NOT_INSTALLED, type AgentLogins, type Names, type Row } from './logins'
import { DEFAULT_MARKS, EMOJI, markTitle, nextStep, type Applied, type Marks } from './marks'
import type { OpenSession, RecentSession } from './protocol'
import { accountName, textFor } from './text'

const run = promisify(execFile)
const HOME = homedir()
const STATE_DIR = join(HOME, '.config', 'swap-accounts')
const FOLDERS = join(STATE_DIR, 'folders')
const SESSIONS = join(STATE_DIR, 'sessions')
// The same places bin/claude looks in when PATH is short.
const PATH = [process.env.PATH, join(HOME, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', join(HOME, '.cargo/bin')].join(':')
const INSTALL = {
  cswap: 'uv tool install claude-swap',
  xswap: 'curl -fsSL https://github.com/maddada/codex-swap/releases/latest/download/install.sh | sh'
}
const SETTLE_MS = 1500
const ASK_EVERY_MS = 5 * 60_000
const SHELL_TIMEOUT_MS = 20_000
/** Orca waits 2 s for a launch hook, then opens the session without it. */
const DECIDE_MS = 1700
const CHECK_MS = 1000

/** Orca starts these with its own launcher, which takes no saved account. */
const TEAMS = 'claude-agent-teams'

const STATUS_ITEM = 'account'
/** Orca hands over no key; an installed copy runs in plugins/<key>/<hash>/. */
export const pluginKey = (url: string) =>
  /\/plugins\/([^/]+)\/[0-9a-f]{64}\/src\/worker\.ts$/.exec(url)?.[1] ?? 'local.swap-accounts'

/** An update can move the plugin's folder, so Orca's settings get a copy. */
const wrapperOf = (agent: Agent) => join(STATE_DIR, 'bin', agent)
const shippedWrapper = (agent: Agent) => fileURLToPath(new URL(`../bin/${agent}`, import.meta.url))
const isWrapper = (program: string, agent: Agent) => program === wrapperOf(agent) || program === shippedWrapper(agent)

interface AgentRow {
  orcaSessionId: string
  kind: 'chat' | 'terminal'
  agent: string
  state: string
  title: string | null
  paneKey: string
  worktreeId: string
  terminalHandle?: string
}

interface Session extends OpenSession {
  row: AgentRow
  sessionId: string | null
  resumed: boolean
}

interface Launch {
  agent: Agent
  account: Account
  workspaceId: string
  path: string
  resume?: Resume
  /** Set by the hook once this launch carries the account. */
  terminalId?: string
  refused?: string
}

const shell = async (command: string, ...args: string[]): Promise<string> =>
  (
    await run('/bin/sh', ['-c', command, 'sh', ...args], {
      env: { ...process.env, PATH },
      maxBuffer: 8 << 20,
      timeout: SHELL_TIMEOUT_MS
    })
  ).stdout

const readText = (path: string) => readFile(path, 'utf8').catch(() => '')

async function orcaCli<T>(...args: string[]): Promise<T> {
  const { stdout } = await run(process.env.ORCA_CLI_COMMAND || 'orca', [...args, '--json'], { maxBuffer: 8 << 20 })
  return (JSON.parse(stdout) as { result: T }).result
}

const listAgents = async () => (await orcaCli<{ agents: AgentRow[] }>('agent', 'list')).agents

/** Resolves to `fallback` when the answer fails or takes too long. */
const soon = <T>(answer: Promise<T>, fallback: T, ms = CHECK_MS): Promise<T> =>
  Promise.race([answer.catch(() => fallback), new Promise<T>((done) => setTimeout(done, ms, fallback).unref())])

async function replaceFile(path: string, text: string, mode = 0o644): Promise<void> {
  await writeFile(`${path}.tmp`, text)
  await chmod(`${path}.tmp`, mode)
  await rename(`${path}.tmp`, path)
}

async function installWrappers(): Promise<void> {
  await mkdir(join(STATE_DIR, 'bin'), { recursive: true })
  for (const agent of AGENTS) {
    const shipped = await readFile(shippedWrapper(agent), 'utf8')
    if (shipped !== (await readText(wrapperOf(agent)))) await replaceFile(wrapperOf(agent), shipped, 0o755)
  }
}

const folders = async () => parseFolders(await readText(FOLDERS))

async function saveFolders(list: readonly Folder[]): Promise<void> {
  await mkdir(STATE_DIR, { recursive: true })
  await replaceFile(FOLDERS, formatFolders(list))
}

/** The accounts of a path with its links resolved, as bin/claude does. */
async function folderAccounts(): Promise<(path: string) => Promise<Record<Agent, Account>>> {
  const real = (path: string) => realpath(path).catch(() => path)
  const list = await Promise.all((await folders()).map(async (folder) => ({ ...folder, path: await real(folder.path) })))
  return async (path) => {
    const { claude, codex } = folderOf(await real(path), list) ?? { claude: PERSONAL, codex: PERSONAL }
    return { claude, codex }
  }
}

async function record(agent: Agent, sessionId: string, account: Account): Promise<void> {
  await mkdir(STATE_DIR, { recursive: true })
  await appendFile(SESSIONS, `${agent}\t${sessionId}\t${account}\n`)
}

const isInstalled = async (agent: Agent) => !!(await shell(`command -v ${SWAP[agent]} || true`)).trim()

/** A swap tool's `--json` reply, or null when it gives none. */
async function reply(command: string): Promise<Row | null> {
  try {
    // xswap fails when an account's usage does, but its reply says why.
    const answer = JSON.parse(await shell(`exec ${command}`).catch(({ stdout }) => String(stdout))) as Row
    return answer.error ? null : answer
  } catch {
    return null
  }
}
const rowsOf = (answer: Row | null) => (Array.isArray(answer?.accounts) ? (answer.accounts as Row[]) : null)
const CODEX_ACCOUNTS = 'xswap list --json'
const CLAUDE_STATUS = 'cswap status --json'

async function agentProcesses(): Promise<AgentProcess[]> {
  const pids = agentPids(await shell('ps -Aww -o pid=,comm='))
  if (!pids.size) return []
  const codexHomes: Record<string, Account> = {}
  const codexPids = [...pids].flatMap(([pid, agent]) => (agent === 'codex' ? [pid] : []))
  if (codexPids.length) {
    for (const { home, number } of rowsOf(await reply(CODEX_ACCOUNTS)) ?? []) codexHomes[String(home)] = String(number)
  }
  const read = (flags: string, fields: string, list: string[]) =>
    shell(`ps ${flags} -o pid=,command= -p "$1" | grep -noE "$2" || true`, list.join(','), fields)
  const all = [...pids.keys()]
  const [args, environment, codexChats] = await Promise.all([
    read('-ww', ARGUMENTS, all),
    read('-Eww', ENVIRONMENT, all),
    codexPids.length ? read('-Eww', CODEX_CHAT, codexPids) : ''
  ])
  return parseProcesses(args, environment, codexChats, pids, HOME, codexHomes)
}

export default function activate(orca: OrcaWorkerApi): void {
  let launching: Launch | null = null
  let launches: Promise<unknown> = Promise.resolve()
  let syncing: Promise<Session[]> | null = null
  let again = false
  let latest: Session[] | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  /** From Orca's events: a Codex chat's process does not show it. */
  const tabs = new Map<string, { sessionId?: string; reopened: boolean }>()

  const locale = async () => String((await orca.storage.get('locale')) ?? 'en')
  const marks = async () => ((await orca.storage.get('marks')) as Marks | null) ?? DEFAULT_MARKS
  const savedTitles = async () => (await orca.storage.get('titles')) as Record<string, Applied> | null
  const names = async () => ((await orca.storage.get('names')) as Names | null) ?? { claude: [], codex: [] }
  const connected = async () => ((await orca.storage.get('ready')) ?? {}) as Partial<Record<Agent, boolean>>
  const workspaces = async () => (await orca.host.call('workspace.list')).workspaces
  /** Each workspace's folder, which never moves; null on another machine. */
  const paths = new Map<string, string | null>()
  async function pathOf(workspaceId: string): Promise<string | null> {
    if (!paths.has(workspaceId)) {
      for (const { id, projectId, path, hostId } of await workspaces()) {
        // A launch hook names the workspace by its project and folder.
        for (const key of [id, `${projectId}::${path}`]) paths.set(key, (hostId ?? 'local') === 'local' ? path : null)
      }
    }
    // One just created may not be listed yet.
    return paths.get(workspaceId) ?? (paths.has(workspaceId) ? null : (/::(\/.*)/s.exec(workspaceId)?.[1] ?? null))
  }

  async function openSessions(): Promise<Session[]> {
    const [rows, processes, text, titles] = await Promise.all([
      listAgents(),
      agentProcesses(),
      readText(SESSIONS),
      savedTitles()
    ])
    const last = parseSessions(text)
    const ids = new Map<string, string>()
    for (const workspaceId of new Set(rows.filter((row) => row.terminalHandle).map((row) => row.worktreeId))) {
      const { agents } = await orca.host.call('agents.list', { workspaceId }).catch(() => ({ agents: [] }))
      for (const { terminalId, sessionId } of agents) if (terminalId && sessionId) ids.set(terminalId, sessionId)
    }
    const sessions: Session[] = []
    for (const row of rows) {
      const { agent } = row
      if (!isAgent(agent)) continue
      const own = processes.filter(
        (p) =>
          p.agent === agent &&
          (row.terminalHandle ? p.terminalId === row.terminalHandle : isChatOf(row.paneKey, p.scratch))
      )
      const process = own[0]
      const tab = tabs.get(row.paneKey)
      const sessionId = ids.get(row.terminalHandle ?? '') ?? process?.sessionId ?? tab?.sessionId ?? null
      // An agent can start another one inside its tab, on another account.
      const running = process && own.every((p) => p.account === process.account) ? process.account : null
      const recorded = last.get(`${agent} ${sessionId}`) ?? null
      if (sessionId && running && !recorded) await record(agent, sessionId, running)
      sessions.push({
        row,
        sessionId,
        resumed: process?.resumed || (agent === 'codex' && tab?.reopened !== false),
        key: row.paneKey,
        title: row.title ?? '',
        agent,
        workspaceId: row.worktreeId,
        terminalId: row.terminalHandle ?? null,
        // Orca ends an idle chat's process and starts it again on this account.
        account: process ? running : (titles?.[row.paneKey]?.account ?? null),
        expected: recorded && running && recorded !== running ? recorded : null
      })
    }
    return sessions
  }

  async function warnMismatches(sessions: Session[]): Promise<void> {
    const text = textFor(await locale())
    const warned = ((await orca.storage.get('warned')) as Record<string, string> | null) ?? {}
    const known = await names()
    for (const { sessionId, agent, account, expected, title } of sessions) {
      if (!sessionId || !expected || !account || warned[sessionId] === account) continue
      warned[sessionId] = account
      await orca.storage.set('warned', warned)
      await orca.host.call('notifications.show', {
        title: text.mismatchTitle,
        body: text.mismatch(title, accountName(text, account, known[agent]), accountName(text, expected, known[agent]))
      })
    }
  }

  async function markTitles(sessions: Session[]): Promise<void> {
    const [style, language, stored, known] = await Promise.all([marks(), locale(), savedTitles(), names()])
    const firstRun = !stored
    const titles = stored ?? {}
    const save = async ({ row, account }: Session, value: Applied | null) => {
      delete titles[row.paneKey]
      if (value) titles[row.paneKey] = { ...value, ...(account ? { account } : {}) }
      // Closed tabs can come back after a restart, so keep them for a while.
      await orca.storage.set('titles', Object.fromEntries(Object.entries(titles).slice(-500)))
    }
    if (firstRun) await orca.storage.set('titles', {})

    const history = await orca.host.call('agent.listSessions', { limit: 200 }).catch(() => ({ sessions: [] }))
    const sources = new Map(firstOfEach(history.sessions).map((s) => [`${s.agent} ${s.sessionId}`, s.title]))

    for (const session of sessions) {
      const { row, title, account, agent, sessionId, resumed } = session
      let past = titles[row.paneKey]
      if (!account) continue
      const who = account === PERSONAL ? 'personal' : 'work'
      const word = accountName(textFor(language), account, known[agent])
      if (past && past.account !== account) await save(session, past)
      const chat = row.kind === 'chat'
      const restoring = !!past && 'restoring' in past
      if (!title && !restoring && (chat || agent !== 'codex')) continue
      if (chat && !past) {
        // Nothing tells if the owner typed a chat's name. Only a new chat is
        // safe, once its first turn has settled the title.
        if (!firstRun && !resumed && row.state !== 'done') continue
        past = firstRun || resumed ? { owner: title } : { applied: title, base: title, source: title }
        await save(session, past)
      }

      const mark = (text: string) => markTitle(style[who], who, word, text)
      const source = sources.get(`${agent} ${sessionId}`) ?? null
      const write = (text: string) =>
        chat
          ? orcaCli('chat', 'rename', '--session', row.orcaSessionId, '--name', text)
          : orcaCli('terminal', 'rename', '--terminal', row.terminalHandle ?? '', ...(text ? ['--title', text] : []))
      const apply = async (base: string) => {
        await save(session, { applied: mark(base), base, source })
        await write(mark(base))
      }
      const keepOwner = async (name: string) => {
        await write(name)
        await save(session, { owner: name })
      }

      if (!title && !restoring) {
        // Orca can list a Codex terminal without a title.
        const base = source ?? 'Codex'
        if (mark(base) !== base) await apply(base)
        continue
      }
      const step = nextStep(past, title, source, mark)
      if (step.do === 'restore') await keepOwner(step.title)
      else if (step.do === 'rename') await apply(step.base)
      else if (step.do === 'clear' && chat) await apply(step.base)
      else if (step.do === 'clear') {
        await write('')
        await save(session, null)
      } else if (step.do === 'inspect' && chat) await save(session, { owner: title })
      else if (step.do === 'inspect') {
        await save(session, { owner: title, restoring: true })
        await write('')
        const live = (await listAgents()).find((other) => other.paneKey === row.paneKey)?.title
        await (live === title ? apply(title) : keepOwner(title))
      }
    }
  }

  async function syncOnce(): Promise<Session[]> {
    const sessions = await openSessions()
    latest = sessions
    await warnMismatches(sessions)
    await markTitles(sessions)
    orca.panels.post('changed', null)
    return sessions
  }

  /** One pass at a time; a change during a pass asks for one more. */
  function sync(): Promise<Session[]> {
    if (syncing) {
      again = true
      return syncing
    }
    syncing = syncOnce().finally(() => {
      syncing = null
      if (again) {
        again = false
        void sync().catch(logError)
      }
    })
    return syncing
  }
  const logError = (error: unknown) => orca.log(error instanceof Error ? error.message : String(error))

  orca.events.on('agent.status.changed', ({ paneKey, sessionId, state }) => {
    const known = tabs.get(paneKey)
    // A new chat starts working; a reopened one is done before its first turn.
    tabs.set(paneKey, { sessionId: sessionId ?? known?.sessionId, reopened: known?.reopened ?? state === 'done' })
    clearTimeout(timer)
    timer = setTimeout(() => void sync().catch(logError), SETTLE_MS)
  })

  let daemonFlag: Promise<boolean> | undefined
  const hasDaemonFlag = () =>
    (daemonFlag ??= shell('exec codex --help')
      .then((help) => help.includes('--no-daemon'))
      .finally(() => setTimeout(() => (daemonFlag = undefined), ASK_EVERY_MS).unref()))

  /** Whether the short line surely loses nothing; if not, the wrapper runs. */
  async function canBeShort(agent: Agent, account: Account): Promise<boolean> {
    // Orca gives its MCP servers only to a line that starts with the agent.
    const noServers = orcaCli<{ servers: unknown[] }>('mcp', 'list').then(({ servers }) => servers.length === 0)
    const checks = [noServers]
    if (account !== PERSONAL && agent === 'codex') checks.push(hasDaemonFlag())
    // `cswap run` of the default login follows it when it is switched later.
    if (account !== PERSONAL && agent === 'claude') {
      checks.push(reply(CLAUDE_STATUS).then((status) => {
        const active = status?.active as Row | null | undefined
        return active !== undefined && String(active?.number) !== account
      }))
    }
    return (await Promise.all(checks.map((check) => soon(check, false)))).every(Boolean)
  }

  type LaunchEvent = Parameters<Parameters<typeof orca.hooks.on<'agent.launch.before'>>[1]>[0]

  /** In turn, or two launches at once would lose one of the answers. */
  let noting: Promise<unknown> = Promise.resolve()

  async function rewrite(
    event: LaunchEvent,
    agent: Agent,
    path: string,
    job: Launch | null,
    until: number
  ): Promise<LaunchEvent | string> {
    const command = parseCommand(event.command, agent)
    const text = textFor(await locale())
    const folder = (await (await folderAccounts())(path))[agent]
    if (!command) {
      return !job && (folder === PERSONAL || picksAccount(event.command)) ? event : event.agent === TEAMS ? text.noTeams : text.otherCommand(agent)
    }
    const own = isWrapper(command.program, agent)
    noting = noting
      .then(connected)
      .then((was) => (was[agent] === own ? undefined : orca.storage.set('ready', { ...was, [agent]: own })))
      .catch(logError)

    const { args } = withResume(command, agent, job?.resume)
    const session = resumedIn(args)
    const last = session && parseSessions(await readText(SESSIONS)).get(`${agent} ${session}`)
    const account = job?.account ?? last ?? folder
    const short = await canBeShort(agent, account)
    const forked = /(^|\s)(--fork-session|fork)(\s|$)/.test(args)
    // Past its time the launch is already refused, so the session did not move.
    if (session && !forked && last !== account && Date.now() < until) await record(agent, session, account)

    const program = own ? agent : command.program
    if (short) return { ...event, command: shortLine(agent, account, program, args) }
    if (account === PERSONAL) return { ...event, command: [quote(program), args].filter(Boolean).join(' ') }
    return { ...event, command: `${quote(wrapperOf(agent))} ${args}`.trim(), env: { ...event.env, SWAP_ACCOUNT: account } }
  }

  orca.hooks.on('agent.launch.before', async (event, next) => {
    const agent = event.agent === TEAMS ? 'claude' : event.agent
    if (!isAgent(agent) || !event.workspaceId) return
    const { workspaceId } = event
    const isJob = (job: Launch | null) =>
      job && !job.terminalId && job.agent === event.agent && (workspaceId === job.workspaceId || workspaceId.endsWith(`::${job.path}`))
    const job = isJob(launching) ? launching : null
    const until = Date.now() + DECIDE_MS
    const result =
      (await soon(
        pathOf(workspaceId).then((path) => (path ? rewrite(event, agent, path, job, until) : event)),
        null,
        DECIDE_MS
      )) ?? textFor(await soon(locale(), 'en', 100)).slow
    if (typeof result === 'string') {
      if (job) job.refused = result
      return { deny: result }
    }
    if (job) job.terminalId = event.terminalId
    return next(result)
  })

  async function launch(job: Launch): Promise<void> {
    const text = textFor(await locale())
    launching = job
    try {
      const start = () => orca.host.call('agent.launch', { workspaceId: job.workspaceId, agent: job.agent })
      const { terminalId } = await start().catch((error) => {
        // No terminal here means the hook refused, or failed and Orca refused.
        if (!job.resume || !job.terminalId) throw error
        // Orca keeps a chat's session out of terminals, so its Resume forks too.
        job.resume.fork = true
        job.terminalId = undefined
        return start()
      })
      if (job.terminalId !== terminalId) {
        // The hook never saw it, so it runs with whatever account Orca gave it.
        await orca.host.call('terminal.close', { terminalId })
        throw new Error(text.notStarted)
      }
      await orca.host.call('terminal.focus', { terminalId }).catch(() => null)
    } catch (error) {
      throw job.refused ? new Error(job.refused) : error
    } finally {
      launching = null
    }
  }

  async function localPath(workspaceId: string): Promise<string> {
    const path = await pathOf(workspaceId)
    if (!path) throw new Error(textFor(await locale()).noWorkspace)
    return path
  }

  /** Some ask a provider with the owner's login: at most every 5 minutes. */
  const replies = new Map<string, { askedAt: number; answer: Promise<Row | null> }>()
  function ask(command: string): Promise<Row | null> {
    const last = replies.get(command)
    if (last && Date.now() - last.askedAt < ASK_EVERY_MS) return last.answer
    const answer = reply(command).then((now) => {
      // An empty list asked nobody, and an account may be added any moment.
      if (rowsOf(now)?.length === 0) replies.delete(command)
      return now ?? last?.answer ?? null
    })
    replies.set(command, { askedAt: Date.now(), answer })
    return answer
  }

  /** Unlike cswap, xswap gives no earlier figure when a new one fails. */
  const lastUsage = new Map<string, Row>()
  async function codexUsage(account: string): Promise<Row[]> {
    // Never lets xswap end Codex processes, whatever the owner configured.
    const row = rowsOf(await ask(`env XSWAP_STOP_CODEX=never xswap usage ${account} --json`))?.[0]
    if (!row) return []
    const last = lastUsage.get(account)
    if (row.usage) lastUsage.set(account, row)
    else if (last && last.email === row.email) return [{ ...row, usage: last.usage, fetchedAt: last.fetchedAt }]
    return [row]
  }

  async function logins(agent: Agent): Promise<AgentLogins> {
    if (!(await isInstalled(agent))) return NOT_INSTALLED
    if (agent === 'claude') {
      const [list, status] = await Promise.all([ask('cswap list --json'), ask(CLAUDE_STATUS)])
      return claudeLogins(rowsOf(list), status, Date.now())
    }
    const saved = rowsOf(await reply(CODEX_ACCOUNTS))
    const used = await Promise.all(['', ...(saved ?? []).map((row) => String(Number(row.number)))].map(codexUsage))
    return codexLogins(saved, used.flat(), Date.now())
  }

  async function allLogins(): Promise<Record<Agent, AgentLogins>> {
    const [claude, codex] = await Promise.all([logins('claude'), logins('codex')])
    const was = await names()
    const named = ({ saved }: AgentLogins, before: Names[Agent]) =>
      saved?.map(({ account, alias }) => ({ account, alias: alias?.includes('@') ? null : alias })) ?? before
    const known: Names = { claude: named(claude, was.claude), codex: named(codex, was.codex) }
    if (JSON.stringify(known) !== JSON.stringify(was)) {
      await orca.storage.set('names', known)
      void updateStatusBar()
      void sync().catch(logError)
    }
    return { claude, codex }
  }

  async function showAccount(): Promise<void> {
    const focused = (await orca.host.call('workspace.readContext'))?.workspaceId
    const path = focused && (await pathOf(focused))
    if (!path) return void (await orca.host.call('statusBar.update', { id: STATUS_ITEM, visible: false }))
    const [accounts, known, language] = await Promise.all([(await folderAccounts())(path), names(), locale()])
    const text = textFor(language)
    const [claude, codex] = AGENTS.map((agent) => accountName(text, accounts[agent], known[agent]))
    const both = claude === codex ? claude! : `Claude ${claude} · Codex ${codex}`
    await orca.host.call('statusBar.update', {
      id: STATUS_ITEM,
      visible: true,
      // Orca's status bar icons have no briefcase and no house.
      text: `${EMOJI[AGENTS.every((agent) => accounts[agent] === PERSONAL) ? 'personal' : 'work']} ${both}`,
      tooltip: text.statusBar(both)
    })
  }
  const updateStatusBar = () => showAccount().catch(logError)
  orca.events.on('workspace.changed', updateStatusBar)
  void updateStatusBar()
  void installWrappers().catch(logError)

  orca.commands.register('panel.open', async () => {
    await orcaCli('plugin', 'open', pluginKey(import.meta.url))
  })
  for (const agent of AGENTS) {
    for (const name of ['work', 'personal'] as const) {
      orca.commands.register(`${agent}.${name}`, async () => {
        const focused = (await orca.host.call('workspace.readContext'))?.workspaceId
        if (!focused) throw new Error(textFor(await locale()).noWorkspace)
        const here = (await (await folderAccounts())(await localPath(focused)))[agent]
        const saved = here === PERSONAL ? ((await names())[agent][0]?.account ?? FIRST) : here
        await open({ agent, account: name === 'work' ? saved : PERSONAL, workspaceId: focused })
      })
    }
  }

  orca.panels.handle('state', async ({ locale: language, workspaceId, refresh }) => {
    const translated = language !== (await locale())
    if (translated) {
      await orca.storage.set('locale', language)
      void updateStatusBar()
    }
    if (refresh) await sync()
    else if (!latest || translated) void sync().catch(logError)
    const [accountsFor, path, list, style, known, set] = await Promise.all([
      folderAccounts(),
      workspaceId ? pathOf(workspaceId) : null,
      folders(),
      marks(),
      names(),
      connected()
    ])
    return {
      workspace:
        workspaceId && path
          ? { id: workspaceId, folder: path.split('/').slice(-2).join(' / '), accounts: await accountsFor(path) }
          : null,
      open: (latest ?? []).map(({ row: _row, sessionId: _id, resumed: _resumed, ...session }) => session),
      folders: list,
      names: known,
      marks: style,
      commands: { claude: quote(wrapperOf('claude')), codex: quote(wrapperOf('codex')) },
      connected: set
    }
  })

  orca.panels.handle('logins', allLogins)

  orca.panels.handle('recent', async ({ workspaceId }) => {
    const [accountsFor, places, text, history] = await Promise.all([
      folderAccounts(),
      workspaces(),
      readText(SESSIONS),
      orca.host.call('agent.listSessions', { limit: 100, workspaceId })
    ])
    const last = parseSessions(text)
    const recent: RecentSession[] = []
    for (const { sessionId, agent, title, workspaceId: id, updatedAt, running } of firstOfEach(history.sessions)) {
      const path = places.find((w) => w.id === id)?.path
      if (running || !isAgent(agent) || !id || !path || recent.length === 8) continue
      const used = last.get(`${agent} ${sessionId}`) ?? null
      recent.push({ sessionId, agent, title, workspaceId: id, updatedAt, last: used, next: used ?? (await accountsFor(path))[agent] })
    }
    return recent
  })

  async function open({ agent, account, workspaceId, sessionId }: PluginRequestInput<'open'>): Promise<null> {
    const path = await localPath(workspaceId)
    const job: Launch = { agent, account, workspaceId, path, ...(sessionId ? { resume: { sessionId } } : {}) }
    // One at a time: the hook tells launches apart by agent and folder only.
    const mine = launches.then(() => launch(job))
    launches = mine.catch(() => null)
    await mine
    return null
  }
  orca.panels.handle('open', open)

  orca.panels.handle('focus', async ({ workspaceId, terminalId }) => {
    if (terminalId) await orca.host.call('terminal.focus', { terminalId })
    else await orca.host.call('workspace.open', { workspaceId })
    return null
  })

  const foldersChanged = () => {
    orca.panels.post('changed', null)
    void updateStatusBar()
  }

  orca.panels.handle('folders.add', async ({ path }) => {
    const typed = path.trim().replace(/^~(?=\/|$)/, HOME)
    // With its real capitals: bin/claude compares it letter by letter.
    const full = typed.startsWith('/') && (await realpath(typed).catch(() => null))
    if (!full || !(await stat(full)).isDirectory()) throw new Error(textFor(await locale()).noFolder)
    const list = await folders()
    if (!list.some((folder) => folder.path === full)) {
      const { claude, codex } = await allLogins()
      // A CLI without saved accounts stays on its default login there.
      const first = ({ installed, saved }: AgentLogins) => (installed && !saved ? FIRST : (saved?.[0]?.account ?? PERSONAL))
      await saveFolders([...list, { path: full, claude: first(claude), codex: first(codex) }])
    }
    foldersChanged()
    return null
  })

  orca.panels.handle('folders.remove', async ({ path }) => {
    await saveFolders((await folders()).filter((folder) => folder.path !== path))
    foldersChanged()
    return null
  })

  orca.panels.handle('folders.set', async ({ path, agent, account }) => {
    await saveFolders((await folders()).map((folder) => (folder.path === path ? { ...folder, [agent]: account } : folder)))
    foldersChanged()
    return null
  })

  orca.panels.handle('marks.set', async (value) => {
    await orca.storage.set('marks', value)
    void sync().catch(logError)
    return null
  })

  orca.panels.handle('install', async ({ agent, workspaceId }) => {
    const tool = SWAP[agent]
    if (await isInstalled(agent)) return null
    const { terminalId } = await orca.host.call('terminal.create', { workspaceId, title: tool, command: INSTALL[tool] })
    await orca.host.call('terminal.focus', { terminalId }).catch(() => null)
    return null
  })
}
