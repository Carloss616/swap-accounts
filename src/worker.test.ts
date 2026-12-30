// Runs the worker itself, in a home of its own with stand-ins for its programs.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'swap-worker-')))
process.on('exit', () => rmSync(root, { recursive: true, force: true }))
mkdirSync(join(root, 'bin'))
const STATE = join(root, '.config/swap-accounts')
const stateFile = (name: string) => (existsSync(join(STATE, name)) ? readFileSync(join(STATE, name), 'utf8') : null)
function setState(name: string, text: string): void {
  mkdirSync(STATE, { recursive: true })
  writeFileSync(join(STATE, name), text)
}
function program(name: string, body: string): string {
  writeFileSync(join(root, 'bin', name), `#!/bin/sh\n${body}\n`)
  chmodSync(join(root, 'bin', name), 0o755)
  return join(root, 'bin', name)
}
process.env.HOME = root
process.env.PATH = `${root}/bin:/usr/bin:/bin`
process.env.ORCA_CLI_COMMAND = program('orca', `echo "$*" >>${root}/orca.log
case $1 in mcp) cat ${root}/mcp.json ;; *) cat ${root}/agents.json ;; esac`)
writeFileSync(join(root, 'mcp.json'), '{"result":{"servers":[]}}')
const fetched = new Date().toISOString()
const saved = { number: 1, email: 'me@work.example', organizationUuid: 'org-1', home: '/swap/1', loginExpiresAt: '2020-01-01T00:00:00Z' }
program('codex', 'echo "      --no-daemon"')
/** The default Claude login, as `cswap status --json` tells it. */
const defaultLogin = (active: object | null) => writeFileSync(join(root, 'status.json'), JSON.stringify({ active }))
defaultLogin({ email: 'me@home.example', managed: false })
program('cswap', `echo "cswap $*" >>${root}/asked.log
[ "$1" = status ] && { cat ${root}/status.json; exit; }
echo '${JSON.stringify({ accounts: [{ ...saved, usageFetchedAt: fetched, usage: { spend: { pct: 12 } } }] })}'`)
program('xswap', `echo "xswap $*" >>${root}/asked.log
[ "$1" = usage ] || { echo '${JSON.stringify({ accounts: [saved] })}'; exit; }
[ "$2" = 1 ] || exit 1
echo '${JSON.stringify({ accounts: [{ ...saved, fetchedAt: fetched, usage: { windows: [{ scope: 'codex', usedPercent: 34 }] } }] })}'`)
// Each process is a file with its name, its arguments and its environment.
program('ps', `cd ${root}/ps
case $* in *comm=*) for p in *; do echo "$p $(sed -n 1p $p)"; done; exit ;; esac
for p in $(echo "$5" | tr , ' '); do echo "$p $(sed -n 2p $p) $([ "$1" = -Eww ] && sed -n 3p $p)"; done`)

interface Row { kind: 'chat'; agent: string; state: string; title: string; paneKey: string; orcaSessionId: string; worktreeId: string }
function machine(rows: Row[], processes: [name: string, args: string, env: string][]): void {
  writeFileSync(join(root, 'agents.json'), JSON.stringify({ result: { agents: rows } }))
  rmSync(join(root, 'ps'), { recursive: true, force: true })
  mkdirSync(join(root, 'ps'))
  processes.forEach((lines, n) => writeFileSync(join(root, 'ps', String(100 + n)), lines.join('\n')))
}
/** A chat's pane and its process's folder id, which differ in two digits. */
const chatOf = (n: number) => ({
  pane: `structured-agent-session-${n}:${String(n).repeat(8)}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`,
  folder: `ORCA_CHAT_SCRATCH_DIR=${root}/Application Support/chat-scratch/${String(n).repeat(8)}aaaa1aaa1aaaaaaaaaaaaaaa OTHER=x`
})
const row = (n: number, agent: string, title: string): Row => ({
  kind: 'chat', agent, state: 'done', title, paneKey: chatOf(n).pane, orcaSessionId: `o${n}`, worktreeId: 'w1'
})
const workspaces = { workspaces: [{ id: 'w1', name: 'web', path: root, projectId: 'p1', kind: 'folder', branch: null, hostId: 'local' }], truncated: false }
const quiet = { 'workspace.readContext': null, 'statusBar.update': { ok: true } }
const settled = () => new Promise((done) => setTimeout(done, 20))
const now = { locale: 'en', workspaceId: null, refresh: true }

test('lists a past session once, and a repeat takes no place in the list', async () => {
  assert.equal(homedir(), root)
  machine([], [])
  const past = (n: number, title: string) => ({
    sessionId: `s${n}`, agent: 'claude', title, workspaceId: 'w1', hostId: 'local', branch: null,
    createdAt: null, updatedAt: 1000 - n, messageCount: 1, totalTokens: 0, running: false
  })
  const sessions = Array.from({ length: 10 }, (_, n) => [past(n, `new ${n}`), past(n, `old ${n}`)]).flat()
  const host = mockHost({
    results: {
      'workspace.list': workspaces,
      'agent.listSessions': { sessions, truncated: false },
      ...quiet
    }
  })
  const worker = await mountWorker(await import('./worker'), { host })
  const recent = await worker.request('recent', { workspaceId: 'w1' })
  assert.deepEqual(recent.map((s) => s.title), Array.from({ length: 8 }, (_, n) => `new ${n}`))
  await worker.deactivate()
})

