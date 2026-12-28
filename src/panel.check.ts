import { defineCheck } from 'orca/testing'
import type { Account, Agent } from './accounts'
import { NOT_INSTALLED, type AgentLogins, type Login, type Logins, type Usage } from './logins'
import { DEFAULT_MARKS } from './marks'
import type { RecentSession, State } from './protocol'

const HOUR = 3_600_000
const at = Date.UTC(2026, 11, 28, 12)
const soon = Date.now() + 60 * HOUR
const commands = {
  claude: '/Users/ana/.config/swap-accounts/bin/claude',
  codex: '/Users/ana/.config/swap-accounts/bin/codex'
}

const login = (account: Account, email: string, more: Partial<Login> = {}): Login => ({
  account, email, alias: null, organization: null, plan: null, usage: [], at: more.usage ? Date.now() : null,
  noUsage: null, signedOut: false, endsAt: null, sameAs: null, ...more
})
const spent: Usage = { percent: 18, seconds: null, spent: { used: 1752.98, limit: 10000, currency: 'USD' } }
const span = (percent: number, seconds: number): Usage => ({ percent, seconds, spent: null })
const of = (saved: Login[] | null, more: Partial<Login> = {}): AgentLogins => ({
  installed: true, saved, personal: login('personal', 'ana@home.example', more)
})

const acme = login('1', 'ana@acme.example', { organization: 'Acme Health', plan: 'Enterprise', usage: [spent] })
const acmeCodex = login('1', 'ana@acme.example', { plan: 'Business', usage: [span(42, 604_800)] })
const one: Logins = { claude: of([acme]), codex: of([acmeCodex], { plan: 'Free', usage: [span(7, 2_592_000)] }) }
const three: Logins = {
  claude: of([
    { ...acme, endsAt: soon },
    login('2', 'ana@globex.example', { alias: 'Freelance', plan: 'Max 20x', usage: [span(62, 5 * 3600), span(34, 604_800)] }),
    login('3', 'ana@initech.example', { organization: 'Initech', plan: 'Pro', signedOut: true })
  ]),
  codex: of([acmeCodex, login('2', 'ana@globex.example', { plan: 'Plus', signedOut: true }), login('3', 'ana@initech.example', { plan: 'Pro', usage: [span(88, 604_800)] })])
}

const both = (account: Account) => ({ claude: account, codex: account })
const known = (...aliases: (string | null)[]) => aliases.map((alias, n) => ({ account: String(n + 1), alias }))
const work: State = {
  workspace: { id: 'w1', folder: 'work / web-app', accounts: both('1') },
  open: [
    { key: 'a', title: '[Work] Fix the login', agent: 'claude', workspaceId: 'w1', terminalId: 't1', account: '1', expected: null }
  ],
  folders: [{ path: '/Users/ana/work/web-app', ...both('1') }, { path: '/Users/ana/work/api', ...both('1') }],
  names: { claude: known(null), codex: known(null) },
  marks: DEFAULT_MARKS,
  commands,
  connected: { claude: false }
}
const many: State = {
  ...work,
  names: { claude: known(null, 'Freelance', null), codex: known(null, null, null) },
  workspace: { id: 'w1', folder: 'work / web-app', accounts: { claude: '2', codex: '1' } },
  folders: [{ path: '/Users/ana/work/web-app', claude: '2', codex: '1' }]
}
const fresh: State = {
  ...work,
  workspace: { id: 'w1', folder: 'home / notes', accounts: both('personal') },
  open: [],
  folders: [],
  names: { claude: [], codex: [] }
}
const changed: State['open'][number] = {
  key: 'b', title: 'Plan the trip', agent: 'claude', workspaceId: 'w2', terminalId: 't2', account: 'personal', expected: '1'
}
const past = (sessionId: string, title: string, agent: Agent, hours: number, last: Account | null): RecentSession => ({
  sessionId, title, agent, workspaceId: 'w1', updatedAt: at - hours * HOUR, last, next: '1'
})
const recent = [past('s1', 'Migrate the billing job', 'claude', 1, '1'), past('s2', 'Old experiment', 'codex', 48, null)]

// Answered here: the real worker would read this machine's logins.
const show = (state: State, logins: Logins = one) => ({
  results: {
    'workspace.readContext': state.workspace && { workspaceId: state.workspace.id, branch: 'main', displayName: 'web', terminals: [] }
  },
  requests: { state: () => state, logins: () => logins, recent: () => recent }
})

const LONG = 'a-very-long-folder-name-that-does-not-fit-the-sidebar'

export default defineCheck({
  work: show(work),
  personal: show({ ...work, workspace: { id: 'w2', folder: 'home / notes', accounts: both('personal') } }),
  threeAccounts: show(many, three),
  noAccounts: show(fresh, { claude: of([]), codex: of([]) }),
  notInstalled: show(fresh, { claude: { ...NOT_INSTALLED }, codex: { ...NOT_INSTALLED } }),
  accountGone: show(work, { claude: of([]), codex: NOT_INSTALLED }),
  noAnswer: show(work, { claude: of(null, { email: null }), codex: of(null, { email: null }) }),
  noWorkspace: show({ ...work, workspace: null }),
  longFolder: show({
    ...work,
    workspace: { ...work.workspace!, folder: `work / ${LONG}` },
    folders: [{ path: `/Users/ana/work/${LONG}`, ...both('1') }, { path: `/Users/ana/work/two-${LONG}`, claude: '1', codex: 'personal' }]
  }),
  warnings: show(
    { ...work, open: [...work.open, changed] },
    { claude: of([{ ...acme, endsAt: soon }], { sameAs: '1' }), codex: of([{ ...acmeCodex, usage: [], at: null, signedOut: true }]) }
  ),
  noUsage: show(work, {
    claude: of([{ ...acme, usage: [], at: null, noUsage: 'other' }]),
    codex: of([{ ...acmeCodex, usage: [], at: null, noUsage: 'expired' }])
  }),
  oldUsage: show(work, { ...one, claude: of([{ ...acme, at }]) }),
  connected: show({ ...work, connected: { claude: true, codex: true } }),
  customMark: show({ ...work, marks: { ...DEFAULT_MARKS, work: { preset: 'custom', custom: 'ACME' } } })
})