test('tells the account of each Codex chat, marks new ones and warns about a changed one', async () => {
  machine(
    [
      row(1, 'codex', 'Work'), row(2, 'codex', 'Mine'), row(3, 'codex', 'Shared process'),
      row(4, 'codex', 'Runs another account inside'), row(5, 'claude', 'Runs Codex inside'), row(6, 'codex', 'Reopened')
    ],
    [
      ['codex', 'app-server', `CODEX_HOME=${root}/.codex ${chatOf(2).folder}`],
      ['codex', 'app-server', `CODEX_HOME=/swap/1 ${chatOf(1).folder}`],
      ['codex', 'app-server', 'CODEX_HOME=/swap/1 OTHER=x'],
      ['codex', 'app-server', `CODEX_HOME=${root}/.codex ${chatOf(4).folder}`],
      ['codex', 'exec', `CODEX_HOME=/swap/1 ${chatOf(4).folder}`],
      ['codex', 'exec', `CODEX_HOME=/swap/1 ${chatOf(5).folder}`],
      ['codex', 'app-server', `CODEX_HOME=/swap/1 ${chatOf(6).folder}`]
    ]
  )
  setState('sessions', 'codex\tthread-6\tpersonal\n')
  const host = mockHost({
    storage: { titles: {} },
    results: { 'workspace.list': workspaces, 'agent.listSessions': { sessions: [], truncated: false }, 'notifications.show': { delivered: true }, ...quiet }
  })
  const worker = await mountWorker(await import('./worker'), { host })
  const status = (n: number, state: 'working' | 'done', sessionId?: string) =>
    worker.emit('agent.status.changed', { workspaceId: 'w1', paneKey: chatOf(n).pane, state, receivedAt: n, ...(sessionId ? { sessionId } : {}) })
  for (const n of [1, 2]) {
    await status(n, 'working')
    await status(n, 'done', `thread-${n}`)
  }
  await status(6, 'done', 'thread-6')
  await worker.request('state', now)
  const { open } = await worker.request('state', now)
  assert.deepEqual(open.map((s) => s.account), ['1', 'personal', null, null, null, '1'])
  assert.deepEqual(open.map((s) => s.expected), [null, null, null, null, null, 'personal'])
  assert.equal(stateFile('sessions'), 'codex\tthread-6\tpersonal\ncodex\tthread-1\t1\ncodex\tthread-2\tpersonal\n')
  const renames = readFileSync(join(root, 'orca.log'), 'utf8').split('\n').filter((line) => line.startsWith('chat rename'))
  assert.deepEqual([...new Set(renames)], ['chat rename --session o1 --name [Work] Work --json'])
  assert.equal(host.callsOf('notifications.show').length, 1)
  await worker.deactivate()
})

test('reads why xswap has no usage although it fails', async () => {
  const error = 'Codex access token expired or was rejected; run Codex for this account'
  const failed = JSON.stringify({ accounts: [{ ...saved, fetchedAt: fetched, usage: null, error }] })
  const before = readFileSync(join(root, 'bin/xswap'), 'utf8')
  program('xswap', `[ "$1" = usage ] || { echo '${JSON.stringify({ accounts: [saved] })}'; exit; }
[ "$2" = 1 ] || exit 1
echo '${failed}'; exit 1`)
  const host = mockHost({ results: { 'workspace.list': workspaces, ...quiet } })
  const worker = await mountWorker(await import('./worker'), { host })
  const { codex } = await worker.request('logins')
  await worker.deactivate()
  writeFileSync(join(root, 'bin/xswap'), before)
  assert.deepEqual([codex.saved?.[0]?.noUsage, codex.saved?.[0]?.usage, codex.saved?.[0]?.signedOut], ['expired', [], false])
  assert.equal(codex.personal.noUsage, null)
})

test('asks for usage once, and keeps no email', async () => {
  writeFileSync(join(root, 'asked.log'), '')
  const host = mockHost({ results: { 'workspace.list': workspaces, ...quiet } })
  const worker = await mountWorker(await import('./worker'), { host })
  const [first] = await Promise.all([worker.request('logins'), worker.request('logins')])
  assert.deepEqual(await worker.request('logins'), first)
  const { claude, codex } = first
  assert.deepEqual([claude.saved?.[0]?.usage[0]?.percent, codex.saved?.[0]?.usage[0]?.percent], [12, 34])
  assert.deepEqual([claude.saved?.[0]?.email, claude.personal.email], ['me@work.example', 'me@home.example'])
  assert.deepEqual([claude.personal.usage, codex.personal.usage], [[], []])
  const asked = readFileSync(join(root, 'asked.log'), 'utf8').split('\n').filter((line) => /list|usage/.test(line) && !/xswap list/.test(line))
  assert.deepEqual(asked.sort(), ['cswap list --json', 'xswap usage --json', 'xswap usage 1 --json'])
  const kept = [host.data(), worker.logs, worker.posts, host.calls, stateFile('sessions'), stateFile('folders')]
  assert.ok(!/example|org-1/.test(JSON.stringify(kept)))
  await worker.deactivate()
})

const ID = 'aaaaaaaa-0000-4000-8000-000000000001'
const FLAG = '--dangerously-skip-permissions'
type Worker = Awaited<ReturnType<typeof mountWorker>>
/** The line Orca would type for a launch from any of its own buttons. */
async function typed(worker: Worker, agent: string, command: string, workspaceId: string | null = `p1::${root}`) {
  const event = { agent, workspaceId, workspaceKind: 'folder' as const, terminalId: 't1', command, env: {} }
  const decision = await worker.hooks.fire('agent.launch.before', event)
  if (decision.kind === 'deny') return `denied: ${decision.reason}`
  const { env, command: line } = decision.event
  return Object.keys(env).length ? `${JSON.stringify(env)} ${line}` : line
}
async function withWorker(body: (worker: Worker) => Promise<void>): Promise<void> {
  machine([], [])
  const worker = await mountWorker(await import('./worker'), { host: mockHost({ results: { 'workspace.list': workspaces, ...quiet } }) })
  await body(worker)
  await worker.deactivate()
}

/** The worker writes its wrappers in the background. */
async function until(ready: () => boolean): Promise<void> {
  for (let n = 0; n < 100 && !ready(); n++) await new Promise((done) => setTimeout(done, 20))
}

test('a clean machine: no folders, and a launch stays on the default login', async () => {
  rmSync(STATE, { recursive: true, force: true })
  await withWorker(async (worker) => {
    assert.equal(await typed(worker, 'claude', `claude '${FLAG}'`), `claude ${FLAG};`)
    assert.equal(await typed(worker, 'codex', 'codex'), 'codex')
    assert.equal(await typed(worker, 'gemini', 'gemini'), 'gemini')
    const state = await worker.request('state', now)
    assert.deepEqual([state.folders, stateFile('folders'), stateFile('sessions')], [[], null, null])
    await until(() => stateFile('bin/codex') !== null)
    for (const agent of ['claude', 'codex'] as const) {
      assert.equal(state.commands[agent], join(STATE, 'bin', agent))
      assert.equal(stateFile(`bin/${agent}`), readFileSync(new URL(`../bin/${agent}`, import.meta.url), 'utf8'))
      assert.equal(statSync(join(STATE, 'bin', agent)).mode & 0o777, 0o755)
    }
  })
})

test('refreshes the wrappers of an earlier version', async () => {
  mkdirSync(join(STATE, 'bin'), { recursive: true })
  writeFileSync(join(STATE, 'bin/claude'), 'old')
  await withWorker(async (worker) => {
    await until(() => stateFile('bin/claude') !== 'old')
    assert.notEqual(stateFile('bin/claude'), 'old')
  })
})

test("a launch in a folder with an account types that account's short line", async () => {
  setState('folders', `${root}\n`)
  setState('sessions', '')
  await withWorker(async (worker) => {
    assert.equal(await typed(worker, 'claude', `claude '${FLAG}'`), `cswap run 1 -- ${FLAG}`)
    assert.equal(await typed(worker, 'codex', "codex '-c' 'a=true'"), 'xswap run 1 -- --no-daemon -c a=true')
    // The owner's setting already names the wrapper.
    assert.equal(await typed(worker, 'claude', `'${join(STATE, 'bin/claude')}' '${FLAG}'`), `cswap run 1 -- ${FLAG}`)
    // Written behind the launch, which does not wait for it.
    const connected = async () => (await worker.request('state', now)).connected
    for (let n = 0; n < 50 && !(await connected()).claude; n++) await new Promise((done) => setTimeout(done, 20))
    assert.deepEqual(await connected(), { claude: true, codex: false })
    // A workspace just made is not listed yet; another machine's is not ours.
    assert.equal(await typed(worker, 'claude', 'claude', `p9::${root}`), 'cswap run 1')
    assert.equal(await typed(worker, 'claude', 'claude', 'ssh1'), 'claude')
    assert.equal(await typed(worker, 'claude', 'claude', null), 'claude')
  })
})

test('tells the open panel when a terminal shows a change in the command', async () => {
  setState('folders', '')
  await withWorker(async (worker) => {
    const wrapper = join(STATE, 'bin/claude')
    const after = async (agent: string, command: string) => {
      const before = worker.posts.length
      await typed(worker, agent, command)
      await settled()
      const { connected } = await worker.request('state', { ...now, refresh: false })
      return [connected.claude, worker.posts.length - before]
    }
    await worker.request('state', now)
    assert.deepEqual(await after('gemini', 'gemini'), [undefined, 0])
    assert.deepEqual(await after('claude', wrapper), [true, 1])
    assert.deepEqual(await after('claude', wrapper), [true, 0])
    assert.deepEqual(await after('claude-agent-teams', 'orca claude-teams'), [true, 0])
    assert.deepEqual(await after('claude', 'my-claude --x'), [false, 1])
    assert.deepEqual(await after('claude', wrapper), [true, 1])
    assert.deepEqual(await after('claude', 'claude'), [false, 1])
  })
})

test('goes on with the account of the session, and records a new choice', async () => {
  setState('folders', `${root}\t2\tpersonal\n`)
  setState('sessions', `claude\t${ID}\t1\n`)
  await withWorker(async (worker) => {
    assert.equal(await typed(worker, 'claude', `claude --resume ${ID}`), `cswap run 1 -- --resume ${ID}`)
    assert.equal(await typed(worker, 'claude', 'claude'), 'cswap run 2')
    assert.equal(await typed(worker, 'codex', `codex resume ${ID}`), `codex resume ${ID}`)
    assert.equal(stateFile('sessions'), `claude\t${ID}\t1\ncodex\t${ID}\tpersonal\n`)
  })
})

test('uses the wrapper when the short line would lose something', async () => {
  setState('folders', `${root}\n`)
  const wrapper = `{"SWAP_ACCOUNT":"1"} ${join(STATE, 'bin/claude')}`
  await withWorker(async (worker) => {
    // `cswap run 1` would use the default login, which a later switch changes.
    defaultLogin({ email: 'me@work.example', number: 1, managed: true })
    assert.equal(await typed(worker, 'claude', 'claude'), wrapper)
    writeFileSync(join(root, 'status.json'), 'not json')
    assert.equal(await typed(worker, 'claude', 'claude'), wrapper)
    defaultLogin(null)
    assert.equal(await typed(worker, 'claude', 'claude'), 'cswap run 1')
    // Orca adds its MCP servers only to a line that starts with the agent.
    writeFileSync(join(root, 'mcp.json'), '{"result":{"servers":[{"name":"a"}]}}')
    assert.equal(await typed(worker, 'claude', 'claude'), wrapper)
    setState('folders', '')
    assert.equal(await typed(worker, 'claude', 'claude'), 'claude')
  })
  writeFileSync(join(root, 'mcp.json'), '{"result":{"servers":[]}}')
})

test('opens nothing when it cannot choose the account of a folder that has one', async () => {
  setState('folders', `${root}\n`)
  await withWorker(async (worker) => {
    assert.match(await typed(worker, 'claude', 'my-claude --x'), /^denied: Orca has another command/)
    // The owner's own command names an account.
    assert.equal(await typed(worker, 'claude', 'cswap run 2 -- --x'), 'cswap run 2 -- --x')
    const teams = () => typed(worker, 'claude-agent-teams', 'orca claude-teams')
    assert.match(await teams(), /^denied: Agent Teams cannot use/)
    setState('folders', '')
    assert.equal(await teams(), 'orca claude-teams')
    assert.equal(await typed(worker, 'claude', 'my-claude --x'), 'my-claude --x')
  })
})

test('when the plugin fails, nothing is launched, whatever the agent', async () => {
  const failing = { default: (orca: OrcaWorkerApi) => void orca.hooks.on('agent.launch.before', () => Promise.reject(new Error('down'))) }
  const worker = await mountWorker(failing, { host: mockHost() })
  for (const agent of ['claude', 'codex', 'gemini']) assert.match(await typed(worker, agent, agent), /^denied: /)
  await worker.deactivate()
})

test("an answer that comes too late opens nothing, says so in Orca's language and records nothing", async () => {
  setState('sessions', `claude\t${ID}\t1\n`)
  const late = () => new Promise((done) => setTimeout(done, 1900, workspaces))
  const host = mockHost({ storage: { locale: 'es' }, results: { 'workspace.list': late, ...quiet } })
  const worker = await mountWorker(await import('./worker'), { host })
  const forced = `claude --resume ${ID}`
  setState('folders', '')
  const opened = worker.request('open', { agent: 'claude', account: 'personal', workspaceId: 'w1', sessionId: ID }).catch(() => null)
  assert.match(await typed(worker, 'claude', forced), /^denied: Swap Accounts no supo a tiempo/)
  await opened
  assert.equal(stateFile('sessions'), `claude\t${ID}\t1\n`)
  await worker.deactivate()
})

test('a resume that the hook never saw is not tried again as a copy', async () => {
  const host = mockHost({
    results: { 'workspace.list': workspaces, ...quiet, 'agent.launch': () => { throw hostError('launch_denied', 'the plugin failed') } }
  })
  const worker = await mountWorker(await import('./worker'), { host })
  await assert.rejects(worker.request('open', { agent: 'claude', account: '1', workspaceId: 'w1', sessionId: ID }), /the plugin failed/)
  assert.equal(host.callsOf('agent.launch').length, 1)
  await worker.deactivate()
})

test('a folder keeps an account for each CLI', async () => {
  setState('folders', '/a/api\n')
  await withWorker(async (worker) => {
    await worker.request('folders.add', { path: `${root}/` })
    assert.equal(stateFile('folders'), `/a/api\n${root}\n`)
    await worker.request('folders.set', { path: root, accounts: { codex: 'personal' } })
    assert.equal(stateFile('folders'), `/a/api\n${root}\t1\tpersonal\n`)
    await Promise.all([
      worker.request('folders.set', { path: root, accounts: { claude: '2' } }),
      worker.request('folders.set', { path: '/a/api', accounts: { codex: '2' } })
    ])
    assert.equal(stateFile('folders'), `/a/api\t1\t2\n${root}\t2\tpersonal\n`)
    await worker.request('folders.set', { path: '/a/api', accounts: { codex: '1' } })
    await worker.request('folders.remove', { path: root })
    assert.equal(stateFile('folders'), '/a/api\n')
    await assert.rejects(worker.request('folders.add', { path: '/no/such' }), /does not exist/)
    // Where capitals do not matter, the folder is saved as the disk has it.
    mkdirSync(join(root, 'Client'))
    if (existsSync(join(root, 'client'))) await worker.request('folders.add', { path: `${root}/client` })
    else await worker.request('folders.add', { path: `${root}/Client` })
    assert.equal(stateFile('folders'), `/a/api\n${root}/Client\n`)
  })
})

test('opens its own panel, whether loaded from a folder, installed or a fork', async () => {
  machine([], [])
  const module = await import('./worker')
  const installed = (key: string) => `file:///Users/ana/Library/Application%20Support/orca/plugins/${key}/${'a1'.repeat(32)}/src/worker.ts`
  for (const key of ['ana.swap-accounts', 'fork.swap-accounts']) assert.equal(module.pluginKey(installed(key)), key)
  assert.equal(module.pluginKey('file:///Users/ana/plugins/swap-accounts/src/worker.ts'), 'local.swap-accounts')
  const worker = await mountWorker(module, { host: mockHost({ results: { 'workspace.list': workspaces, ...quiet } }) })
  await worker.command('panel.open')
  assert.match(readFileSync(join(root, 'orca.log'), 'utf8'), /^plugin open local\.swap-accounts --json$/m)
  await worker.deactivate()
})

test('the status bar shows the account of the focused folder, and a command opens that account there', async () => {
  machine([], [])
  setState('folders', `${root}\n`)
  const context = { workspaceId: 'w1', branch: 'main', displayName: 'web', terminals: [] }
  const host = mockHost({
    results: {
      'workspace.list': workspaces,
      ...quiet,
      'workspace.readContext': context,
      'agent.launch': { terminalId: 't1', agent: 'codex', workspaceId: 'w1' },
      'terminal.close': { closed: true }
    }
  })
  const worker = await mountWorker(await import('./worker'), { host })
  await worker.emit('workspace.changed', { context })
  await worker.request('state', { ...now, refresh: false, workspaceId: 'w1' })
  assert.equal((host.callsOf('statusBar.update').at(-1) as { text: string }).text, 'WO · Work')
  assert.equal(await worker.request('focused', null), 'w1')
  // Knowing the accounts names them, and an edit shows at once.
  await worker.request('logins', null)
  await worker.request('looks.set', { agent: 'codex', account: '1', change: { name: 'Acme', icon: 'star' } })
  await settled()
  assert.equal((host.callsOf('statusBar.update').at(-1) as { text: string }).text, '⭐ · Acme')
  // No hook ran in this test, so the worker closes what it cannot be sure of.
  await assert.rejects(worker.command('codex.personal'), /could not be started with that account/)
  assert.equal(host.callsOf('terminal.close').length, 1)
  await worker.deactivate()
})

test('keeps neither an email nor an id, only a hash that tells the account again', async () => {
  machine([], [])
  const host = mockHost({ results: { 'workspace.list': workspaces, 'agent.listSessions': { sessions: [], truncated: false }, ...quiet } })
  const worker = await mountWorker(await import('./worker'), { host })
  const shown = await worker.request('logins', null)
  assert.equal(shown.claude.saved![0]!.email, saved.email)
  const kept = JSON.stringify([host.callsOf('storage.set'), await worker.request('state', now), shown.claude.saved![0]!.id])
  assert.match(kept, /"id":"[0-9a-f]{16}"/)
  assert.equal(/org-1|work\.example/.test(kept), false)
  await worker.deactivate()
})

test('letters are the mark of new users only; who had 0.1.0 keeps the name', async () => {
  machine([], [])
  for (const [storage, preset] of [[{}, 'letters'], [{ titles: {} }, 'bracket']] as const) {
    const host = mockHost({ storage, results: { 'workspace.list': workspaces, 'agent.listSessions': { sessions: [], truncated: false }, ...quiet } })
    const worker = await mountWorker(await import('./worker'), { host })
    await worker.request('state', now)
    assert.equal((await worker.request('state', now)).marks.work.preset, preset)
    await worker.deactivate()
  }
})

test('adding an account never goes through the default login', async () => {
  machine([], [])
  const host = mockHost({ results: { 'workspace.list': workspaces, ...quiet, 'terminal.create': { terminalId: 't1' }, 'terminal.focus': { ok: true } } })
  const worker = await mountWorker(await import('./worker'), { host })
  const cswap = readFileSync(join(root, 'bin/cswap'), 'utf8')
  const typed = async (agent: 'claude' | 'codex', help = '', version = '1.0.0.post2') => {
    writeFileSync(join(root, 'bin/cswap'), `#!/bin/sh\n[ "$1" = --help ] && echo "${help}" || echo "cswap ${version}"\n`)
    await worker.request('add', { agent, workspaceId: 'w1' })
    return (host.callsOf('terminal.create').at(-1) as { command: string }).command
  }
  try {
    assert.equal(await typed('codex'), 'xswap add --login')
    assert.equal(await typed('claude', 'cswap login   sign in'), 'cswap login')
    assert.match(await typed('claude', 'cswap add'), /^\/bin\/sh .*\/bin\/add-claude'?$/)
    await assert.rejects(typed('claude', 'cswap add', '0.30.0'), /cswap upgrade/)
  } finally {
    writeFileSync(join(root, 'bin/cswap'), cswap)
    await worker.deactivate()
  }
})

test('signs in again as the same account, and as the default login in any folder', async () => {
  machine([], [])
  const host = mockHost({ results: { 'workspace.list': workspaces, ...quiet, 'terminal.create': { terminalId: 't1' }, 'terminal.focus': { ok: true } } })
  const worker = await mountWorker(await import('./worker'), { host })
  for (const [agent, account] of [['claude', '2'], ['codex', '3'], ['claude', 'personal'], ['codex', 'personal']] as const)
    await worker.request('renew', { agent, account, workspaceId: 'w1' })
  assert.deepEqual((host.callsOf('terminal.create') as { command: string }[]).map(({ command }) => command), [
    'cswap login 2',
    'xswap login 3',
    'env SWAP_ACCOUNT=personal claude auth login',
    'env SWAP_ACCOUNT=personal codex login'
  ])
  await worker.deactivate()
})

test('copies a command to install a tool or to set up the chats, and opens no terminal', async () => {
  machine([], [])
  program('pbcopy', `cat >${root}/copied`)
  const host = mockHost({ results: { 'workspace.list': workspaces, ...quiet } })
  const worker = await mountWorker(await import('./worker'), { host })
  for (const [agent, what, command] of [
    ['claude', 'install', /^(uv tool|pipx) install claude-swap$/],
    ['codex', 'install', /^(brew tap maddada|curl -fsSL https:)/],
    ['codex', 'upgrade', /^xswap upgrade$/],
    ['claude', 'save', /^cswap add$/],
    ['codex', 'chats', /\/swap-accounts\/bin\/codex'?$/]
  ] as const) {
    await worker.request('copy', { agent, what })
    assert.match(readFileSync(join(root, 'copied'), 'utf8'), command)
  }
  assert.equal(host.callsOf('terminal.create').length, 0)
  await worker.deactivate()
})

test('a CLI that is off is not asked for, listed or shown, and its folders keep it', async () => {
  machine([], [])
  setState('folders', `${root}\n`)
  writeFileSync(join(root, 'asked.log'), '')
  const past = (agent: string) => ({
    sessionId: agent, agent, title: agent, workspaceId: 'w1', hostId: 'local', branch: null,
    createdAt: null, updatedAt: 1, messageCount: 1, totalTokens: 0, running: false
  })
  const context = { workspaceId: 'w1', branch: 'main', displayName: 'web', terminals: [] }
  const host = mockHost({
    results: {
      'workspace.list': workspaces, ...quiet, 'workspace.readContext': context,
      'agent.listSessions': { sessions: [past('codex'), past('claude')], truncated: false }
    }
  })
  const worker = await mountWorker(await import('./worker'), { host })
  await worker.request('agents.show', { agent: 'codex', shown: false })
  // Not asked is not missing, which the panel would show as an error.
  assert.equal((await worker.request('logins')).codex.installed, true)
  assert.equal(readFileSync(join(root, 'asked.log'), 'utf8').includes('xswap'), false)
  assert.deepEqual((await worker.request('recent', { workspaceId: 'w1' })).map((s) => s.agent), ['claude'])
  await worker.request('folders.set', { path: root, accounts: { codex: 'personal' } })
  await settled()
  // Codex differs there, which would show both.
  assert.equal((host.callsOf('statusBar.update').at(-1) as { text: string }).text, 'WO · Work')
  assert.equal(await typed(worker, 'codex', 'codex'), 'codex')
  await worker.request('agents.show', { agent: 'codex', shown: true })
  assert.deepEqual((await worker.request('state', now)).hidden, [])
  await worker.deactivate()
})

test('tells whose history has a session, also until cswap joins them again', async () => {
  machine([], [])
  const cswap = readFileSync(join(root, 'bin/cswap'), 'utf8')
  writeFileSync(join(root, 'shared'), 'true')
  program('cswap', `[ "$1" = config ] || exit 1
[ "$2" = set ] && { echo "$4" >${root}/shared; exit; }
echo "{\\"key\\":\\"$3\\",\\"value\\":$(cat ${root}/shared)}"`)
  const sessions = ['old', 'own', 'gone'].map((sessionId) => ({
    sessionId, agent: 'claude', title: sessionId, workspaceId: 'w1', hostId: 'local', branch: null,
    createdAt: null, updatedAt: 1, messageCount: 1, totalTokens: 0, running: false
  }))
  const profile = (name: string) => join(root, '.claude-swap-backup/sessions', name)
  for (const dir of [join(root, '.claude/projects/p'), join(profile('1-a@b.example'), 'projects/p'), profile('2-c@d.example')]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(root, '.claude/projects/p/old.jsonl'), '')
  writeFileSync(join(profile('1-a@b.example'), 'projects/p/own.jsonl'), '')
  symlinkSync(join(root, '.claude/projects'), join(profile('2-c@d.example'), 'projects'))
  const host = mockHost({ results: { 'workspace.list': workspaces, 'agent.listSessions': { sessions, truncated: false }, ...quiet } })
  const worker = await mountWorker(await import('./worker'), { host })
  const held = async () => (await worker.request('recent', { workspaceId: 'w1' })).map((s) => s.heldBy)
  try {
    assert.equal((await worker.request('state', now)).sharesHistory, true)
    // cswap joins the history of 1 only when 1 opens its next session.
    assert.deepEqual(await held(), [null, ['1'], null])
    await worker.request('history.share', { shared: false })
    assert.equal((await worker.request('state', { ...now, refresh: false })).sharesHistory, false)
    assert.deepEqual(await held(), [['personal'], ['1'], null])
  } finally {
    writeFileSync(join(root, 'bin/cswap'), cswap)
    await worker.deactivate()
  }
})

test('offers a Codex session only to the accounts that read the history with its file', async () => {
  machine([], [])
  const xswap = readFileSync(join(root, 'bin/xswap'), 'utf8')
  const main = join(root, '.codex')
  const homeOf = (account: number) => join(root, 'codex homes', String(account))
  const list = (rows: object[]) => program('xswap', `[ "$1" = list ] && echo '${JSON.stringify({ accounts: rows })}'`)
  const row = (number: number, shareHistory?: boolean, home = homeOf(number)) => ({ number, home, shareHistory })
  const save = (home: string, id: string, folder = 'sessions/2026/12/30', end = '') => {
    mkdirSync(join(home, folder), { recursive: true })
    writeFileSync(join(home, folder, `rollout-2026-12-30T06-00-00-${id}.jsonl${end}`), '')
  }
  save(main, 'shared')
  save(main, 'packed', undefined, '.zst')
  save(main, 'archived', 'archived_sessions')
  save(main, 'copy', undefined, '.orca-legacy-copy.1')
  save(homeOf(2), 'own')
  // What an account that shares again set aside is not what it reads.
  save(homeOf(1), 'aside', 'own-history-1/sessions/2026/12/30')
  const ids = ['shared', 'packed', 'archived', 'own', 'aside', 'copy', 'gone']
  const sessions = ids.map((sessionId) => ({
    sessionId, agent: 'codex', title: sessionId, workspaceId: 'w1', hostId: 'local', branch: null,
    createdAt: null, updatedAt: 1, messageCount: 1, totalTokens: 0, running: false
  }))
  const host = mockHost({ results: { 'workspace.list': workspaces, 'agent.listSessions': { sessions, truncated: false }, ...quiet } })
  const worker = await mountWorker(await import('./worker'), { host })
  const held = async () => Object.fromEntries((await worker.request('recent', { workspaceId: 'w1' })).map((s) => [s.sessionId, s.heldBy]))
  const nowhere = { archived: [], aside: [], copy: [], gone: [] }
  try {
    // 3 is the default login too, so its home is the main one.
    list([row(1, true), row(2, false), row(3, true, main)])
    assert.deepEqual(await held(), { shared: ['personal', '1', '3'], packed: ['personal', '1', '3'], own: ['2'], ...nowhere })
    list([row(1, false), row(2, false), row(3, true, main)])
    assert.deepEqual(await held(), { shared: ['personal', '3'], packed: ['personal', '3'], own: ['2'], ...nowhere })
    // It is not known what the saved accounts read.
    for (const rows of [[], [row(1), row(2)]]) {
      list(rows)
      assert.deepEqual(await held(), { shared: ['personal'], packed: ['personal'], own: [], ...nowhere })
    }
  } finally {
    writeFileSync(join(root, 'bin/xswap'), xswap)
    rmSync(main, { recursive: true, force: true })
    await worker.deactivate()
  }
})

test('moves only the folders that belong to a saved account, and only while the histories are apart', async () => {
  machine([], [['claude', 'claude', '']])
  const cswap = readFileSync(join(root, 'bin/cswap'), 'utf8')
  const folders = stateFile('folders')
  program('cswap', `[ "$1" = config ] || { echo '${JSON.stringify({ accounts: [saved] })}'; exit; }
[ "$2" = set ] && { echo "$4" >${root}/shared; exit; }
echo "{\\"value\\":$(cat ${root}/shared)}"`)
  writeFileSync(join(root, 'shared'), 'true')
  setState('folders', '/acme\t1\t1\n')
  const profile = join(root, '.claude-swap-backup/sessions/1-me_work.example')
  const kept = join(root, '.claude/projects')
  const own = join(profile, 'projects')
  for (const [dir, cwd] of [['-acme-api', '/acme/api'], ['-acme-web', '/acme/web'], ['-acme-ios', '/acme/ios'], ['-acme-docs', '/acme/docs'], ['-home', '/home']] as const) {
    mkdirSync(join(kept, dir), { recursive: true })
    writeFileSync(join(kept, dir, `of${dir}.jsonl`), JSON.stringify({ cwd }))
  }
  mkdirSync(join(profile, 'sessions'), { recursive: true })
  writeFileSync(join(profile, 'sessions/100.json'), JSON.stringify({ sessionId: 'of-acme-ios', cwd: '/acme/ios', name: 'Fix it' }))
  writeFileSync(join(root, '.claude/settings.json'), '{}')
  symlinkSync(kept, own)
  const all = ['-acme-api', '-acme-web', '-acme-ios', '-acme-docs', '-home']
  const host = mockHost({ results: { 'workspace.list': workspaces, 'agent.listSessions': { sessions: [], truncated: false }, ...quiet } })
  const worker = await mountWorker(await import('./worker'), { host })
  const blocked = async () => Object.fromEntries((await worker.request('conversations')).left.map((it) => [it.dir, it.blocked]))
  const move = () => worker.request('conversations.move', { account: '1', folders: all })
  const shares = async () => (await worker.request('logins')).claude.saved?.[0]?.shares
  try {
    // cswap may still join them, so nothing is left behind.
    assert.deepEqual(await blocked(), {})
    await move()
    // Off, and linked all the same, as after `cswap run 1 --share-history`.
    await worker.request('history.share', { shared: false })
    assert.equal(await shares(), true)
    assert.deepEqual([...new Set(Object.values(await blocked()))], ['linked'])
    await move()
    assert.equal(all.every((dir) => existsSync(join(kept, dir))), true)

    unlinkSync(own)
    mkdirSync(join(own, '-acme-docs'), { recursive: true })
    assert.equal(await shares(), false)
    assert.deepEqual(await blocked(), { '-acme-api': null, '-acme-web': null, '-acme-ios': 'open', '-acme-docs': 'exists' })
    const { running, oneMemory } = await worker.request('conversations')
    assert.deepEqual([running, oneMemory], [{ '1': 1 }, false])
    writeFileSync(join(root, '.claude/settings.json'), '{"autoMemoryDirectory":"~/memory"}')
    assert.equal((await worker.request('conversations')).oneMemory, true)

    // Halfway: one cannot move, and the others still do.
    chmodSync(join(kept, '-acme-api'), 0o555)
    await assert.rejects(move(), /still where they were: \/acme\/api$/)
    chmodSync(join(kept, '-acme-api'), 0o755)
    const where = all.map((dir) => [existsSync(join(kept, dir, `of${dir}.jsonl`)), existsSync(join(own, dir, `of${dir}.jsonl`))])
    assert.deepEqual(where, [[true, false], [false, true], [true, false], [true, false], [true, false]])
  } finally {
    writeFileSync(join(root, 'bin/cswap'), cswap)
    setState('folders', folders ?? '')
    await worker.deactivate()
  }
})

test('separates a Codex account without leaving Codex open, and says in plain words why it could not', async () => {
  machine([], [])
  const xswap = readFileSync(join(root, 'bin/xswap'), 'utf8')
  const log = join(root, 'separate.log')
  /** The words of the real xswap 0.3.9; it may change the account and still fail. */
  const answer = (said: string, shares = true) =>
    program('xswap', `case $1 in --version) echo 'xswap 0.3.9'; exit ;; run) ;; *) echo '${JSON.stringify({ accounts: [{ ...saved, shareHistory: shares }] })}'; exit ;; esac
echo "$XSWAP_STOP_CODEX $*" >>${log}
[ -z "${said}" ] || { echo "xswap: ${said}" >&2; exit 1; }`)
  const host = mockHost({ results: { 'workspace.list': workspaces, 'agent.listSessions': { sessions: [], truncated: false }, ...quiet } })
  const worker = await mountWorker(await import('./worker'), { host })
  const separate = () => worker.request('history.separate', { account: '1' })
  try {
    answer('')
    const { codex } = await worker.request('logins')
    assert.deepEqual([codex.version, codex.saved?.[0]?.shares], ['0.3.9', true])
    await separate()
    assert.equal(readFileSync(log, 'utf8'), 'never run 1 --no-share-history -- --version\n')
    for (const [said, plain] of [
      ['Codex is running (PID 7) and is using an account this command changes. Close those Codex sessions, or rerun with --stop-codex to end them', /in use\. Close its Codex sessions/],
      ['account or registry is busy; finish its current operation and try again: Resource temporarily unavailable (os error 35)', /in use\. Close its Codex sessions/],
      ['account 1 is the main Codex login, so its conversations are in the main home; xswap switch to another account first, then run --no-share-history', /is Codex's default login/],
      ["the main config.toml sets sqlite_home, which every account uses; remove it before keeping an account's history apart", /Remove that line/],
      ['could not find the official Codex CLI on PATH', /did not separate .+: could not find the official Codex CLI on PATH$/]
    ] as const) {
      answer(said)
      await assert.rejects(separate(), plain)
    }
    // Separated, and only Codex failed after it.
    answer('codex broke', false)
    await separate()
  } finally {
    writeFileSync(join(root, 'bin/xswap'), xswap)
    await worker.deactivate()
  }
})

test('the same names in another order are no change, so reading the logins starts nothing', async () => {
  machine([], [])
  const answers = { 'workspace.list': workspaces, 'agent.listSessions': { sessions: [], truncated: false }, ...quiet }
  const once = mockHost({ results: answers })
  const first = await mountWorker(await import('./worker'), { host: once })
  await first.request('logins')
  await first.deactivate()
  // Orca gives the keys of an object back in an order of its own.
  const turned = (value: unknown): unknown =>
    Array.isArray(value) ? value.map(turned) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([key, its]) => [key, turned(its)])) : value
  const host = mockHost({ storage: turned(once.data().storage) as {}, results: answers })
  const worker = await mountWorker(await import('./worker'), { host })
  await worker.request('logins')
  await worker.deactivate()
  assert.equal((host.callsOf('storage.set') as { key: string }[]).filter(({ key }) => key === 'names' || key === 'looks').length, 0)
})
